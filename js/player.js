// player.js — логика тренажёра: шаги песни, режим ожидания (Wait Mode),
// подсчёт ошибок. Здесь нет ни DOM, ни звука — только состояние,
// поэтому модуль тестируется в Node.

import { pitchClass } from './midi.js';

/** Сколько долей «разбега» перед первой нотой. */
export const LEAD_IN_BEATS = 3;
/** Ноты, стартующие ближе этого (в долях), считаются одним аккордом. */
const CHORD_EPSILON = 0.05;
/** В режиме ожидания ноту можно сыграть заранее, не дальше этого (в долях). */
const EARLY_WINDOW_BEATS = 1;
/**
 * «Хвост» аккорда: сколько секунд после засчитанного шага его же ноты
 * не считаются ошибкой. Нужно, когда в аккорде одна нота в двух октавах
 * (До3 + До4 + Ми4): при «любой октаве» шаг засчитан уже после двух клавиш,
 * а третья долетает на долю секунды позже.
 */
const CHORD_TAIL_SECONDS = 0.3;
/** В режиме «в темпе»: допуск попадания в секундах. */
const HIT_WINDOW_SECONDS = 0.35;

// ---------------------------------------------------------------------------
// Режим ожидания: проверка одного шага (ноты или аккорда)
// ---------------------------------------------------------------------------

/**
 * Проверяет один шаг песни. Шаг засчитан, когда ОДНОВРЕМЕННО нажаты все
 * его ноты. Каждый шаг требует свежих нажатий: клавиша, зажатая с прошлого
 * шага, не считается (иначе «До-До-До» проскакивало бы само).
 *
 * anyOctave = true — ноту можно сыграть в любой октаве (сравниваем только
 * название ноты: любое «До» подходит к любому «До»).
 */
export class WaitMatcher {
  constructor(requiredNotes, { anyOctave = true } = {}) {
    this.anyOctave = anyOctave;
    this.required = new Set(requiredNotes.map((note) => this.keyOf(note)));
    /** Точные клавиши шага и те из них, что уже были нажаты физически. */
    this.exact = new Set(requiredNotes);
    this.played = new Set();
    /** Ключ ноты → набор физически нажатых клавиш, которые её закрывают. */
    this.pressed = new Map();
    this.complete = this.required.size === 0;
  }

  keyOf(note) {
    return this.anyOctave ? pitchClass(note) : note;
  }

  /** Подходит ли нота к этому шагу. */
  accepts(note) {
    return this.required.has(this.keyOf(note));
  }

  /**
   * Нажатие клавиши. Возвращает:
   *   'wrong'    — такой ноты в шаге нет;
   *   'correct'  — нота верная, но аккорд ещё не собран;
   *   'complete' — нажаты все ноты шага.
   */
  press(note) {
    const key = this.keyOf(note);
    if (!this.required.has(key)) return 'wrong';
    if (!this.pressed.has(key)) this.pressed.set(key, new Set());
    this.pressed.get(key).add(note);
    this.played.add(note);
    if (this.pressed.size === this.required.size) this.complete = true;
    return this.complete ? 'complete' : 'correct';
  }

  /**
   * «Хвост» аккорда: клавиша входит в шаг, но ещё не нажималась. Так бывает,
   * когда нота записана в двух октавах (До-Соль-До): шаг засчитан уже по первой
   * «До», а вторая приходит мгновением позже. Срабатывает один раз на клавишу.
   */
  takeTail(note) {
    if (!this.exact.has(note) || this.played.has(note)) return false;
    this.played.add(note);
    return true;
  }

