// Тесты разбора MIDI. Запуск: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMidiMessage,
  classifyMidiMessage,
  describeMidiMessage,
  NoteTracker,
  noteName,
  noteNameRu,
  noteNameEn,
  toHex,
  pickPreferredInput,
  MidiManager,
} from '../js/midi.js';

test('note-on: статус 0x90 с velocity > 0', () => {
  assert.deepEqual(parseMidiMessage([0x90, 60, 87]), { type: 'noteon', note: 60, velocity: 87, channel: 1 });
  // Другой канал (0x93 = 4-й) тоже считается.
  assert.deepEqual(parseMidiMessage([0x93, 72, 1]), { type: 'noteon', note: 72, velocity: 1, channel: 4 });
});

test('note-off: статус 0x80', () => {
  assert.deepEqual(parseMidiMessage([0x80, 60, 64]), { type: 'noteoff', note: 60, velocity: 0, channel: 1 });
  assert.equal(parseMidiMessage([0x8f, 60, 0]).channel, 16);
});

test('note-on с velocity 0 — это note-off', () => {
  assert.deepEqual(parseMidiMessage([0x90, 60, 0]), { type: 'noteoff', note: 60, velocity: 0, channel: 1 });
});

test('работает и с Uint8Array (как присылает браузер)', () => {
  assert.equal(parseMidiMessage(new Uint8Array([0x90, 36, 100])).type, 'noteon');
});

test('аккорд из 3 нот и отпускание в другом порядке', () => {
  const tracker = new NoteTracker();
  tracker.handle([0x90, 60, 90]);
  tracker.handle([0x90, 64, 90]);
  tracker.handle([0x90, 67, 90]);
  assert.deepEqual(tracker.heldNotes(), [60, 64, 67]);

  tracker.handle([0x80, 64, 0]); // сначала средняя
  assert.deepEqual(tracker.heldNotes(), [60, 67]);
  tracker.handle([0x90, 67, 0]); // потом верхняя, через note-on с velocity 0
  assert.deepEqual(tracker.heldNotes(), [60]);
  tracker.handle([0x80, 60, 0]);
  assert.deepEqual(tracker.heldNotes(), []);
});

test('лишний note-off и повторный note-on ничего не ломают', () => {
  const tracker = new NoteTracker();
  assert.equal(tracker.handle([0x80, 60, 0]).type, 'noteoff'); // клавиша не была нажата
  assert.deepEqual(tracker.heldNotes(), []);
  tracker.handle([0x90, 60, 90]);
  tracker.handle([0x90, 60, 70]); // повтор без отпускания
  assert.deepEqual(tracker.heldNotes(), [60]);
  tracker.handle([0x80, 60, 0]);
  assert.deepEqual(tracker.heldNotes(), [], 'нота не залипла');
});

test('игнорируются CC64 (педаль), колёса, pitch bend и aftertouch', () => {
  assert.equal(parseMidiMessage([0xb0, 64, 127]), null); // педаль сустейна нажата
  assert.equal(parseMidiMessage([0xb0, 64, 0]), null); // отпущена
  assert.equal(parseMidiMessage([0xb0, 1, 50]), null); // колесо модуляции
  assert.equal(parseMidiMessage([0xe0, 0, 64]), null); // pitch bend
  assert.equal(parseMidiMessage([0xa0, 60, 40]), null); // полифонический aftertouch
  assert.equal(parseMidiMessage([0xd0, 40]), null); // канальный aftertouch
  assert.equal(parseMidiMessage([0xc0, 5]), null); // смена программы
});

test('игнорируются clock (0xF8), active sensing (0xFE) и прочие системные', () => {
  assert.equal(parseMidiMessage([0xf8]), null);
  assert.equal(parseMidiMessage([0xfe]), null);
  assert.equal(parseMidiMessage([0xfa]), null); // start
  assert.equal(parseMidiMessage([0xf0, 0x7e, 0xf7]), null); // sysex
  assert.equal(classifyMidiMessage([0xf8]).kind, 'realtime');
  assert.equal(classifyMidiMessage([0xfe]).kind, 'realtime');
  assert.equal(parseMidiMessage([]), null);
  assert.equal(parseMidiMessage([0x90, 60]), null); // обрезанное сообщение
});

test('пэды на 10-м канале игнорируются по умолчанию (и note-on, и note-off)', () => {
  assert.equal(parseMidiMessage([0x99, 36, 100]), null);
  assert.equal(parseMidiMessage([0x89, 36, 0]), null);
  assert.equal(classifyMidiMessage([0x99, 36, 100]).reason, 'pad');

  const tracker = new NoteTracker();
  tracker.handle([0x99, 36, 100]);
  assert.deepEqual(tracker.heldNotes(), []);
});

test('если настройку выключить, 10-й канал играет как обычный', () => {
  const event = parseMidiMessage([0x99, 36, 100], { ignoreChannel10: false });
  assert.deepEqual(event, { type: 'noteon', note: 36, velocity: 100, channel: 10 });
  const tracker = new NoteTracker({ ignoreChannel10: false });
  tracker.handle([0x99, 36, 100]);
  assert.deepEqual(tracker.heldNotes(), [36]);
});

