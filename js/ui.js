// ui.js — всё, что связано со страницей: экран-подарок, библиотека песен,
// падающие ноты, экранная клавиатура, панель проверки и настройки.
// Логика MIDI живёт в midi.js, звук — в audio.js, правила тренажёра — в player.js.

import { GREETING_TITLE, GREETING_TEXT, GREETING_SIGNATURE, GREETING_PHOTOS, GREETING_SHOW_AT, NAME } from './greeting.js';
import {
  MidiManager,
  NoteTracker,
  classifyMidiMessage,
  describeMidiMessage,
  toHex,
  noteNameRu,
  noteNameEn,
  noteShortRu,
  isBlackKey,
} from './midi.js';
import { Synth, SOUNDS } from './audio.js';
import { Player, isBetterResult, LEVELS, notesForLevel, hasEasyLevel } from './player.js';
import {
  SLOTS,
  unpackSong,
  packSong,
  loadBuiltinSongs,
  loadUserSongs,
  saveUserSongs,
  loadBestResults,
  saveBestResults,
  parseMidiFile,
  suggestAssignments,
  buildSongFromTracks,
} from './songs.js';
import { loadJson, saveJson } from './storage.js';
import { Snow } from './snow.js';
import { Sparkles } from './fx.js';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Состояние
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS = {
  volume: 80,
  sound: 'piano', // звучание синтезатора
  muted: false,
  ignorePads: true, // игнорировать 10-й канал (пэды V49)
  anyOctave: true, // засчитывать ноту в любой октаве
  mode: 'wait',
  tempoPercent: 100,
  hand: 'both',
  lowNote: 36, // C2 — нижняя клавиша V49 без сдвига октавы
  keyCount: 49,
  levels: {}, // выбранная сложность по песням: { id песни: 'easy' | 'full' }
};

const settings = { ...DEFAULT_SETTINGS, ...loadJson('settings', {}) };
// «Послушать песню» — разовое действие: после перезагрузки снова тренируемся.
if (settings.mode === 'listen') settings.mode = 'wait';
const synth = new Synth();
const tracker = new NoteTracker({ ignoreChannel10: settings.ignorePads });

let builtinSongs = [];
let userSongs = [];
let bestResults = {};

let player = null; // текущий проход по песне
let currentSong = null;
let transpose = 0;
let paused = false;
let lastFrame = 0;

let keyElements = new Map(); // номер ноты → элемент клавиши
let keyLayout = new Map(); // номер ноты → { x, w } в долях ширины
let targetSignature = ''; // чтобы не трогать DOM каждый кадр
let stageMessage = null;
let audioBlocked = false; // пробовали играть, а браузер не дал
let lastMidiInputId = null;
let snow = null;
let pendingImport = null; // { parsed, slotId }
let renameSongId = null;
let iconSongId = null; // песня, которой сейчас меняют значок
// Значки песен: id песни → { emoji } или { image: 'data:…' }
let songIcons = loadJson('icons', {});
if (!songIcons || typeof songIcons !== 'object') songIcons = {};
let toastTimer = null;
let midiManager = null;
let sparkles = null; // блёстки и сердечки поверх страницы
let streak = 0; // сколько шагов подряд без ошибок

const midiLog = []; // последние 20 сообщений
const LOG_LIMIT = 20;

function saveSettings() {
  saveJson('settings', settings);
}

/** Маленький помощник для создания элементов. */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Русские окончания: plural(3, ['ошибка', 'ошибки', 'ошибок']) → «ошибки». */
function plural(count, [one, few, many]) {
  const n = Math.abs(count) % 100;
  const last = n % 10;
  if (n > 10 && n < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

// ---------------------------------------------------------------------------
// Экран-подарок
// ---------------------------------------------------------------------------

function setupGift() {
  $('giftTitle').textContent = GREETING_TITLE;
  // Пока имя не заполнено, оставляем {ИМЯ} на виду — как напоминание.
  const text = GREETING_TEXT.replaceAll('{ИМЯ}', NAME.trim() || '{ИМЯ}').trim();
  $('giftText').replaceChildren(
    ...text.split(/\n\s*\n/).map((paragraph) => 
      // Неразрывный пробел не даёт сердечку «упасть» на отдельную строку.
      el('p', { text: paragraph.replace(/\s*\n\s*/g, ' ').replace(/\s+♡/g, '\u00a0♡') }),
    ),
  );
  // Фотографии-полароиды под текстом
  $('giftPhotos').replaceChildren(
    ...GREETING_PHOTOS.map((src) => {
      const frame = document.createElement('figure');
      frame.className = 'polaroid';
      const img = document.createElement('img');
      img.src = src;
      img.alt = '';
      img.loading = 'eager';
      frame.append(img);
      return frame;
    }),
  );
  $('giftPhotos').hidden = GREETING_PHOTOS.length === 0;
  $('giftSignature').textContent = GREETING_SIGNATURE;
  $('giftSignature').hidden = !GREETING_SIGNATURE;

  snow = new Snow($('snow'));
  $('giftStart').addEventListener('click', enterApp);
  $('giftAgain').addEventListener('click', showGift);

  // Первый визит — показываем поздравление, дальше сразу тренажёр.
  if (!giftAlreadySeen()) showGift();

  // В назначенный момент поздравление показывается ещё раз. Если страница уже
  // открыта — ставим таймер; после сна ноутбука проверяем заново.
  const delay = GIFT_SHOW_AT - Date.now();
  if (delay > 0 && delay < 2 ** 31) setTimeout(showGiftOnTime, delay);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) showGiftOnTime();
  });
}

/** Назначенный момент повторного показа (0 — не задан). */
const GIFT_SHOW_AT = Date.parse(GREETING_SHOW_AT) || 0;

/** Видели ли поздравление. После назначенного момента считается только просмотр позже него. */
function giftAlreadySeen() {
  if (!loadJson('giftSeen', false)) return false;
  const due = GIFT_SHOW_AT > 0 && Date.now() >= GIFT_SHOW_AT;
  return !(due && loadJson('giftSeenAt', 0) < GIFT_SHOW_AT);
}

/** Показывает поздравление поверх тренажёра, если пришло время. */
function showGiftOnTime() {
  if (isGiftOpen() || giftAlreadySeen()) return;
  if (document.querySelector('dialog[open]')) {
    setTimeout(showGiftOnTime, 5000); // не перебиваем открытое окно — подождём, пока его закроют
    return;
  }
  releaseEverything();
  if (player && !player.finished) setPaused(true);
  showGift();
}

