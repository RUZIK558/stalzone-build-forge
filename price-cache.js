'use strict';

// Получение цен аукциона с кэшем и защитой от 429 Too Many Requests.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEY = 'cb2b4565-a129-4e9c-bbd1-88427f79468d';
const URL = 'https://stalzone.wiki/api/exbo/uwu/builds-calculator/price';
const TTL = 7 * 24 * 3600 * 1000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const cacheKey = (id, q, l) => `${id}|${q}|${l}`;

function load(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch { return {}; }
}
function save(file, cache) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(cache)); }
  catch (_) {}
}

function estimate(id, q, l) {
  const h = parseInt(crypto.createHash('md5').update(id).digest('hex').slice(0, 8), 16);
  const base = 60000 + (h % 180000);
  return Math.round(base * Math.pow(q / 100, 12) * (1 + (l / 15) * 6.5));
}

async function post(payload, region) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Key': KEY },
        body: JSON.stringify({ region, artefacts: payload }),
        signal: AbortSignal.timeout(8000)
      });
      if (res.status === 429) { await sleep(1200 * (attempt + 1)); continue; }
      if (!res.ok) return null;
      return await res.json();
    } catch (_) { await sleep(700 * (attempt + 1)); }
  }
  return null;
}

// Возвращает Map<exbo_id, price> и флаг, цены оценённые или реальные.
async function getPrices(artifacts, quality, level, file, region = 'ru') {
  const cache = load(file);
  const now = Date.now();
  const map = new Map();
  const missing = [];
  for (const a of artifacts) {
    const k = cacheKey(a.exbo_id, quality, level);
    const hit = cache[k];
    if (hit && now - hit.ts < TTL && hit.price > 0) map.set(a.exbo_id, hit.price);
    else missing.push(a);
  }

  let real = map.size > 0;
  const batches = [];
  for (let i = 0; i < missing.length; i += 40) batches.push(missing.slice(i, i + 40));

  for (const batch of batches) {
    const payload = batch.map((a, i) => ({
      slot_index: i, exbo_id: a.exbo_id, level, quality,
      rarity: quality >= 175 ? 'rarity.unique' : quality >= 160 ? 'rarity.legendary'
        : quality >= 145 ? 'rarity.exclusive' : quality >= 130 ? 'rarity.rare'
          : quality >= 115 ? 'rarity.specific' : 'rarity.ordinary'
    }));
    const data = await post(payload, region);
    if (data && Array.isArray(data.items)) {
      for (const item of data.items) {
        if (item.status === 'found' && item.price > 0) {
          const id = payload[item.slot_index]?.exbo_id;
          if (!id) continue;
          map.set(id, item.price);
          cache[cacheKey(id, quality, level)] = { price: item.price, ts: now };
          real = true;
        }
      }
    }
    await sleep(1200); // щадим лимит API
  }

  // Для отсутствующих позиций подставляем оценку, чтобы бюджет всегда был посчитан.
  for (const a of artifacts) if (!map.has(a.exbo_id)) map.set(a.exbo_id, estimate(a.exbo_id, quality, level));
  save(file, cache);
  return { map, real };
}

function rarityFor(q) {
  if (q >= 175) return 'rarity.unique';
  if (q >= 160) return 'rarity.legendary';
  if (q >= 145) return 'rarity.exclusive';
  if (q >= 130) return 'rarity.rare';
  if (q >= 115) return 'rarity.specific';
  return 'rarity.ordinary';
}

// Реальные цены для всех сочетаний качества/заточки за несколько запросов.
// Кэш хранит ключ `exbo_id|quality|level`, поэтому повторный подбор не делает запросов.
async function getPricesForCombos(artifacts, combos, file, region = 'ru') {
  const cache = load(file);
  const now = Date.now();
  const entries = [];
  for (const [q, l] of combos) {
    for (const a of artifacts) {
      const k = cacheKey(a.exbo_id, q, l);
      const hit = cache[k];
      if (hit && now - hit.ts < TTL && hit.price > 0) continue;
      entries.push({ exbo_id: a.exbo_id, quality: q, level: l });
    }
  }

  // 70 позиций за запрос: большие батчи API отклоняет или душат лимитом.
  for (let i = 0; i < entries.length; i += 70) {
    const batch = entries.slice(i, i + 70);
    const payload = batch.map((e, idx) => ({
      slot_index: idx, exbo_id: e.exbo_id, quality: e.quality,
      level: e.level, rarity: rarityFor(e.quality)
    }));
    const data = await post(payload, region);
    if (data && Array.isArray(data.items)) {
      for (const item of data.items) {
        if (item.status !== 'found' || !(item.price > 0)) continue;
        const e = batch[item.slot_index];
        if (!e) continue;
        cache[cacheKey(e.exbo_id, e.quality, e.level)] = { price: item.price, ts: now };
      }
    }
    await sleep(250);
  }
  save(file, cache);

  const maps = new Map();
  let real = false;
  for (const [q, l] of combos) {
    const map = new Map();
    for (const a of artifacts) {
      const hit = cache[cacheKey(a.exbo_id, q, l)];
      if (hit && hit.price > 0) { map.set(a.exbo_id, hit.price); real = true; }
      else map.set(a.exbo_id, estimate(a.exbo_id, q, l));
    }
    maps.set(`${q}|${l}`, map);
  }
  return { maps, real };
}

function estimateMap(artifacts, q, l) {
  const map = new Map();
  for (const a of artifacts) map.set(a.exbo_id, estimate(a.exbo_id, q, l));
  return map;
}

// Реальные цены только для конкретных выбранных вариантов (артефакт|качество|заточка).
async function getPricesForExact(entries, file, region = 'ru') {
  const cache = load(file);
  const now = Date.now();
  const map = new Map();
  const seen = new Set();
  const missing = [];
  for (const e of entries) {
    const k = cacheKey(e.exbo_id, e.quality, e.level);
    if (seen.has(k)) continue;
    seen.add(k);
    const hit = cache[k];
    if (hit && now - hit.ts < TTL && hit.price > 0) { map.set(k, hit.price); continue; }
    missing.push({ ...e, key: k });
  }
  let real = map.size > 0;
  for (let i = 0; i < missing.length; i += 70) {
    const batch = missing.slice(i, i + 70);
    const payload = batch.map((e, idx) => ({
      slot_index: idx, exbo_id: e.exbo_id, quality: e.quality,
      level: e.level, rarity: rarityFor(e.quality)
    }));
    const data = await post(payload, region);
    if (data && Array.isArray(data.items)) {
      for (const item of data.items) {
        if (item.status !== 'found' || !(item.price > 0)) continue;
        const e = batch[item.slot_index];
        if (!e) continue;
        cache[e.key] = { price: item.price, ts: now };
        map.set(e.key, item.price);
        real = true;
      }
    }
    await sleep(250);
  }
  save(file, cache);
  return { map, real };
}

module.exports = { getPrices, getPricesForCombos, getPricesForExact, estimate, estimateMap };
