'use strict';

const $ = (id) => document.getElementById(id);
const state = { settings: {}, containers: [], lastText: '' };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtPrice(v) {
  if (!v) return 'н/д';
  if (v >= 1e9) return (Math.round(v / 1e8) / 10) + ' млрд ₽';
  if (v >= 1e6) return (Math.round(v / 1e4) / 100) + ' млн ₽';
  if (v >= 1e3) return Math.round(v / 1e3) + ' тыс. ₽';
  return Math.round(v) + ' ₽';
}

function setBadge(text, ok) {
  const b = $('routerBadge');
  b.textContent = text;
  b.className = 'badge ' + (ok ? 'good' : 'warn');
}

function applyTheme(theme) {
  document.body.classList.toggle('dark', theme === 'dark');
}

async function loadSettings() {
  try {
    state.settings = await window.forge.settingsGet();
  } catch (_) {
    state.settings = { theme: 'dark', quality: 145, level: 15, autoQuality: true };
  }
  applyTheme(state.settings.theme || 'dark');
  $('quality').value = state.settings.quality || 145;
  $('level').value = state.settings.level || 15;
  $('autoQuality').checked = state.settings.autoQuality !== false;
  syncAuto();
}

function syncAuto() {
  const auto = $('autoQuality').checked;
  $('quality').disabled = auto;
  $('level').disabled = auto;
}

async function refreshBadge() {
  setBadge('9Router: проверка…', false);
  try {
    const d = await window.forge.routerDetect();
    if (d.running) {
      const m = await window.forge.routerModels();
      if (m.ok) {
        setBadge(m.modelAvailable ? '9Router: готов (' + m.model + ')' : '9Router: работает, модель не найдена', !!m.modelAvailable);
        return;
      }
      setBadge('9Router: сервер есть, API не ответил', false);
      return;
    }
    setBadge(d.nodeExists ? '9Router: найден, не запущен' : '9Router: не найден', false);
  } catch (e) {
    setBadge('9Router: ошибка проверки', false);
  }
}

async function runSetup() {
  const status = $('setupStatus');
  const btn = $('autoSetupBtn');
  btn.disabled = true;
  try {
    status.textContent = 'Шаг 1/3: ищу 9Router и ключ…';
    const detected = await window.forge.routerDetect();
    if (!detected.running) {
      status.textContent = 'Шаг 2/3: запускаю сервер 9Router…';
      const started = await window.forge.routerStart();
      if (!started.ok) {
        status.textContent = started.error || 'Не удалось запустить 9Router. Установите 9Router и нажмите ещё раз.';
        return;
      }
    } else {
      status.textContent = 'Шаг 2/3: сервер уже запущен.';
    }
    status.textContent = 'Шаг 3/3: проверяю модель IceMan Free…';
    const models = await window.forge.routerModels();
    if (!models.ok) {
      status.textContent = 'Сервер ответил, но модели не получены: ' + (models.error || 'ошибка') + '. Проверьте подключение аккаунта в 9Router.';
      return;
    }
    status.textContent = models.modelAvailable
      ? 'Готово. Модель oc/iceman-free доступна. Можно подбирать сборки.'
      : 'Сервер работает, но oc/iceman-free не найден в списке (доступно ' + models.count + '). Проверьте провайдер OpenCode в 9Router.';
    await window.forge.settingsSave({ onboarded: true });
    $('setupCard').classList.add('hidden');
  } catch (e) {
    status.textContent = 'Ошибка: ' + (e && e.message ? e.message : e);
  } finally {
    btn.disabled = false;
    await refreshBadge();
  }
}

async function loadContainers() {
  const box = $('containers');
  box.innerHTML = '<span class="muted">Загружаем список…</span>';
  try {
    const data = await window.forge.dataFetch();
    state.containers = Array.isArray(data.containers) ? data.containers : [];
    if (!state.containers.length) {
      box.innerHTML = '<span class="muted">Контейнеры не найдены.</span>';
      return;
    }
    box.innerHTML = state.containers.map((c) => {
      const name = c.name || c.exbo_id;
      const prot = c.protection != null ? ' · защита ' + (Math.round(c.protection * 10) / 10) : '';
      const meta = (c.capacity || 0) + ' сл.' + prot;
      return '<label class="container-item">'
        + '<input type="checkbox" value="' + esc(c.exbo_id) + '">'
        + '<span class="name">' + esc(name) + '</span>'
        + '<span class="meta">' + esc(meta) + '</span>'
        + '</label>';
    }).join('');
  } catch (e) {
    box.innerHTML = '<span class="error">Не удалось загрузить контейнеры: ' + esc(e && e.message ? e.message : e) + '</span>';
  }
}

function selectedGoals() {
  return [...document.querySelectorAll('.goals input:checked')].map((i) => i.value);
}
function selectedContainers() {
  return [...document.querySelectorAll('#containers input:checked')].map((i) => i.value);
}

