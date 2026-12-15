'use strict';

// 「Добавить от себя」 — послание пользователя ИИ, которое должно изменить сборку.
// Поддерживаются конкретные команды (замени/добавь/убери) и общие просьбы —
// они уходят в LLM как контекст. Все изменения проходят проверку ограничений.

const engine = require('./build-engine');
const I = engine.__internals;

function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[«»"'`.,;:!?()\[\]{}<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchArtifact(text, artifacts) {
  const q = norm(text);
  if (!q) return null;
  let best = null;
  for (const a of artifacts) {
    const names = [a.exbo_id, a.name?.lines?.ru, a.name?.lines?.en].filter(Boolean).map(norm);
    if (!names.length) continue;
    const score = names.reduce((m, n) => {
      if (n === q) return Math.max(m, 3);
      if (n.includes(q) || q.includes(n)) return Math.max(m, 2);
      const words = n.split(' ').filter(w => w.length > 2);
      if (words.some(w => q.includes(w))) return Math.max(m, 1);
      return m;
    }, 0);
    if (score > 0 && (!best || score > best.score)) best = { art: a, score };
  }
  return best ? best.art : null;
}

function findSlot(picked, text) {
  const q = norm(text);
  if (!q) return -1;
  let best = -1, bestScore = 0;
  picked.forEach((e, i) => {
    const n = norm(e.name);
    let score = 0;
    if (n === q) score = 3;
    else if (n.includes(q) || q.includes(n)) score = 2;
    else if (n.split(' ').some(w => w.length > 2 && q.includes(w))) score = 1;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

function parseInstruction(text, artifacts) {
  const raw = String(text || '').trim();
  const actions = [];
  if (!raw) return { raw, actions, focusGoal: null };

  // замени X на Y / вместо X поставь Y
  let m = raw.match(/(?:замени|заменить|поменяй|поменять)\s+(.+?)\s+(?:на|с)\s+(.+)/i);
  if (m) {
    const from = matchArtifact(m[1], artifacts), to = matchArtifact(m[2], artifacts);
    if (from && to) actions.push({ type: 'replace', from, to });
    else actions.push({ type: 'unresolved', text: `не нашёл артефакт для «${m[1]} → ${m[2]}»` });
  } else {
    m = raw.match(/вместо\s+(.+?)\s+(?:поставь|поставьте|добавь|возьми)\s+(.+)/i);
    if (m) {
      const from = matchArtifact(m[1], artifacts), to = matchArtifact(m[2], artifacts);
      if (from && to) actions.push({ type: 'replace', from, to });
      else actions.push({ type: 'unresolved', text: `не нашёл артефакт для «${m[1]} → ${m[2]}»` });
    }
  }

  if (!actions.length) {
    m = raw.match(/(?:добавь|добавить|поставь|поставьте|вставь|возьми)\s+(?:артефакт\s+)?(.+)/i);
    if (m) {
      const to = matchArtifact(m[1], artifacts);
      if (to) actions.push({ type: 'add', to });
      else actions.push({ type: 'unresolved', text: `не нашёл артефакт «${m[1]}»` });
    }
  }

  if (!actions.length) {
    m = raw.match(/(?:убери|убрать|не ставь|не используй|не бери|уберём)\s+(.+)/i);
    if (m) {
      const from = matchArtifact(m[1], artifacts);
      if (from) actions.push({ type: 'remove', from });
      else actions.push({ type: 'unresolved', text: `не нашёл артефакт «${m[1]}»` });
    }
  }

  const focusMap = {
    лечен: 'healing', лечение: 'healing', исцел: 'healing',
    скорость: 'speed', скорост: 'speed', бег: 'speed', бега: 'speed', спринт: 'speed',
    вынослив: 'stamina', живучесть: 'health', живуч: 'health', выжив: 'health',
    вес: 'weight', перенос: 'weight', комфорт: 'weight'
  };
  let focusGoal = null, focusPos = Infinity;
  for (const [key, goal] of Object.entries(focusMap)) {
    const pos = raw.toLowerCase().indexOf(key);
    if (pos >= 0 && pos < focusPos) { focusPos = pos; focusGoal = goal; }
  }
  return { raw, actions, focusGoal };
}

function makeCandidates(artifacts, opts, container) {
  const variants = opts.variants instanceof Map ? opts.variants : null;
  return artifacts.filter(a => Array.isArray(a.stats) && a.stats.length).flatMap(art => {
    const list = variants?.get(art.exbo_id);
    if (list && list.length) {
      return list.map(v => ({
        art,
        profile: engine.artifactProfile(art, {
          ...opts, quality: v.quality, level: v.level, effectiveness: container.effectiveness ?? 100
        }),
        name: art.name?.lines?.ru || art.name?.lines?.en || art.exbo_id,
        price: v.price || 0, quality: v.quality, level: v.level
      }));
    }
    return [{
      art,
      profile: engine.artifactProfile(art, { ...opts, effectiveness: container.effectiveness ?? 100 }),
      name: art.name?.lines?.ru || art.name?.lines?.en || art.exbo_id,
      price: 0, quality: opts.quality ?? 145, level: opts.level ?? 15
    }];
  });
}

function chooseVariant(list, original, w) {
  if (!list || !list.length) return null;
  if (original) {
    const exact = list.find(v => v.quality === original.quality && v.level === original.level);
    if (exact) return exact;
  }
  return list.slice().sort((a, b) => I.utility(b.profile, w) - I.utility(a.profile, w))[0];
}

function rebuild(picked, candidates, container, opts, mode, goals, prices, budget, original) {
  const limit = Number(opts.contaminationLimit) || I.DEFAULT_ACCUM_LIMIT;
  const w = engine.weightsFor(mode, goals);
  const base = I.containerBaseProfile(container);
  const scoreOf = p => I.objective(p, w, prices, budget, limit, base);

  // Жёсткая проверка: накопления не выше лимита.
  for (let pass = 0; pass < 6; pass++) {
    const totals = I.totalsOf(picked, base);
    const overKey = engine.ACCUM_KEYS.slice(0, 7).find(k => (totals[k] || 0) > limit + 0.001);
    if (!overKey) break;
    let victim = 0, worst = -Infinity;
    picked.forEach((e, i) => { const v = e.profile[overKey] || 0; if (v > worst) { worst = v; victim = i; } });
    let repl = null, bestVal = -Infinity;
    for (const c of candidates) {
      const same = picked.reduce((n, e, j) => n + (j !== victim && e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
      if (same >= 2) continue;
      const trial = [...picked]; trial[victim] = c;
      if ((I.totalsOf(trial, base)[overKey] || 0) > limit + 0.001) continue;
      const val = scoreOf(trial);
      if (val > bestVal) { bestVal = val; repl = c; }
    }
    if (!repl) break;
    picked[victim] = repl;
  }

  // Обязательная регенерация выносливости.
  let totals = I.totalsOf(picked, base);
  if ((totals.stamina_regeneration_bonus || 0) <= 0) {
    const pool = candidates.filter(c => (c.profile.stamina_regeneration_bonus || 0) > 0);
    if (pool.length) {
      let victim = 0, worst = Infinity;
      picked.forEach((e, i) => { const v = I.utility(e.profile, w); if (v < worst) { worst = v; victim = i; } });
      picked[victim] = pool.slice().sort((a, b) => I.utility(b.profile, w) - I.utility(a.profile, w))[0];
      totals = I.totalsOf(picked, base);
    }
  }

  const warnings = [];
  if ((totals.stamina_regeneration_bonus || 0) <= 0) warnings.push('Нет восстановления выносливости — обязательное условие не выполнено.');
  const accumBalance = [];
  for (const k of engine.ACCUM_KEYS.slice(0, 7)) {
    const v = totals[k] || 0;
    if (Math.abs(v) < 0.01) continue;
    const status = v > limit ? 'over' : v >= limit - 0.01 - I.ACCUM_SLACK ? 'limit' : 'under';
    accumBalance.push({ key: engine.RU[k] || k, value: engine.round(v, 2), limit, target: engine.round(limit - 0.01, 2), status });
    if (v > limit) warnings.push(`${engine.RU[k] || k}: ${engine.round(v, 1)} выше лимита ${limit} — нужен контр-артефакт.`);
    else if (v < 0) warnings.push(`${engine.RU[k] || k}: ${engine.round(v, 1)} — избыточный контроль, слот можно отдать под цель.`);
  }
  const cost = picked.reduce((s, e) => s + (Number.isFinite(e.price) && e.price > 0 ? e.price : (prices?.get(e.art.exbo_id) || 0)), 0);
  if (budget && prices && prices.size && cost > budget) warnings.push(`Бюджет превышен: ${engine.formatPrice(cost)} > ${engine.formatPrice(budget)}.`);

  return {
    ...original,
    container: { ...original.container, protection: container.protection ?? 0 },
    slots: picked.map((e, i) => ({
      index: i + 1, exbo_id: e.art.exbo_id, name: e.name, price: e.price || null,
      quality: e.quality ?? opts.quality ?? 145, level: e.level ?? opts.level ?? 15,
      profile: e.profile, stats: I.explain(e.profile), why: I.reason(e.profile, w, goals)
    })),
    totals: I.prettyTotals(totals),
    rawTotals: totals,
    effectiveHealth: engine.round(I.effectiveHealth(totals), 1),
    healingIndex: engine.round(I.healingIndex(totals), 2),
    cost,
    totalPrice: engine.formatPrice(cost),
    warnings,
    accumBalance,
    recommendation: I.makeRecommendation(picked, candidates, totals, w, prices, budget, limit, base),
    score: engine.round(scoreOf(picked), 3)
  };
}

function applyInstruction(build, artifacts, container, opts, mode, goals, prices, budget, text) {
  const parsed = parseInstruction(text, artifacts);
  const result = {
    build,
    applied: [],
    unresolved: parsed.actions.filter(a => a.type === 'unresolved').map(a => a.text),
    focusGoal: parsed.focusGoal,
    understood: false,
    message: ''
  };
  if (!build || !build.slots) return result;
  const concrete = parsed.actions.filter(a => a.type !== 'unresolved');
  if (!concrete.length) {
    result.message = parsed.raw
      ? 'ИИ получил послание и учёл его в рекомендации: ' + parsed.raw
      : '';
    return result;
  }

  const candidates = makeCandidates(artifacts, opts, container);
  const byId = new Map();
  for (const c of candidates) { if (!byId.has(c.art.exbo_id)) byId.set(c.art.exbo_id, []); byId.get(c.art.exbo_id).push(c); }
  let picked = build.slots.map(s => {
    const art = artifacts.find(a => a.exbo_id === s.exbo_id);
    return {
      art: art || { exbo_id: s.exbo_id, name: { lines: { ru: s.name } }, stats: [] },
      profile: s.profile || (art ? engine.artifactProfile(art, { ...opts, effectiveness: container.effectiveness ?? 100 }) : {}),
      name: s.name,
      price: s.price || 0,
      quality: s.quality, level: s.level
    };
  });

  for (const action of concrete) {
    if (action.type === 'replace') {
      const idx = findSlot(picked, action.from.name?.lines?.ru || action.from.exbo_id);
      const w0 = engine.weightsFor(mode, goals);
      const repl = chooseVariant(byId.get(action.to.exbo_id), picked[idx], w0);
      if (idx >= 0 && repl) {
        const old = picked[idx].name;
        picked[idx] = { ...repl, price: repl.price || picked[idx].price };
        result.applied.push(`заменил «${old}» на «${repl.name}»`);
        result.understood = true;
      } else result.unresolved.push(`не смог заменить «${action.from.exbo_id}» на «${action.to.exbo_id}»`);
    } else if (action.type === 'add') {
      const w = engine.weightsFor(mode, goals);
      const repl = chooseVariant(byId.get(action.to.exbo_id), null, w);
      if (repl) {
        let victim = 0, worst = Infinity;
        picked.forEach((e, i) => { const v = I.utility(e.profile, w); if (v < worst) { worst = v; victim = i; } });
        const old = picked[victim].name;
        picked[victim] = { ...repl, price: picked[victim].price };
        result.applied.push(`добавил «${repl.name}» вместо «${old}»`);
        result.understood = true;
      }
    } else if (action.type === 'remove') {
      const fromId = action.from.exbo_id;
      const fromName = norm(action.from.name?.lines?.ru || fromId);
      const idxs = [];
      picked.forEach((e, i) => {
        const n = norm(e.name);
        if (e.art.exbo_id === fromId || n === fromName || (fromName.length > 2 && n.includes(fromName))) idxs.push(i);
      });
      if (!idxs.length) result.unresolved.push(`«${fromId}» не было в сборке`);
      // Удаляем все вхождения, начиная с последнего, чтобы индексы не смещались.
      for (const idx of idxs.slice().reverse()) {
        const w = engine.weightsFor(mode, goals);
        const old = picked[idx].name;
        let repl = null, bestVal = -Infinity;
        for (const c of candidates) {
          if (c.art.exbo_id === fromId) continue;
          const same = picked.reduce((n, e, j) => n + (j !== idx && e.art.exbo_id === c.art.exbo_id ? 1 : 0), 0);
          if (same >= 2) continue;
          const trial = [...picked]; trial[idx] = c;
          const val = I.objective(trial, w, prices, budget, Number(opts.contaminationLimit) || I.DEFAULT_ACCUM_LIMIT, I.containerBaseProfile(container));
          if (val > bestVal) { bestVal = val; repl = c; }
        }
        if (repl) { picked[idx] = { ...repl, price: picked[idx].price }; result.applied.push(`убрал «${old}», поставил «${repl.name}»`); result.understood = true; }
        else { picked.splice(idx, 1); result.applied.push(`убрал «${old}»`); result.understood = true; }
      }
    }
  }

  if (!result.understood) {
    result.message = result.unresolved.length ? result.unresolved.join('; ') : 'ИИ не распознал команду в послании.';
    return result;
  }

  const rebuilt = rebuild(picked, candidates, container, opts, mode, goals, prices, budget, build);
  result.build = rebuilt;
  result.message = 'ИИ изменил сборку: ' + result.applied.join('; ')
    + (result.unresolved.length ? '. Не удалось: ' + result.unresolved.join('; ') : '')
    + (parsed.focusGoal ? '. Учёт цели: ' + parsed.focusGoal : '');
  return result;
}

module.exports = { parseInstruction, applyInstruction, matchArtifact, findSlot, norm };
