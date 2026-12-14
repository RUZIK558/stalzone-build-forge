'use strict';

const $ = id => document.getElementById(id);
const state = { settings: null, containers: [], modes: new Set(['sessions']), goals: new Set(['healing', 'speed']), lastText: '' };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function init() {
  state.settings = await window.forge.settingsGet();
  document.documentElement.dataset.theme = state.settings.theme || 'dark';

  $('nodePath').value = state.settings.nodePath || '';
  $('serverPath').value = state.settings.serverPath || '';
  $('apiBase').value = state.settings.apiBase || '';
  $('apiKey').value = state.settings.apiKey || '';
  $('quality').value = state.settings.quality || 145;
  $('level').value = state.settings.level || 15;

  if (!state.settings.onboarded) {
    $('onboarding').classList.remove('hidden');
    runSetup(); // сервер поднимается сам, пользователю остаётся только вставить ключ
  }
  await refreshBadge();
  await loadContainers();
}

async function runSetup() {
  const status = $('setupStatus');
  status.textContent = 'Шаг 1 из 3: проверяем 9Router…';
  const detected = await window.forge.routerDetect();
  if (!state.settings.apiKey && detected.configKey) {
    state.settings.apiKey = detected.configKey;
    $('apiKey').value = detected.configKey;
  }
  if (!detected.running) {
    status.textContent = 'Шаг 2 из 3: запускаем локальный сервер 9Router…';
    const started = await window.forge.routerStart();
    if (!started.ok) { status.textContent = started.error || 'Не удалось запустить сервер.'; return; }
  }
  status.textContent = 'Шаг 3 из 3: проверяем модель IceMan Free…';
  const models = await window.forge.routerModels();
  if (!models.ok) { status.textContent = `Сервер ответил, но модели не получены: ${models.error}. Вставьте ключ и нажмите «Запустить и проверить».`; return; }
  status.textContent = models.modelAvailable
    ? 'Готово! Модель oc/iceman-free подключена. Если поле ключа пусто — вставьте ключ из панели 9Router.'
    : `Готово, но модели oc/iceman-free нет в списке (доступно ${models.count}). Проверьте настройки 9Router.`;
  await window.forge.settingsSave({ onboarded: true });
  state.settings.onboarded = true;
  await refreshBadge();
}

async function refreshBadge() {
  const badge = $('routerBadge');
  try {
    const d = await window.forge.routerDetect();
    if (!state.settings.apiKey && d.configKey) {
      state.settings.apiKey = d.configKey;
      $('apiKey').value = d.configKey;
    }
    if (d.running) {
      const m = await window.forge.routerModels();
      if (m.ok) {
        badge.textContent = `9Router: онлайн · ${m.model}`;
        badge.className = 'badge badge-on';
      } else {
        badge.textContent = '9Router: сервер работает, ключ не подходит';
        badge.className = 'badge badge-off';
      }
    } else {
      badge.textContent = '9Router: не запущен';
      badge.className = 'badge badge-off';
    }
  } catch (e) {
    badge.textContent = '9Router: нет связи';
    badge.className = 'badge badge-off';
  }
}

async function loadContainers() {
  const list = $('containers');
  try {
    const data = await window.forge.dataFetch();
    state.containers = data.containers;
    list.innerHTML = data.containers.map(c => `
      <div class="container-row">
        <input type="checkbox" value="${esc(c.exbo_id)}" ${c.exbo_id === 'g35n' ? 'checked' : ''}>
        <label>${esc(c.name)}</label>
        <small>${c.capacity} сл. · эфф. ${Math.round(c.effectiveness)}%</small>
      </div>`).join('');
  } catch (e) {
    list.innerHTML = `<span class="error">Не удалось получить контейнеры: ${esc(e.message || e)}</span>`;
  }
}

function bindChips(container, set, attr) {
  container.addEventListener('click', e => {
    const btn = e.target.closest('.chip');
    if (!btn) return;
    const value = btn.dataset[attr];
    if (set.has(value)) { set.delete(value); btn.classList.remove('active'); }
    else { set.add(value); btn.classList.add('active'); }
  });
}

$('themeBtn').addEventListener('click', async () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  await window.forge.settingsSave({ theme: next });
});
$('settingsBtn').addEventListener('click', () => $('onboarding').classList.remove('hidden'));
bindChips($('modeChips'), state.modes, 'mode');
bindChips($('goalChips'), state.goals, 'goal');

