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
  explosion_dmg_factor: 'Защита от взрыва', tear_dmg_factor: 'Защита от разрыва',
  stopping_protection: 'Остановка пуль',
  radiation_accumulation: 'Радиация', thermal_accumulation: 'Температура',
  psycho_accumulation: 'Пси', biological_accumulation: 'Био',
  bleeding_accumulation: 'Кровотечение', combustion_accumulation: 'Горение',
  frost_accumulation: 'Мороз', reaction_to_burn: 'Реакция на ожог',
  reaction_to_tear: 'Реакция на разрыв', reaction_to_electroshock: 'Реакция на электро',
  reaction_to_chemical_burn: 'Реакция на химию'
};

// Контейнер выдерживает лимит заражения; максимальная эффективность — прямо под ним.
const DEFAULT_ACCUM_LIMIT = 10;
const ACCUM_SLACK = 2;

const SCALE = {
  heal_efficiency: 10, regeneration_bonus: 2, artefakt_heal: 0.4, health_bonus: 2,
  speed_modifier: 1.2, sprint_speed_modifier: 1.4, stamina_bonus: 15,
  stamina_regeneration_bonus: 3, max_weight_bonus: 10, bullet_dmg_factor: 10,
  explosion_dmg_factor: 8, tear_dmg_factor: 8, stopping_protection: 4
};

