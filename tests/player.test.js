// Тесты логики тренажёра (Wait Mode и подготовка песни). Запуск: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WaitMatcher, Player, buildSteps, fitOctaveShift, isBetterResult, LEAD_IN_BEATS, simplifyNotes, notesForLevel, hasEasyLevel } from '../js/player.js';

const C4 = 60;
const D4 = 62;
const E4 = 64;
const G4 = 67;

test('Wait Mode: правильная нота засчитывается, неправильная нет', () => {
  const matcher = new WaitMatcher([C4], { anyOctave: false });
  assert.equal(matcher.press(D4), 'wrong');
  assert.equal(matcher.complete, false);
  assert.equal(matcher.press(C4), 'complete');
  assert.equal(matcher.complete, true);
});

test('Wait Mode: аккорд засчитывается, только когда нажаты все ноты', () => {
  const matcher = new WaitMatcher([C4, E4, G4], { anyOctave: false });
  assert.equal(matcher.press(G4), 'correct'); // порядок нажатия не важен
  assert.equal(matcher.press(C4), 'correct');
  assert.equal(matcher.complete, false);
  assert.equal(matcher.press(D4), 'wrong'); // лишняя нота не засчитывает аккорд
  assert.equal(matcher.complete, false);
  assert.equal(matcher.press(E4), 'complete');
});

test('Wait Mode: если ноту аккорда отпустили раньше времени, её надо нажать снова', () => {
  const matcher = new WaitMatcher([C4, E4], { anyOctave: false });
  matcher.press(C4);
  matcher.release(C4);
  assert.equal(matcher.press(E4), 'correct', 'До уже отпущена — аккорд не собран');
  assert.equal(matcher.press(C4), 'complete');
});

test('опция «любая октава»: включена — подходит любое «До»', () => {
  const matcher = new WaitMatcher([C4], { anyOctave: true });
  assert.equal(matcher.press(C4 + 1), 'wrong'); // До# — это другая нота
  assert.equal(matcher.press(C4 - 24), 'complete'); // До на две октавы ниже
});

test('опция «любая октава»: выключена — нужна точная клавиша', () => {
  const matcher = new WaitMatcher([C4], { anyOctave: false });
  assert.equal(matcher.press(C4 + 12), 'wrong');
  assert.equal(matcher.press(C4 - 12), 'wrong');
  assert.equal(matcher.press(C4), 'complete');
});

test('«любая октава» с аккордом: ноты можно брать в разных октавах', () => {
  const matcher = new WaitMatcher([C4, E4, G4], { anyOctave: true });
  assert.equal(matcher.press(C4 - 12), 'correct');
  assert.equal(matcher.press(C4 + 12), 'correct', 'второе «До» не заменяет Ми и Соль');
  assert.equal(matcher.press(E4 + 12), 'correct');
  assert.equal(matcher.press(G4), 'complete');
});

// --- Проигрыватель ---

const song = (notes, tempo = 60) => ({
  tempo,
  notes: notes.map(([midi, start, duration = 1, hand = 'right']) => ({ midi, start, duration, hand })),
});
const exact = { mode: 'wait', anyOctave: false };

test('Player (ожидание): песня останавливается на ноте и идёт дальше после верной клавиши', () => {
  const player = new Player(song([[C4, 0], [D4, 1], [E4, 2]]), exact);
  player.tick(100); // сколько бы ни прошло времени…
  assert.equal(player.time, 0, '…песня стоит на первой ноте');
  assert.equal(player.waiting, true);

  assert.equal(player.press(E4).result, 'wrong');
  assert.equal(player.time, 0);
  assert.equal(player.index, 0, 'неверная нота не продвигает песню');

  assert.equal(player.press(C4).result, 'complete');
  assert.equal(player.index, 1);
  player.tick(100);
  assert.equal(player.time, 1, 'остановилась на второй ноте');

  player.press(D4);
  player.tick(100);
  player.press(E4);
  const events = player.tick(100);
  assert.deepEqual(events, [{ type: 'finished' }]);
  assert.deepEqual(player.result(), { accuracy: 75, errors: 1, hits: 3, steps: 3 });
});