$('checkBtn').addEventListener('click', async () => {
  const status = $('statusPlaceholder') || $('setupStatus');
  const patch = {
    nodePath: $('nodePath').value.trim(),
    serverPath: $('serverPath').value.trim(),
    apiBase: $('apiBase').value.trim(),
    apiKey: $('apiKey').value.trim(),
    quality: Number($('quality').value) || 145,
    level: Number($('level').value) || 15
  };
  await window.forge.settingsSave(patch);
  state.settings = { ...state.settings, ...patch };
  status.textContent = 'Запускаем 9Router…';
  const started = await window.forge.routerStart();
  if (!started.ok) { status.textContent = started.error || 'Не удалось запустить сервер.'; return; }
  status.textContent = started.already ? 'Сервер уже работал. Проверяем модель…' : 'Сервер запущен. Проверяем модель…';
  const models = await window.forge.routerModels();
  if (!models.ok) { status.textContent = `Модели не получены: ${models.error}. Проверьте ключ.`; return; }
  status.textContent = `Готово. Модель oc/iceman-free ${models.modelAvailable ? 'доступна' : 'не найдена в списке — проверьте 9Router'}.`;
  await window.forge.settingsSave({ onboarded: true });
  state.settings.onboarded = true;
  setTimeout(() => $('onboarding').classList.add('hidden'), 1100);
  await refreshBadge();
});

$('skipBtn').addEventListener('click', async () => {
  await window.forge.settingsSave({ onboarded: true });
  state.settings.onboarded = true;
  $('onboarding').classList.add('hidden');
});

$('buildBtn').addEventListener('click', async () => {
  const btn = $('buildBtn'), error = $('error'), results = $('results');
  error.textContent = '';
  const containers = [...document.querySelectorAll('#containers input:checked')].map(i => i.value);
  if (!containers.length) { error.textContent = 'Выберите хотя бы один контейнер.'; return; }
  if (!state.modes.size) { error.textContent = 'Выберите режим: Сессионки и/или Опен мир.'; return; }
  btn.disabled = true; btn.textContent = 'Считаем…';
  results.innerHTML = '<div class="empty">Загружаем артефакты и цены, подбираем сборки…</div>';
  try {
    const data = await window.forge.buildRun({
      budget: Number($('budget').value) || 0,
      modes: [...state.modes],
      goals: [...state.goals],
      containers,
      quality: Number($('quality').value) || 145,
      level: Number($('level').value) || 15
    });
    if (!data.ok) throw new Error(data.error || 'Неизвестная ошибка');
    results.innerHTML = data.results.map(renderBuild).join('') || '<div class="empty">Сборки не получены.</div>';
    const advice = $('advice');
    if (data.advice) { advice.textContent = `IceMan Free: ${data.advice}`; advice.classList.remove('hidden'); }
    else advice.classList.add('hidden');
    if (!data.pricesAvailable) error.textContent = 'Цены из аукциона недоступны — бюджет проверен приблизительно.';
    state.lastText = data.results.map(r => [
      `${r.mode === 'open' ? 'Опен мир' : 'Сессионки'} — ${r.container.name} (${r.container.capacity} сл.)`,
      ...r.slots.map(s => `${s.index}. ${s.name}`),
      `Эффективное здоровье: ${r.effectiveHealth}`,
      ...(r.warnings || [])
    ].join('\n')).join('\n\n');
    $('copyBtn').disabled = false;
  } catch (e) {
    results.innerHTML = '';
    error.textContent = String(e.message || e);
  } finally {
    btn.disabled = false; btn.textContent = 'Собрать сборку';
  }
});

function renderBuild(r) {
  const mode = r.mode === 'open' ? 'Опен мир' : 'Сессионки';
  const stats = r.slots.map(s => `<tr>
      <td class="slot">${s.index}</td>
      <td class="name">${esc(s.name)}<div class="why">${esc(s.why)}</div></td>
      <td>${s.stats.map(x => `<span class="stat ${x.good ? 'good' : 'bad'}">${esc(x.key)} ${x.value > 0 ? '+' : ''}${x.value}</span>`).join('')}</td>
    </tr>`).join('');
  const totals = Object.entries(r.totals).map(([k, v]) => `<span class="total">${esc(k)}: ${v > 0 ? '+' : ''}${v}</span>`).join('');
  const warnings = (r.warnings || []).map(w => `<div class="warning">⚠ ${esc(w)}</div>`).join('');
  return `<div class="build-card">
    <div class="build-head"><strong>${mode} · ${esc(r.container.name)}</strong>
      <span class="meta">${r.container.capacity} слотов · эфф. ${Math.round(r.container.effectiveness)}% · HP* ${r.effectiveHealth} · лечение ${r.healingIndex}</span></div>
    <table><thead><tr><th>#</th><th>Артефакт</th><th>Ключевые статы</th></tr></thead><tbody>${stats}</tbody></table>
    <div class="totals">${totals}</div>${warnings}
  </div>`;
}

$('copyBtn').addEventListener('click', async () => {
  if (!state.lastText) return;
  await navigator.clipboard.writeText(state.lastText);
  $('copyBtn').textContent = 'Скопировано';
  setTimeout(() => { $('copyBtn').textContent = 'Скопировать'; }, 1200);
});

init();