function showGift() {
  $('gift').hidden = false;
  $('gift').classList.remove('gift--leaving');
  snow.start();
  $('giftStart').focus();
}

function isGiftOpen() {
  return !$('gift').hidden && !$('gift').classList.contains('gift--leaving');
}

/** Закрывает поздравление. Вызывается кнопкой «Начать» или любой нотой. */
function enterApp() {
  if (!isGiftOpen()) return;
  // Самое важное: запускаем AudioContext прямо в обработчике жеста.
  synth.unlock();
  saveJson('giftSeen', true);
  saveJson('giftSeenAt', Date.now());
  const button = $('giftStart').getBoundingClientRect();
  sparkles.burst(button.left + button.width / 2, button.top + button.height / 2, { count: 46, power: 520, hearts: 0.6, size: 12 });
  $('gift').classList.add('gift--leaving');
  setTimeout(() => {
    $('gift').hidden = true;
    snow.stop();
  }, 600);
}

// ---------------------------------------------------------------------------
// Звук
// ---------------------------------------------------------------------------

function setupAudio() {
  synth.setVolume(settings.volume / 100);
  synth.setMuted(settings.muted);
  synth.onStateChange = updateAudioNotice;

  // Выбор звучания: после смены сразу играем короткий аккорд, чтобы услышать разницу.
  synth.setSound(settings.sound);
  $('soundSelect').replaceChildren(...SOUNDS.map((sound) => el('option', { value: sound.id, text: sound.name })));
  $('soundSelect').value = synth.sound.id;
  // Пока список открыт, браузер не сообщает об отпускании клавиш —
  // поэтому отпускаем все ноты сами, иначе они «залипнут».
  for (const type of ['pointerdown', 'focus']) $('soundSelect').addEventListener(type, releaseEverything);
  $('soundSelect').addEventListener('change', (event) => {
    releaseEverything();
    settings.sound = event.target.value;
    synth.setSound(settings.sound);
    saveSettings();
    synth.unlock();
    [60, 64, 67, 72].forEach((midi, i) => setTimeout(() => synth.playNote(midi, 90, 0.45), i * 130));
    event.target.blur(); // чтобы клавиши ноутбука снова играли ноты, а не листали список
  });

  $('volume').value = settings.volume;
  $('volume').addEventListener('input', (event) => {
    settings.volume = Number(event.target.value);
    synth.setVolume(settings.volume / 100);
    saveSettings();
  });

  const renderMute = () => {
    $('muteBtn').setAttribute('aria-pressed', String(settings.muted));
    $('muteBtn').textContent = settings.muted ? '🔇' : '🔊';
    const label = settings.muted ? 'Включить звук' : 'Выключить звук';
    $('muteBtn').title = label;
    $('muteBtn').setAttribute('aria-label', label);
    $('volume').disabled = settings.muted;
  };
  renderMute();
  $('muteBtn').addEventListener('click', () => {
    settings.muted = !settings.muted;
    synth.setMuted(settings.muted);
    saveSettings();
    renderMute();
  });

  // Любой настоящий жест (клик, клавиша ноутбука) разблокирует звук.
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, () => synth.unlock(), { capture: true });
  }
  $('noticeAudio').addEventListener('click', () => synth.unlock());
}

/** Подсказка «звук выключен браузером» — только если реально пытались играть. */
function updateAudioNotice() {
  if (synth.isRunning) audioBlocked = false;
  $('noticeAudio').hidden = !audioBlocked;
}

// ---------------------------------------------------------------------------
// MIDI
// ---------------------------------------------------------------------------

function setupMidi() {
  midiManager = new MidiManager({
    onMessage: (data) => handleMidiBytes(data, 'midi'),
    onChange: renderMidiState,
  });
  $('midiInput').addEventListener('change', (event) => midiManager.select(event.target.value));
  // Если доступ не дали (или окошко закрыли) — по нажатию спрашиваем ещё раз.
  $('noticeDenied').addEventListener('click', () => midiManager.start());
  // Не ждём ответа: окно с разрешением может висеть сколько угодно,
  // а сайт при этом должен работать (хотя бы с клавиш ноутбука).
  midiManager.start();
}

function renderMidiState(state) {
  const status = $('midiStatus');
  const text = $('midiStatusText');
  const connected = state.status === 'ready' && Boolean(state.selectedId);
  status.classList.toggle('status--on', connected);
  status.classList.toggle('status--off', !connected);

  $('noticeUnsupported').hidden = state.status !== 'unsupported';
  $('noticeDenied').hidden = state.status !== 'denied';

  if (state.status === 'unsupported') text.textContent = 'MIDI недоступен в этом браузере';
  else if (state.status === 'pending') text.textContent = 'Жду разрешения на MIDI…';
  else if (state.status === 'denied') text.textContent = 'Нет доступа к MIDI';
  else if (connected) text.textContent = `Клавиатура подключена: ${state.selectedName}`;
  else text.textContent = 'Клавиатура не найдена';

  const select = $('midiInput');
  select.hidden = state.inputs.length === 0;
  select.replaceChildren(...state.inputs.map((input) => el('option', { value: input.id, text: input.name })));
  if (state.selectedId) select.value = state.selectedId;

  // Вход сменился или пропал — отпускаем всё, что «висело», чтобы ноты не залипли.
  if (state.selectedId !== lastMidiInputId) {
    lastMidiInputId = state.selectedId;
    releaseEverything();
  }
}

/** Отпускает все ноты: звук, подсветку и учёт нажатий. */
function releaseEverything() {
  for (const note of tracker.heldNotes()) {
    if (player) player.release(note);
  }
  tracker.clear();
  synth.allNotesOff();
  for (const key of keyElements.values()) key.classList.remove('is-down');
  pcHeld.clear();
  renderHeld();
}

/**
 * Единая точка входа для всех нот: настоящая MIDI-клавиатура, клавиши
 * ноутбука и мышь присылают сюда одинаковые MIDI-байты.
 */
function handleMidiBytes(data, source) {
  const options = { ignoreChannel10: settings.ignorePads };
  const info = classifyMidiMessage(data, options);
  // Clock и active sensing приходят много раз в секунду — в журнал их не пишем.
  if (info.kind === 'realtime') return;
  addLogEntry(data, options, source);

  const event = tracker.handle(data);
  if (!event) return;
  if (event.type === 'noteon') onNoteOn(event.note, event.velocity);
  else onNoteOff(event.note);
  renderHeld();
}