test('Player: повторяющаяся нота требует нового нажатия', () => {
  const player = new Player(song([[C4, 0], [C4, 1], [C4, 2]]), exact);
  player.tick(100);
  assert.equal(player.press(C4).result, 'complete');
  player.tick(100); // клавиша всё ещё зажата
  assert.equal(player.index, 1, 'второе «До» само не засчиталось');
  assert.equal(player.waiting, true);
  player.release(C4);
  assert.equal(player.press(C4).result, 'complete');
  assert.equal(player.index, 2);
});

test('Player: аккорд в песне — один шаг, нужны все ноты', () => {
  const player = new Player(song([[C4, 0], [E4, 0], [G4, 0], [D4, 2]]), exact);
  assert.equal(player.steps.length, 2);
  player.tick(100);
  assert.equal(player.press(C4).result, 'correct');
  assert.equal(player.press(E4).result, 'correct');
  assert.equal(player.index, 0);
  assert.equal(player.press(G4).result, 'complete');
  assert.equal(player.index, 1);
  assert.equal(player.errors, 0);
});

test('Player: «любая октава» и аккорд с одной нотой в двух октавах', () => {
  // До3 + До4 + Ми4, потом Ре4. При «любой октаве» шаг засчитан после До3 и Ми4,
  // а До4 долетает чуть позже — это не должно стать ошибкой следующего шага.
  const player = new Player(song([[48, 0], [C4, 0], [E4, 0], [D4, 1]]), { mode: 'wait', anyOctave: true });
  player.tick(100);
  assert.equal(player.press(48).result, 'correct');
  assert.equal(player.press(E4).result, 'complete');
  player.tick(0.02);
  assert.equal(player.press(C4).result, 'ignored', '«хвост» аккорда');
  assert.equal(player.errors, 0);
  // Но спустя время та же клавиша — уже обычная ошибка.
  player.tick(1);
  assert.equal(player.press(C4).result, 'wrong');
  assert.equal(player.press(D4).result, 'complete');
  assert.equal(player.errors, 1);
});

test('Player: «любая октава» засчитывает ноту на другой октаве', () => {
  const any = new Player(song([[C4, 0]]), { mode: 'wait', anyOctave: true });
  any.tick(100);
  assert.equal(any.press(C4 + 12).result, 'complete');

  const strict = new Player(song([[C4, 0]]), exact);
  strict.tick(100);
  assert.equal(strict.press(C4 + 12).result, 'wrong');
});

test('Player: клавиши до начала песни и в режиме прослушивания ошибкой не считаются', () => {
  const player = new Player(song([[C4, 0]]), exact);
  assert.equal(player.time, -LEAD_IN_BEATS);
  assert.equal(player.press(D4).result, 'ignored');
  assert.equal(player.errors, 0);

  const listen = new Player(song([[C4, 0], [D4, 1]]), { mode: 'listen' });
  const played = [];
  for (let i = 0; i < 200; i += 1) {
    for (const event of listen.tick(0.05)) if (event.type === 'play') played.push(...event.notes.map((n) => n.midi));
  }
  assert.deepEqual(played, [C4, D4]);
  assert.equal(listen.finished, true);
  assert.equal(listen.press(C4).result, 'ignored');
});

test('Player (в темпе): пропущенная нота — ошибка, сыгранная вовремя — попадание', () => {
  const player = new Player(song([[C4, 0], [D4, 2]]), { mode: 'tempo', anyOctave: false });
  player.tick(LEAD_IN_BEATS); // 60 уд/мин: 1 секунда = 1 доля → время 0
  assert.equal(player.press(C4).result, 'complete');
  player.tick(5); // вторую ноту пропустили
  assert.equal(player.steps[1].state, 'missed');
  assert.deepEqual(player.result(), { accuracy: 50, errors: 1, hits: 1, steps: 2 });
});

