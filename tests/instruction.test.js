'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../build-engine');
const { parseInstruction, applyInstruction } = require('../instruction');

const P = 'stalker.artefact_properties.factor.';
const art = (id, ru, stats) => ({
  exbo_id: id, category: 'artefact/other_arts', name: { lines: { ru } },
  stats: stats.map(([k, min, max, pos = true]) => ({
    name: { key: P + k }, value: { min, max }, is_positive: pos,
    is_percentage: true, formatted: { value: { ru: '' } }
  })),
  additionalStats: [], quality: 100, rarity: 'rarity.ordinary'
});

const artifacts = [
  art('regen', 'Реген', [['stamina_regeneration_bonus', 2, 3]]),
  art('heal', 'Лечебный', [['heal_efficiency', 10, 12], ['stamina_regeneration_bonus', 1, 2]]),
  art('speed', 'Скоростной', [['speed_modifier', 2, 3], ['stamina_regeneration_bonus', 1, 2]]),
  art('bad', 'Вредный', [['heal_efficiency', 20, 22], ['radiation_accumulation', 14, 14, false]]),
  art('counter', 'Контроль', [['radiation_accumulation', -20, -20, false], ['stamina_regeneration_bonus', 1, 2]])
];
const container = { exbo_id: 'c', name: { lines: { ru: 'Тест' } }, capacity: 3, effectiveness: 100, protection: 75 };
const opts = { quality: 145, level: 15, contaminationLimit: 10 };
const prices = new Map();
const budget = 0;

function baseBuild() {
  const b = engine.buildForContainer(artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget);
  assert.ok(b);
  return b;
}

test('parseInstruction распознаёт команду «заменить X на Y»', () => {
  const p = parseInstruction('замени Лечебный на Скоростной', artifacts);
  assert.equal(p.actions.length, 1);
  assert.equal(p.actions[0].type, 'replace');
  assert.equal(p.actions[0].from.exbo_id, 'heal');
  assert.equal(p.actions[0].to.exbo_id, 'speed');
});

test('parseInstruction распознаёт «добавь», «убери» и цель', () => {
  assert.equal(parseInstruction('добавь Контроль', artifacts).actions[0].type, 'add');
  assert.equal(parseInstruction('убери Вредный', artifacts).actions[0].type, 'remove');
  assert.equal(parseInstruction('сделай упор на лечение', artifacts).focusGoal, 'healing');
});

test('послание «заменить» реально меняет слот в сборке', () => {
  const b = baseBuild();
  const r = applyInstruction(b, artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget,
    'замени Лечебный на Скоростной');
  assert.equal(r.understood, true);
  assert.ok(r.applied.length > 0);
  const ids = r.build.slots.map(s => s.exbo_id);
  if (b.slots.some(s => s.exbo_id === 'heal')) {
    assert.ok(!ids.includes('heal'));
    assert.ok(ids.includes('speed'));
  }
  assert.equal(r.build.slots.length, container.capacity);
});

test('послание «добавь» ставит артефакт вместо самого слабого слота', () => {
  const b = baseBuild();
  const r = applyInstruction(b, artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget,
    'добавь Контроль');
  assert.equal(r.understood, true);
  assert.ok(r.build.slots.some(s => s.exbo_id === 'counter'));
  assert.equal(r.build.slots.length, container.capacity);
});

test('послание «убери» удаляет артефакт из сборки', () => {
  const b = baseBuild();
  assert.ok(b.slots.some(s => s.exbo_id === 'speed'));
  const r = applyInstruction(b, artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget,
    'убери Скоростной');
  assert.equal(r.understood, true);
  assert.ok(!r.build.slots.some(s => s.exbo_id === 'speed'));
  assert.equal(r.build.slots.length, container.capacity);
});

test('после выполнения послания сохраняются регенерация и лимиты накоплений', () => {
  const b = baseBuild();
  for (const text of ['добавь Вредный', 'замени Лечебный на Вредный', 'убери Контроль']) {
    const r = applyInstruction(b, artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget, text);
    assert.ok((r.build.rawTotals.stamina_regeneration_bonus || 0) > 0, text + ': нет регенерации');
    assert.equal(r.build.slots.length, container.capacity, text + ': слоты');
    for (const k of engine.ACCUM_KEYS.slice(0, 7)) {
      assert.ok((r.build.rawTotals[k] || 0) <= 10.001, `${text}: ${k}=${r.build.rawTotals[k]}`);
    }
  }
});

test('неизвестный артефакт не ломает сборку и сообщает об ошибке', () => {
  const b = baseBuild();
  const r = applyInstruction(b, artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget,
    'замени Лечебный на Несуществующий');
  assert.equal(r.understood, false);
  assert.ok(r.unresolved.length > 0);
  assert.deepEqual(r.build.slots.map(s => s.exbo_id), b.slots.map(s => s.exbo_id));
});

test('общая просьба не меняет слоты, но передаётся ИИ как послание', () => {
  const b = baseBuild();
  const r = applyInstruction(b, artifacts, container, opts, 'open', ['healing', 'speed'], prices, budget,
    'учти что я играю в одиночку и мне важна выживаемость');
  assert.equal(r.understood, false);
  assert.ok(r.message.includes('учти что я играю'));
  assert.deepEqual(r.build.slots.map(s => s.exbo_id), b.slots.map(s => s.exbo_id));
});

test('после выполнения послания цена сборки не теряется', () => {
  const b = baseBuild();
  const withPrices = { ...b, slots: b.slots.map((s, i) => ({ ...s, price: (i + 1) * 1000 })) };
  const r = applyInstruction(withPrices, artifacts, container, opts, 'open', ['healing', 'speed'], new Map(), budget, 'добавь Контроль');
  const sum = r.build.slots.reduce((n, s) => n + (s.price || 0), 0);
  assert.ok(sum > 0);
  assert.equal(r.build.cost, sum);
});

test('послание про бег распознаётся как цель скорости', () => {
  const p = parseInstruction('Сделай сборку для бега и периодического лечения', artifacts);
  assert.equal(p.focusGoal, 'speed');
});