function onNoteOn(note, velocity) {
  // На экране-подарка любая клавиша синтезатора открывает тренажёр.
  if (isGiftOpen()) enterApp();

  synth.noteOn(note, velocity);
  if (!synth.isRunning && !settings.muted) {
    audioBlocked = true;
    updateAudioNotice();
  }

  const key = keyElements.get(note);
  if (key) key.classList.add('is-down');

  if (player && !paused) {
    const { result, targets } = player.press(note);
    if (result === 'correct' || result === 'complete') {
      flashKey(note, 'is-ok');
      for (const target of targets) {
        flashKey(target, 'is-ok');
        sparkleAtKey(target);
      }
      if (result === 'complete') setStreak(streak + 1);
    } else if (result === 'wrong') {
      flashKey(note, 'is-bad');
      flashClass($('roll'), 'roll--bad');
      setStreak(0);
    }
  }
}

function onNoteOff(note) {
  synth.noteOff(note);
  const key = keyElements.get(note);
  if (key) key.classList.remove('is-down');
  if (player) player.release(note);
}

/** Блёстки вылетают из верхушки клавиши. */
function sparkleAtKey(note) {
  const key = keyElements.get(note);
  if (!key) return;
  const box = key.getBoundingClientRect();
  sparkles.burst(box.left + box.width / 2, box.top, { count: 7, power: 210, hearts: 0.25, upward: true, size: 7 });
}

/** Счётчик «подряд без ошибок»: показываем, начиная с пяти. */
function setStreak(value) {
  streak = value;
  const badge = $('streak');
  badge.hidden = streak < 5;
  if (streak >= 5) {
    badge.textContent = `✦ ${streak} подряд`;
    flashClass(badge, 'streak--bump', 300);
  }
}

const flashTimers = new WeakMap();

/** Ненадолго вешает класс на элемент (зелёная/красная вспышка). */
function flashClass(node, className, ms = 420) {
  if (!node) return;
  let timers = flashTimers.get(node);
  if (!timers) flashTimers.set(node, (timers = {}));
  clearTimeout(timers[className]);
  node.classList.add(className);
  timers[className] = setTimeout(() => node.classList.remove(className), ms);
}

function flashKey(note, className, ms) {
  flashClass(keyElements.get(note), className, ms);
}

// ---------------------------------------------------------------------------
// Клавиши ноутбука (запасной ввод, раскладка как в DAW)
// ---------------------------------------------------------------------------

// Используем event.code (физическое положение клавиши), поэтому
// всё работает и в русской раскладке.
const PC_KEYS = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6,
  KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12,
};
let pcBase = 60; // нота клавиши A (До4)
const pcHeld = new Map(); // код клавиши → нота, которую она сейчас держит

function isTyping(event) {
  const target = event.target;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) &&
    target.type !== 'range' &&
    target.type !== 'checkbox'
  );
}

function setupComputerKeyboard() {
  const renderOctave = () => {
    $('pcOctave').textContent = noteNameRu(pcBase);
  };
  renderOctave();

  window.addEventListener('keydown', (event) => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTyping(event) || document.querySelector('dialog[open]')) return;

    if (event.code === 'Space' && player && !isGiftOpen()) {
      event.preventDefault();
      togglePause();
      return;
    }
    if (event.code === 'KeyZ' || event.code === 'KeyX') {
      pcBase = Math.min(84, Math.max(24, pcBase + (event.code === 'KeyZ' ? -12 : 12)));
      renderOctave();
      return;
    }
    if (!(event.code in PC_KEYS) || pcHeld.has(event.code)) return;
    const note = pcBase + PC_KEYS[event.code];
    pcHeld.set(event.code, note);
    handleMidiBytes([0x90, note, 96], 'pc');
  });

  window.addEventListener('keyup', (event) => {
    // Отпускаем ту ноту, что была нажата, даже если октаву успели сменить.
    const note = pcHeld.get(event.code);
    if (note === undefined) return;
    pcHeld.delete(event.code);
    handleMidiBytes([0x80, note, 0], 'pc');
  });

  // Окно потеряло фокус — keyup уже не придёт, отпускаем всё сами.
  window.addEventListener('blur', () => {
    for (const note of pcHeld.values()) handleMidiBytes([0x80, note, 0], 'pc');
    pcHeld.clear();
  });
}

// ---------------------------------------------------------------------------
// Экранная клавиатура
// ---------------------------------------------------------------------------

function keyboardRange() {
  return { lo: settings.lowNote, hi: settings.lowNote + settings.keyCount - 1 };
}

function buildKeyboard() {
  const { lo, hi } = keyboardRange();
  const whites = [];
  for (let note = lo; note <= hi; note += 1) if (!isBlackKey(note)) whites.push(note);
  const whiteWidth = 1 / whites.length;
  const blackWidth = whiteWidth * 0.62;

  keyElements = new Map();
  keyLayout = new Map();
  const nodes = [];
  let whiteIndex = 0;

  for (let note = lo; note <= hi; note += 1) {
    const black = isBlackKey(note);
    // Чёрная клавиша сидит на стыке двух белых.
    const x = black ? whiteIndex * whiteWidth - blackWidth / 2 : whiteIndex * whiteWidth;
    const w = black ? blackWidth : whiteWidth;
    keyLayout.set(note, { x, w, black });

    const key = el('div', {
      class: `key ${black ? 'key--black' : 'key--white'}`,
      dataset: { midi: String(note) },
      title: `${noteNameRu(note)} (${noteNameEn(note)})`,
    });
    key.style.left = `${x * 100}%`;
    key.style.width = `${w * 100}%`;
    // Подписываем все «До», чтобы было легче ориентироваться.
    if (note % 12 === 0) key.append(el('span', { class: 'key__label', text: noteNameRu(note) }));
    keyElements.set(note, key);
    nodes.push(key);
    if (!black) whiteIndex += 1;
  }

  $('keyboard').replaceChildren(...nodes);
  targetSignature = '';
}

/** Игра мышкой или пальцем по экранной клавиатуре. */
function setupKeyboardPointer() {
  const pointers = new Map(); // id указателя → нота
  const release = (event) => {
    const note = pointers.get(event.pointerId);
    if (note === undefined) return;
    pointers.delete(event.pointerId);
    handleMidiBytes([0x80, note, 0], 'pc');
  };
  $('keyboard').addEventListener('pointerdown', (event) => {
    const key = event.target.closest('.key');
    if (!key) return;
    event.preventDefault();
    const note = Number(key.dataset.midi);
    pointers.set(event.pointerId, note);
    handleMidiBytes([0x90, note, 90], 'pc');
  });
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
}

