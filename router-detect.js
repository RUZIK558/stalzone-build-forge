'use strict';

// Автоопределение 9Router на любом ПК + получение (или создание) API-ключа.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const HOME = os.homedir();
const exists = p => { try { return !!p && fs.existsSync(p); } catch { return false; } };

function detect() {
  const bases = [
    path.join(LOCAL, '9router-runtime'),
    path.join(HOME, '.9router', 'runtime'),
    path.join(HOME, '.9router'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', '9router'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', '9router')
  ];
  const nodeCandidates = [
    ...bases.map(b => path.join(b, 'node.exe')),
    'C:\\Program Files\\nodejs\\node.exe',
    path.join(HOME, 'AppData', 'Local', 'Programs', 'nodejs', 'node.exe')
  ];
  const serverCandidates = bases.flatMap(b => [
    path.join(b, 'node_modules', '9router', 'app', 'custom-server.js'),
    path.join(b, 'node_modules', '9router', 'cli.js')
  ]);
  const dbCandidates = [
    path.join(APPDATA, '9router', 'db', 'data.sqlite'),
    path.join(HOME, '.9router', 'db', 'data.sqlite')
  ];
  const moduleCandidates = [
    ...bases.map(b => path.join(b, 'node_modules', 'better-sqlite3')),
    path.join(APPDATA, '9router', 'runtime', 'node_modules', 'better-sqlite3'),
    path.join(HOME, '.9router', 'runtime', 'node_modules', 'better-sqlite3')
  ];
  const node = nodeCandidates.find(exists) || 'node';
  return {
    node,
    server: serverCandidates.find(exists) || '',
    db: dbCandidates.find(exists) || '',
    moduleDir: moduleCandidates.find(exists) || ''
  };
}

function runSql(node, moduleDir, db, sql) {
  const code = [
    `const D=require(${JSON.stringify(moduleDir)});`,
    `const db=new D(${JSON.stringify(db)});`,
    sql,
    `db.close();`
  ].join('');
  return execFileSync(node, ['-e', code], { encoding: 'utf8', timeout: 10000 }).trim();
}

// Без ключа 9Router не пустит запросы. Если ключа нет — создаём его сами.
function readOrCreateKey(d = detect()) {
  if (!d.db || !d.moduleDir || !d.node || d.node === 'node') return '';
  const read = [
    `const r=db.prepare("SELECT key FROM apiKeys WHERE isActive=1 ORDER BY createdAt DESC LIMIT 1").get();`,
    `process.stdout.write(r&&r.key?r.key:'');`
  ].join('');
  try {
    const found = runSql(d.node, d.moduleDir, d.db, read);
    if (found) return found;
  } catch (_) { /* база может быть занята */ }

  const key = 'sk-' + crypto.randomBytes(18).toString('hex');
  const id = crypto.randomUUID();
  const machineFile = path.join(APPDATA, '9router', 'machine-id');
  const machineId = exists(machineFile) ? fs.readFileSync(machineFile, 'utf8').trim() : crypto.randomBytes(8).toString('hex');
  const created = new Date().toISOString();
  const insert = [
    `db.prepare("INSERT INTO apiKeys (id,key,name,machineId,isActive,createdAt,accessRestricted,accessAllow) VALUES (?,?,?,?,1,?,0,'[]')").run(`,
    `  ${JSON.stringify(id)},${JSON.stringify(key)},'arteforge-local',${JSON.stringify(machineId)},${JSON.stringify(created)}`,
    `);`,
    `process.stdout.write('ok');`
  ].join('');
  try { return runSql(d.node, d.moduleDir, d.db, insert) === 'ok' ? key : ''; }
  catch (_) { return ''; }
}

module.exports = { detect, readOrCreateKey };
