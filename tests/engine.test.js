'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../build-engine');
const { weightsFor } = engine;

const P = 'stalker.artefact_properties.factor.';
function art(id, stats, extra = {}) {
  return {
    exbo_id: id,
    category: 'artefact/other_arts',
    name: { lines: { ru: id } },
    stats: stats.map(([key, min, max, isPositive = true]) => ({
      name: { key: P + key }, value: { min, max }, is_positive: isPositive,
      is_percentage: true, formatted: { value: { ru: '' } }
    })),
    additionalStats: extra.additionalStats || [],
    quality: 100, rarity: 'rarity.ordinary'
  };
}
const container = { exbo_id: 'test', name: { lines: { ru: 'Тест' } }, capacity: 3, effectiveness: 100 };
const opts = { quality: 145, level: 15 };

test('calcStat: положительный стат масштабируется качеством, заточкой и эффективностью', () => {
  const stat = art('x', [['heal_efficiency', 10, 12]]).stats[0];
  const got = engine.calcStat(stat, { quality: 145, level: 15, effectiveness: 110 });
  assert.ok(Math.abs(got - 12 * 1.1 * 1.45 * 1.3) < 1e-6, `got ${got}`);
});

test('calcStat: вредный стат при качестве >100 ослабляется на 15%', () => {
  const stat = art('x', [['radiation_accumulation', 40, 50, false]]).stats[0];
  assert.equal(engine.calcStat(stat, { quality: 145, level: 15 }), 42.5);
});

test('calcStat: lifesaver-ключи не считаются статами', () => {
  const stat = { name: { key: 'stalker.tooltip.item.lifesaver.info.cost' }, value: { min: 5, max: 5 }, is_positive: false };
  assert.equal(engine.calcStat(stat, opts), 0);
});

test('artifactProfile не складывает additionalStats как гарантированные', () => {
  const a = art('x', [['heal_efficiency', 10, 12]], {
    additionalStats: [{ name: { key: P + 'heal_efficiency' }, value: { min: 100, max: 100 }, is_positive: true }]
  });
  const p = engine.artifactProfile(a, opts);
  assert.ok(p.heal_efficiency < 30, `additionalStats учтены: ${p.heal_efficiency}`);
});

test('weightsFor: невыбранные цели ослаблены, обязательная регенерация — нет', () => {
  const w = weightsFor('open', ['healing', 'speed']);
  assert.ok(w.weight < 1.7 * 0.5, `weight=${w.weight}`);
  assert.ok(w.staminaregen >= 1.5, `staminaregen=${w.staminaregen}`);
  assert.ok(w.heal > 0.7 && w.speed > 1.2);
});

test('buildForContainer заполняет все слоты и обеспечивает регенерацию выносливости', () => {
  const artifacts = [
    art('heal', [['heal_efficiency', 10, 12], ['stamina_regeneration_bonus', 2, 3]]),
    art('speed', [['speed_modifier', 1, 1.2], ['sprint_speed_modifier', 1.3, 1.5]]),
    art('counter', [['radiation_accumulation', -40, -30, false], ['stamina_regeneration_bonus', 1, 2]])
  ];
  const b = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing', 'speed'], new Map(), 0);
  assert.equal(b.slots.length, container.capacity);
  assert.ok(b.rawTotals.stamina_regeneration_bonus > 0);
  assert.ok(b.slots.every(s => s.index >= 1 && s.name));
});

test('малый бюджет не удаляет всех кандидатов: сборка строится и помечает перерасход', () => {
  const artifacts = [
    art('a', [['heal_efficiency', 10, 12], ['stamina_regeneration_bonus', 2, 3]]),
    art('b', [['speed_modifier', 1, 1.2], ['stamina_regeneration_bonus', 1, 2]]),
    art('c', [['stamina_regeneration_bonus', 1, 2]])
  ];
  const prices = new Map([['a', 10_000_000], ['b', 20_000_000], ['c', 30_000_000]]);
  const b = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing'], prices, 100);
  assert.equal(b.slots.length, container.capacity);
  assert.ok(b.cost > 100);
  assert.ok(b.warnings.some(w => w.includes('Бюджет превышен') || w.toLowerCase().includes('budget')));
});

test('обязательная регенерация находится даже если её артефакт вне топ-70', () => {
  const artifacts = [];
  // Много «полезных» артефактов без регенерации — вытесняют слабый реген в хвост.
  for (let i = 0; i < 90; i++) artifacts.push(art(`f${i}`, [['stamina_bonus', 14, 15]]));
  artifacts.push(art('weakregen', [['stamina_regeneration_bonus', 0.1, 0.2]]));
  const b = engine.buildForContainer(artifacts, container, opts, 'open', ['speed'], new Map(), 0);
  assert.ok(b.rawTotals.stamina_regeneration_bonus > 0, 'регенерация не попала в сборку');
});

test('после локальной оптимизации один артефакт не занимает больше двух слотов', () => {
  const artifacts = [
    art('best', [['heal_efficiency', 100, 120], ['stamina_regeneration_bonus', 5, 6]]),
    ...[1, 2, 3, 4].map(i => art(`weak${i}`, [['heal_efficiency', 1, 1.2], ['stamina_regeneration_bonus', 1, 1.2]]))
  ];
  const b = engine.buildForContainer(artifacts, { ...container, capacity: 4 }, opts, 'sessions', ['healing'], new Map(), 0);
  const counts = new Map();
  for (const s of b.slots) counts.set(s.exbo_id, (counts.get(s.exbo_id) || 0) + 1);
  for (const [id, n] of counts) assert.ok(n <= 2, `${id} встречается ${n} раз`);
});

test('explain подписывает отрицательные накопления как контроль', () => {
  const a = art('x', [['radiation_accumulation', -40, -30, false], ['heal_efficiency', 10, 12]]);
  const b = engine.buildForContainer([a, art('y', [['stamina_regeneration_bonus', 1, 2]])],
    container, opts, 'sessions', ['healing'], new Map(), 0);
  const all = b.slots.flatMap(s => s.stats);
  assert.ok(all.some(s => s.key.includes('(контроль)') || s.key.includes('контрол')), JSON.stringify(all));
});

test('пустой список артефактов возвращает null', () => {
  assert.equal(engine.buildForContainer([], container, opts, 'sessions', [], new Map(), 0), null);
});

test('formatPrice форматирует миллионы и тысячи', () => {
  assert.equal(engine.formatPrice(0), 'н/д');
  assert.equal(engine.formatPrice(1_500_000), '1.5 млн');
  assert.equal(engine.formatPrice(12_000), '12 тыс.');
  assert.equal(engine.formatPrice(500), '500');
});

test('formatPrice prints billions', () => {
  assert.equal(engine.formatPrice(1_500_000_000), '1.5 млрд');
});