/** Мягко подсвечивает клавиши, которые нужно нажать сейчас. */
function updateTargets() {
  let targets = [];
  if (player && !player.finished && player.options.mode !== 'listen') {
    const step = player.currentStep;
    if (step && step.start - player.time <= 1) targets = step.notes;
  }
  const signature = targets.map((note) => `${note.midi}${note.hand[0]}`).join(',');
  if (signature === targetSignature) return;
  targetSignature = signature;
  for (const key of keyElements.values()) key.classList.remove('is-target-right', 'is-target-left');
  for (const note of targets) {
    const key = keyElements.get(note.midi);
    if (key) key.classList.add(note.hand === 'left' ? 'is-target-left' : 'is-target-right');
  }
}

// ---------------------------------------------------------------------------
// Панель «Проверка клавиатуры»
// ---------------------------------------------------------------------------

function addLogEntry(data, options, source) {
  midiLog.unshift({
    hex: toHex(data),
    text: describeMidiMessage(data, options),
    kind: classifyMidiMessage(data, options).kind,
    source,
  });
  if (midiLog.length > LOG_LIMIT) midiLog.length = LOG_LIMIT;
  // Пока панель закрыта, не тратим время на перерисовку.
  if ($('checkPanel').open) renderLog();
}

function renderLog() {
  if (midiLog.length === 0) return;
  $('midiLog').replaceChildren(
    ...midiLog.map((entry) =>
      el('li', { class: `log__item log__item--${entry.kind}` }, [
        el('code', { text: entry.hex }),
        el('span', { text: entry.text + (entry.source === 'pc' ? ' · с ноутбука' : '') }),
      ]),
    ),
  );
}

function renderHeld() {
  const held = tracker.heldNotes();
  $('heldNotes').textContent =
    held.length === 0
      ? 'Сейчас нажато: ничего'
      : `Сейчас нажато: ${held.map((note) => `${noteNameRu(note)} (${noteNameEn(note)})`).join(', ')}`;
}

function setupCheckPanel() {
  $('checkPanel').addEventListener('toggle', renderLog);

  $('ignorePads').checked = settings.ignorePads;
  $('ignorePads').addEventListener('change', (event) => {
    settings.ignorePads = event.target.checked;
    tracker.options.ignoreChannel10 = settings.ignorePads;
    saveSettings();
  });

  $('anyOctave').checked = settings.anyOctave;
  $('anyOctave').addEventListener('change', (event) => {
    settings.anyOctave = event.target.checked;
    saveSettings();
    restartPlayer();
  });

  // Чтобы заранее загрузить песни на её ноутбук и не «потратить» первое открытие.
  $('resetGift').addEventListener('click', () => {
    saveJson('giftSeen', false);
    showToast('Готово: при следующем открытии сайта снова покажется поздравление ♡', 4000);
  });

  // Нижняя клавиша: До1 … До4.
  $('lowNote').replaceChildren(
    ...[24, 36, 48, 60].map((note) =>
      el('option', { value: String(note), text: `${noteNameRu(note)} (${noteNameEn(note)})${note === 36 ? ' — как у V49' : ''}` }),
    ),
  );
  $('lowNote').value = String(settings.lowNote);
  $('keyCount').value = String(settings.keyCount);
  const onRangeChange = () => {
    settings.lowNote = Number($('lowNote').value);
    settings.keyCount = Number($('keyCount').value);
    saveSettings();
    buildKeyboard();
    restartPlayer();
  };
  $('lowNote').addEventListener('change', onRangeChange);
  $('keyCount').addEventListener('change', onRangeChange);
}

// ---------------------------------------------------------------------------
// Библиотека песен
// ---------------------------------------------------------------------------

function renderLibrary() {
  const cards = [];
  for (const song of builtinSongs) cards.push(songCard(song));
  for (const slot of SLOTS) {
    const song = userSongs.find((item) => item.slotId === slot.id);
    cards.push(song ? songCard(song, slot) : slotCard(slot));
  }
  for (const song of userSongs) if (!song.slotId) cards.push(songCard(song));
  $('songGrid').replaceChildren(...cards);
}

// --- Сложность ---

const easyCache = new WeakMap();

/** Есть ли у песни лёгкая версия (считаем один раз на песню). */
function songHasEasy(song) {
  if (!easyCache.has(song)) easyCache.set(song, hasEasyLevel(song));
  return easyCache.get(song);
}

/** Выбранная сложность песни. Новичку по умолчанию предлагаем лёгкую. */
function levelOf(song) {
  if (!songHasEasy(song)) return 'full';
  return settings.levels[song.id] === 'full' ? 'full' : 'easy';
}

/** Ключ лучшего результата: у каждой сложности свой рекорд. */
function bestKey(song) {
  return levelOf(song) === 'easy' ? `${song.id}::easy` : song.id;
}

/** Переключатель «Лёгкая / Полная». Если лёгкой версии нет — ничего не рисуем. */
function levelToggle(song, onChange) {
  if (!songHasEasy(song)) return null;
  const current = levelOf(song);
  return el(
    'div',
    { class: 'levels', role: 'group', 'aria-label': 'Сложность' },
    LEVELS.map((level) =>
      el('button', {
        class: `levels__btn${level.id === current ? ' is-active' : ''}`,
        type: 'button',
        text: level.label,
        title: level.title,
        'aria-pressed': String(level.id === current),
        onclick: () => {
          if (level.id === levelOf(song)) return;
          settings.levels = { ...settings.levels, [song.id]: level.id };
          saveSettings();
          onChange();
        },
      }),
    ),
  );
}

function bestLine(song) {
  const best = bestResults[bestKey(song)];
  if (!best) return 'Ещё не сыграна';
  return `Лучший результат: ${best.accuracy} % · ${best.errors} ${plural(best.errors, ['ошибка', 'ошибки', 'ошибок'])}`;
}

function songCard(song, slot = null) {
  const actions = [el('button', { class: 'btn btn--primary', type: 'button', text: '▶ Играть', onclick: () => openSong(song) })];

  if (!song.builtin) {
    actions.push(
      el('button', {
        class: 'btn btn--ghost btn--round',
        type: 'button',
        text: '✎',
        title: 'Переименовать',
        'aria-label': 'Переименовать',
        onclick: () => openRename(song),
      }),
    );
    // Удаление в два клика — без системных окон подтверждения.
    const remove = el('button', {
      class: 'btn btn--ghost btn--round',
      type: 'button',
      text: '✕',
      title: 'Удалить',
      'aria-label': 'Удалить',
    });
    remove.addEventListener('click', () => {
      if (remove.dataset.armed) {
        deleteSong(song.id);
        return;
      }
      remove.dataset.armed = '1';
      remove.classList.remove('btn--round');
      remove.textContent = 'Точно удалить?';
      setTimeout(() => {
        delete remove.dataset.armed;
        remove.classList.add('btn--round');
        remove.textContent = '✕';
      }, 3000);
    });
    actions.push(remove);
  }

  const subtitle = song.builtin ? song.composer || 'Встроенная песня' : slot ? `Твой файл для «${slot.label}»` : 'Твоя песня';
  return el('article', { class: 'card', dataset: slot ? { slot: slot.id } : {} }, [
    iconButton(song),
    el('h3', { class: 'card__title', text: song.title }),
    el('p', { class: 'card__sub', text: subtitle }),
    song.note ? el('p', { class: 'card__note', text: song.note }) : null,
    levelToggle(song, renderLibrary),
    el('p', { class: 'card__best', text: bestLine(song) }),
    el('div', { class: 'card__actions' }, actions),
  ]);
}

