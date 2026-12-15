'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../build-engine');

const P = 'stalker.artefact_properties.factor.';
function art(id, stats) {
  return {
    exbo_id: id, category: 'artefact/other_arts', name: { lines: { ru: id } },
    stats: stats.map(([key, min, max, isPositive = true]) => ({
      name: { key: P + key }, value: { min, max }, is_positive: isPositive,
      is_percentage: true, formatted: { value: { ru: '' } }
    })),
    additionalStats: [], quality: 100, rarity: 'rarity.ordinary'
  };
}
const container = { exbo_id: 'c', name: { lines: { ru: 'Тест' } }, capacity: 3, effectiveness: 100, protection: 70 };

function variantsFor(artifacts, combos, priceOf) {
  const map = new Map();
  for (const a of artifacts) {
    map.set(a.exbo_id, combos.map(([quality, level]) => ({
      art: a,
      profile: engine.artifactProfile(a, { quality, level, effectiveness: 100 }),
      price: priceOf(a.exbo_id, quality, level),
      quality, level
    })));
  }
  return map;
}

const artifacts = [
  art('regen', [['stamina_regeneration_bonus', 2, 3]]),
  art('heal', [['heal_efficiency', 8, 10], ['stamina_regeneration_bonus', 0.5, 1]]),
  art('speed', [['speed_modifier', 2, 3], ['stamina_regeneration_bonus', 0.5, 1]])
];
const combos = [[100, 0], [145, 15], [190, 15]];

test('движок выбирает качество/заточку для каждого артефакта по цене и бюджету', () => {
  // high-end варианты стоят в 10 раз дороже
  const expensive = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 30_000_000 : q === 145 ? 10_000_000 : 1_000_000));
  const cheap = engine.buildForContainer(artifacts, container, { contaminationLimit: 10, variants: expensive },
    'open', ['healing', 'speed'], null, 2_000_000);
  // При близких ценах улучшение нужного свойства должно применяться.
  const affordable = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 3_000_000 : q === 145 ? 2_000_000 : 1_000_000));
  const rich = engine.buildForContainer(artifacts, container, { contaminationLimit: 10, variants: affordable },
    'open', ['healing', 'speed'], null, 100_000_000);
  assert.ok(cheap && rich);
  const cheapQualities = cheap.slots.map(s => s.quality);
  const richQualities = rich.slots.map(s => s.quality);
  assert.ok(cheapQualities.every(q => q === 100), `бюджет 2 млн: ${cheapQualities}`);
  assert.ok(richQualities.some(q => q > 100), `бюджет 100 млн: ${richQualities}`);
});

test('каждый слот сообщает выбранные качество и заточку', () => {
  const variants = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 9_000_000 : q === 145 ? 3_000_000 : 500_000));
  const b = engine.buildForContainer(artifacts, container, { contaminationLimit: 10, variants },
    'sessions', ['healing'], null, 50_000_000);
  assert.ok(b);
  for (const s of b.slots) {
    assert.ok([100, 145, 190].includes(s.quality), JSON.stringify(s));
    assert.ok([0, 15].includes(s.level), JSON.stringify(s));
    assert.ok(s.price > 0);
  }
});

test('стоимость сборки считается по цене выбранных вариантов артефактов', () => {
  const variants = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 10_000_000 : q === 145 ? 4_000_000 : 1_000_000));
  const b = engine.buildForContainer(artifacts, container, { contaminationLimit: 10, variants },
    'open', ['speed'], null, 0);
  assert.ok(b);
  const sum = b.slots.reduce((n, s) => n + s.price, 0);
  assert.equal(b.cost, sum);
  assert.equal(b.totalPrice, engine.formatPrice(sum));
});

