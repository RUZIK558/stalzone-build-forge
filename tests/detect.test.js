'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const routerDetect = require('../router-detect');

test('detect возвращает строки путей и не бросает исключений', () => {
  const d = routerDetect.detect();
  for (const k of ['node', 'server', 'db', 'moduleDir']) {
    assert.equal(typeof d[k], 'string', `поле ${k} должно быть строкой`);
  }
});

test('readOrCreateKey без базы возвращает пустую строку', () => {
  assert.equal(routerDetect.readOrCreateKey({ node: '', server: '', db: '', moduleDir: '' }), '');
});

test('readOrCreateKey не создаёт ключ, если нет модуля better-sqlite3', () => {
  assert.equal(routerDetect.readOrCreateKey({ node: process.execPath, db: 'C:\\missing\\db.sqlite', moduleDir: '' }), '');
});
