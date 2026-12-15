'use strict';

const { app, BrowserWindow, ipcMain, shell, clipboard, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const engine = require('./build-engine');
const { getPricesForExact, estimateMap } = require('./price-cache');
const routerDetect = require('./router-detect');
const instruction = require('./instruction');

const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const PRICE_FILE = path.join(app.getPath('userData'), 'prices.json');
const DEFAULT_NODE = 'C:\\Users\\proru\\AppData\\Local\\9router-runtime\\node.exe';
const DEFAULT_SERVER = 'C:\\Users\\proru\\AppData\\Local\\9router-runtime\\node_modules\\9router\\app\\custom-server.js';
const OPENCODE_CONFIG = path.join(process.env.USERPROFILE || '', '.config', 'opencode', 'opencode.json');

const defaults = {
  theme: 'dark',
  nodePath: DEFAULT_NODE,
  serverPath: DEFAULT_SERVER,
  apiBase: 'http://localhost:20128/v1',
  apiKey: '',
  model: 'oc/iceman-free',
  onboarded: false,
  quality: 145,
  level: 15,
  accumLimit: 10,
  region: 'ru'
};

let settings = { ...defaults };
let win = null;

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    settings = { ...defaults, ...raw };
  } catch (_) { /* первый запуск */ }

  // Пути и ключ определяем сами — пользователю ничего вводить не нужно.
  const found = routerDetect.detect();
  if (found.node && (!settings.nodePath || !fs.existsSync(settings.nodePath))) settings.nodePath = found.node;
  if (found.server && (!settings.serverPath || !fs.existsSync(settings.serverPath))) settings.serverPath = found.server;

  if (!settings.apiKey) {
    try {
      const cfg = JSON.parse(fs.readFileSync(OPENCODE_CONFIG, 'utf8'));
      const key = cfg?.provider?.['9router']?.options?.apiKey;
      if (key) settings.apiKey = key;
    } catch (_) { /* конфиг не найден */ }
  }
  if (!settings.apiKey) settings.apiKey = routerDetect.readOrCreateKey(found);
  if (settings.apiKey) saveSettings();
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true }); fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2)); } catch (_) {}
}

function portOpen(port, host = '127.0.0.1', timeout = 700) {
  return new Promise(resolve => {
    const s = net.createConnection({ host, port });
    const done = v => { s.destroy(); resolve(v); };
    s.setTimeout(timeout);
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.once('timeout', () => done(false));
  });
}

async function waitForServer(timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await portOpen(20128)) return true;
    await new Promise(r => setTimeout(r, 700));
  }
  return false;
}