test('опен и сессионки дают разные сборки при одинаковых целях', () => {
  const variants = variantsFor(artifacts, combos, () => 1_000_000);
  const opts = { contaminationLimit: 10, variants };
  const open = engine.buildForContainer(artifacts, container, opts, 'open', ['healing', 'speed'], null, 0);
  const sessions = engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing', 'speed'], null, 0);
  assert.ok(open && sessions);
  const idsOpen = open.slots.map(s => s.exbo_id).sort().join(',');
  const idsSessions = sessions.slots.map(s => s.exbo_id).sort().join(',');
  assert.notEqual(idsOpen, idsSessions, `опен=${idsOpen} сессионки=${idsSessions}`);
  assert.ok((open.rawTotals.speed_modifier || 0) > (sessions.rawTotals.speed_modifier || 0), 'опен должен быть быстрее');
  assert.ok((sessions.rawTotals.heal_efficiency || 0) > (open.rawTotals.heal_efficiency || 0), 'сессионки должны лечить лучше');
});

test('бюджет жёстко ограничивает стоимость даже при дорогих вариантах', () => {
  const variants = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 30_000_000 : q === 145 ? 15_000_000 : 1_000_000));
  const b = engine.buildForContainer(artifacts, container, { contaminationLimit: 10, variants },
    'open', ['healing', 'speed'], null, 20_000_000);
  assert.ok(b);
  assert.ok(b.cost <= 20_000_000, 'стоимость ' + b.cost + ' выше бюджета 20 млн');
  assert.ok(!b.warnings.some(w => w.includes('Бюджет превышен')));
});

test('цены слотов сбалансированы: один дорогой артефакт не съедает весь бюджет', () => {
  const variants = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 30_000_000 : q === 145 ? 3_000_000 : 100_000));
  const budget = 20_000_000;
  const b = engine.buildForContainer(artifacts, container, { contaminationLimit: 10, variants },
    'open', ['healing', 'speed'], null, budget);
  assert.ok(b);
  const prices = b.slots.map(s => s.price);
  const max = Math.max(...prices), min = Math.min(...prices);
  const perSlot = budget / b.slots.length;
  assert.ok(max <= perSlot * 2.5, 'макс цена ' + max + ' > ' + (perSlot * 2.5));
  assert.ok(max / Math.max(1, min) < 20, 'разброс цен ' + (max / min));
});

test('качество повышается у нужного свойства и выбирается детерминированно', () => {
  const variants = variantsFor(artifacts, combos, (id, q, l) => (q === 190 ? 2_000_000 : q === 145 ? 1_500_000 : 1_000_000));
  const opts = { contaminationLimit: 10, variants };
  const run = () => engine.buildForContainer(artifacts, container, opts, 'sessions', ['healing'], null, 20_000_000);
  const a = run(), b = run();
  assert.deepEqual(a.slots.map(s => [s.exbo_id, s.quality, s.level]), b.slots.map(s => [s.exbo_id, s.quality, s.level]));
  const healSlot = a.slots.find(s => s.exbo_id === 'heal');
  if (healSlot) assert.ok(healSlot.quality > 100, 'нужное свойство лечения должно получить улучшение');
});

test('дешёвый слабый артефакт не вытесняет сильный при выборе слотов', () => {
  const strong = art('strong', [['stamina_regeneration_bonus', 4, 5], ['heal_efficiency', 12, 14]]);
  const weak = art('weak', [['stamina_regeneration_bonus', 0.1, 0.2]]);
  const filler = [
    art('f1', [['speed_modifier', 2, 3]]),
    art('f2', [['max_weight_bonus', 20, 25]]),
    art('f3', [['health_bonus', 8, 10]])
  ];
  const all = [strong, weak, ...filler];
  const variants = variantsFor(all, combos, (id, q, l) => {
    const base = id === 'weak' ? 10_000 : 2_000_000;
    return Math.round(base * Math.pow(q / 100, 6));
  });
  const b = engine.buildForContainer(all, { ...container, capacity: 3 }, { contaminationLimit: 10, variants },
    'sessions', ['healing'], null, 20_000_000);
  assert.ok(b);
  assert.ok(b.slots.some(s => s.exbo_id === 'strong'), 'сильный артефакт должен быть выбран');
  assert.ok(!b.slots.some(s => s.exbo_id === 'weak'), 'дешёвый слабый артефакт не должен попасть в сборку');
  assert.ok((b.rawTotals.stamina_regeneration_bonus || 0) > 3);
});
