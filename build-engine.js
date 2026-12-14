'use strict';

// Движок подбора артефактов STALZONE.
// Все числа приходят из API stalzone.wiki; расчёт повторяет формулу калькулятора:
//   положительный стат = max × эффективность/100 × качество/100 × (1 + 2×уровень/100)
//   отрицательный (вредный) стат при качестве > 100 ослабляется (~15% на тир).

const PREFIX = 'stalker.artefact_properties.factor.';
const ARTEFACTS_URL = 'https://stalzone.wiki/api/builds-calculator/items/?category=artefact';
const CONTAINERS_URL = 'https://stalzone.wiki/api/builds-calculator/items/?category=containers&category=backpacks';

const TARGET_KEYS = [
  'heal_efficiency', 'regeneration_bonus', 'artefakt_heal', 'health_bonus',
  'speed_modifier', 'sprint_speed_modifier', 'stamina_bonus',
  'stamina_regeneration_bonus', 'max_weight_bonus', 'bullet_dmg_factor',
  'explosion_dmg_factor', 'tear_dmg_factor', 'stopping_protection'
];

const ACCUM_KEYS = [
  'radiation_accumulation', 'thermal_accumulation', 'psycho_accumulation',
  'biological_accumulation', 'bleeding_accumulation', 'combustion_accumulation',
  'frost_accumulation', 'reaction_to_burn', 'reaction_to_tear',
  'reaction_to_electroshock', 'reaction_to_chemical_burn'
];

const RU = {
  heal_efficiency: 'Эффективность лечения', regeneration_bonus: 'Регенерация HP',
  artefakt_heal: 'Лечение артефактами', health_bonus: 'Живучесть',
  speed_modifier: 'Скорость', sprint_speed_modifier: 'Бег',
  stamina_bonus: 'Выносливость', stamina_regeneration_bonus: 'Восст. выносливости',
  max_weight_bonus: 'Переносимый вес', bullet_dmg_factor: 'Пулестойкость',
  explosion_dmg_factor: 'Защита от взрывов', tear_dmg_factor: 'Защита от осколков',
  stopping_protection: 'Остановка пулей',
  radiation_accumulation: 'Радиация', thermal_accumulation: 'Температура',
  psycho_accumulation: 'Пси', biological_accumulation: 'Био',
  bleeding_accumulation: 'Кровотечение', combustion_accumulation: 'Горение',
  frost_accumulation: 'Мороз', reaction_to_burn: 'Чувств. к горению',
  reaction_to_tear: 'Чувств. к разрыву', reaction_to_electroshock: 'Чувств. к ELECTRO',
  reaction_to_chemical_burn: 'Чувств. к химожогу'
};

const SCALE = {
  heal_efficiency: 10, regeneration_bonus: 2, artefakt_heal: 0.4, health_bonus: 2,
  speed_modifier: 1.2, sprint_speed_modifier: 1.4, stamina_bonus: 15,
  stamina_regeneration_bonus: 3, max_weight_bonus: 10, bullet_dmg_factor: 10,
  explosion_dmg_factor: 8, tear_dmg_factor: 8, stopping_protection: 4
};

const MODES = {
  open: { heal: 0.7, regen: 1.2, artefact: 0.4, health: 1.0, bullet: 0.5,
    speed: 1.2, sprint: 1.2, stamina: 1.4, staminaregen: 1.5, weight: 1.7 },
  sessions: { heal: 1.7, regen: 1.4, artefact: 2.2, health: 1.4, bullet: 1.3,
    speed: 1.0, sprint: 1.0, stamina: 0.9, staminaregen: 1.3, weight: 0.4 }
};

const GOAL_TO_KEY = {
  healing: ['heal_efficiency', 'regeneration_bonus', 'artefakt_heal'],
  speed: ['speed_modifier', 'sprint_speed_modifier'],
  weight: ['max_weight_bonus'],
  survival: ['health_bonus', 'bullet_dmg_factor', 'explosion_dmg_factor', 'tear_dmg_factor', 'stopping_protection']
};

function shortKey(key) { return key.startsWith(PREFIX) ? key.slice(PREFIX.length) : key; }

function round(v, digits = 2) {
  const p = Math.pow(10, digits);
  return Math.round(v * p) / p;
}

