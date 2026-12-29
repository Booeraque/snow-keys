// audio.js — мягкий «пиано-подобный» синтезатор на Web Audio.
// У Alesis V49 нет своих динамиков, поэтому весь звук делает сайт.

const MAX_VOICES = 32;

/** Номер MIDI-ноты → частота в герцах (нота 69 = Ля 440 Гц). */
export function midiToFrequency(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

export class Synth {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.volume = 0.8;
    this.muted = false;
    /** Ноты, которые держит пользователь: номер ноты → голос. */
    this.held = new Map();
    /** Все звучащие голоса (включая затухающие). */
    this.voices = new Set();
    /** Ещё не отпущенные голоса, от старых к новым (для ограничения полифонии). */
    this.active = [];
    /** Вызывается, когда звук включился или заблокировался. */
    this.onStateChange = () => {};
  }

  /** Создаёт AudioContext при первом обращении. */
  ensureContext() {
    if (this.ctx) return this.ctx;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    this.ctx = new AudioContextClass({ latencyHint: 'interactive' });

    // Общая громкость → компрессор (чтобы аккорды не перегружали) → динамики.
    this.master = this.ctx.createGain();
    const compressor = this.ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.ratio.value = 4;
    this.master.connect(compressor).connect(this.ctx.destination);
    this.applyVolume();

    this.ctx.onstatechange = () => this.onStateChange(this.isRunning);
    return this.ctx;
  }

  /** true, если звук реально может играть. */
  get isRunning() {
    return Boolean(this.ctx) && this.ctx.state === 'running';
  }

  /**
   * Браузеры не дают звучать без жеста пользователя (клик или клавиша
   * ноутбука). Вызываем это из каждого такого жеста. Внимание: нажатие
   * MIDI-клавиши жестом НЕ считается, поэтому resume() может «повиснуть» —
   * мы его не ждём, а узнаём о результате через onStateChange.
   */
  unlock() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  }

  setVolume(value) {
    this.volume = Math.min(1, Math.max(0, value));
    this.applyVolume();
  }

  setMuted(muted) {
    this.muted = muted;
    this.applyVolume();
  }

  applyVolume() {
    if (!this.master) return;
    const target = this.muted ? 0 : this.volume ** 2; // квадрат — приятнее на слух
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
  }

  /** Запускает один голос. velocity 1–127 влияет на громкость и яркость. */
  startVoice(midi, velocity) {
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const freq = midiToFrequency(midi);
    const level = (Math.min(127, Math.max(1, velocity)) / 127) ** 1.4;
    const peak = 0.05 + 0.3 * level;

    // Фильтр: в момент удара звук ярче, потом быстро «темнеет», как у пианино.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.6;
    filter.frequency.setValueAtTime(Math.min(freq * 3 + 600 + 5000 * level, 12000), now);
    filter.frequency.setTargetAtTime(Math.min(freq * 2 + 300, 6000), now, 0.35);

    // Огибающая громкости: мгновенная атака и долгое затухание, пока клавиша нажата.
    const amp = ctx.createGain();
    const decay = Math.min(2.4, Math.max(0.5, 2.4 - (midi - 36) * 0.03)); // высокие гаснут быстрее
    amp.gain.setValueAtTime(0, now);
    amp.gain.linearRampToValueAtTime(peak, now + 0.006);
    amp.gain.setTargetAtTime(peak * 0.04, now + 0.006, decay);

    filter.connect(amp).connect(this.master);

    // Три осциллятора: основной тон, чуть расстроенный «хор» и тихая октава сверху.
    const oscillators = [
      { type: 'triangle', ratio: 1, detune: 0, gain: 0.6 },
      { type: 'triangle', ratio: 1, detune: 7, gain: 0.3 },
      { type: 'sine', ratio: 2, detune: -3, gain: 0.18 },
    ].map((spec) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = spec.type;
      osc.frequency.value = freq * spec.ratio;
      osc.detune.value = spec.detune;
      gain.gain.value = spec.gain;
      osc.connect(gain).connect(filter);
      osc.start(now);
      return osc;
    });

    const voice = { amp, oscillators, released: false };
    this.voices.add(voice);
    this.active.push(voice);
    // Если голосов слишком много — мягко гасим самые старые.
    while (this.active.length > MAX_VOICES) this.releaseVoice(this.active[0], now, 0.02);
    return voice;
  }

  /** Плавно гасит голос (без щелчка) и останавливает осцилляторы. */
  releaseVoice(voice, when = this.ctx.currentTime, timeConstant = 0.09) {
    if (!voice || voice.released) return;
    voice.released = true;
    const position = this.active.indexOf(voice);
    if (position !== -1) this.active.splice(position, 1);
    const gain = voice.amp.gain;
    if (typeof gain.cancelAndHoldAtTime === 'function') gain.cancelAndHoldAtTime(when);
    else gain.cancelScheduledValues(when);
    gain.setTargetAtTime(0, when, timeConstant);
    const stopAt = when + timeConstant * 8;
    for (const osc of voice.oscillators) osc.stop(stopAt);
    voice.oscillators[0].onended = () => {
      voice.amp.disconnect();
      this.voices.delete(voice);
    };
  }

  /** Клавиша нажата. */
  noteOn(midi, velocity = 96) {
    this.unlock();
    if (!this.isRunning) return;
    // Повторное нажатие той же ноты: старый голос быстро гасим.
    this.releaseVoice(this.held.get(midi), this.ctx.currentTime, 0.03);
    this.held.set(midi, this.startVoice(midi, velocity));
  }

  /** Клавиша отпущена. */
  noteOff(midi) {
    const voice = this.held.get(midi);
    if (!voice) return;
    this.held.delete(midi);
    this.releaseVoice(voice);
  }

  /** Сыграть ноту заданной длины (режим «Послушать»). */
  playNote(midi, velocity, seconds) {
    if (!this.isRunning) return;
    const voice = this.startVoice(midi, velocity);
    this.releaseVoice(voice, this.ctx.currentTime + Math.max(0.08, seconds * 0.95));
  }

  /** Заглушить всё (клавиатуру отключили, окно потеряло фокус и т. п.). */
  allNotesOff() {
    if (!this.ctx) return;
    this.held.clear();
    for (const voice of this.voices) this.releaseVoice(voice, this.ctx.currentTime, 0.04);
  }
}
