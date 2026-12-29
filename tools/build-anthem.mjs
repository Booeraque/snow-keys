// tools/build-anthem.mjs — собирает songs/gimn-ukrainy.json из короткой записи.
// Запуск:  node tools/build-anthem.mjs
//
// Мелодия записана в ABC-подобном виде по транскрипции Джона Чемберса
// (abcnotation.com, «Shche ne Vmerla Ukrayiny», по нотам 8notes.com), верхний голос.
// Исходная тональность — ре минор (один бемоль: B = си-бемоль). Скрипт
// транспонирует её в ля минор (на кварту вниз), чтобы почти всё игралось
// на белых клавишах, и проверяет, что в каждом такте ровно 4 доли.
//
// Запись: буква = нота (A = Ля4, c = До5), число после неё = длина в восьмых
// (без числа = одна восьмая), «=B» = си-бекар, z = пауза, | = тактовая черта.

import { writeFileSync } from 'node:fs';

const VERSE = `
A3 A A G A B | c3 B A2 G2 | F2 A2 E2 A2 | D3 E F2 G2 |
A3 A A G A B | c3 B A2 G2 | F2 A2 E2 A2 | D4 D2 z2 |
E2 E2 A G F E | D E F D E2 E2 | F2 F2 G2 G2 | A4 A2 z2 |
E2 E2 A G F E | D E F D E2 E2 | F2 A2 E2 A2 | D3 E F G A B |
`;
const REFRAIN = `
c3 =B c2 A2 | G2 G2 c B A G | F2 F2 G2 G2 | A3 G A2 B2 |
c3 =B c2 A2 | G2 G2 c B A G | F2 A2 E2 A2 | D4 D2 z2 |
`;

// Ноты исходной тональности (ре минор / фа мажор: B = си-бемоль).
const PITCH = { D: 62, E: 64, F: 65, G: 67, A: 69, B: 70, '=B': 71, c: 72 };
const TRANSPOSE = -5; // ре минор → ля минор
const EIGHTH = 0.5; // восьмая = полдоли
const BEATS_PER_BAR = 4;

const notes = [];
let barStart = 0;
let barNumber = 0;

for (const bar of (VERSE + REFRAIN + REFRAIN).split('|')) {
  const tokens = bar.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) continue;
  barNumber += 1;
  let position = 0;
  for (const token of tokens) {
    const match = token.match(/^(=?[A-Ga-gz])(\d*)$/);
    if (!match) throw new Error(`Такт ${barNumber}: не понимаю «${token}»`);
    const duration = (match[2] ? Number(match[2]) : 1) * EIGHTH;
    if (match[1] !== 'z') {
      if (!(match[1] in PITCH)) throw new Error(`Такт ${barNumber}: неизвестная нота «${match[1]}»`);
      notes.push({ midi: PITCH[match[1]] + TRANSPOSE, start: barStart + position, duration, hand: 'right' });
    }
    position += duration;
  }
  if (position !== BEATS_PER_BAR) throw new Error(`Такт ${barNumber}: ${position} долей вместо ${BEATS_PER_BAR}`);
  barStart += BEATS_PER_BAR;
}

const song = {
  id: 'gimn-ukrainy',
  title: 'Гимн Украины — «Ще не вмерла України»',
  composer: 'Михаил Вербицкий (XIX век, общественное достояние)',
  icon: '🇺🇦',
  note: 'Упрощённая мелодия для правой руки, ля минор. Транскрипцию стоит проверить на слух.',
  tempo: 84,
  timeSignature: [4, 4],
  notes,
};

// Каждая нота на своей строке — так файл удобно править руками.
const body = notes.map((note) => `    ${JSON.stringify(note)}`).join(',\n');
const { notes: _omit, ...head } = song;
const json = `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "notes": [\n${body}\n  ]\n}\n`;
writeFileSync(new URL('../songs/gimn-ukrainy.json', import.meta.url), json);
console.log(`Готово: ${barNumber} тактов, ${notes.length} нот.`);
