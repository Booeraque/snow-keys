// midi.js — вся логика MIDI: разбор сообщений, учёт нажатых клавиш,
// названия нот и подключение к Web MIDI.
//
// ВАЖНО: в этом модуле нет ни одного обращения к DOM (document/window),
// поэтому он целиком тестируется в Node: `node --test`.

// ---------------------------------------------------------------------------
// Названия нот
// ---------------------------------------------------------------------------

const NAMES_RU = ['До', 'До#', 'Ре', 'Ре#', 'Ми', 'Фа', 'Фа#', 'Соль', 'Соль#', 'Ля', 'Ля#', 'Си'];
const NAMES_EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Класс высоты (0 = До … 11 = Си), работает и для отрицательных чисел. */
export function pitchClass(note) {
  return ((note % 12) + 12) % 12;
}

/** Номер октавы в научной нотации: нота 60 = C4 («До первой октавы»). */
export function noteOctave(note) {
  return Math.floor(note / 12) - 1;
}

/** 60 → «До4» */
export function noteNameRu(note) {
  return NAMES_RU[pitchClass(note)] + noteOctave(note);
}

/** 60 → «C4» */
export function noteNameEn(note) {
  return NAMES_EN[pitchClass(note)] + noteOctave(note);
}

/** 60 → «До» (без октавы, для подписей на падающих нотах). */
export function noteShortRu(note) {
  return NAMES_RU[pitchClass(note)];
}

/** 60 → «До4 / C4», 61 → «До#4 / C#4» */
export function noteName(note) {
  return `${noteNameRu(note)} / ${noteNameEn(note)}`;
}

/** true для чёрных клавиш. */
export function isBlackKey(note) {
  return [1, 3, 6, 8, 10].includes(pitchClass(note));
}

// ---------------------------------------------------------------------------
// Разбор MIDI-сообщений
// ---------------------------------------------------------------------------