test('темп и выбор руки', () => {
  const both = song([[C4, 0, 1, 'right'], [48, 0, 1, 'left'], [D4, 1, 1, 'right']]);
  assert.equal(buildSteps(both.notes, { hand: 'right' }).steps.length, 2);
  assert.deepEqual(buildSteps(both.notes, { hand: 'left' }).steps[0].notes.map((n) => n.midi), [48]);
  assert.equal(buildSteps(both.notes, { hand: 'both' }).steps[0].notes.length, 2);

  const half = new Player(song([[C4, 10]], 120), { tempoPercent: 50 });
  assert.equal(half.beatsPerSecond, 1); // 120 уд/мин × 50 % = 1 доля в секунду
});

test('транспонирование и автоподбор октавы', () => {
  assert.equal(buildSteps(song([[C4, 0]]).notes, { transpose: 2 }).steps[0].notes[0].midi, D4);
  // Диапазон C2–C6 (36–84): песня слишком высоко → сдвиг на октаву вниз.
  assert.equal(fitOctaveShift([86, 88, 91], 36, 84), -12);
  assert.equal(fitOctaveShift([24, 28, 31], 36, 84), 12);
  assert.equal(fitOctaveShift([60, 64, 67], 36, 84), 0);
  // Маленькая клавиатура на 25 клавиш (C3–C5): всё равно всё попадает в диапазон.
  const { steps, octaveShift } = buildSteps(song([[90, 0], [93, 1], [30, 2]]).notes, { lo: 48, hi: 72 });
  assert.equal(octaveShift, -24);
  for (const step of steps) for (const note of step.notes) assert.ok(note.midi >= 48 && note.midi <= 72);
});

test('сравнение результатов', () => {
  assert.equal(isBetterResult({ accuracy: 90, errors: 2 }, null), true);
  assert.equal(isBetterResult({ accuracy: 95, errors: 1 }, { accuracy: 90, errors: 2 }), true);
  assert.equal(isBetterResult({ accuracy: 80, errors: 1 }, { accuracy: 90, errors: 2 }), false);
});

test('встроенная песня: корректный формат и удобный диапазон', () => {
  const anthem = JSON.parse(readFileSync(new URL('../songs/gimn-ukrainy.json', import.meta.url)));
  assert.ok(anthem.title && anthem.tempo > 0);
  assert.ok(anthem.notes.length > 50);
  let cursor = 0;
  for (const note of anthem.notes) {
    assert.equal(note.hand, 'right');
    assert.ok(Number.isInteger(note.midi) && note.midi >= 55 && note.midi <= 72, 'в пределах одной руки у середины клавиатуры');
    assert.ok(note.duration > 0);
    assert.ok(note.start >= cursor, 'мелодия одноголосная, ноты не накладываются');
    cursor = note.start + note.duration;
  }
  assert.equal(Math.ceil(cursor / 4), 32, '32 такта 4/4 (в конце — пауза)');
  // Песня проходится до конца в режиме ожидания.
  const player = new Player(anthem, { mode: 'wait', anyOctave: false });
  for (const step of [...player.steps]) {
    player.tick(100);
    assert.equal(player.press(step.notes[0].midi).result, 'complete');
    player.release(step.notes[0].midi);
  }
  assert.equal(player.tick(100).at(-1).type, 'finished');
  assert.equal(player.result().accuracy, 100);
});

// ---------------------------------------------------------------------------
// Сложность: лёгкая версия песни
// ---------------------------------------------------------------------------

test('simplifyNotes: остаётся одна верхняя нота правой руки на каждый момент', () => {
  const notes = [
    { midi: 60, start: 0, duration: 1, hand: 'right' },
    { midi: 67, start: 0, duration: 1, hand: 'right' },
    { midi: 48, start: 0, duration: 2, hand: 'left' },
    { midi: 64, start: 1, duration: 1, hand: 'right' },
    { midi: 43, start: 1.5, duration: 1, hand: 'left' },
  ];
  const easy = simplifyNotes(notes);
  assert.deepEqual(easy.map((note) => [note.midi, note.start]), [[67, 0], [64, 1]]);
  assert.ok(easy.every((note) => note.hand === 'right'));
});