test('игнорируемые сообщения не трогают нажатые клавиши', () => {
  const tracker = new NoteTracker();
  tracker.handle([0x90, 60, 90]);
  for (const message of [[0xb0, 64, 127], [0xe0, 0, 64], [0xf8], [0xfe], [0x99, 60, 100], [0x89, 60, 0]]) {
    assert.equal(tracker.handle(message), null);
  }
  assert.deepEqual(tracker.heldNotes(), [60]);
});

test('номер ноты → название', () => {
  assert.equal(noteName(60), 'До4 / C4');
  assert.equal(noteName(61), 'До#4 / C#4');
  assert.equal(noteName(36), 'До2 / C2'); // самая левая клавиша V49
  assert.equal(noteName(84), 'До6 / C6'); // самая правая клавиша V49
  assert.equal(noteName(69), 'Ля4 / A4');
  assert.equal(noteNameRu(71), 'Си4');
  assert.equal(noteNameEn(0), 'C-1');
  assert.equal(noteName(127), 'Соль9 / G9');
});

test('понятное описание сообщения и hex', () => {
  assert.equal(toHex([0x90, 60, 87]), '90 3C 57');
  assert.equal(describeMidiMessage([0x90, 60, 87]), 'Нажата: До4 (C4, нота 60), сила 87, канал 1');
  assert.equal(describeMidiMessage([0x80, 60, 0]), 'Отпущена: До4 (C4, нота 60), канал 1');
  assert.match(describeMidiMessage([0xb0, 64, 127]), /CC64 \(педаль сустейна\).*игнорируется/);
  assert.match(describeMidiMessage([0x99, 36, 100]), /Пэд \(канал 10\).*игнорируется/);
  assert.match(describeMidiMessage([0xe0, 0, 64]), /pitch bend.*игнорируется/);
});

test('автовыбор устройства: V49 / Alesis, иначе первое', () => {
  const a = { id: 'a', name: 'IAC Driver Bus 1' };
  const b = { id: 'b', name: 'V49' };
  const c = { id: 'c', name: 'USB MIDI', manufacturer: 'Alesis' };
  assert.equal(pickPreferredInput([a, b]), b);
  assert.equal(pickPreferredInput([a, c]), c);
  assert.equal(pickPreferredInput([a]), a);
  assert.equal(pickPreferredInput([]), null);
});

// --- Подключение и отключение на ходу (поддельный Web MIDI) ---

function fakeMidi(initial = []) {
  const access = { inputs: new Map(initial.map((input) => [input.id, input])), onstatechange: null };
  const nav = { requestMIDIAccess: async (options) => ((nav.options = options), access) };
  return { access, nav };
}
const fakeInput = (id, name) => ({ id, name, state: 'connected', onmidimessage: null });

test('MidiManager: клавиатуру можно подключить и отключить на ходу', async () => {
  const { access, nav } = fakeMidi();
  const messages = [];
  const states = [];
  const manager = new MidiManager({
    navigator: nav,
    onMessage: (data) => messages.push([...data]),
    onChange: (state) => states.push(state),
  });

  assert.equal(await manager.start(), 'ready');
  assert.deepEqual(nav.options, { sysex: false });
  assert.equal(manager.getState().selectedId, null, 'клавиатура не найдена');

  // Подключили другое устройство, а потом V49 — выбирается V49.
  const other = fakeInput('x', 'IAC Driver');
  const v49 = fakeInput('v', 'V49');
  access.inputs.set('x', other);
  access.onstatechange();
  assert.equal(manager.getState().selectedName, 'IAC Driver');
  access.inputs.set('v', v49);
  access.onstatechange();
  assert.equal(manager.getState().selectedName, 'V49');
  assert.equal(other.onmidimessage, null, 'со старого входа обработчик снят');

  v49.onmidimessage({ data: new Uint8Array([0x90, 60, 100]), target: v49 });
  assert.deepEqual(messages, [[0x90, 60, 100]]);

  // Выдернули V49.
  v49.state = 'disconnected';
  access.onstatechange();
  assert.equal(manager.getState().selectedName, 'IAC Driver');
  access.inputs.delete('x');
  access.inputs.delete('v');
  access.onstatechange();
  assert.equal(manager.getState().selectedId, null);
  assert.equal(states.at(-1).inputs.length, 0);
});

test('MidiManager: ручной выбор входа сохраняется', async () => {
  const a = fakeInput('a', 'V49');
  const b = fakeInput('b', 'Другая клавиатура');
  const { access, nav } = fakeMidi([a, b]);
  const manager = new MidiManager({ navigator: nav });
  await manager.start();
  assert.equal(manager.getState().selectedId, 'a');
  manager.select('b');
  access.onstatechange();
  assert.equal(manager.getState().selectedId, 'b');
  assert.equal(a.onmidimessage, null);
});

test('MidiManager: браузер без Web MIDI и отказ в доступе', async () => {
  assert.equal(await new MidiManager({ navigator: {} }).start(), 'unsupported');
  const denied = { requestMIDIAccess: async () => { throw new Error('denied'); } };
  assert.equal(await new MidiManager({ navigator: denied }).start(), 'denied');
});