  /** Отпускание клавиши: недособранный аккорд «рассыпается». */
  release(note) {
    if (this.complete) return;
    const key = this.keyOf(note);
    const set = this.pressed.get(key);
    if (!set) return;
    set.delete(note);
    if (set.size === 0) this.pressed.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Подготовка песни
// ---------------------------------------------------------------------------

/**
 * Подбирает сдвиг на целое число октав (в полутонах), при котором в диапазон
 * [lo, hi] попадает больше всего нот. При равенстве выигрывает меньший сдвиг.
 */
export function fitOctaveShift(midis, lo, hi) {
  if (midis.length === 0) return 0;
  let best = 0;
  let bestCount = -1;
  for (const k of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
    const shift = k * 12;
    let count = 0;
    for (const midi of midis) if (midi + shift >= lo && midi + shift <= hi) count += 1;
    if (count > bestCount) {
      bestCount = count;
      best = shift;
    }
  }
  return best;
}

/** Загоняет одну ноту в диапазон, перенося её на октавы. */
export function foldIntoRange(midi, lo, hi) {
  let note = midi;
  while (note < lo) note += 12;
  while (note > hi) note -= 12;
  return note < lo ? midi : note; // диапазон меньше октавы — оставляем как есть
}

/** Уровни сложности песни. */
export const LEVELS = [
  { id: 'easy', label: '🌸 Лёгкая', title: 'Только мелодия: по одной ноте, без быстрых пробежек' },
  { id: 'full', label: '🔥 Полная', title: 'Песня целиком: аккорды и обе руки' },
];

/**
 * Делает из песни лёгкую версию для новичков: только мелодия правой руки,
 * по одной (верхней) ноте за раз, слишком частые ноты пропускаются.
 * Время нот не меняется, поэтому лёгкая версия звучит в том же ритме.
 *   options.minGap — наименьшее расстояние между нотами в долях.
 */
export function simplifyNotes(notes, { minGap = 0.5 } = {}) {
  const right = notes.filter((note) => note.hand !== 'left');
  const source = (right.length > 0 ? right : notes).slice().sort((a, b) => a.start - b.start || b.midi - a.midi);
  const melody = [];
  for (const note of source) {
    const last = melody[melody.length - 1];
    if (!last) {
      melody.push(note);
      continue;
    }
    const gap = note.start - last.start;
    if (gap <= CHORD_EPSILON) continue; // аккорд: верхняя нота уже взята
    if (gap >= minGap - CHORD_EPSILON) {
      melody.push(note);
      continue;
    }
    // Нота слишком близко. Оставляем ту из двух, что стоит на сильной доле.
    const onBeat = (value) => Math.abs(value - Math.round(value)) <= CHORD_EPSILON;
    const beforeLast = melody[melody.length - 2];
    if (onBeat(note.start) && !onBeat(last.start) && (!beforeLast || note.start - beforeLast.start >= minGap - CHORD_EPSILON)) {
      melody[melody.length - 1] = note;
    }
  }
  return melody.map((note, index) => {
    // Нота звучит не дольше, чем до следующей ноты мелодии.
    const next = melody[index + 1];
    const duration = next ? Math.min(note.duration, next.start - note.start) : note.duration;
    return { midi: note.midi, start: note.start, duration, hand: 'right' };
  });
}

/** Ноты песни для выбранного уровня сложности. */
export function notesForLevel(song, level) {
  return level === 'easy' ? simplifyNotes(song.notes) : song.notes;
}

/** Есть ли смысл предлагать лёгкую версию (она отличается от полной). */
export function hasEasyLevel(song) {
  return simplifyNotes(song.notes).length < song.notes.length;
}

/**
 * Превращает ноты песни в шаги: ноты с одинаковым началом = один шаг (аккорд).
 *   options.hand      — 'both' | 'right' | 'left'
 *   options.transpose — сдвиг в полутонах
 *   options.lo / hi   — диапазон экранной клавиатуры
 * Возвращает { steps, octaveShift }.
 */
export function buildSteps(notes, { hand = 'both', transpose = 0, lo = 36, hi = 84 } = {}) {
  const selected = notes.filter((note) => hand === 'both' || note.hand === hand);
  const octaveShift = fitOctaveShift(
    selected.map((note) => note.midi + transpose),
    lo,
    hi,
  );
  const prepared = selected
    .map((note) => ({
      midi: foldIntoRange(note.midi + transpose + octaveShift, lo, hi),
      start: note.start,
      duration: Math.max(note.duration, 0.05),
      hand: note.hand === 'left' ? 'left' : 'right',
    }))
    .sort((a, b) => a.start - b.start || a.midi - b.midi);

  const steps = [];
  for (const note of prepared) {
    const last = steps[steps.length - 1];
    if (last && note.start - last.start <= CHORD_EPSILON) {
      // Две одинаковые ноты в одном аккорде не нужны.
      if (!last.notes.some((other) => other.midi === note.midi)) last.notes.push(note);
    } else {
      steps.push({ start: note.start, notes: [note], state: 'pending' });
    }
  }
  return { steps, octaveShift };
}

// ---------------------------------------------------------------------------
// Проигрыватель
// ---------------------------------------------------------------------------

/**
 * Состояние одного прохода по песне.
 *
 * Режимы (options.mode):
 *   'wait'   — песня останавливается на каждом шаге, пока он не сыгран;
 *   'tempo'  — песня идёт в темпе, пропущенные ноты считаются ошибками;
 *   'listen' — сайт сам играет песню (чтобы послушать, как она звучит).
 *
 * Время измеряется в долях (beats). tick(dt) двигает время, press/release
 * сообщают о клавишах.
 */
export class Player {
  constructor(song, options = {}) {
    this.song = song;
    this.options = {
      mode: 'wait',
      tempoPercent: 100,
      hand: 'both',
      transpose: 0,
      anyOctave: true,
      lo: 36,
      hi: 84,
      ...options,
    };
    const built = buildSteps(song.notes, this.options);
    this.steps = built.steps;
    this.octaveShift = built.octaveShift;
    this.time = -LEAD_IN_BEATS;
    this.index = 0; // первый ещё не сыгранный шаг
    this.errors = 0;
    this.hits = 0;
    this.waiting = false; // true, пока песня стоит и ждёт ноту
    this.finished = false;
    this.clock = 0; // реальное время в секундах (не зависит от остановок песни)
    this.previousMatcher = null; // только что засчитанный шаг
    this.previousDoneAt = -Infinity;
    this.matcher = this.makeMatcher();

    let end = 0;
    for (const step of this.steps) {
      for (const note of step.notes) end = Math.max(end, note.start + note.duration);
    }
    const lastStep = this.steps[this.steps.length - 1];
    // В режиме ожидания не заставляем досиживать длинную последнюю ноту.
    this.endTime = this.options.mode === 'wait' && lastStep ? Math.min(end, lastStep.start + 2) : end;
  }

  /** Долей в секунду с учётом настройки темпа. */
  get beatsPerSecond() {
    return ((this.song.tempo || 100) / 60) * (this.options.tempoPercent / 100);
  }

  get currentStep() {
    return this.steps[this.index] || null;
  }

  makeMatcher() {
    const step = this.steps[this.index];
    if (!step) return null;
    return new WaitMatcher(
      step.notes.map((note) => note.midi),
      { anyOctave: this.options.anyOctave },
    );
  }

  advance(state) {
    this.previousMatcher = state === 'done' ? this.matcher : null;
    this.previousDoneAt = this.clock;
    this.steps[this.index].state = state;
    this.index += 1;
    this.matcher = this.makeMatcher();
    this.waiting = false;
  }

  /**
   * Двигает время на dt секунд. Возвращает список событий:
   *   { type: 'play', notes: [{ midi, seconds }] } — сыграть ноты (режим listen)
   *   { type: 'finished' }                          — песня закончилась
   */
  tick(dtSeconds) {
    const events = [];
    if (this.finished) return events;
    this.clock += dtSeconds;
    const { mode } = this.options;
    let time = this.time + dtSeconds * this.beatsPerSecond;

    if (mode === 'wait') {
      const step = this.currentStep;
      if (step && time >= step.start) {
        time = step.start; // стоим и ждём правильную клавишу
        this.waiting = true;
      } else {
        this.waiting = false;
      }
    } else if (mode === 'tempo') {
      const window = this.hitWindowBeats();
      while (this.currentStep && time > this.currentStep.start + window) {
        this.errors += 1; // нота пролетела мимо
        this.advance('missed');
      }
    } else {
      while (this.currentStep && time >= this.currentStep.start) {
        events.push({
          type: 'play',
          notes: this.currentStep.notes.map((note) => ({
            midi: note.midi,
            seconds: note.duration / this.beatsPerSecond,
          })),
        });
        this.advance('done');
      }
    }

    this.time = time;
    if (!this.currentStep && this.time >= this.endTime + 0.5) {
      this.finished = true;
      events.push({ type: 'finished' });
    }
    return events;
  }

  hitWindowBeats() {
    return Math.max(HIT_WINDOW_SECONDS * this.beatsPerSecond, 0.3);
  }

  /**
   * Нажатие клавиши. Возвращает { result, targets }:
   *   result: 'correct' | 'complete' | 'wrong' | 'ignored'
   *   targets: ноты песни, которые закрыло это нажатие (для подсветки)
   * 'ignored' — сейчас ничего играть не нужно (или режим прослушивания),
   * ошибкой это не считается.
   */
  press(midi) {
    const step = this.currentStep;
    if (this.finished || this.options.mode === 'listen') return { result: 'ignored', targets: [] };

    // Запоздавшая нота только что сыгранного аккорда — не ошибка.
    const inTail = this.previousMatcher !== null && this.clock - this.previousDoneAt <= CHORD_TAIL_SECONDS;
    const isChordTail =
      inTail &&
      this.previousMatcher.accepts(midi) &&
      // Ещё не нажатая клавиша того же аккорда — всегда его хвост, даже если
      // такая же нота стоит в следующем шаге.
      (this.previousMatcher.takeTail(midi) || !(step && this.matcher.accepts(midi)));
    if (isChordTail || !step) return { result: 'ignored', targets: [] };

    const distance = step.start - this.time; // сколько долей до ноты
    const window = this.options.mode === 'wait' ? EARLY_WINDOW_BEATS : this.hitWindowBeats();
    if (distance > window) return { result: 'ignored', targets: [] };

    const targets = step.notes
      .filter((note) => this.matcher.keyOf(note.midi) === this.matcher.keyOf(midi))
      .map((note) => note.midi);
    const result = this.matcher.press(midi);
    if (result === 'wrong') {
      this.errors += 1;
    } else if (result === 'complete') {
      this.hits += 1;
      this.advance('done');
    }
    return { result, targets };
  }

  release(midi) {
    if (this.matcher) this.matcher.release(midi);
  }

  /** Итог: точность в процентах и число ошибок. */
  result() {
    const total = this.hits + this.errors;
    return {
      accuracy: total === 0 ? 0 : Math.round((this.hits / total) * 100),
      errors: this.errors,
      hits: this.hits,
      steps: this.steps.length,
    };
  }
}

/** Лучше ли новый результат, чем сохранённый. */
export function isBetterResult(next, previous) {
  if (!previous) return true;
  if (next.accuracy !== previous.accuracy) return next.accuracy > previous.accuracy;
  return next.errors < previous.errors;
}
