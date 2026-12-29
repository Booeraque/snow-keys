// Тесты импорта MIDI: настоящий .mid собирается библиотекой из vendor/ и разбирается обратно.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fixMidiText, parseMidiFile, suggestAssignments, buildSongFromTracks, packSong, unpackSong } from '../js/songs.js';

// Библиотека — обычный браузерный скрипт (UMD), поэтому запускаем её в «песочнице».
const sandbox = { self: {} };
vm.runInNewContext(readFileSync(new URL('../vendor/tonejs-midi/Midi.js', import.meta.url), 'utf8'), sandbox);
const { Midi } = sandbox.self;

function makeMidi() {
  const midi = new Midi();
  midi.header.setTempo(90);
  const melody = midi.addTrack();
  melody.name = 'Melody';
  melody.addNote({ midi: 72, ticks: 480, durationTicks: 480 });
  melody.addNote({ midi: 74, ticks: 960, durationTicks: 240 });
  const bass = midi.addTrack();
  bass.name = 'Bass';
  bass.addNote({ midi: 48, ticks: 480, durationTicks: 960 });
  return midi.toArray();
}

test('MIDI-файл: дорожки, темп и ноты в долях', () => {
  const parsed = parseMidiFile(makeMidi(), Midi);
  assert.equal(parsed.tempo, 90);
  assert.equal(parsed.tracks.length, 2);
  assert.equal(parsed.tracks[0].name, 'Melody');
  assert.deepEqual(parsed.tracks[0].notes[1], { midi: 74, start: 2, duration: 0.5 });

  const assignments = suggestAssignments(parsed.tracks);
  assert.deepEqual(Object.values(assignments), ['right', 'left']);

  const song = buildSongFromTracks(parsed, assignments, { title: '  Моя песня  ', slotId: 'slot-bladee' });
  assert.equal(song.title, 'Моя песня');
  assert.equal(song.slotId, 'slot-bladee');
  // Тишина в начале убрана: первая нота начинается с нуля.
  assert.deepEqual(song.notes.map((n) => [n.midi, n.start, n.hand]), [[48, 0, 'left'], [72, 0, 'right'], [74, 1, 'right']]);

  // Сжатие для localStorage и обратно.
  assert.deepEqual(unpackSong(JSON.parse(JSON.stringify(packSong(song)))).notes, song.notes);
});

test('одна дорожка делится на руки по До4, пустой выбор — понятная ошибка', () => {
  const parsed = parseMidiFile(makeMidi(), Midi);
  parsed.tracks = [{ ...parsed.tracks[0], notes: [...parsed.tracks[0].notes, ...parsed.tracks[1].notes] }];
  const assignments = suggestAssignments(parsed.tracks);
  assert.deepEqual(Object.values(assignments), ['split']);
  const song = buildSongFromTracks(parsed, assignments, { title: 'x' });
  assert.deepEqual(song.notes.map((n) => n.hand).sort(), ['left', 'right', 'right']);
  assert.throws(() => buildSongFromTracks(parsed, { 0: 'skip' }, { title: 'x' }), /хотя бы одну дорожку/);
});

test('не MIDI-файл — понятная ошибка', () => {
  assert.throws(() => parseMidiFile(new Uint8Array([1, 2, 3, 4]).buffer, Midi), /не MIDI-файл/);
});

test('названия дорожек в UTF-8 читаются по-русски', () => {
  const bytes = String.fromCharCode(...new TextEncoder().encode('Мелодия'));
  assert.equal(fixMidiText(bytes), 'Мелодия');
  assert.equal(fixMidiText('Piano'), 'Piano');
  assert.equal(fixMidiText('Caf\u00e9'), 'Caf\u00e9', 'Latin-1 остаётся как есть');
});
