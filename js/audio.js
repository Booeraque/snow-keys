// audio.js — мягкий «пиано-подобный» синтезатор на Web Audio.
// У Alesis V49 нет своих динамиков, поэтому весь звук делает сайт.

const MAX_VOICES = 32;

/** Номер MIDI-ноты → частота в герцах (нота 69 = Ля 440 Гц). */
export function midiToFrequency(midi) {
  return 440 * 2 ** ((midi - 69) / 12);
}

/**
 * Звучания. У каждого — набор осцилляторов и огибающая:
 * attack — время нарастания (с), decay — скорость затухания (с),
 * sustain — какая доля громкости остаётся, пока клавиша нажата,
 * release — скорость затухания после отпускания (с),
 * bright / dark — насколько открыт фильтр в момент удара и после.
 */
export const SOUNDS = [
  {
    id: 'piano', name: '🎹 Пианино', attack: 0.006, decay: 2.0, sustain: 0.04, release: 0.09, bright: 1, dark: 1, gain: 1,
    oscs: [
      { type: 'triangle', ratio: 1, detune: 0, gain: 0.6 },
      { type: 'triangle', ratio: 1, detune: 7, gain: 0.3 },
      { type: 'sine', ratio: 2, detune: -3, gain: 0.18 },
    ],
  },
  {
    id: 'epiano', name: '✨ Электропиано', attack: 0.004, decay: 1.4, sustain: 0.12, release: 0.16, bright: 0.7, dark: 0.8, gain: 1.15,
    oscs: [
      { type: 'sine', ratio: 1, detune: 0, gain: 0.7 },
      { type: 'sine', ratio: 1, detune: 5, gain: 0.25 },
      { type: 'sine', ratio: 4, detune: 0, gain: 0.1 },
    ],
  },
  {
    id: 'musicbox', name: '🎀 Музыкальная шкатулка', attack: 0.002, decay: 0.5, sustain: 0, release: 0.3, bright: 1.6, dark: 2.5, gain: 1.1,
    oscs: [
      { type: 'sine', ratio: 2, detune: 0, gain: 0.6 },
      { type: 'sine', ratio: 6, detune: 4, gain: 0.14 },
      { type: 'triangle', ratio: 4, detune: -4, gain: 0.12 },
    ],
  },
  {
    id: 'organ', name: '⛪ Орган', attack: 0.02, decay: 0.3, sustain: 0.85, release: 0.06, bright: 0.8, dark: 1.6, gain: 0.7,
    oscs: [
      { type: 'sine', ratio: 1, detune: 0, gain: 0.5 },
      { type: 'sine', ratio: 2, detune: 0, gain: 0.3 },
      { type: 'sine', ratio: 3, detune: 0, gain: 0.18 },
      { type: 'sine', ratio: 4, detune: 0, gain: 0.1 },
    ],
  },
  {
    id: 'pad', name: '☁️ Мягкий пад', attack: 0.35, decay: 0.8, sustain: 0.8, release: 0.45, bright: 0.35, dark: 0.7, gain: 0.6,
    oscs: [
      { type: 'sawtooth', ratio: 1, detune: -9, gain: 0.35 },
      { type: 'sawtooth', ratio: 1, detune: 9, gain: 0.35 },
      { type: 'triangle', ratio: 0.5, detune: 0, gain: 0.3 },
    ],
  },
  {
    id: 'lead', name: '⚡ Синт-лид', attack: 0.008, decay: 0.4, sustain: 0.6, release: 0.12, bright: 1.2, dark: 1.8, gain: 0.9,
    oscs: [
      { type: 'sawtooth', ratio: 1, detune: -6, gain: 0.4 },
      { type: 'sawtooth', ratio: 1, detune: 6, gain: 0.4 },
      { type: 'square', ratio: 2, detune: 0, gain: 0.08 },
    ],
  },
  {
    id: 'chip', name: '👾 8-бит', attack: 0.002, decay: 0.25, sustain: 0.55, release: 0.04, bright: 2, dark: 4, gain: 0.55,
    oscs: [{ type: 'square', ratio: 1, detune: 0, gain: 0.7 }],
  },
];

export class Synth {
  constructor() {
    /** Текущее звучание (одно из SOUNDS). */
    this.sound = SOUNDS[0];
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

  /** Меняет звучание по его id (неизвестный id — пианино). */
  setSound(id) {
    this.sound = SOUNDS.find((sound) => sound.id === id) || SOUNDS[0];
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
    const sound = this.sound;
    const peak = (0.05 + 0.3 * level) * sound.gain;

    // Фильтр: в момент удара звук ярче, потом быстро «темнеет», как у пианино.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.6;
    filter.frequency.setValueAtTime(Math.min((freq * 3 + 600 + 5000 * level) * sound.bright, 14000), now);
    filter.frequency.setTargetAtTime(Math.min((freq * 2 + 300) * sound.dark, 12000), now, 0.35);

    // Огибающая громкости: атака, затем затухание до уровня sustain, пока клавиша нажата.
    const amp = ctx.createGain();
    // Высокие ноты гаснут быстрее (как у настоящих струн).
    const decay = sound.decay * Math.min(1.2, Math.max(0.25, 1.2 - (midi - 36) * 0.015));
    amp.gain.setValueAtTime(0, now);
    amp.gain.linearRampToValueAtTime(peak, now + sound.attack);
    amp.gain.setTargetAtTime(peak * sound.sustain, now + sound.attack, decay);

    filter.connect(amp).connect(this.master);

    // Осцилляторы выбранного звучания.
    const oscillators = sound.oscs.map((spec) => {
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

    const voice = { amp, oscillators, released: false, release: sound.release };
    this.voices.add(voice);
    this.active.push(voice);
    // Если голосов слишком много — мягко гасим самые старые.
    while (this.active.length > MAX_VOICES) this.releaseVoice(this.active[0], now, 0.02);
    return voice;
  }

  /** Плавно гасит голос (без щелчка) и останавливает осцилляторы. */
  releaseVoice(voice, when = this.ctx.currentTime, timeConstant = voice?.release ?? 0.09) {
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