function renderBuild(r) {
  const mode = r.mode === 'open' ? 'Опен мир' : 'Сессионки';
  const slots = (r.slots || []).map((s) => {
    const statLines = (s.stats || []).map((x) => (x.good ? '+ ' : '- ') + x.key + ' ' + (x.value > 0 ? '+' : '') + x.value).join('\n');
    return '<div class="slot">'
      + '<div class="name">' + s.index + '. ' + esc(s.name) + '</div>'
      + '<div class="price">Q' + esc(s.quality || 145) + '% · +' + esc(s.level || 15) + ' · ' + esc(s.price ? fmtPrice(s.price) : 'н/д') + '</div>'
      + '<div class="stats">' + (s.why ? esc(s.why) + '\n' : '') + esc(statLines) + '</div>'
      + '</div>';
  }).join('');

  const totals = Object.entries(r.totals || {}).map(([k, v]) => {
    const num = parseFloat(v);
    const bad = k.includes('(накопление)') && num > 0;
    const good = !bad && !k.includes('(накопление)') && !k.includes('(контроль)') && num > 0;
    return '<span class="pill ' + (bad ? 'bad' : good ? 'good' : '') + '">' + esc(k) + ': ' + (num > 0 ? '+' : '') + v + '</span>';
  }).join('');

  const limit = (r.accumBalance && r.accumBalance[0] && r.accumBalance[0].limit) || 10;
  const balance = (r.accumBalance && r.accumBalance.length)
    ? '<div class="balance"><div class="balance-title">Баланс заражений (лимит ' + limit + ', цель ' + (limit - 0.01).toFixed(2) + ')</div>'
      + r.accumBalance.map((b) => {
        const pct = Math.min(100, Math.max(0, (Math.max(0, b.value) / (limit * 1.25)) * 100));
        return '<div class="balance-row"><span>' + esc(b.key) + '</span>'
          + '<div class="bar ' + esc(b.status) + '"><i style="width:' + pct + '%"></i><span style="left:' + (100 / 1.25) + '%"></span></div>'
          + '<span class="balance-value">' + b.value + ' / ' + limit + '</span></div>';
      }).join('') + '</div>'
    : '';

  const warnings = (r.warnings || []).filter((w) => !/избыточный контроль/.test(w));
  const warnHtml = warnings.length ? '<div class="warnings">' + warnings.map((w) => '<div class="warning">⚠ ' + esc(w) + '</div>').join('') + '</div>' : '';
  const recText = r.recommendation ? String(r.recommendation).replace(/^Добавить от себя:\s*/, '') : '';
  const tweakMsg = r.instructionResult && r.instructionResult.raw ? r.instructionResult.message : '';
  const recHtml = (recText ? '<div class="suggest"><strong>Совет ИИ по балансу</strong>' + esc(recText) + '</div>' : '')
    + (tweakMsg ? '<div class="suggest tweak"><strong>Добавить от себя — ИИ выполнил</strong>' + esc(tweakMsg) + '</div>' : '');
  return '<div class="build">'
    + '<div class="build-head"><div><h3>' + esc(mode) + ' · ' + esc(r.container.name) + '</h3>'
    + '<div class="meta">' + esc(r.container.capacity) + ' слотов · защита ' + (Math.round((r.container.protection || 0) * 10) / 10)
    + ' · эфф. ' + Math.round(r.container.effectiveness || 100) + '% · HP* ' + esc(r.effectiveHealth)
    + ' · лечение ' + esc(r.healingIndex) + ' · цена ' + esc(r.totalPrice || fmtPrice(r.cost)) + '</div></div>'
    + '<div class="score">оценка ' + esc(r.score) + '</div></div>'
    + '<div class="slots">' + slots + '</div>'
    + '<div class="totals">' + totals + '</div>'
    + balance + warnHtml + recHtml
    + '</div>';
}