// Расчёт одного стата с учётом качества, заточки и эффективности контейнера.
function calcStat(stat, opts) {
  const key = shortKey(stat.name.key);
  const a = Number(stat.value?.max ?? 0);
  const b = Number(stat.value?.min ?? 0);
  const eff = opts.effectiveness ?? 100;
  const quality = opts.quality ?? 145;
  const level = opts.level ?? 15;

  if (key.includes('lifesaver')) return 0;

  if (stat.is_positive) {
    const worstMax = Math.max(a, b);
    return worstMax * (eff / 100) * (quality / 100) * (1 + 2 * level / 100);
  }
  // Вредные статы: чем выше качество, тем меньше штраф.
  const harmfulPositive = a > 0 || b > 0;
  const worst = harmfulPositive ? Math.max(a, b) : Math.min(a, b);
  const qualityFactor = quality > 100 ? 0.85 : Math.max(0.5, quality / 100);
  return worst * qualityFactor;
}

function artifactProfile(art, opts) {
  const profile = {};
  const all = [...(art.stats || []), ...(art.additionalStats || [])];
  for (const stat of all) {
    const key = shortKey(stat.name.key);
    if (profile[key] === undefined) profile[key] = 0;
    profile[key] += calcStat(stat, opts);
  }
  return profile;
}

function weightsFor(mode, goals) {
  const base = mode === 'both' ? {
    heal: 1.2, regen: 1.05, artefact: 0.8, health: 1.2, bullet: 0.9,
    speed: 1.1, sprint: 1.1, stamina: 1.15, staminaregen: 1.4, weight: 1.05
  } : { ...(MODES[mode] || MODES.sessions) };
  const out = { ...base };
  const active = goals && goals.length ? goals : ['healing', 'speed'];
  for (const g of active) {
    const keys = GOAL_TO_KEY[g] || [];
    for (const k of keys) {
      const w = k === 'heal_efficiency' ? 'heal' : k === 'regeneration_bonus' ? 'regen'
        : k === 'artefakt_heal' ? 'artefact' : k === 'health_bonus' ? 'health'
        : k === 'bullet_dmg_factor' ? 'bullet' : k === 'speed_modifier' ? 'speed'
        : k === 'sprint_speed_modifier' ? 'sprint' : k === 'stamina_bonus' ? 'stamina'
        : k === 'stamina_regeneration_bonus' ? 'staminaregen' : k === 'max_weight_bonus' ? 'weight' : null;
      if (w) out[w] = (out[w] || 0) * 1.5;
    }
  }
  return out;
}

function keyWeight(key, w) {
  switch (key) {
    case 'heal_efficiency': return w.heal;
    case 'regeneration_bonus': return w.regen;
    case 'artefakt_heal': return w.artefact;
    case 'health_bonus': return w.health;
    case 'bullet_dmg_factor': case 'explosion_dmg_factor':
    case 'tear_dmg_factor': case 'stopping_protection': return w.bullet;
    case 'speed_modifier': return w.speed;
    case 'sprint_speed_modifier': return w.sprint;
    case 'stamina_bonus': return w.stamina;
    case 'stamina_regeneration_bonus': return w.staminaregen;
    case 'max_weight_bonus': return w.weight;
    default: return 0;
  }
}

function harmOf(profile) {
  let harm = 0;
  for (const k of ACCUM_KEYS) harm += Math.max(0, profile[k] || 0) / 25;
  for (const k of ['health_bonus', 'heal_efficiency', 'speed_modifier',
    'sprint_speed_modifier', 'stamina_bonus', 'regeneration_bonus']) {
    harm += Math.max(0, -(profile[k] || 0)) / (SCALE[k] || 5);
  }
  return harm;
}

function utility(profile, w) {
  let value = 0;
  for (const k of TARGET_KEYS) {
    const v = profile[k] || 0;
    if (v > 0) value += keyWeight(k, w) * (v / (SCALE[k] || 5));
    else value += 2.5 * Math.abs(v) / (SCALE[k] || 5);
  }
  return value;
}

function totalsOf(picked) {
  const totals = {};
  for (const entry of picked) {
    for (const [k, v] of Object.entries(entry.profile)) totals[k] = (totals[k] || 0) + v;
  }
  return totals;
}

function effectiveHealth(totals) {
  return (1 + (totals.health_bonus || 0) / 100) * (100 + (totals.bullet_dmg_factor || 0));
}

function healingIndex(totals) {
  return ((totals.regeneration_bonus || 0) + 2.5) / 5
    + (totals.artefakt_heal || 0) * (1 + (totals.heal_efficiency || 0) / 100);
}

