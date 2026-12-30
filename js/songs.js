// songs.js — библиотека песен: встроенные (папка songs/), импорт MIDI-файлов
// и сохранение своих песен в localStorage.
//
// Формат песни:
//   {
//     id, title, composer?, tempo (ударов в минуту),
//     notes: [{ midi, start, duration, hand: 'right' | 'left' }]
//   }
// start и duration измеряются в долях (beats).

import { loadJson, saveJson } from './storage.js';

const USER_SONGS_KEY = 'songs';
const BEST_KEY = 'best';

/** «Заглушки» для песен, чьи мелодии защищены авторским правом. */
export const SLOTS = [
  { id: 'slot-tokyo-ghoul', label: 'Токийский гуль — опенинг' },
  { id: 'slot-bladee', label: 'Bladee — Be Nice 2 Me' },
  { id: 'slot-bts', label: 'BTS — Blood Sweat & Tears' },
];

/** Нота До первой октавы: всё, что ниже, при авторазделении уходит в левую руку. */
export const SPLIT_NOTE = 60;

// ---------------------------------------------------------------------------
// Встроенные песни
// ---------------------------------------------------------------------------

/**
 * Загружает встроенные песни. На статическом хостинге нельзя «прочитать папку»,
 * поэтому список файлов лежит в songs/index.json.
 */
export async function loadBuiltinSongs() {
  const songs = [];
  try {
    const index = await (await fetch('songs/index.json')).json();
    for (const file of index.songs) {
      try {
        const song = await (await fetch(`songs/${file}`)).json();
        songs.push({ ...song, id: song.id || `builtin-${file}`, builtin: true });
      } catch (error) {
        console.warn(`Не удалось загрузить песню ${file}`, error);
      }
    }
  } catch (error) {
    console.warn('Не удалось загрузить список песен', error);
  }
  return songs;
}

// ---------------------------------------------------------------------------
// Свои песни (localStorage)
// ---------------------------------------------------------------------------

const round = (value) => Math.round(value * 1000) / 1000;

/** Сжимает песню для хранения: ноты становятся короткими массивами. */
export function packSong(song) {
  return {
    id: song.id,
    title: song.title,
    tempo: song.tempo,
    slotId: song.slotId || null,
    n: song.notes.map((note) => [note.midi, round(note.start), round(note.duration), note.hand === 'left' ? 1 : 0]),
  };
}

/** Обратное преобразование. */
export function unpackSong(packed) {
  return {
    id: packed.id,
    title: packed.title,
    tempo: packed.tempo,
    slotId: packed.slotId || null,
    builtin: false,
    notes: packed.n.map(([midi, start, duration, hand]) => ({
      midi,
      start,
      duration,
      hand: hand === 1 ? 'left' : 'right',
    })),
  };
}

export function loadUserSongs() {
  const packed = loadJson(USER_SONGS_KEY, []);
  if (!Array.isArray(packed)) return [];
  const songs = [];
  for (const item of packed) {
    try {
      songs.push(unpackSong(item));
    } catch (error) {
      // Повреждённую запись просто пропускаем.
    }
  }
  return songs;
}

/**
 * Сохраняет весь список своих песен. Возвращает false, если не получилось
 * (обычно это значит, что файл слишком большой для памяти браузера).
 */
export function saveUserSongs(songs) {
  return saveJson(USER_SONGS_KEY, songs.map(packSong));
}

// ---------------------------------------------------------------------------
// Лучшие результаты
// ---------------------------------------------------------------------------

export function loadBestResults() {
  const best = loadJson(BEST_KEY, {});
  return best && typeof best === 'object' ? best : {};
}

export function saveBestResults(best) {
  return saveJson(BEST_KEY, best);
}

// ---------------------------------------------------------------------------
// Импорт MIDI-файлов
// ---------------------------------------------------------------------------

/**
 * Библиотека читает текст из MIDI побайтно, поэтому русские названия в UTF-8
 * превращаются в «кракозябры». Пробуем прочитать те же байты как UTF-8.
 */
export function fixMidiText(text) {
  if (!text || !/[\u0080-\u00ff]/.test(text) || /[^\u0000-\u00ff]/.test(text)) return text || '';
  try {
    const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    return text; // это была не UTF-8 — оставляем как есть
  }
}

