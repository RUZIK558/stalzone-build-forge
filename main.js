'use strict';

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const engine = require('./build-engine');

const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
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
  region: 'ru'
};

let settings = { ...defaults };
let win = null;

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    settings = { ...defaults, ...raw };
  } catch (_) { /* первый запуск */ }

  if (!settings.apiKey) {
    try {
      const cfg = JSON.parse(fs.readFileSync(OPENCODE_CONFIG, 'utf8'));
      const key = cfg?.provider?.['9router']?.options?.apiKey;
      if (key) settings.apiKey = key;
    } catch (_) { /* конфиг не найден */ }
  }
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
  const timer = setTimeout(() => controller.abort(), 20000);
  const system = [
    'Ты эксперт по STALZONE. Тебе даны сгенерированные программно сборки артефактов с реальными статами из API stalzone.wiki.',
    'Дай краткий разбор на русском (до 120 слов): почему сборка сильная, где слабые места, что заменить при другой цели.',
    'Не выдумывай названия и числа — используй только то, что в JSON. Отвечай сжато, без вступления.'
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
        max_tokens: 400
      })
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.choices?.[0]?.message?.content || null;
  } catch (_) { return null; }
  finally { clearTimeout(timer); }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 900, minHeight: 640,
    title: 'Stalzone Build Forge',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => { loadSettings(); createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:save', (_e, patch) => { settings = { ...settings, ...patch }; saveSettings(); return settings; });

ipcMain.handle('router:detect', async () => {
  const nodeExists = fs.existsSync(settings.nodePath);
  const serverExists = fs.existsSync(settings.serverPath);
  const running = await portOpen(20128);
  const cfg = {};
  try {
    const raw = JSON.parse(fs.readFileSync(OPENCODE_CONFIG, 'utf8'));
    cfg.key = raw?.provider?.['9router']?.options?.apiKey || '';
    cfg.baseURL = raw?.provider?.['9router']?.options?.baseURL || settings.apiBase;
  } catch (_) {}
  return { nodeExists, serverExists, running, configKey: settings.apiKey || cfg.key || '', configBase: cfg.baseURL || settings.apiBase };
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
    const quality = Number(opts.quality) || 145;
    const level = Number(opts.level) || 15;
    const budget = opts.budget ? Number(opts.budget) : 0;
    const priceMap = await engine.fetchPrices(data.artifacts, { quality, level }, settings.region || 'ru');
    const results = [];
    const selected = (opts.containers || []).filter(id => data.containers.some(c => c.exbo_id === id));
    const containers = selected.length ? selected : ['g35n'];
    for (const mode of (opts.modes || ['sessions'])) {
      for (const id of containers) {
        const container = data.containers.find(c => c.exbo_id === id);
        const built = engine.buildForContainer(data.artifacts, container, { quality, level }, mode, opts.goals || [], priceMap, budget);
        if (built) results.push({ mode, ...built });
      }
    }
    const advice = await llmAdvice({
      model: settings.model,
      modes: opts.modes, goals: opts.goals, budget, quality, level,
      builds: results.map(r => ({ mode: r.mode, container: r.container.name, slots: r.slots.map(s => s.name), totals: r.totals, warnings: r.warnings }))
    });
    return { ok: true, results, advice, pricesAvailable: priceMap.size > 0, artefacts: data.artifacts.length };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('util:open-link', (_e, url) => shell.openExternal(url));