/** Пустой слот: сюда можно положить свой MIDI-файл. */
function slotCard(slot) {
  return el('article', { class: 'card card--slot', dataset: { slot: slot.id } }, [
    el('div', { class: 'card__icon', text: '💌' }),
    el('h3', { class: 'card__title', text: slot.label }),
    el('p', { class: 'card__sub', text: 'Здесь пока пусто. Загрузи свой MIDI-файл этой песни — и она появится в тренажёре.' }),
    el('div', { class: 'card__actions' }, [
      el('button', {
        class: 'btn btn--ghost',
        type: 'button',
        text: 'Загрузить MIDI для этой песни',
        onclick: () => pickFile(slot.id),
      }),
    ]),
  ]);
}

function deleteSong(id) {
  userSongs = userSongs.filter((song) => song.id !== id);
  delete songIcons[id];
  saveJson('icons', songIcons);
  if (settings.levels[id]) {
    delete settings.levels[id];
    saveSettings();
  }
  saveUserSongs(userSongs);
  renderLibrary();
}

// ---------------------------------------------------------------------------
// Значки песен (эмодзи или своё фото)
// ---------------------------------------------------------------------------

const ICON_EMOJI = ['🎀', '🩷', '💖', '💗', '💜', '🤍', '✨', '⭐', '🌙', '🌸', '🌷', '🍓', '🍒', '🍑', '🧁', '🍰', '🍬', '🍭', '🦋', '🐰', '🐱', '🐻', '🧸', '🐥', '🦢', '👑', '💎', '🫧', '☁️', '🌈', '❄️', '🎄', '🎹', '🎧', '👻', '🩸', '🖤', '🇺🇦'];

/** Кнопка-значок на карточке песни. */
function iconButton(song) {
  const icon = songIcons[song.id];
  const button = el('button', { class: 'card__icon', type: 'button', title: 'Поменять значок', 'aria-label': 'Поменять значок', onclick: () => openIconDialog(song) });
  if (icon && icon.image) button.append(el('img', { src: icon.image, alt: '' }));
  else button.textContent = (icon && icon.emoji) || song.icon || (song.builtin ? '🎵' : '🎀');
  return button;
}

function openIconDialog(song) {
  iconSongId = song.id;
  $('iconDialog').showModal();
}

function setSongIcon(icon) {
  if (!iconSongId) return;
  if (icon) songIcons[iconSongId] = icon;
  else delete songIcons[iconSongId];
  if (!saveJson('icons', songIcons)) showToast('Не получилось сохранить значок: в памяти браузера закончилось место.');
  $('iconDialog').close();
  renderLibrary();
}

/** Уменьшает фото до квадратика 160×160, чтобы оно почти не занимало места. */
async function fileToIcon(file) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 160;
  canvas
    .getContext('2d')
    .drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 160, 160);
  return canvas.toDataURL('image/jpeg', 0.82);
}

function setupIcons() {
  $('iconGrid').replaceChildren(
    ...ICON_EMOJI.map((emoji) => el('button', { type: 'button', text: emoji, onclick: () => setSongIcon({ emoji }) })),
  );
  $('iconClose').addEventListener('click', () => $('iconDialog').close());
  $('iconReset').addEventListener('click', () => setSongIcon(null));
  $('iconUpload').addEventListener('click', () => {
    $('iconFileInput').value = '';
    $('iconFileInput').click();
  });
  $('iconFileInput').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      setSongIcon({ image: await fileToIcon(file) });
    } catch (error) {
      showToast('Не получилось прочитать картинку. Попробуй другой файл (JPG или PNG).');
    }
  });
}

// ---------------------------------------------------------------------------
// Файл «мои песни»: перенос песен и значков на другой компьютер
// ---------------------------------------------------------------------------

function exportPack() {
  if (userSongs.length === 0) {
    showToast('Пока нечего сохранять: сначала добавь хотя бы одну свою песню.');
    return;
  }
  const pack = { type: 'labubu-keys-pack', version: 1, songs: userSongs.map(packSong), icons: songIcons };
  const link = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(pack)], { type: 'application/json' })), download: 'labubu-keys-songs.json' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  showToast('Файл «labubu-keys-songs.json» сохранён в «Загрузки» ♡', 4000);
}

async function importPack(file, dropSlotId = null) {
  let added;
  try {
    const pack = JSON.parse(await file.text());
    if (pack.type === 'labubu-keys-pack' && Array.isArray(pack.songs)) {
      added = pack.songs.map(unpackSong);
    } else if (typeof pack.title === 'string' && Array.isArray(pack.notes) && pack.notes.length > 0) {
      // Одна песня в том же формате, что и файлы в папке songs/.
      const notes = pack.notes.map((note) => ({
        midi: Number(note.midi),
        start: Number(note.start),
        duration: Number(note.duration),
        hand: note.hand === 'left' ? 'left' : 'right',
      }));
      if (notes.some((note) => !Number.isFinite(note.midi) || !Number.isFinite(note.start) || !(note.duration > 0))) throw new Error('bad notes');
      const id = `file-${String(pack.id || pack.title)}`;
      // Песня может сама сказать, в какой слот ей лечь (поле "slot"); иначе — слот, на карточку которого её бросили.
      const slotId = [pack.slot, dropSlotId].find((value) => SLOTS.some((slot) => slot.id === value)) || null;
      added = [{ id, title: pack.title, tempo: Number(pack.tempo) || 100, slotId, builtin: false, notes }];
      if (typeof pack.icon === 'string' && !songIcons[id]) songIcons[id] = { emoji: pack.icon };
    } else {
      throw new Error('not a pack');
    }
    for (const song of added) {
      // Песня с тем же id или в том же слоте заменяется новой.
      userSongs = userSongs.filter((item) => item.id !== song.id && !(song.slotId && item.slotId === song.slotId));
      userSongs.push(song);
    }
    for (const [id, icon] of Object.entries(pack.icons || {})) {
      const ok = icon && (typeof icon.emoji === 'string' || (typeof icon.image === 'string' && icon.image.startsWith('data:image/')));
      if (ok) songIcons[id] = icon.image ? { image: icon.image } : { emoji: icon.emoji };
    }
  } catch (error) {
    showToast('Не получилось прочитать этот файл. Подойдёт MIDI-файл (.mid), файл «labubu-keys-songs.json» или файл одной песни (.json).');
    return;
  }
  const saved = saveUserSongs(userSongs) && saveJson('icons', songIcons);
  renderLibrary();
  showToast(saved ? `Готово! Песен добавлено: ${added.length} ♡` : 'Песни открыты, но не поместились в память браузера — после закрытия страницы они пропадут.', 5000);
}