function objective(picked, w, prices, budget) {
  const totals = totalsOf(picked);
  const seen = new Map();
  let dupPenalty = 0;
  for (const e of picked) {
    const n = (seen.get(e.art.exbo_id) || 0) + 1;
    seen.set(e.art.exbo_id, n);
    if (n > 1) dupPenalty += 3.2 * (n - 1) * (n - 1) + (n > 2 ? 12 * (n - 2) : 0);
  }
  let cost = 0;
  if (prices && prices.size) for (const e of picked) cost += prices.get(e.art.exbo_id) || 0;
  const overBudget = budget && cost > budget ? (cost - budget) / budget * 8 : 0;
  const noRegen = (totals.stamina_regeneration_bonus || 0) <= 0 ? 12 : 0;
  const accPenalty = ACCUM_KEYS.slice(0, 7).reduce((s, k) => s + Math.max(0, totals[k] || 0), 0) * 0.25;
  return utility(totals, w) - 6.0 * harmOf(totals) - accPenalty - dupPenalty - overBudget - noRegen
    + 0.06 * effectiveHealth(totals) + 1.5 * healingIndex(totals) + 0.4 * seen.size;
}

// Заполняем слоты: несколько стартов + жадный выбор + локальные замены.
function buildForContainer(artifacts, container, opts, mode, goals, prices, budget) {
  const cap = Math.max(1, Number(container.capacity) || 4);
  const w = weightsFor(mode, goals);
  const candidates = artifacts
    .filter(a => Array.isArray(a.stats) && a.stats.length > 0)
    .map(art => {
      const profile = artifactProfile(art, { ...opts, effectiveness: container.effectiveness ?? 100 });
      return { art, profile, name: art.name?.lines?.ru || art.name?.lines?.en || art.exbo_id,
        price: prices?.get(art.exbo_id) || 0 };
    })
    .filter(c => c.price === 0 || !budget || c.price <= budget)
    .sort((a, b) => utility(b.profile, w) - utility(a.profile, w));

  if (!candidates.length) return null;

  const poolMap = new Map();
  for (const c of candidates.slice(0, 70)) poolMap.set(c.art.exbo_id, c);
  // Контр-артефакты часто имеют низкую "полезность", но критичны для баланса —
  // добавляем лучших по каждому виду накопления отдельно.
  for (const k of ACCUM_KEYS) {
    const byCounter = [...candidates].sort((a, b) => (a.profile[k] || 0) - (b.profile[k] || 0));
    for (const c of byCounter.slice(0, 6)) poolMap.set(c.art.exbo_id, c);
  }
  const pool = [...poolMap.values()];
  let best = null;
  const seeds = pool.slice(0, Math.min(6, pool.length));
  for (const seed of seeds) {
    const picked = [seed];
    const used = new Map([[seed.art.exbo_id, 1]]);
    while (picked.length < cap) {
      let next = null;
      let nextGain = -Infinity;
      for (const c of pool) {
        const count = used.get(c.art.exbo_id) || 0;
        if (count >= 2) continue;
        const trial = [...picked, c];
        const gain = objective(trial, w, prices, budget);
        if (gain > nextGain) { nextGain = gain; next = c; }
      }
      if (!next) break;
      picked.push(next);
      used.set(next.art.exbo_id, (used.get(next.art.exbo_id) || 0) + 1);
    }
    // Локальная оптимизация: пробуем заменить каждый слот на лучшую альтернативу.
    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (let i = 0; i < picked.length; i++) {
        const current = objective(picked, w, prices, budget);
        let bestC = null, bestVal = current;
        for (const c of pool) {
          const trial = [...picked]; trial[i] = c;
          const val = objective(trial, w, prices, budget);
          if (val > bestVal + 1e-9) { bestVal = val; bestC = c; }
        }
        if (bestC) { picked[i] = bestC; changed = true; }
      }
      if (!changed) break;
    }
    const score = objective(picked, w, prices, budget);
    if (!best || score > best.score) best = { picked, score };
  }

  const totals = totalsOf(best.picked);
  const warnings = [];
  if ((totals.stamina_regeneration_bonus || 0) <= 0) warnings.push('Нет восстановления выносливости — обязательное условие не выполнено.');
  for (const k of ACCUM_KEYS.slice(0, 7)) {
    if ((totals[k] || 0) > 3) warnings.push(`${RU[k] || k}: +${round(totals[k], 1)} — нужен контр-артефакт.`);
  }
  for (const e of best.picked) {
    if ((e.profile.health_bonus || 0) < 0) warnings.push(`${e.name}: минус живучести.`);
    if ((e.profile.heal_efficiency || 0) < 0) warnings.push(`${e.name}: минус эффективности лечения.`);
  }
  if (budget && prices && prices.size) {
    const cost = best.picked.reduce((s, e) => s + (prices.get(e.art.exbo_id) || 0), 0);
    if (cost > budget) warnings.push(`Бюджет превышен: ${formatPrice(cost)} > ${formatPrice(budget)}.`);
  }

  return {
    container: {
      name: container.name?.lines?.ru || container.name?.lines?.en || 'Контейнер',
      exbo_id: container.exbo_id,
      capacity: cap,
      effectiveness: container.effectiveness ?? 100
    },
    slots: best.picked.map((e, i) => ({
      index: i + 1,
      exbo_id: e.art.exbo_id,
      name: e.name,
      price: e.price || null,
      stats: explain(e.profile),
      why: reason(e.profile, w, goals)
    })),
    totals: prettyTotals(totals),
    rawTotals: totals,
    effectiveHealth: round(effectiveHealth(totals), 1),
    healingIndex: round(healingIndex(totals), 2),
    cost: best.picked.reduce((s, e) => s + (prices?.get(e.art.exbo_id) || 0), 0),
    warnings,
    score: round(best.score, 3)
  };
}