/**
 * Разбирает .mid-файл через локальную копию @tonejs/midi (vendor/tonejs-midi).
 * Библиотека подключена обычным <script> и создаёт глобальный класс Midi.
 *
 * Возвращает { name, tempo, tracks }, где в tracks только дорожки с нотами:
 *   { index, name, noteCount, percussion, low, high, notes: [{ midi, start, duration }] }
 */
export function parseMidiFile(arrayBuffer, MidiClass = globalThis.Midi) {
  if (!MidiClass) throw new Error('Библиотека разбора MIDI не загрузилась.');
  let midi;
  try {
    midi = new MidiClass(arrayBuffer);
  } catch (error) {
    throw new Error('Не получилось прочитать файл. Похоже, это не MIDI-файл.');
  }

  // Переводим тики в доли: так темп файла не влияет на раскладку нот.
  const ppq = midi.header.ppq || 480;
  const tempo = midi.header.tempos && midi.header.tempos.length ? Math.round(midi.header.tempos[0].bpm) : 120;

  const tracks = [];
  midi.tracks.forEach((track, index) => {
    if (!track.notes || track.notes.length === 0) return;
    const notes = track.notes.map((note) => ({
      midi: note.midi,
      start: note.ticks / ppq,
      duration: Math.max(note.durationTicks / ppq, 0.05),
    }));
    const pitches = notes.map((note) => note.midi);
    const instrument = track.instrument || {};
    tracks.push({
      index,
      name: fixMidiText(track.name).trim() || instrument.name || `Дорожка ${index + 1}`,
      noteCount: notes.length,
      percussion: track.channel === 9 || Boolean(instrument.percussion),
      low: Math.min(...pitches),
      high: Math.max(...pitches),
      notes,
    });
  });

  if (tracks.length === 0) throw new Error('В этом файле нет нот.');
  return { name: fixMidiText(midi.name).trim(), tempo: Math.min(Math.max(tempo, 20), 300), tracks };
}

/**
 * Предлагает, какую дорожку какой рукой играть:
 *   одна дорожка   → 'split' (делим по высоте: ниже До4 — левая рука);
 *   две и больше   → та, что выше, — правая, следующая — левая, остальные пропускаем.
 * Ударные всегда пропускаем.
 */
export function suggestAssignments(tracks) {
  const melodic = tracks.filter((track) => !track.percussion);
  const result = {};
  for (const track of tracks) result[track.index] = 'skip';
  if (melodic.length === 1) {
    result[melodic[0].index] = 'split';
  } else if (melodic.length > 1) {
    const average = (track) => track.notes.reduce((sum, note) => sum + note.midi, 0) / track.notes.length;
    const [first, second] = melodic.slice(0, 2);
    const firstIsHigher = average(first) >= average(second);
    result[first.index] = firstIsHigher ? 'right' : 'left';
    result[second.index] = firstIsHigher ? 'left' : 'right';
  }
  return result;
}

/**
 * Собирает песню из выбранных дорожек.
 *   assignments: { [индекс дорожки]: 'right' | 'left' | 'split' | 'skip' }
 */
export function buildSongFromTracks(parsed, assignments, { title, slotId = null, id } = {}) {
  const notes = [];
  for (const track of parsed.tracks) {
    const role = assignments[track.index] || 'skip';
    if (role === 'skip') continue;
    for (const note of track.notes) {
      const hand = role === 'split' ? (note.midi < SPLIT_NOTE ? 'left' : 'right') : role;
      notes.push({ midi: note.midi, start: note.start, duration: note.duration, hand });
    }
  }
  if (notes.length === 0) throw new Error('Выбери хотя бы одну дорожку с нотами.');

  // Убираем тишину в начале: песня начинается с первой ноты.
  const offset = Math.min(...notes.map((note) => note.start));
  for (const note of notes) note.start = round(note.start - offset);
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);

  return {
    id: id || `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    title: (title || '').trim() || 'Моя песня',
    tempo: parsed.tempo,
    slotId,
    builtin: false,
    notes,
  };
}
