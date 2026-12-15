'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const prices = require('../price-cache');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-prices-'));

test('estimate детерминирован и растёт с качеством и заточкой', () => {
  const a = prices.estimate('abc', 100, 0);
  const b = prices.estimate('abc', 145, 15);
  assert.equal(a, prices.estimate('abc', 100, 0));
  assert.ok(b > a, `${b} должно быть больше ${a}`);
});

test('getPricesForCombos берёт цены из кэша и не дёргает сеть', async () => {
  const file = path.join(tmp, 'cache.json');
  const artifacts = [{ exbo_id: 'a' }, { exbo_id: 'b' }];
  fs.writeFileSync(file, JSON.stringify({
    'a|145|15': { price: 1000, ts: Date.now() },
    'b|145|15': { price: 2000, ts: Date.now() }
  }));
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error('сеть не должна вызываться'); };
  try {
    const r = await prices.getPricesForCombos(artifacts, [[145, 15]], file, 'ru');
    assert.equal(calls, 0);
    assert.equal(r.real, true);
    assert.equal(r.maps.get('145|15').get('a'), 1000);
    assert.equal(r.maps.get('145|15').get('b'), 2000);
  } finally { global.fetch = originalFetch; }
});

test('getPricesForCombos шлёт батчи не больше 100 позиций', async () => {
  const file = path.join(tmp, 'batch.json');
  const artifacts = Array.from({ length: 250 }, (_, i) => ({ exbo_id: `id${i}` }));
  const originalFetch = global.fetch;
  const sizes = [];
  global.fetch = async (_url, init) => {
    sizes.push(JSON.parse(init.body).artefacts.length);
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  };
  try {
    await prices.getPricesForCombos(artifacts, [[130, 10]], file, 'ru');
    assert.ok(sizes.length >= 3, `ожидали >=3 батча, получили ${sizes.length}`);
    assert.ok(sizes.every(n => n <= 100), `слишком большой батч: ${sizes.join(',')}`);
  } finally { global.fetch = originalFetch; }
});

test('getPricesForCombos подставляет оценку для позиций без цены', async () => {
  const file = path.join(tmp, 'fallback.json');
  const artifacts = [{ exbo_id: 'x' }];
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) });
  try {
    const r = await prices.getPricesForCombos(artifacts, [[100, 0]], file, 'ru');
    assert.equal(r.maps.get('100|0').get('x'), prices.estimate('x', 100, 0));
    assert.equal(r.real, false);
  } finally { global.fetch = originalFetch; }
});

test('getPricesForExact берёт цены только для выбранных пар артефакт/качество/заточка', async () => {
  const file = path.join(tmp, 'exact.json');
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async (_url, init) => {
    calls++;
    const payload = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => ({ items: payload.artefacts.map((e, i) => ({ slot_index: i, status: 'found', price: 5000 + i })) }) };
  };
  try {
    const r = await prices.getPricesForExact([
      { exbo_id: 'a', quality: 145, level: 15 },
      { exbo_id: 'b', quality: 190, level: 15 }
    ], file, 'ru');
    assert.equal(calls, 1);
    assert.equal(r.map.get('a|145|15'), 5000);
    assert.equal(r.map.get('b|190|15'), 5001);
    assert.equal(r.real, true);
    const again = await prices.getPricesForExact([
      { exbo_id: 'a', quality: 145, level: 15 }
    ], file, 'ru');
    assert.equal(calls, 1, 'второй вызов должен идти из кэша');
    assert.equal(again.map.get('a|145|15'), 5000);
  } finally { global.fetch = originalFetch; }
});
