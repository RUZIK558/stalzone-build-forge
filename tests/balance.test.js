'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../build-engine');

const P = 'stalker.artefact_properties.factor.';
const art = (id, stats) => ({
  exbo_id: id, category: 'artefact/other_arts', name: { lines: { ru: id } },
  stats: stats.map(([k, min, max, pos = true]) => ({
    name: { key: P + k }, value: { min, max }, is_positive: pos,
    is_percentage: true, formatted: { value: { ru: '' } }
  })),
  additionalStats: [], quality: 100, rarity: 'rarity.ordinary'
});
const container = { exbo_id: 'c', name: { lines: { ru: 'Тест' } }, capacity: 2, effectiveness: 100 };
const opts = { quality: 145, level: 15, contaminationLimit: 10 };

test('движок добирает заражение почти до лимита, а не до нуля', () => {
  const artifacts = [
    art('regen', [['stamina_regeneration_bonus', 2, 3]]),
    art('nearLimit', [['heal_efficiency', 10, 12], ['biological_accumulation', 9.9, 9.9, false]]),
    art('low', [['heal_efficiency', 10, 12], ['biological_accumulation', 2, 2, false]])
  ];
  const b = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing'], new Map(), 0);
  const ids = b.slots.map(s => s.exbo_id);
  assert.ok(ids.includes('nearLimit'), `должен быть выбран nearLimit, а не low: ${ids.join(',')}`);
  const bio = b.rawTotals.biological_accumulation;
  assert.ok(bio <= 10 && bio >= 8, `био должно быть у лимита: ${bio}`);
});

test('превышение лимита штрафуется сильнее, чем недогруз', () => {
  const artifacts = [
    art('regen', [['stamina_regeneration_bonus', 2, 3]]),
    art('over', [['heal_efficiency', 20, 22], ['radiation_accumulation', 14, 14, false]]),
    art('under', [['heal_efficiency', 10, 12], ['radiation_accumulation', 9.9, 9.9, false]])
  ];
  const b = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing'], new Map(), 0);
  assert.ok(b.slots.some(s => s.exbo_id === 'under'), 'артефакт с превышением не должен выигрывать');
});

test('в результате есть баланс накоплений со статусами', () => {
  const artifacts = [
    art('regen', [['stamina_regeneration_bonus', 2, 3]]),
    art('bio', [['heal_efficiency', 10, 12], ['biological_accumulation', 9.9, 9.9, false]])
  ];
  const b = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing'], new Map(), 0);
  assert.ok(Array.isArray(b.accumBalance));
  const row = b.accumBalance.find(x => x.key.includes('Био'));
  assert.ok(row, JSON.stringify(b.accumBalance));
  assert.equal(row.limit, 10);
  assert.equal(row.status, 'limit');
});

test('строка «Добавить от себя» есть и для предельного, и для недогруженного билда', () => {
  const artifacts = [
    art('regen', [['stamina_regeneration_bonus', 2, 3]]),
    art('low', [['heal_efficiency', 10, 12], ['biological_accumulation', 2, 2, false]])
  ];
  const b = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing'], new Map(), 0);
  assert.equal(typeof b.recommendation, 'string');
  assert.ok(b.recommendation.startsWith('Добавить от себя:'));
  assert.ok(b.recommendation.length > 25);
});

test('движок не оставляет превышение лимита и не просит «контр-артефакт»', () => {
  const hot = art('hot', [['thermal_accumulation', 40, 40, false], ['heal_efficiency', 30, 30]]);
  const cold = art('cold', [['thermal_accumulation', -40, -40, false], ['stamina_regeneration_bonus', 2, 3]]);
  const other = art('other', [['speed_modifier', 3, 3], ['stamina_regeneration_bonus', 1, 2]]);
  const baseHeavy = { ...container, stats: [{ name: { key: P + 'thermal_accumulation' }, value: { calculated: 15 }, is_positive: false }] };
  const b = engine.buildForContainer([hot, cold, other], baseHeavy, opts, 'open', ['healing'], new Map(), 0);
  assert.ok(b);
  assert.ok((b.rawTotals.thermal_accumulation || 0) <= 10.001, 'thermal=' + b.rawTotals.thermal_accumulation);
  assert.ok(!b.warnings.some(w => w.includes('контр-артефакт')), JSON.stringify(b.warnings));
});

test('глубокий минус накопления не считается пользой', () => {
  const cold = art('cold', [['thermal_accumulation', -60, -60, false], ['speed_modifier', 8, 8], ['stamina_regeneration_bonus', 2, 3]]);
  const balanced = art('balanced', [['thermal_accumulation', 9.9, 9.9, false], ['speed_modifier', 5, 5], ['stamina_regeneration_bonus', 2, 3]]);
  const b = engine.buildForContainer([cold, balanced], { ...container, capacity: 1 }, opts, 'open', ['speed'], new Map(), 0);
  assert.ok(b);
  assert.ok(b.slots.some(s => s.exbo_id === 'balanced'), 'сборка должна выбрать артефакт у лимита, а не глубокий минус');
  assert.ok((b.rawTotals.thermal_accumulation || 0) > -5);
});

test('нет глубокого минуса накоплений (контроль не уходит ниже -5)', () => {
  const hot = art('hot', [['thermal_accumulation', 8, 8, false], ['speed_modifier', 5, 5], ['stamina_regeneration_bonus', 2, 3]]);
  const cold = art('cold', [['thermal_accumulation', -30, -30, false], ['psycho_accumulation', -30, -30, false], ['stamina_regeneration_bonus', 1, 2]]);
  const posPsy = art('pospsy', [['psycho_accumulation', 8, 8, false], ['speed_modifier', 4, 4], ['stamina_regeneration_bonus', 1, 2]]);
  const heal = art('heal', [['heal_efficiency', 20, 20], ['stamina_regeneration_bonus', 1, 2]]);
  const b = engine.buildForContainer([hot, cold, posPsy, heal], { ...container, capacity: 3 }, opts, 'open', ['speed', 'healing'], new Map(), 0);
  assert.ok(b);
  for (const row of b.accumBalance) {
    assert.ok(row.value >= -5.01, row.key + '=' + row.value);
  }
  assert.ok(!b.warnings.some(w => w.includes('избыточный контроль')), JSON.stringify(b.warnings));
});