const MODES = {
  // Опен мир: скорость, бег, вес и выносливость важны больше лечения.
  open: { heal: 0.8, regen: 0.8, artefact: 0.15, health: 0.5, bullet: 0.7,
    speed: 1.7, sprint: 1.7, stamina: 1.7, staminaregen: 1.5, weight: 1.9 },
  // Сессионки: лечение, регенерация HP и живучесть доминируют.
  sessions: { heal: 2.1, regen: 1.6, artefact: 2.8, health: 1.9, bullet: 1.0,
    speed: 0.5, sprint: 0.5, stamina: 0.6, staminaregen: 1.5, weight: 0.25 }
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
  // additionalStats — это опционные свойства, которые пользователь выбирает сам
  // при заточке +15. Складывать их с базовыми как гарантию — ошибка.
  const all = [...(art.stats || [])];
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
  // Невыбранные цели не должны перетягивать подбор (например, вес при лечении+скорости).
  const goalWeightKeys = new Set();
  for (const g of active) {
    const keys = GOAL_TO_KEY[g] || [];
    for (const k of keys) {
      const w = k === 'heal_efficiency' ? 'heal' : k === 'regeneration_bonus' ? 'regen'
        : k === 'artefakt_heal' ? 'artefact' : k === 'health_bonus' ? 'health'
        : k === 'bullet_dmg_factor' ? 'bullet' : k === 'speed_modifier' ? 'speed'
        : k === 'sprint_speed_modifier' ? 'sprint' : k === 'stamina_bonus' ? 'stamina'
        : k === 'stamina_regeneration_bonus' ? 'staminaregen' : k === 'max_weight_bonus' ? 'weight' : null;
      if (w) goalWeightKeys.add(w);
    }
  }
  for (const w of Object.keys(out)) {
    if (w !== 'staminaregen' && !goalWeightKeys.has(w)) out[w] *= 0.4;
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

function totalsOf(picked, base = null) {
  const totals = {};
  for (const entry of picked) {
    for (const [k, v] of Object.entries(entry.profile)) totals[k] = (totals[k] || 0) + v;
  }
  if (base) for (const [k, v] of Object.entries(base)) totals[k] = (totals[k] || 0) + v;
  return totals;
}

function effectiveHealth(totals) {
  return (1 + (totals.health_bonus || 0) / 100) * (100 + (totals.bullet_dmg_factor || 0));
}

function healingIndex(totals) {
  return ((totals.regeneration_bonus || 0) + 2.5) / 5
    + (totals.artefakt_heal || 0) * (1 + (totals.heal_efficiency || 0) / 100);
}

function makeRecommendation(picked, pool, totals, w, prices, budget, limit, base = null) {
  const target = limit - 0.01;
  const problems = ACCUM_KEYS.slice(0, 7).map(k => ({ k, v: totals[k] || 0 }));
  const over = problems.filter(p => p.v > limit).sort((a, b) => b.v - a.v)[0];
  const under = problems.filter(p => p.v < target - ACCUM_SLACK).sort((a, b) => a.v - b.v)[0];

  if (!over && !under) {
    return 'Добавить от себя: все накопления прямо под лимитом — лишние контроли убраны, слоты работают на скорость и лечение.';
  }
  const p = over || under;
  const label = RU[p.k] || p.k;
  let victimIdx = 0, extreme = over ? -Infinity : Infinity;
  picked.forEach((e, i) => {
    const v = e.profile[p.k] || 0;
    if ((over && v > extreme) || (!over && v < extreme)) { extreme = v; victimIdx = i; }
  });
  const victim = picked[victimIdx];
  let best = null, bestVal = -Infinity, bestTotals = null;
  for (const c of pool) {
    if (c.art.exbo_id === victim.art.exbo_id) continue;
    const same = picked.reduce((n, e, j) => n + (j !== victimIdx && e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
    if (same >= 2) continue;
    const trial = [...picked]; trial[victimIdx] = c;
    const tt = totalsOf(trial, base);
    const nv = tt[p.k] || 0;
    // Замена имеет смысл только если новый показатель окажется у лимита.
    if (nv > limit || nv < target - ACCUM_SLACK) continue;
    const val = objective(trial, w, prices, budget, limit, base);
    if (val > bestVal) { bestVal = val; best = c; bestTotals = tt; }
  }
  if (over) {
    if (best && bestTotals) {
      return `Добавить от себя: ${label} ${round(p.v, 1)} выше лимита ${limit} — замените «${victim.name}» на «${best.name}», станет ${round(bestTotals[p.k] || 0, 1)}.`;
    }
    return `Добавить от себя: ${label} ${round(p.v, 1)} выше лимита ${limit} — замените «${victim.name}» на артефакт с меньшим накоплением.`;
  }
  if (best && bestTotals) {
    return `Добавить от себя: ${label} ${round(p.v, 1)} из ${limit} — недогруз; замените «${victim.name}» на «${best.name}», станет ${round(bestTotals[p.k] || 0, 1)} ≈ ${round(target, 2)}.`;
  }
  return `Добавить от себя: ${label} ${round(p.v, 1)} из ${limit} — доберите до ${round(target, 2)}, чтобы выжать максимум эффективности.`;
}

function objective(picked, w, prices, budget, limit = DEFAULT_ACCUM_LIMIT, base = null) {
  const totals = totalsOf(picked, base);
  const seen = new Map();
  let dupPenalty = 0;
  for (const e of picked) {
    const n = (seen.get(e.art.exbo_id) || 0) + 1;
    seen.set(e.art.exbo_id, n);
    if (n > 1) dupPenalty += 3.2 * (n - 1) * (n - 1) + (n > 2 ? 12 * (n - 2) : 0);
  }
  let cost = 0;
  const priceList = [];
  for (const e of picked) {
    const price = Number.isFinite(e.price) && e.price > 0 ? e.price : (prices?.get(e.art.exbo_id) || 0);
    cost += price;
    if (price > 0) priceList.push(price);
  }
  const overBudget = budget && cost > budget ? (cost - budget) / budget * 100 : 0;
  // Баланс цен слотов: один артефакт не должен съедать весь бюджет, а разница
  // между слотами не должна быть в десятки раз. Качество повышаем только там,
  // где его свойство реально нужно для цели.
  let priceSpreadPenalty = 0;
  if (budget > 0 && priceList.length > 1) {
    const avgSlot = budget / Math.max(1, picked.length);
    const maxPrice = Math.max(...priceList);
    const minPrice = Math.min(...priceList);
    const overSlot = Math.max(0, maxPrice - avgSlot * 2) / avgSlot;
    const ratio = minPrice > 0 ? maxPrice / minPrice : 1;
    priceSpreadPenalty = overSlot * 10 + Math.max(0, ratio - 25) * 0.2;
  }
  const noRegen = (totals.stamina_regeneration_bonus || 0) <= 0 ? 12 : 0;
  const target = limit - 0.01;
  let accumScore = 0;
  for (const k of ACCUM_KEYS.slice(0, 7)) {
    const v = totals[k] || 0;
    if (v > limit) accumScore -= (v - limit) * 30.0;     // превышение лимита недопустимо
    else if (v < -5) accumScore -= (target - ACCUM_SLACK - v) * 4.0 + (-5 - v) * 18.0; // глубокий контроль = пустой слот
    else if (v < target - ACCUM_SLACK) accumScore -= (target - ACCUM_SLACK - v) * 0.8; // недобор — подталкиваем вверх
    else accumScore += 0.5;                              // прямо у лимита — лучшее использование слота
  }
  return utility(totals, w) - 6.0 * harmOf(totals) + accumScore - dupPenalty - overBudget - priceSpreadPenalty - noRegen
    + 0.06 * effectiveHealth(totals) + 1.5 * healingIndex(totals) + 0.4 * seen.size;
}

// Заполняем слоты: несколько стартов + жадный выбор + локальные замены.
function containerBaseProfile(container) {
  const base = {};
  for (const stat of (container.stats || [])) {
    const key = shortKey(stat.name?.key || '');
    if (!key) continue;
    const v = Number(stat.value?.calculated ?? stat.value?.max ?? stat.value?.min ?? 0);
    if (!v) continue;
    base[key] = (base[key] || 0) + v;
  }
  return base;
}

function mergeTotals(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) out[k] = (out[k] || 0) + v;
  return out;
}

// Детерминированный подбор качества/заточки после выбора самих артефактов.
// Решение принимается по приросту полезности на рубль, а не «случайно».
function assignVariants(picked, variants, w, budget, container) {
  if (!(variants instanceof Map) || !picked.length) return picked;
  const byArt = new Map();
  for (const e of picked) {
    const list = variants.get(e.art.exbo_id);
    if (!list || !list.length) continue;
    byArt.set(e.art.exbo_id, list);
  }
  if (!byArt.size) return picked;
  const cheapest = list => list.reduce((a, b) => (a.price <= b.price ? a : b));
  const apply = (e, v) => { e.profile = v.profile; e.price = v.price; e.quality = v.quality; e.level = v.level; };
  const tiers = [];
  for (const list of byArt.values()) {
    for (const v of list) {
      if (!tiers.some(t => t.quality === v.quality && t.level === v.level)) tiers.push({ quality: v.quality, level: v.level });
    }
  }
  tiers.sort((a, b) => (b.quality - a.quality) || (b.level - a.level));

  if (!budget) {
    // Без бюджета: лучший вариант там, где свойство действительно нужно.
    for (const e of picked) {
      const list = byArt.get(e.art.exbo_id);
      if (!list) continue;
      const useful = list.filter(v => utility(v.profile, w) > 0);
      apply(e, useful.length ? useful.reduce((a, b) => utility(b.profile, w) > utility(a.profile, w) ? b : a) : cheapest(list));
    }
    return picked;
  }

  // Один общий уровень качества для всей сборки: цены остаются сопоставимыми.
  const costAt = tier => picked.reduce((n, e) => {
    const list = byArt.get(e.art.exbo_id);
    if (!list) return n;
    const v = list.find(x => x.quality === tier.quality && x.level === tier.level) || cheapest(list);
    return n + (Number.isFinite(v.price) && v.price > 0 ? v.price : 0);
  }, 0);
  let tier = cheapest(tiers.map(t => ({ ...t, price: 0 })));
  for (const t of tiers) { if (costAt(t) <= budget) { tier = t; break; } }

  const avgSlot = budget / Math.max(1, picked.length);
  for (const e of picked) {
    const list = byArt.get(e.art.exbo_id);
    if (!list) continue;
    let chosen = list.find(v => v.quality === tier.quality && v.level === tier.level) || cheapest(list);
    // Понижаем только бесполезный или слишком дорогой для слота вариант.
    if (utility(chosen.profile, w) <= 0 || chosen.price > avgSlot * 2) {
      const ordered = list.slice().sort((a, b) => (b.quality - a.quality) || (b.level - a.level));
      const fallback = ordered.find(v => v !== chosen && utility(v.profile, w) > 0 && v.price <= avgSlot * 2) || cheapest(list);
      chosen = fallback;
    }
    apply(e, chosen);
  }
  return picked;
}

// Жёсткая проверка лимитов: подбираем замену среди ВСЕХ артефактов/вариантов,
// а не только среди «топ-70». Если одного слотa не хватает — пробуем два.
function repairOverLimit(picked, candidates, base, limit, w, prices, budget, keepRegen) {
  const keys = ACCUM_KEYS.slice(0, 7);
  const valid = t => !keys.some(k => (t[k] || 0) > limit + 0.001);
  for (let pass = 0; pass < 10; pass++) {
    const totals = totalsOf(picked, base);
    const overKey = keys.find(k => (totals[k] || 0) > limit + 0.001);
    if (!overKey) return true;
    let victim = 0, worst = -Infinity;
    picked.forEach((e, i) => { const c = e.profile[overKey] || 0; if (c > worst) { worst = c; victim = i; } });
    let best = null, bestVal = -Infinity;
    for (const c of candidates) {
      const same = picked.reduce((n, e, j) => n + (j !== victim && e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
      if (same >= 2) continue;
      const trial = [...picked]; trial[victim] = c;
      const tt = totalsOf(trial, base);
      if (!valid(tt)) continue;
      if (keepRegen && (totals.stamina_regeneration_bonus || 0) > 0 && (tt.stamina_regeneration_bonus || 0) <= 0) continue;
      const val = objective(trial, w, prices, budget, limit, base);
      if (val > bestVal) { bestVal = val; best = { i: victim, c }; }
    }
    if (best) { picked[best.i] = best.c; continue; }

    // Не хватило одной замены — пробуем пару слотов.
    const helpers = candidates.filter(c => (c.profile[overKey] || 0) < 0)
      .sort((a, b) => (a.profile[overKey] || 0) - (b.profile[overKey] || 0)).slice(0, 30);
    let pairVal = -Infinity, pair = null;
    for (let i = 0; i < picked.length; i++) {
      for (let j = i + 1; j < picked.length; j++) {
        for (const c1 of helpers) {
          for (const c2 of helpers) {
            const trial = [...picked]; trial[i] = c1; trial[j] = c2;
            const tt = totalsOf(trial, base);
            if (!valid(tt)) continue;
            if (keepRegen && (totals.stamina_regeneration_bonus || 0) > 0 && (tt.stamina_regeneration_bonus || 0) <= 0) continue;
            const val = objective(trial, w, prices, budget, limit, base);
            if (val > pairVal) { pairVal = val; pair = { i, j, c1, c2 }; }
          }
        }
      }
    }
    if (!pair) return false;
    picked[pair.i] = pair.c1; picked[pair.j] = pair.c2;
  }
  return true;
}

// Глубокий минус накопления — потраченный впустую слот. После выбора артефактов
// подменяем виновные слоты так, чтобы накопление не уходило ниже -5.
function repairDeepNegative(picked, candidates, base, limit, w, prices, budget, keepRegen) {
  const keys = ACCUM_KEYS.slice(0, 7);
  const deepScore = t => keys.reduce((s, k) => { const v = t[k] || 0; return s + (v < -5 ? (-5 - v) : 0); }, 0);
  const ok = t => !keys.some(k => (t[k] || 0) > limit + 0.001);
  for (let pass = 0; pass < 16; pass++) {
    const totals = totalsOf(picked, base);
    const deepKeys = keys.filter(k => (totals[k] || 0) < -5.001)
      .sort((a, b) => (totals[a] || 0) - (totals[b] || 0));
    if (!deepKeys.length) return;
    const key = deepKeys[0];
    // Самый «виноватый» слот: даёт наибольший отрицательный вклад в любой deep-ключ.
    let victim = 0, worst = Infinity;
    picked.forEach((e, i) => {
      const v = deepKeys.reduce((s, k) => s + Math.min(0, e.profile[k] || 0), 0);
      if (v < worst) { worst = v; victim = i; }
    });
    let best = null, bestVal = -Infinity, bestDeep = deepScore(totals);
    for (const c of candidates) {
      const same = picked.reduce((n, e, j) => n + (j !== victim && e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
      if (same >= 2) continue;
      const trial = [...picked]; trial[victim] = c;
      const tt = totalsOf(trial, base);
      if (!ok(tt)) continue;
      if (keepRegen && (totals.stamina_regeneration_bonus || 0) > 0 && (tt.stamina_regeneration_bonus || 0) <= 0) continue;
      const ds = deepScore(tt);
      if (ds > bestDeep - 0.001) continue; // не ухудшаем общий deep-минус
      const val = objective(trial, w, prices, budget, limit, base) - ds * 8;
      if (val > bestVal) { bestVal = val; best = { i: victim, c, ds }; }
    }
    if (best) { picked[best.i] = best.c; continue; }

    // Пара слотов: берём помощников, которые подтягивают любой deep-ключ вверх.
    const helperScore = c => deepKeys.reduce((s, k) => s + Math.max(0, c.profile[k] || 0), 0);
    const helpers = candidates.filter(c => helperScore(c) > 0)
      .sort((a, b) => helperScore(b) - helperScore(a)).slice(0, 35);
    let pairVal = -Infinity, pair = null;
    for (let i = 0; i < picked.length; i++) {
      for (let j = i + 1; j < picked.length; j++) {
        for (const c1 of helpers) {
          for (const c2 of helpers) {
            const trial = [...picked]; trial[i] = c1; trial[j] = c2;
            const tt = totalsOf(trial, base);
            if (!ok(tt)) continue;
            if (keepRegen && (totals.stamina_regeneration_bonus || 0) > 0 && (tt.stamina_regeneration_bonus || 0) <= 0) continue;
            const ds = deepScore(tt);
            if (ds > bestDeep - 0.001) continue;
            const val = objective(trial, w, prices, budget, limit, base) - ds * 8;
            if (val > pairVal) { pairVal = val; pair = { i, j, c1, c2, ds }; }
          }
        }
      }
    }
    if (pair) { picked[pair.i] = pair.c1; picked[pair.j] = pair.c2; continue; }
    return;
  }
}

function buildForContainer(artifacts, container, opts, mode, goals, prices, budget) {
  const cap = Math.max(1, Number(container.capacity) || 4);
  const limit = Number(opts.contaminationLimit) || DEFAULT_ACCUM_LIMIT;
  const w = weightsFor(mode, goals);
  const base = containerBaseProfile(container);
  // Варианты качества/заточки подбираются individually per artifact: в opts.variants
  // лежит Map<exbo_id, [{profile, price, quality, level}]>. Без него — один вариант.
  const variants = opts.variants instanceof Map ? opts.variants : null;
  // При выборе самих артефактов цена не мешает: сильный артефакт важнее дешёвого.
  const searchBudget = variants ? 0 : budget;
  const candidates = artifacts
    .filter(a => Array.isArray(a.stats) && a.stats.length > 0)
    .flatMap(art => {
      const list = variants?.get(art.exbo_id);
      if (list && list.length) {
        // Артефакт выбираем по стабильному «среднему» качеству, чтобы цена
        // отдельного варианта не влияла на выбор самого артефакта.
        // Артефакты выбираем по максимальному качеству и пользе, а не по цене:
        // дешёвые слабые артефакты не должны вытеснять сильные.
        const ref = list.slice().sort((a, b) => (b.quality - a.quality) || (b.level - a.level))[0];
        return [{
          art,
          profile: artifactProfile(art, {
            ...opts, quality: ref.quality, level: ref.level, effectiveness: container.effectiveness ?? 100
          }),
          name: art.name?.lines?.ru || art.name?.lines?.en || art.exbo_id,
          price: 0, // цена учитывается на этапе назначения качества, не при выборе артефакта
          quality: ref.quality, level: ref.level
        }];
      }
      const profile = artifactProfile(art, { ...opts, effectiveness: container.effectiveness ?? 100 });
      return [{
        art, profile, name: art.name?.lines?.ru || art.name?.lines?.en || art.exbo_id,
        price: prices?.get(art.exbo_id) || 0,
        quality: opts.quality ?? 145, level: opts.level ?? 15
      }];
    })
    // Не отбрасываем дорогие артефакты заранее: бюджет учитывается по сумме сборки
    // в objective(), иначе при малом бюджете не остаётся ни одного кандидата.
    .sort((a, b) => utility(b.profile, w) - utility(a.profile, w));

  if (!candidates.length) return null;

  const poolMap = new Map();
  for (const c of candidates.slice(0, 70)) poolMap.set(`${c.art.exbo_id}|${c.quality}|${c.level}`, c);
  // Контр-артефакты часто имеют низкую "полезность", но критичны для баланса —
  // добавляем лучших по каждому виду накопления отдельно.
  for (const k of ACCUM_KEYS) {
    const byCounter = [...candidates].sort((a, b) => (a.profile[k] || 0) - (b.profile[k] || 0));
    for (const c of byCounter.slice(0, 6)) poolMap.set(`${c.art.exbo_id}|${c.quality}|${c.level}`, c);
  }
  // Артефакты с малой, но обязательной регенерацией тоже могут быть вне топ-70.
  const byRegen = [...candidates]
    .filter(c => (c.profile.stamina_regeneration_bonus || 0) > 0)
    .sort((a, b) => (b.profile.stamina_regeneration_bonus || 0) - (a.profile.stamina_regeneration_bonus || 0));
  for (const c of byRegen.slice(0, 8)) poolMap.set(`${c.art.exbo_id}|${c.quality}|${c.level}`, c);
  const pool = [...poolMap.values()];
  const allCandidates = artifacts.filter(a => Array.isArray(a.stats) && a.stats.length).flatMap(art => {
    const list = variants?.get(art.exbo_id);
    const name = art.name?.lines?.ru || art.name?.lines?.en || art.exbo_id;
    if (list && list.length) {
      return list.map(v => ({
        art, name,
        profile: artifactProfile(art, { ...opts, quality: v.quality, level: v.level, effectiveness: container.effectiveness ?? 100 }),
        price: v.price || 0, quality: v.quality, level: v.level
      }));
    }
    return [{
      art, name,
      profile: artifactProfile(art, { ...opts, effectiveness: container.effectiveness ?? 100 }),
      price: prices?.get(art.exbo_id) || 0, quality: opts.quality ?? 145, level: opts.level ?? 15
    }];
  });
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
        const gain = objective(trial, w, prices, searchBudget, limit, base);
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
        const current = objective(picked, w, prices, searchBudget, limit, base);
        let bestC = null, bestVal = current;
        for (const c of pool) {
          // Замена не должна создать третий экземпляр того же артефакта.
          const sameElsewhere = picked.reduce((n, e, j) => n + (j !== i && e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
          if (sameElsewhere >= 2) continue;
          const trial = [...picked]; trial[i] = c;
          const val = objective(trial, w, prices, searchBudget, limit, base);
          if (val > bestVal + 1e-9) { bestVal = val; bestC = c; }
        }
        if (bestC) { picked[i] = bestC; changed = true; }
      }
      if (!changed) break;
    }
    const score = objective(picked, w, prices, searchBudget, limit, base);
    if (!best || score > best.score) best = { picked, score };
  }

  best.picked = assignVariants(best.picked, variants, w, budget, container);
  let totals = mergeTotals(totalsOf(best.picked), base);
  repairOverLimit(best.picked, allCandidates, base, limit, w, prices, searchBudget, false);
  // Обязательное условие: регенерация выносливости должна быть в каждой сборке.
  if ((totals.stamina_regeneration_bonus || 0) <= 0) {
    const regenPool = pool.filter(c => (c.profile.stamina_regeneration_bonus || 0) > 0)
      .sort((a, b) => utility(b.profile, w) - utility(a.profile, w));
    if (regenPool.length) {
      let worst = 0, worstValue = Infinity;
      best.picked.forEach((e, i) => {
        const v = utility(e.profile, w);
        if (v < worstValue) { worstValue = v; worst = i; }
      });
      best.picked[worst] = regenPool[0];
      totals = totalsOf(best.picked, base);
    }
  }
  repairOverLimit(best.picked, allCandidates, base, limit, w, prices, searchBudget, true);
  // После починки слотов заново применяем сбалансированный уровень качества.
  best.picked = assignVariants(best.picked, variants, w, budget, container);
  repairOverLimit(best.picked, allCandidates, base, limit, w, prices, budget, true);
  repairDeepNegative(best.picked, allCandidates, base, limit, w, prices, budget, true);
  // Если глубокий минус остался (сложный конфликт накоплений) — пересобираем
  // жадно, оптимизируя одновременно цель и отсутствие глубокого контроля.
  {
    const keys7 = ACCUM_KEYS.slice(0, 7);
    const deepScore = t => keys7.reduce((s, k) => { const v = t[k] || 0; return s + (v < -5 ? (-5 - v) : 0); }, 0);
    let tt = totalsOf(best.picked, base);
    if (deepScore(tt) > 0.01) {
      const rebuilt = [];
      for (let i = 0; i < cap; i++) {
        let pick = null, pickVal = -Infinity;
        for (const c of allCandidates) {
          const same = rebuilt.reduce((n, e) => n + (e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
          if (same >= 2) continue;
          const trial = [...rebuilt, c];
          const t = totalsOf(trial, base);
          if (keys7.some(k => (t[k] || 0) > limit + 0.001)) continue;
          const val = objective(trial, w, prices, budget, limit, base) - deepScore(t) * 25;
          if (val > pickVal) { pickVal = val; pick = c; }
        }
        if (!pick) {
          for (const c of allCandidates) {
            const same = rebuilt.reduce((n, e) => n + (e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
            if (same >= 2) continue;
            const trial = [...rebuilt, c];
            const t = totalsOf(trial, base);
            const val = objective(trial, w, prices, budget, limit, base) - deepScore(t) * 25;
            if (val > pickVal) { pickVal = val; pick = c; }
          }
        }
        if (pick) rebuilt.push(pick);
      }
      if (rebuilt.length === cap) {
        repairOverLimit(rebuilt, allCandidates, base, limit, w, prices, budget, false);
        repairDeepNegative(rebuilt, allCandidates, base, limit, w, prices, budget, false);
        const rebuiltScore = objective(rebuilt, w, prices, budget, limit, base) - deepScore(totalsOf(rebuilt, base)) * 25;
        const oldScore = objective(best.picked, w, prices, budget, limit, base) - deepScore(totalsOf(best.picked, base)) * 25;
        if (rebuiltScore > oldScore) best.picked = rebuilt;
      }
    }
  }
  totals = totalsOf(best.picked, base);

  const warnings = [];
  if ((totals.stamina_regeneration_bonus || 0) <= 0) warnings.push('Нет восстановления выносливости — обязательное условие не выполнено.');
  const accumBalance = [];
  for (const k of ACCUM_KEYS.slice(0, 7)) {
    const v = totals[k] || 0;
    if (Math.abs(v) < 0.01) continue;
    const status = v > limit ? 'over' : v >= limit - 0.01 - ACCUM_SLACK ? 'limit' : 'under';
    accumBalance.push({ key: RU[k] || k, value: round(v, 2), limit, target: round(limit - 0.01, 2), status });
    if (v > limit) warnings.push(`${RU[k] || k}: ${round(v, 1)} выше лимита ${limit} — сборка невалидна, попробуйте другой контейнер.`);
    else if (v < -5) warnings.push(`${RU[k] || k}: ${round(v, 1)} — избыточный контроль, слот можно отдать под цель.`);
  }
  for (const e of best.picked) {
    if ((e.profile.health_bonus || 0) < 0) warnings.push(`${e.name}: минус живучесть.`);
    if ((e.profile.heal_efficiency || 0) < 0) warnings.push(`${e.name}: минус эффективность лечения.`);
  }
  if (budget && prices && prices.size) {
    const cost = best.picked.reduce((s, e) => s + (Number.isFinite(e.price) && e.price > 0 ? e.price : (prices.get(e.art.exbo_id) || 0)), 0);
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
      quality: e.quality ?? opts.quality ?? 145,
      level: e.level ?? opts.level ?? 15,
      profile: e.profile,
      stats: explain(e.profile),
      why: reason(e.profile, w, goals)
    })),
    totals: prettyTotals(totals),
    rawTotals: totals,
    effectiveHealth: round(effectiveHealth(totals), 1),
    healingIndex: round(healingIndex(totals), 2),
    cost: best.picked.reduce((s, e) => s + (Number.isFinite(e.price) && e.price > 0 ? e.price : (prices?.get(e.art.exbo_id) || 0)), 0),
    totalPrice: formatPrice(best.picked.reduce((s, e) => s + (Number.isFinite(e.price) && e.price > 0 ? e.price : (prices?.get(e.art.exbo_id) || 0)), 0)),
    warnings,
    accumBalance,
    recommendation: makeRecommendation(best.picked, pool, totals, w, prices, searchBudget, limit, base),
    score: round(best.score, 3)
  };
}

function explain(profile, limit = 4) {
  return Object.entries(profile)
    .filter(([k, v]) => (TARGET_KEYS.includes(k) && Math.abs(v) > 0.01) || (ACCUM_KEYS.includes(k) && Math.abs(v) > 0.1))
    .sort((a, b) => Math.abs(b[1]) / (SCALE[shortKey(b[0])] || 5) - Math.abs(a[1]) / (SCALE[shortKey(a[0])] || 5))
    .slice(0, limit)
    .map(([k, v]) => ({
      key: ACCUM_KEYS.includes(k) ? `${RU[k] || k}${v < 0 ? ' (контроль)' : ' (накопление)'}` : (RU[k] || k),
      value: round(v, 2),
      good: ACCUM_KEYS.includes(k) ? v < 0 : v > 0
    }));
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
  return parts.join(' · ') || 'универсальный выбор';
}

function prettyTotals(totals) {
  const out = {};
  for (const k of [...TARGET_KEYS, ...ACCUM_KEYS]) {
    const v = totals[k];
    if (v !== undefined && Math.abs(v) > 0.001) {
      const label = ACCUM_KEYS.includes(k) ? `${RU[k] || k}${v < 0 ? ' (контроль)' : ' (накопление)'}` : (RU[k] || k);
      out[label] = round(v, 2);
    }
  }
  return out;
}

function formatPrice(v) {
  if (!v) return 'н/д';
  if (v >= 1e9) return `${round(v / 1e9, 1)} млрд`;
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
  fetchData, fetchPrices, buildForContainer, assignVariants, artifactProfile, calcStat, weightsFor,
  formatPrice, round, RU, TARGET_KEYS, ACCUM_KEYS,
  __internals: {
    containerBaseProfile, totalsOf, objective, makeRecommendation, explain, reason,
    prettyTotals, effectiveHealth, healingIndex, shortKey, harmOf, utility, keyWeight,
    DEFAULT_ACCUM_LIMIT, ACCUM_SLACK, SCALE, MODES, GOAL_TO_KEY
  }
};