async function checkModels() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${settings.apiBase}/models`, {
      headers: settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {},
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const ids = (data.data || []).map(m => m.id);
    return { ok: true, model: settings.model, modelAvailable: ids.includes(settings.model), count: ids.length };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'таймаут' : String(e.message || e) };
  } finally { clearTimeout(timer); }
}

async function llmAdvice(payload) {
  if (!settings.apiKey) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const system = [
    'Ты эксперт по STALZONE. Тебе даны сгенерированные программно сборки артефактов с реальными статами из API stalzone.wiki.',
    'Дай краткий разбор на русском (до 120 слов): почему сборка сильная, где слабые места, что заменить при другой цели.',
    'Не выдумывай названия и числа — используй только то, что в JSON. Отвечай сжато, без вступления.',
    'Если в JSON есть поле instruction — это послание пользователя тебе. Обязательно учти его: скажи, что именно сделано или что нужно учесть, и не противоречь ему.',
    'Важно: ответь ПОЛНЫМ текстом в поле content, не оставляй его пустым.'
  ].join(' ');
  try {
    const res = await fetch(`${settings.apiBase}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: settings.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(payload).slice(0, 12000) }
        ],
        temperature: 0.2,
        max_tokens: 1200
      })
    });
    if (!res.ok) return null;
    const data = await res.json();
    const msg = data.choices?.[0]?.message;
    if (msg?.content?.trim()) return msg.content.trim();
    // Reasoning-модели иногда съедают лимит на размышления — берём хвост рассуждения.
    const reasoning = msg?.reasoning_content;
    if (reasoning?.trim()) return reasoning.trim().split(/\n{2,}/).slice(-2).join('\n\n').slice(0, 900);
    return null;
  } catch (_) { return null; }
  finally { clearTimeout(timer); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 900, minHeight: 640,
    title: 'АртеФорж — сборки STALZONE',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => { Menu.setApplicationMenu(null); loadSettings(); createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:save', (_e, patch) => { settings = { ...settings, ...patch }; saveSettings(); return settings; });

ipcMain.handle('router:detect', async () => {
  const found = routerDetect.detect();
  if (found.node && (!settings.nodePath || !fs.existsSync(settings.nodePath))) settings.nodePath = found.node;
  if (found.server && (!settings.serverPath || !fs.existsSync(settings.serverPath))) settings.serverPath = found.server;
  const running = await portOpen(20128);
  return {
    nodeExists: fs.existsSync(settings.nodePath),
    serverExists: fs.existsSync(settings.serverPath),
    running,
    configKey: settings.apiKey,
    configBase: settings.apiBase,
    nodePath: settings.nodePath,
    serverPath: settings.serverPath,
    apiKey: settings.apiKey
  };
});

ipcMain.handle('router:start', async () => {
  if (await portOpen(20128)) return { ok: true, already: true };
  if (!fs.existsSync(settings.nodePath) || !fs.existsSync(settings.serverPath)) {
    return { ok: false, error: 'Не найдены node.exe или custom-server.js — укажите пути.' };
  }
  try {
    const child = spawn(settings.nodePath, ['--max-old-space-size=6144', settings.serverPath], {
      detached: true, stdio: 'ignore', windowsHide: true, cwd: path.dirname(settings.serverPath)
    });
    child.unref();
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
  const ok = await waitForServer();
  return ok ? { ok: true } : { ok: false, error: 'Сервер не ответил за 45 секунд. Проверьте пути и запустите 9Router вручную.' };
});

ipcMain.handle('router:models', async () => checkModels());

ipcMain.handle('data:fetch', async () => {
  const data = await engine.fetchData();
  return { artifacts: data.artifacts.length, containers: data.containers.map(c => ({
    exbo_id: c.exbo_id, name: c.name?.lines?.ru || c.name?.lines?.en || c.exbo_id,
    capacity: c.capacity, effectiveness: c.effectiveness, protection: c.protection
  })) };
});

ipcMain.handle('build:run', async (_e, opts) => {
  try {
    const data = await engine.fetchData();
    const budget = Number(opts.budget) || 0;
    const modes = opts.modes?.length ? opts.modes : ['sessions'];
    const userInstruction = String(opts.instruction || '').trim();
    let effectiveGoals = opts.goals || [];
    const focusGoal = instruction.parseInstruction(userInstruction, data.artifacts).focusGoal;
    if (focusGoal) effectiveGoals = [focusGoal, ...effectiveGoals.filter(g => g !== focusGoal)];
    const selected = (opts.containers || []).filter(id => data.containers.some(c => c.exbo_id === id));
    const containers = selected.length ? selected : ['g35n'];

    // Качество и заточка подбираются ДЛЯ КАЖДОГО артефакта отдельно: бюджет и баланс
    // решают, стоит ли докупать более дорогой вариант именно этого слота.
    const combos = opts.auto
      ? [[100, 0], [115, 5], [130, 10], [145, 15], [160, 15], [175, 15], [190, 15]]
      : [[Number(opts.quality) || 145, Number(opts.level) || 15]];

    const variants = new Map();
    for (const [quality, level] of combos) {
      const est = estimateMap(data.artifacts, quality, level);
      for (const art of data.artifacts) {
        if (!Array.isArray(art.stats) || !art.stats.length) continue;
        if (!variants.has(art.exbo_id)) variants.set(art.exbo_id, []);
        variants.get(art.exbo_id).push({
          art,
          profile: engine.artifactProfile(art, { quality, level, effectiveness: 100 }),
          price: est.get(art.exbo_id) || 0,
          quality, level
        });
      }
    }
    const baseOpts = { contaminationLimit: Number(opts.contaminationLimit) || 10, variants };

    const results = [];
    for (const mode of modes) {
      for (const id of containers) {
        const container = data.containers.find(c => c.exbo_id === id);
        let built = engine.buildForContainer(data.artifacts, container, baseOpts, mode, effectiveGoals, null, budget);
        if (!built) continue;
        const tweak = instruction.applyInstruction(built, data.artifacts, container, baseOpts,
          mode, effectiveGoals, null, budget, userInstruction);
        built = tweak.build;
        results.push({ mode, ...built, instructionResult: {
          understood: tweak.understood, applied: tweak.applied,
          unresolved: tweak.unresolved, message: tweak.message,
          focusGoal: tweak.focusGoal, raw: userInstruction
        } });
      }
    }

    // Подтягиваем реальные цены только для выбранных вариантов — быстро.
    const pairs = [];
    for (const r of results) {
      for (const slot of r.slots) pairs.push({ exbo_id: slot.exbo_id, quality: slot.quality, level: slot.level });
    }
    const real = await getPricesForExact(pairs, PRICE_FILE, settings.region || 'ru');
    for (const list of variants.values()) {
      for (const v of list) {
        const key = `${v.art.exbo_id}|${v.quality}|${v.level}`;
        if (real.map.has(key)) v.price = real.map.get(key);
      }
    }

    const finalResults = results.map((r) => {
      const container = data.containers.find(c => c.exbo_id === r.container.exbo_id);
      let built = engine.buildForContainer(data.artifacts, container, baseOpts, r.mode, effectiveGoals, null, budget);
      if (built) {
        const tweak = instruction.applyInstruction(built, data.artifacts, container, baseOpts,
          r.mode, effectiveGoals, null, budget, userInstruction);
        built = tweak.build;
      }
      return { mode: r.mode, ...(built || r), instructionResult: r.instructionResult };
    });

    const allSlots = finalResults.flatMap(r => r.slots || []);
    const quality = allSlots.length ? Math.max(...allSlots.map(s => s.quality || 0)) : 145;
    const level = allSlots.length ? Math.max(...allSlots.map(s => s.level || 0)) : 15;
    const cost = Math.max(0, ...finalResults.map(r => r.cost || 0));

    const llmText = await llmAdvice({
      model: settings.model,
      modes, goals: effectiveGoals, budget,
      instruction: userInstruction,
      quality, level, cost,
      builds: finalResults.map(r => ({
        mode: r.mode, container: r.container.name,
        slots: r.slots.map(s => `${s.name} (Q${s.quality}/+${s.level})`),
        totals: r.totals, warnings: r.warnings
      }))
    });
    const advice = llmText || (`ИИ не смог сформировать разбор (модель не ответила). Автоматический разбор:\n` +
      finalResults.map(r => {
        const q = r.slots.length ? `Q${Math.max(...r.slots.map(s => s.quality || 0))}/+${Math.max(...r.slots.map(s => s.level || 0))}` : '';
        const bal = (r.accumBalance || []).map(b => `${b.key} ${b.value}/${b.limit}`).join(', ');
        return `${r.mode === 'open' ? 'Опен' : 'Сессионки'} · ${r.container.name}: ${r.slots.length} слотов, ${q}, цена ${r.totalPrice || 'н/д'}. Накопления: ${bal || 'в норме'}.`;
      }).join('\n') +
      (userInstruction ? `\nПослание учтено: ${userInstruction}.` : ''));

    return {
      ok: true, results: finalResults, advice, instruction: userInstruction,
      quality, level, cost,
      pricesReal: real.real, overBudget: budget > 0 && cost > budget,
      artefacts: data.artifacts.length
    };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('util:copy-text', (_e, text) => { clipboard.writeText(String(text || '')); return true; });
ipcMain.handle('util:open-link', (_e, url) => shell.openExternal(url));