function openRename(song) {
  renameSongId = song.id;
  $('renameTitle').value = song.title;
  $('renameDialog').showModal();
  $('renameTitle').select();
}

function setupRename() {
  $('renameCancel').addEventListener('click', () => $('renameDialog').close());
  $('renameForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const song = userSongs.find((item) => item.id === renameSongId);
    const title = $('renameTitle').value.trim();
    if (song && title) {
      song.title = title;
      saveUserSongs(userSongs);
      renderLibrary();
    }
    $('renameDialog').close();
  });
}

// ---------------------------------------------------------------------------
// Импорт MIDI-файлов
// ---------------------------------------------------------------------------

let pickSlotId = null;

function pickFile(slotId = null) {
  pickSlotId = slotId;
  $('fileInput').value = '';
  $('fileInput').click();
}

function showToast(message, ms = 7000) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, ms);
}

async function handleFile(file, slotId = null) {
  if (!file) return;
  if (/\.json$/i.test(file.name)) {
    await importPack(file, slotId);
    return;
  }
  if (!/\.midi?$/i.test(file.name)) {
    showToast('Нужен MIDI-файл с расширением .mid или .midi.');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('Этот файл слишком большой (больше 5 МБ). Обычный MIDI-файл песни весит намного меньше.');
    return;
  }
  let parsed;
  try {
    parsed = parseMidiFile(await file.arrayBuffer());
  } catch (error) {
    showToast(error.message || 'Не получилось прочитать файл.');
    return;
  }
  const slot = SLOTS.find((item) => item.id === slotId);
  // Имя файла обычно понятнее, чем название внутри MIDI (там часто просто «Piano»).
  const fallbackTitle = file.name.replace(/\.midi?$/i, '').replace(/[-_]+/g, ' ').trim() || parsed.name;
  openImportDialog(parsed, slotId, slot && !slot.label.includes('…') ? slot.label : fallbackTitle);
}

const ROLE_LABELS = {
  right: 'Правая рука',
  left: 'Левая рука',
  split: 'Обе руки (делить по До4)',
  skip: 'Не использовать',
};

function openImportDialog(parsed, slotId, title) {
  pendingImport = { parsed, slotId };
  $('importTitle').value = title;
  $('importError').hidden = true;

  const suggested = suggestAssignments(parsed.tracks);
  $('importTracks').replaceChildren(
    ...parsed.tracks.map((track) => {
      const select = el(
        'select',
        { class: 'select', dataset: { track: String(track.index) } },
        Object.entries(ROLE_LABELS).map(([value, text]) => el('option', { value, text })),
      );
      select.value = suggested[track.index];
      const info = `${track.noteCount} ${plural(track.noteCount, ['нота', 'ноты', 'нот'])}, ${noteNameRu(track.low)}–${noteNameRu(track.high)}${track.percussion ? ', ударные' : ''}`;
      return el('label', { class: 'track' }, [
        el('span', { class: 'track__name' }, [el('strong', { text: track.name }), el('small', { text: info })]),
        select,
      ]);
    }),
  );
  $('importDialog').showModal();
  $('importTitle').select();
}

function setupImport() {
  $('addSong').addEventListener('click', () => pickFile(null));
  $('exportPack').addEventListener('click', exportPack);
  $('fileInput').addEventListener('change', (event) => handleFile(event.target.files[0], pickSlotId));
  $('importCancel').addEventListener('click', () => $('importDialog').close());

  $('importForm').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!pendingImport) return;
    const assignments = {};
    for (const select of $('importTracks').querySelectorAll('select')) assignments[select.dataset.track] = select.value;

    let song;
    try {
      song = buildSongFromTracks(pendingImport.parsed, assignments, {
        title: $('importTitle').value,
        slotId: pendingImport.slotId,
      });
    } catch (error) {
      $('importError').textContent = error.message;
      $('importError').hidden = false;
      return;
    }

    // В слоте живёт только одна песня: новая заменяет старую.
    if (song.slotId) userSongs = userSongs.filter((item) => item.slotId !== song.slotId);
    userSongs.push(song);
    const saved = saveUserSongs(userSongs);
    $('importDialog').close();
    pendingImport = null;
    renderLibrary();
    if (saved) {
      showToast(`Песня «${song.title}» добавлена ♡`, 3500);
    } else {
      showToast(
        'Файл слишком большой, чтобы сохранить его в памяти браузера. Сейчас песню можно играть, ' +
          'но после закрытия страницы она пропадёт. Попробуй оставить меньше дорожек или удалить старые песни.',
        12000,
      );
    }
  });

  // --- Перетаскивание файла в окно ---
  const hasFiles = (event) => event.dataTransfer && [...event.dataTransfer.types].includes('Files');
  let dragDepth = 0;
  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    $('dropOverlay').hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    // Без preventDefault браузер откроет файл вместо нашей страницы.
    if (hasFiles(event)) event.preventDefault();
  });
  window.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('dropOverlay').hidden = true;
  });
  window.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $('dropOverlay').hidden = true;
    if (document.querySelector('dialog[open]')) return;
    // Если файл бросили прямо на карточку-слот — кладём его в этот слот.
    const slotCardNode = event.target instanceof Element ? event.target.closest('[data-slot]') : null;
    handleFile(event.dataTransfer.files[0], slotCardNode ? slotCardNode.dataset.slot : null);
  });
}

// ---------------------------------------------------------------------------
// Сцена: падающие ноты
// ---------------------------------------------------------------------------