/** Байты → строка вида «90 3C 57». */
export function toHex(data) {
  return Array.from(data, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

/**
 * Подробно классифицирует сообщение. Всегда возвращает объект:
 *   { kind: 'noteon' | 'noteoff', note, velocity, channel }   — нота
 *   { kind: 'ignored', reason, ... }                          — всё остальное
 *   { kind: 'realtime' }                                      — clock/active sensing
 *     (их может быть десятки в секунду, в журнал мы их не пишем)
 *
 * channel — номер канала «как у людей», от 1 до 16.
 */
export function classifyMidiMessage(data, { ignoreChannel10 = true } = {}) {
  if (!data || data.length === 0) return { kind: 'ignored', reason: 'empty' };

  const status = data[0];

  // Системные сообщения (0xF0–0xFF) не имеют канала.
  if (status >= 0xf8) return { kind: 'realtime', status };
  if (status >= 0xf0) return { kind: 'ignored', reason: 'system', status };
  // Байт данных без статуса (running status браузер разворачивает сам,
  // так что сюда попадает только мусор).
  if (status < 0x80) return { kind: 'ignored', reason: 'data', status };

  const type = status & 0xf0;
  const channel = (status & 0x0f) + 1;
  const d1 = data.length > 1 ? data[1] & 0x7f : 0;
  const d2 = data.length > 2 ? data[2] & 0x7f : 0;

  if (type === 0x90 || type === 0x80) {
    if (data.length < 3) return { kind: 'ignored', reason: 'short', status };
    // Пэды Alesis V49 по умолчанию шлют ноты на 10-м канале (0x99 / 0x89).
    if (ignoreChannel10 && channel === 10) {
      return { kind: 'ignored', reason: 'pad', note: d1, velocity: d2, channel };
    }
    // Note On с velocity 0 — это Note Off (так делают многие клавиатуры).
    if (type === 0x90 && d2 > 0) {
      return { kind: 'noteon', note: d1, velocity: d2, channel };
    }
    return { kind: 'noteoff', note: d1, velocity: 0, channel };
  }

  if (type === 0xb0) return { kind: 'ignored', reason: 'cc', controller: d1, value: d2, channel };
  if (type === 0xe0) return { kind: 'ignored', reason: 'pitchbend', channel };
  if (type === 0xa0 || type === 0xd0) return { kind: 'ignored', reason: 'aftertouch', channel };
  if (type === 0xc0) return { kind: 'ignored', reason: 'program', channel };
  return { kind: 'ignored', reason: 'other', status };
}

/**
 * Упрощённый разбор: возвращает событие ноты или null, если сообщение
 * нужно проигнорировать.
 *   { type: 'noteon' | 'noteoff', note, velocity, channel }
 */
export function parseMidiMessage(data, options) {
  const info = classifyMidiMessage(data, options);
  if (info.kind !== 'noteon' && info.kind !== 'noteoff') return null;
  return { type: info.kind, note: info.note, velocity: info.velocity, channel: info.channel };
}

const CC_NAMES = {
  1: 'колесо модуляции',
  7: 'громкость',
  64: 'педаль сустейна',
};

/** Человеческое описание сообщения для панели «Проверка клавиатуры». */
export function describeMidiMessage(data, options) {
  const info = classifyMidiMessage(data, options);
  switch (info.kind) {
    case 'noteon':
      return `Нажата: ${noteNameRu(info.note)} (${noteNameEn(info.note)}, нота ${info.note}), сила ${info.velocity}, канал ${info.channel}`;
    case 'noteoff':
      return `Отпущена: ${noteNameRu(info.note)} (${noteNameEn(info.note)}, нота ${info.note}), канал ${info.channel}`;
    case 'realtime':
      return 'Служебное сообщение (clock / active sensing) — игнорируется';
    default:
      break;
  }
  switch (info.reason) {
    case 'pad':
      return `Пэд (канал 10), нота ${info.note} — игнорируется`;
    case 'cc': {
      const name = CC_NAMES[info.controller] ? ` (${CC_NAMES[info.controller]})` : '';
      return `Контроллер CC${info.controller}${name} = ${info.value}, канал ${info.channel} — игнорируется`;
    }
    case 'pitchbend':
      return `Колесо высоты тона (pitch bend), канал ${info.channel} — игнорируется`;
    case 'aftertouch':
      return `Послекасание (aftertouch), канал ${info.channel} — игнорируется`;
    case 'program':
      return `Смена программы, канал ${info.channel} — игнорируется`;
    case 'system':
      return 'Системное сообщение — игнорируется';
    default:
      return 'Неизвестное сообщение — игнорируется';
  }
}

// ---------------------------------------------------------------------------
// Учёт нажатых клавиш
// ---------------------------------------------------------------------------

/**
 * Помнит, какие клавиши сейчас нажаты. Понимает аккорды и отпускание
 * в любом порядке. Лишний note-off (для ненажатой клавиши) безвреден.
 */
export class NoteTracker {
  constructor(options = {}) {
    this.options = { ignoreChannel10: true, ...options };
    /** Ключ «канал:нота» → velocity. */
    this.held = new Map();
  }

  /** Обрабатывает сырые байты; возвращает событие ноты или null. */
  handle(data) {
    const event = parseMidiMessage(data, this.options);
    if (!event) return null;
    const key = `${event.channel}:${event.note}`;
    if (event.type === 'noteon') this.held.set(key, event.velocity);
    else this.held.delete(key);
    return event;
  }

  /** Номера нажатых нот по возрастанию, без повторов. */
  heldNotes() {
    const notes = new Set();
    for (const key of this.held.keys()) notes.add(Number(key.split(':')[1]));
    return [...notes].sort((a, b) => a - b);
  }

  isHeld(note) {
    return this.heldNotes().includes(note);
  }

  /** Забыть все нажатия (например, когда клавиатуру выдернули). */
  clear() {
    this.held.clear();
  }
}

// ---------------------------------------------------------------------------
// Подключение к Web MIDI
// ---------------------------------------------------------------------------

/**
 * Выбирает вход по умолчанию: сначала устройство с «V49» или «Alesis»
 * в названии, иначе первое найденное. Возвращает null, если входов нет.
 */
export function pickPreferredInput(inputs) {
  if (!inputs || inputs.length === 0) return null;
  const label = (input) => `${input.name || ''} ${input.manufacturer || ''}`;
  return inputs.find((input) => /v49|alesis/i.test(label(input))) || inputs[0];
}

/** Есть ли в этом окружении Web MIDI. */
export function isMidiSupported(nav = globalThis.navigator) {
  return Boolean(nav && typeof nav.requestMIDIAccess === 'function');
}

/**
 * Менеджер MIDI-входов. Следит за подключением/отключением устройств
 * (statechange) и слушает сообщения с выбранного входа.
 *
 * Колбэки:
 *   onMessage(Uint8Array data, input) — сырое сообщение с выбранного входа
 *   onChange(state)                    — что-то поменялось; state = getState()
 *
 * status: 'idle' | 'unsupported' | 'pending' | 'denied' | 'ready'
 */
export class MidiManager {
  constructor({ onMessage = () => {}, onChange = () => {}, navigator: nav = globalThis.navigator } = {}) {
    this.onMessage = onMessage;
    this.onChange = onChange;
    this.nav = nav;
    this.access = null;
    this.status = 'idle';
    this.inputs = [];
    this.selectedId = null; // вход, который сейчас слушаем
    this.userChoiceId = null; // вход, который пользователь выбрал руками
    this.bound = null; // объект входа, на котором висит наш обработчик
    this._handler = (event) => this.onMessage(event.data, event.target);
  }

  /** Запрашивает доступ к MIDI. Никогда не бросает исключений. */
  async start() {
    if (!isMidiSupported(this.nav)) {
      this.status = 'unsupported';
      this.onChange(this.getState());
      return this.status;
    }
    this.status = 'pending';
    this.onChange(this.getState());
    try {
      this.access = await this.nav.requestMIDIAccess({ sysex: false });
    } catch (error) {
      this.status = 'denied';
      this.onChange(this.getState());
      return this.status;
    }
    this.status = 'ready';
    // Клавиатуру можно подключить и отключить на ходу.
    this.access.onstatechange = () => this.refresh();
    this.refresh();
    return this.status;
  }

  /** Перечитывает список входов и перевешивает обработчик. */
  refresh() {
    if (!this.access) return;
    this.inputs = [...this.access.inputs.values()].filter((input) => input.state !== 'disconnected');

    // Если пользователь выбрал вход руками и он всё ещё на месте — оставляем его.
    let target = this.inputs.find((input) => input.id === this.userChoiceId) || null;
    if (!target) target = pickPreferredInput(this.inputs);

    if (this.bound !== target) {
      if (this.bound) this.bound.onmidimessage = null;
      this.bound = target;
      // Присваивание onmidimessage само открывает порт.
      if (target) target.onmidimessage = this._handler;
    }
    this.selectedId = target ? target.id : null;
    this.onChange(this.getState());
  }

  /** Пользователь выбрал вход в выпадающем меню. */
  select(id) {
    this.userChoiceId = id;
    this.refresh();
  }

  getState() {
    const selected = this.inputs.find((input) => input.id === this.selectedId) || null;
    return {
      status: this.status,
      inputs: this.inputs.map((input) => ({ id: input.id, name: input.name || 'MIDI-устройство' })),
      selectedId: this.selectedId,
      selectedName: selected ? selected.name || 'MIDI-устройство' : null,
    };
  }
}
