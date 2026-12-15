'use strict';

// Авто-настройка: находит 9Router, достаёт ключ, запускает сервер,
// прописывает настройки приложения и при желании запускает само приложение.
// Запуск: setup-9router.bat (или node setup-9router.js)

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { spawn, execFileSync } = require('child_process');

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const OPENCODE_CONFIG = path.join(os.homedir(), '.config', 'opencode', 'opencode.json');
const SETTINGS_DIR = path.join(APPDATA, 'stalzone-build-forge');
const SETTINGS_FILE = path.join(SETTINGS_DIR, 'settings.json');
const MODEL = 'oc/iceman-free';

const exists = p => { try { return !!p && fs.existsSync(p); } catch { return false; } };
const say = msg => console.log(msg);

function findNode() {
  const candidates = [
    path.join(LOCALAPPDATA, '9router-runtime', 'node.exe'),
    process.execPath,
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe'
  ];
  return candidates.find(exists) || 'node';
}

function findServer() {
  const candidates = [
    path.join(LOCALAPPDATA, '9router-runtime', 'node_modules', '9router', 'app', 'custom-server.js'),
    path.join(LOCALAPPDATA, '9router-runtime', 'node_modules', '9router', 'cli.js'),
    path.join(os.homedir(), '.9router', 'runtime', 'node_modules', '9router', 'cli.js')
  ];
  return candidates.find(exists) || '';
}

function findDb() {
  const candidates = [
    path.join(APPDATA, '9router', 'db', 'data.sqlite'),
    path.join(os.homedir(), '.9router', 'db', 'data.sqlite')
  ];
  return candidates.find(exists) || '';
}

function keyFromConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(OPENCODE_CONFIG, 'utf8'));
    return cfg?.provider?.['9router']?.options?.apiKey || '';
  } catch { return ''; }
}

function keyFromDb(dbPath) {
  if (!dbPath) return '';
  const moduleDirs = [
    path.join(APPDATA, '9router', 'runtime', 'node_modules', 'better-sqlite3'),
    path.join(os.homedir(), '.9router', 'runtime', 'node_modules', 'better-sqlite3'),
    path.join(LOCALAPPDATA, '9router-runtime', 'node_modules', 'better-sqlite3')
  ];
  const moduleDir = moduleDirs.find(exists);
  if (!moduleDir) return '';
  const code = [
    `const D=require(${JSON.stringify(moduleDir)});`,
    `const db=new D(${JSON.stringify(dbPath)},{readonly:true});`,
    `const r=db.prepare("SELECT key FROM apiKeys WHERE isActive=1 ORDER BY createdAt DESC LIMIT 1").get();`,
    `process.stdout.write(r&&r.key?r.key:'');`
  ].join('');
  try {
    return execFileSync(findNode(), ['-e', code], { encoding: 'utf8', timeout: 10000 }).trim();
  } catch { return ''; }
}

function portOpen(port = 20128, host = '127.0.0.1', timeout = 700) {
  return new Promise(resolve => {
    const s = net.createConnection({ host, port });
    const done = v => { s.destroy(); resolve(v); };
    s.setTimeout(timeout);
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.once('timeout', () => done(false));
  });
}

async function waitForServer(timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await portOpen()) return true;
    await new Promise(r => setTimeout(r, 700));
  }
  return false;
}

async function checkModel(apiBase, key) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${apiBase}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    const ids = (data.data || []).map(m => m.id);
    return { ok: true, available: ids.includes(MODEL), count: ids.length };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'таймаут' : String(e.message || e) };
  } finally { clearTimeout(timer); }
}

function writeSettings(settings) {
  fs.mkdirSync(SETTINGS_DIR, { recursive: true });
  let current = {};
  try { current = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch {}
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ ...current, ...settings }, null, 2));
}

function findAppExe() {
  const candidates = [
    path.join(LOCALAPPDATA, 'Programs', 'АртеФорж', 'АртеФорж.exe'),
    path.join(LOCALAPPDATA, 'Programs', 'Stalzone Build Forge', 'Stalzone Build Forge.exe'),
    path.join(__dirname, 'dist', 'win-unpacked', 'Stalzone Build Forge.exe')
  ];
  return candidates.find(exists) || '';
}

(async () => {
  say('=== Авто-настройка Stalzone Build Forge ===\n');
  const nodePath = findNode();
  const serverPath = findServer();
  const dbPath = findDb();
  const apiBase = 'http://localhost:20128/v1';

  say(`1. Node:     ${nodePath}`);
  say(`2. Сервер:   ${serverPath || 'НЕ НАЙДЕН'}`);
  say(`3. База ключей: ${dbPath || 'НЕ НАЙДЕНА'}`);

  const key = keyFromConfig() || keyFromDb(dbPath);
  if (key) say(`4. Ключ 9Router найден: ${key.slice(0, 8)}…${key.slice(-4)}`);
  else say('4. Ключ не найден — приложение спросит его при первом запуске.');

  writeSettings({
    nodePath, serverPath, apiBase, apiKey: key, model: MODEL,
    quality: 145, level: 15, region: 'ru', theme: 'dark', onboarded: true
  });
  say('5. Настройки приложения записаны.');

  if (await portOpen()) {
    say('6. Сервер 9Router уже работает.');
  } else {
    if (!serverPath) {
      say('   ! Сервер 9Router не найден. Установите 9Router и запустите скрипт снова.');
      process.exit(1);
    }
    say('6. Запускаем локальный сервер 9Router…');
    try {
      const child = spawn(nodePath, ['--max-old-space-size=6144', serverPath], {
        detached: true, stdio: 'ignore', windowsHide: true,
        cwd: path.dirname(serverPath),
        env: { ...process.env, PORT: '20128', HOSTNAME: '127.0.0.1', NEXT_PUBLIC_BASE_URL: 'http://localhost:20128' }
      });
      child.unref();
    } catch (e) {
      say(`   ! Не удалось запустить: ${e.message}`);
      process.exit(1);
    }
    if (!await waitForServer()) {
      say('   ! Сервер не ответил за 60 секунд. Запустите 9Router вручную.');
      process.exit(1);
    }
    say('   Сервер запущен.');
  }

  const models = await checkModel(apiBase, key);
  if (models.ok) {
    say(`7. Проверка модели ${MODEL}: ${models.available ? 'OK' : 'нет в списке моделей'} (всего ${models.count}).`);
  } else {
    say(`7. Модели не получены: ${models.error}. Если сервер работает — проверьте ключ в панели 9Router.`);
  }

  if (!process.argv.includes('--no-launch')) {
    const exe = findAppExe();
    if (exe) {
      say('\nГотово. Запускаем приложение…');
      spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    } else {
      say('\nГотово. Запустите установленное приложение «Stalzone Build Forge» через меню Пуск.');
    }
  } else say('\nГотово.');
})().catch(e => { console.error('Ошибка:', e.message); process.exit(1); });