function openSong(song) {
  currentSong = song;
  transpose = 0;
  $('transposeValue').textContent = '0';
  $('stageTitle').textContent = song.title;
  renderStageLevel();
  $('library').hidden = true;
  $('stage').hidden = false;
  resizeRoll();
  restartPlayer(true);
  $('stage').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function closeSong() {
  player = null;
  currentSong = null;
  $('stage').hidden = true;
  $('library').hidden = false;
  updateTargets();
  renderLibrary();
}

/** Переключатель сложности над падающими нотами. */
function renderStageLevel() {
  const toggle = currentSong ? levelToggle(currentSong, () => {
    renderStageLevel();
    restartPlayer();
  }) : null;
  $('stageLevel').replaceChildren(...(toggle ? [toggle] : []));
  $('stageLevel').hidden = !toggle;
  // В лёгкой версии только мелодия правой руки — выбор рук там не нужен.
  const easy = Boolean(currentSong) && levelOf(currentSong) === 'easy';
  $('handSelect').disabled = easy;
  $('handSelect').title = easy ? 'В лёгкой версии играется только мелодия' : '';
}

/** Начинает песню заново с текущими настройками. */
function restartPlayer(force = false) {
  if (!currentSong || (!player && !force)) return;
  const { lo, hi } = keyboardRange();
  const level = levelOf(currentSong);
  player = new Player({ ...currentSong, notes: notesForLevel(currentSong, level) }, {
    mode: settings.mode,
    tempoPercent: settings.tempoPercent,
    hand: level === 'easy' ? 'both' : settings.hand,
    transpose,
    anyOctave: settings.anyOctave,
    lo,
    hi,
  });
  setPaused(false);
  setStreak(0);
  targetSignature = '';
}

function setPaused(value) {
  paused = value;
  $('pauseBtn').textContent = paused ? '▶ Продолжить' : 'Пауза';
}

function togglePause() {
  if (!player || player.finished) return;
  setPaused(!paused);
}

function setupStageControls() {
  $('backBtn').addEventListener('click', closeSong);
  $('pauseBtn').addEventListener('click', togglePause);
  $('restartBtn').addEventListener('click', () => restartPlayer());

  $('modeSelect').value = settings.mode;
  $('modeSelect').addEventListener('change', (event) => {
    settings.mode = event.target.value;
    saveSettings();
    restartPlayer();
    event.target.blur(); // чтобы клавиши ноутбука снова играли ноты
  });

  $('tempoRange').value = settings.tempoPercent;
  $('tempoValue').textContent = settings.tempoPercent;
  $('tempoRange').addEventListener('input', (event) => {
    settings.tempoPercent = Number(event.target.value);
    $('tempoValue').textContent = settings.tempoPercent;
    if (player) player.options.tempoPercent = settings.tempoPercent; // меняется на лету
    saveSettings();
  });

  $('handSelect').value = settings.hand;
  $('handSelect').addEventListener('change', (event) => {
    settings.hand = event.target.value;
    saveSettings();
    restartPlayer();
    event.target.blur();
  });

  const changeTranspose = (delta) => {
    transpose = Math.min(12, Math.max(-12, transpose + delta));
    $('transposeValue').textContent = transpose > 0 ? `+${transpose}` : String(transpose);
    restartPlayer();
  };
  $('transposeDown').addEventListener('click', () => changeTranspose(-1));
  $('transposeUp').addEventListener('click', () => changeTranspose(1));

  $('resultAgain').addEventListener('click', () => {
    $('resultDialog').close();
    restartPlayer();
  });
  $('resultBack').addEventListener('click', () => {
    $('resultDialog').close();
    closeSong();
  });

  new ResizeObserver(resizeRoll).observe($('roll'));
}

// --- Рисование ---

// Цвета повторяют палитру из css/style.css (--right, --left, --ok, --bad).
// Каждая нота — вертикальный градиент [верх, низ].
const COLORS = {
  right: ['#ffb1d8', '#ff4fa3'],
  rightBlack: ['#ff7fbf', '#d92f86'],
  left: ['#bfe3ff', '#56b0f5'],
  leftBlack: ['#8fcdff', '#2f8ad6'],
  done: ['#c9ffe2', '#5fe0a0'],
  missed: ['rgba(255, 107, 125, 0.4)', 'rgba(255, 107, 125, 0.25)'],
};

let rollWidth = 0;
let rollHeight = 0;

function resizeRoll() {
  const canvas = $('rollCanvas');
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  rollWidth = $('roll').clientWidth;
  rollHeight = $('roll').clientHeight;
  if (rollWidth === 0 || rollHeight === 0) return;
  canvas.width = Math.round(rollWidth * ratio);
  canvas.height = Math.round(rollHeight * ratio);
  canvas.getContext('2d').setTransform(ratio, 0, 0, ratio, 0, 0);
}

function roundedRect(ctx, x, y, w, h, radius) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawRoll() {
  if (rollWidth === 0 || rollHeight === 0) return;
  const ctx = $('rollCanvas').getContext('2d');
  const W = rollWidth;
  const H = rollHeight;
  ctx.clearRect(0, 0, W, H);

  // Тонкие вертикальные линии на каждом «До» — помогают целиться.
  ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
  for (const [note, box] of keyLayout) {
    if (note % 12 === 0) ctx.fillRect(Math.round(box.x * W), 0, 1, H);
  }

  if (!player) return;
  const pixelsPerBeat = Math.min(130, Math.max(50, H / 5));
  const time = player.time;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.font = '800 11px "Shantell Sans", system-ui, sans-serif';

  for (const step of player.steps) {
    // Шаги отсортированы по времени: всё, что выше экрана, рисовать не нужно.
    if ((step.start - time) * pixelsPerBeat > H) break;
    for (const note of step.notes) {
      const box = keyLayout.get(note.midi);
      if (!box) continue;
      const bottom = H - (note.start - time) * pixelsPerBeat;
      // Очень короткие ноты рисуем не тоньше 14 пикселей, иначе их не разглядеть.
      const height = Math.max(14, note.duration * pixelsPerBeat - 3);
      const top = bottom - height;
      if (top > H) continue; // уже улетела вниз

      const x = box.x * W + 1;
      const w = Math.max(4, box.w * W - 2);
      let pair;
      if (step.state === 'done') pair = COLORS.done;
      else if (step.state === 'missed') pair = COLORS.missed;
      else if (note.hand === 'left') pair = box.black ? COLORS.leftBlack : COLORS.left;
      else pair = box.black ? COLORS.rightBlack : COLORS.right;

      const pending = step.state === 'pending';
      // Мягкое свечение вокруг ноты (дешевле, чем shadowBlur).
      if (pending) {
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = pair[1];
        roundedRect(ctx, x - 3, top - 3, w + 6, height + 6, 10);
        ctx.fill();
      }
      const gradient = ctx.createLinearGradient(0, top, 0, bottom);
      gradient.addColorStop(0, pair[0]);
      gradient.addColorStop(1, pair[1]);
      ctx.fillStyle = gradient;
      ctx.globalAlpha = step.state === 'done' ? 0.5 : 1;
      roundedRect(ctx, x, top, w, height, 7);
      ctx.fill();
      // Глянцевый блик слева.
      if (pending && w >= 10) {
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = '#ffffff';
        roundedRect(ctx, x + 2.5, top + 3, Math.max(2, w * 0.16), Math.max(2, height - 6), 3);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Название ноты, если она достаточно широкая и высокая.
      if (w >= 20 && height >= 18 && step.state === 'pending') {
        ctx.fillStyle = 'rgba(60, 10, 45, 0.9)';
        ctx.fillText(noteShortRu(note.midi), x + w / 2, bottom - 4);
      }
    }
  }

  // Светящаяся линия у клавиатуры: сюда нота должна «приземлиться».
  const glow = ctx.createLinearGradient(0, H - 34, 0, H);
  glow.addColorStop(0, 'rgba(255, 79, 163, 0)');
  glow.addColorStop(1, player.waiting ? 'rgba(255, 79, 163, 0.55)' : 'rgba(255, 79, 163, 0.25)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, H - 34, W, 34);
}

let progressShown = -1;

/** Полоска прогресса песни вверху сцены. */
function updateProgress() {
  const total = player ? player.steps.length : 0;
  const percent = total === 0 ? 0 : Math.round((player.index / total) * 100);
  if (percent === progressShown) return;
  progressShown = percent;
  $('progressBar').style.width = `${percent}%`;
}

/** Подсказка поверх сцены. */
function updateStageMessage() {
  let message = '';
  if (player) {
    const shift = player.octaveShift / 12;
    if (player.steps.length === 0) {
      message = 'В этой песне нет нот для выбранной руки. Поменяй настройку «Руки».';
    } else if (player.finished && player.options.mode === 'listen') {
      message = 'Вот так она звучит ♡ Нажми «↺ Сначала», чтобы послушать ещё раз, или выбери другой режим.';
    } else if (paused) {
      message = 'Пауза. Нажми «Продолжить» или пробел.';
    } else if (player.index === 0 && player.options.mode === 'wait') {
      message = 'Нажми подсвеченную клавишу — и песня пойдёт дальше.';
      if (shift !== 0) {
        const octaves = Math.abs(shift);
        message += ` Песня сдвинута на ${octaves} ${plural(octaves, ['октаву', 'октавы', 'октав'])} ${shift > 0 ? 'вверх' : 'вниз'}, чтобы поместиться на клавиатуре.`;
      }
    }
  }
  if (message === stageMessage) return;
  stageMessage = message;
  $('stageMessage').textContent = message;
  $('stageMessage').hidden = message === '';
}

// --- Главный цикл ---

function frame(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;

  if (player && !paused && !player.finished) {
    for (const event of player.tick(dt)) {
      if (event.type === 'play') {
        for (const note of event.notes) {
          synth.playNote(note.midi, 84, note.seconds);
          flashKey(note.midi, 'is-auto', Math.max(120, note.seconds * 900));
        }
      } else if (event.type === 'finished') {
        onSongFinished();
      }
    }
  }
  if (!$('stage').hidden) {
    drawRoll();
    updateProgress();
    updateTargets();
    updateStageMessage();
  }
  requestAnimationFrame(frame);
}

function resultPhrase(result) {
  if (result.accuracy === 100) return 'Slay! Ни одной ошибки — ты королева клавиш';
  if (result.accuracy >= 90) return 'Очень красиво! Ещё чуть-чуть — и будет идеально';
  if (result.accuracy >= 70) return 'Здорово получается! С каждым разом всё увереннее';
  return 'Отличное начало! Музыка любит терпеливых — попробуй ещё разок';
}

function resultCrown(result) {
  if (result.accuracy === 100) return '👑';
  if (result.accuracy >= 90) return '💖';
  if (result.accuracy >= 70) return '🎀';
  return '🌸';
}

function onSongFinished() {
  if (!player || player.options.mode === 'listen' || player.steps.length === 0) return;
  const result = player.result();
  const previous = bestResults[bestKey(currentSong)];
  const isRecord = isBetterResult(result, previous);
  if (isRecord) {
    bestResults[bestKey(currentSong)] = { accuracy: result.accuracy, errors: result.errors, date: new Date().toISOString() };
    saveBestResults(bestResults);
  }

  $('resultPhrase').textContent = resultPhrase(result);
  $('resultCrown').textContent = resultCrown(result);
  if (result.accuracy >= 70) sparkles.rain(result.accuracy >= 90 ? 110 : 50);
  $('resultAccuracy').textContent = `${result.accuracy} %`;
  $('resultErrors').textContent = String(result.errors);
  $('resultErrorsLabel').textContent = plural(result.errors, ['ошибка', 'ошибки', 'ошибок']);
  if (isRecord && previous) $('resultBest').textContent = `Новый рекорд! Раньше было ${previous.accuracy} %.`;
  else if (isRecord) $('resultBest').textContent = 'Это твой первый результат в этой песне — он сохранён.';
  else $('resultBest').textContent = `Твой лучший результат: ${previous.accuracy} % · ${previous.errors} ${plural(previous.errors, ['ошибка', 'ошибки', 'ошибок'])}.`;
  $('resultDialog').showModal();
  sparkles.raise(); // сердечки должны лететь поверх окна с результатом
}

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

export async function initApp() {
  sparkles = new Sparkles($('fx'));
  setupAudio();
  setupGift();
  buildKeyboard();
  setupKeyboardPointer();
  setupComputerKeyboard();
  setupCheckPanel();
  setupStageControls();
  setupImport();
  setupRename();
  setupIcons();
  setupMidi();

  bestResults = loadBestResults();
  userSongs = loadUserSongs();
  renderLibrary(); // слоты и свои песни видны сразу, встроенные подгрузятся следом
  builtinSongs = await loadBuiltinSongs();
  renderLibrary();

  lastFrame = performance.now();
  requestAnimationFrame(frame);

  // Небольшая «ручка» для отладки из консоли браузера.
  window.synthGift = {
    synth,
    tracker,
    get midi() {
      return midiManager;
    },
    settings,
    get player() {
      return player;
    },
    sendMidi: (bytes) => handleMidiBytes(bytes, 'midi'),
    handleFile,
  };
}