async function build() {
  const error = $('error');
  const results = $('results');
  const advice = $('advice');
  const recBox = $('recommendations');
  error.textContent = '';
  advice.classList.add('hidden');
  recBox.classList.add('hidden');

  const containers = selectedContainers();
  if (!containers.length) { error.textContent = 'Выберите хотя бы один контейнер.'; return; }
  const goals = selectedGoals();
  if (!goals.length) { error.textContent = 'Выберите хотя бы одну цель.'; return; }

  const budget = Number($('budget').value) || 0;
  const mode = $('mode').value;
  const modes = mode === 'both' ? ['open', 'sessions'] : [mode];
  const auto = $('autoQuality').checked;

  const btn = $('buildBtn');
  btn.disabled = true;
  btn.textContent = 'Считаю…';
  results.innerHTML = '<div class="empty">Загружаю артефакты и считаю сборки…</div>';
  $('resultMeta').textContent = 'Считаю…';

  try {
    const data = await window.forge.buildRun({
      budget,
      modes,
      goals,
      containers,
      auto,
      instruction: $('userNote').value.trim(),
      contaminationLimit: 10,
      quality: Number($('quality').value) || 145,
      level: Number($('level').value) || 15
    });
    if (!data.ok) throw new Error(data.error || 'Неизвестная ошибка');

    $('quality').value = data.quality;
    $('level').value = data.level;

    const costText = fmtPrice(data.cost);
    $('resultMeta').textContent = 'Качество ' + data.quality + '% / +' + data.level + ' · стоимость ' + costText + (data.pricesReal ? '' : ' (оценка)') + (data.overBudget ? ' · не влезло в бюджет' : '');

    state.lastText = (data.results || []).map((r) => {
      const modeName = r.mode === 'open' ? 'Опен мир' : 'Сессионки';
      const lines = [modeName + ' · ' + r.container.name + ' (' + r.container.capacity + ' сл.) цена ' + (r.totalPrice || fmtPrice(r.cost))];
      (r.slots || []).forEach((s) => lines.push(s.index + '. ' + s.name + ' (Q' + (s.quality || 145) + '/+' + (s.level || 15) + ') — ' + (s.price ? fmtPrice(s.price) : 'н/д')));
      lines.push('Итоги: ' + Object.entries(r.totals || {}).map(([k, v]) => k + ' ' + (v > 0 ? '+' : '') + v).join(', '));
      if (r.recommendation) lines.push(r.recommendation);
      if (r.instructionResult && r.instructionResult.raw) lines.push('Добавить от себя: ' + r.instructionResult.raw + ' → ' + r.instructionResult.message);
      return lines.join('\n');
    }).join('\n\n');

    results.innerHTML = (data.results && data.results.length)
      ? data.results.map(renderBuild).join('')
      : '<div class="empty">Сборки не получены. Попробуйте увеличить бюджет или выбрать другой контейнер.</div>';

    const userNote = $('userNote').value.trim();
    const tweaks = (data.results || []).filter((r) => r.instructionResult && r.instructionResult.raw);
    const recs = (data.results || []).filter((r) => r.recommendation);
    if (userNote || tweaks.length || recs.length) {
      let html = '<div class="rec-title">ДОБАВИТЬ ОТ СЕБЯ · ПОСЛАНИЕ ИИ</div>';
      if (userNote) html += '<div class="rec-line"><strong>Ваше послание:</strong> ' + esc(userNote) + '</div>';
      html += tweaks.map((r) => '<div class="rec-line"><strong>ИИ (' + esc(r.mode === 'open' ? 'Опен' : 'Сессионки') + ' · ' + esc(r.container.name) + '):</strong> ' + esc(r.instructionResult.message || 'послание получено') + '</div>').join('');
      html += recs.map((r) => '<div class="rec-line"><strong>Совет по балансу (' + esc(r.mode === 'open' ? 'Опен' : 'Сессионки') + ' · ' + esc(r.container.name) + '):</strong> ' + esc(String(r.recommendation).replace(/^Добавить от себя:\s*/, '')) + '</div>').join('');
      recBox.innerHTML = html;
      recBox.classList.remove('hidden');
    }

    if (data.advice) {
      advice.textContent = data.advice;
      advice.classList.remove('hidden');
    }
  } catch (e) {
    error.textContent = 'Ошибка: ' + (e && e.message ? e.message : String(e));
    results.innerHTML = '<div class="empty">Не удалось собрать сборку.</div>';
    $('resultMeta').textContent = 'Ошибка.';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Подобрать сборки';
  }
}

function wire() {
  $('themeBtn').addEventListener('click', async () => {
    const next = document.body.classList.contains('dark') ? 'light' : 'dark';
    applyTheme(next);
    state.settings.theme = next;
    try { await window.forge.settingsSave({ theme: next }); } catch (_) {}
  });

  $('autoQuality').addEventListener('change', () => {
    syncAuto();
    window.forge.settingsSave({ autoQuality: $('autoQuality').checked }).catch(() => {});
  });

  $('autoSetupBtn').addEventListener('click', runSetup);
  $('buildBtn').addEventListener('click', build);

  $('copyBtn').addEventListener('click', async () => {
    const note = $('userNote').value.trim();
    const text = (state.lastText || '') + (note ? '\n\nЗаметка пользователя: ' + note : '');
    if (!text.trim()) return;
    try {
      if (window.forge.copyText) await window.forge.copyText(text);
      else await navigator.clipboard.writeText(text);
      $('copyBtn').textContent = 'Скопировано';
      setTimeout(() => { $('copyBtn').textContent = 'Скопировать'; }, 1200);
    } catch (_) {}
  });
}

async function init() {
  wire();
  await loadSettings();
  // Не блокируем UI: контейнеры и 9router грузим отдельно.
  refreshBadge();
  loadContainers();

  try {
    const d = await window.forge.routerDetect();
    if (!d.running || !state.settings.onboarded) $('setupCard').classList.remove('hidden');
  } catch (_) {
    $('setupCard').classList.remove('hidden');
  }
}

init().catch((e) => {
  const err = $('error');
  if (err) err.textContent = 'Ошибка запуска интерфейса: ' + (e && e.message ? e.message : e);
});