function explain(profile, limit = 4) {
  return Object.entries(profile)
    .filter(([k, v]) => TARGET_KEYS.includes(k) && Math.abs(v) > 0.01 || ACCUM_KEYS.includes(k) && Math.abs(v) > 0.1)
    .sort((a, b) => Math.abs(b[1]) / (SCALE[shortKey(b[0])] || 5) - Math.abs(a[1]) / (SCALE[shortKey(a[0])] || 5))
    .slice(0, limit)
    .map(([k, v]) => ({ key: RU[k] || k, value: round(v, 2), good: ACCUM_KEYS.includes(k) ? v < 0 : v > 0 }));
}

function reason(profile, w, goals) {
  const ranked = Object.entries(profile)
    .filter(([k, v]) => keyWeight(k, w) > 0 && v > 0)
    .sort((a, b) => keyWeight(b[0], w) * b[1] / (SCALE[b[0]] || 5) - keyWeight(a[0], w) * a[1] / (SCALE[a[0]] || 5));
  const counters = Object.entries(profile).filter(([k, v]) => ACCUM_KEYS.includes(k) && v < -3);
  const parts = [];
  if (ranked[0]) parts.push(`цель: ${RU[ranked[0][0]] || ranked[0][0]}`);
  if ((profile.stamina_regeneration_bonus || 0) > 0) parts.push('обязательная регенерация выносливости');
  if (counters.length) parts.push(`контроль: ${RU[counters[0][0]] || counters[0][0]}`);
  return parts.join(' · ') || 'универсальный вклад';
}

function prettyTotals(totals) {
  const out = {};
  for (const k of [...TARGET_KEYS, ...ACCUM_KEYS]) {
    const v = totals[k];
    if (v !== undefined && Math.abs(v) > 0.001) out[RU[k] || k] = round(v, 2);
  }
  return out;
}

function formatPrice(v) {
  if (!v) return 'н/д';
  if (v >= 1e6) return `${round(v / 1e6, 1)} млн`;
  if (v >= 1e3) return `${round(v / 1e3, 1)} тыс.`;
  return String(Math.round(v));
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'StalzoneBuildForge/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`);
  return res.json();
}

async function fetchData() {
  const [artifacts, containers] = await Promise.all([fetchJson(ARTEFACTS_URL), fetchJson(CONTAINERS_URL)]);
  if (!Array.isArray(artifacts) || !artifacts.length) throw new Error('API вернул пустой список артефактов');
  return { artifacts, containers };
}

async function fetchPrices(artifacts, opts, region = 'ru') {
  const key = 'cb2b4565-a129-4e9c-bbd1-88427f79468d';
  const map = new Map();
  const payload = artifacts.map((a, i) => ({
    slot_index: i, exbo_id: a.exbo_id, level: opts.level ?? 15,
    rarity: rarityFor(opts.quality ?? 145), quality: opts.quality ?? 145
  }));
  for (let i = 0; i < payload.length; i += 50) {
    const batch = payload.slice(i, i + 50);
    try {
      const res = await fetch('https://stalzone.wiki/api/exbo/uwu/builds-calculator/price', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Internal-Key': key },
        body: JSON.stringify({ region, artefacts: batch })
      });
      if (!res.ok) continue;
      const data = await res.json();
      for (const item of data.items || []) {
        if (item.status === 'found' && item.price) map.set(batch[item.slot_index].exbo_id, item.price);
      }
    } catch (_) { /* цены необязательны */ }
  }
  return map;
}

function rarityFor(quality) {
  if (quality >= 175) return 'rarity.unique';
  if (quality >= 160) return 'rarity.legendary';
  if (quality >= 145) return 'rarity.exclusive';
  if (quality >= 130) return 'rarity.rare';
  if (quality >= 115) return 'rarity.specific';
  return 'rarity.ordinary';
}

module.exports = {
  fetchData, fetchPrices, buildForContainer, artifactProfile, calcStat,
  formatPrice, round, RU, TARGET_KEYS, ACCUM_KEYS
};