test('simplifyNotes: быстрые ноты прореживаются, сильная доля важнее', () => {
  const notes = [0, 0.25, 0.5, 0.75, 1, 1.25, 2].map((start, index) => ({ midi: 60 + index, start, duration: 0.25, hand: 'right' }));
  const starts = simplifyNotes(notes).map((note) => note.start);
  assert.deepEqual(starts, [0, 0.5, 1, 2]);
  // Нота не на доле уступает место ноте на доле.
  const swing = [0.75, 1, 2].map((start, index) => ({ midi: 60 + index, start, duration: 0.25, hand: 'right' }));
  assert.deepEqual(simplifyNotes(swing).map((note) => note.start), [1, 2]);
});

test('simplifyNotes: повторное упрощение ничего не меняет, песня без правой руки не пустеет', () => {
  const notes = [0, 0.25, 0.5, 1].map((start, index) => ({ midi: 60 + index, start, duration: 1, hand: 'right' }));
  const once = simplifyNotes(notes);
  assert.deepEqual(simplifyNotes(once), once);
  // Ноты не накладываются друг на друга.
  for (let i = 1; i < once.length; i += 1) assert.ok(once[i - 1].start + once[i - 1].duration <= once[i].start + 1e-9);
  const leftOnly = [{ midi: 40, start: 0, duration: 1, hand: 'left' }];
  assert.equal(simplifyNotes(leftOnly).length, 1);
  assert.deepEqual(simplifyNotes([]), []);
});

test('Уровни: у песни из одной мелодии лёгкой версии нет, у песни с аккордами — есть', () => {
  // Гимн записан одной мелодией, упрощать в нём нечего.
  const anthem = JSON.parse(readFileSync(new URL('../songs/gimn-ukrainy.json', import.meta.url), 'utf8'));
  assert.equal(hasEasyLevel(anthem), false);
  assert.equal(notesForLevel(anthem, 'full'), anthem.notes);

  // Добавляем к гимну аккомпанемент: бас левой рукой и терцию под мелодией.
  const rich = { notes: anthem.notes.flatMap((note) => [note, { ...note, midi: note.midi - 4 }, { ...note, midi: note.midi - 24, hand: 'left' }]) };
  assert.equal(hasEasyLevel(rich), true);
  const easy = notesForLevel(rich, 'easy');
  assert.equal(easy.length, anthem.notes.length);
  for (const note of easy) assert.ok(anthem.notes.some((other) => other.midi === note.midi && other.start === note.start));
  assert.ok(buildSteps(easy).steps.every((step) => step.notes.length === 1));
});

test('Wait Mode: вторая октава того же аккорда не засчитывается как следующая нота', () => {
  // До-Соль-До-Соль, затем одиночное До: аккорд собран уже по двум клавишам,
  // оставшиеся две — его «хвост», а не следующий шаг и не ошибка.
  const song = {
    tempo: 100,
    notes: [
      ...[48, 55, 60, 79].map((midi) => ({ midi, start: 0, duration: 0.5, hand: 'right' })),
      { midi: 60, start: 1, duration: 0.5, hand: 'right' },
      { midi: 62, start: 2, duration: 0.5, hand: 'right' },
    ],
  };
  const player = new Player(song, { mode: 'wait' });
  player.tick(LEAD_IN_BEATS * 0.6 + 0.01);
  assert.equal(player.press(48).result, 'correct');
  assert.equal(player.press(55).result, 'complete');
  assert.equal(player.press(60).result, 'ignored');
  assert.equal(player.press(79).result, 'ignored');
  assert.equal(player.index, 1);
  assert.equal(player.errors, 0);
  // Теперь то же До нажато ещё раз — это уже следующий шаг.
  assert.equal(player.press(60).result, 'complete');
  assert.equal(player.index, 2);
  assert.equal(player.errors, 0);
});
