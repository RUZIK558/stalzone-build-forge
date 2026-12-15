'use strict';

// Публикация репозитория и релиза через GitHub REST API (git/gh не нужны).
// Токен передаётся в переменной GITHUB_TOKEN.
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.GITHUB_TOKEN;
const REPO = 'stalzone-build-forge';
const OWNER = process.env.GITHUB_OWNER || '';
const ROOT = __dirname;
const API = 'https://api.github.com';

const EXCLUDE_DIRS = new Set(['node_modules', 'dist', '.git', '.cache']);
const EXCLUDE_FILES = new Set(['npm-install.log', 'build.log']);

async function gh(url, options = {}) {
  const res = await fetch(url.startsWith('http') ? url : API + url, {
    ...options,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`${res.status} ${url}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 400)}`);
  return { data, headers: res.headers };
}

function collect(dir, base = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      out.push(...collect(path.join(dir, entry.name), rel));
    } else {
      if (EXCLUDE_FILES.has(entry.name) || entry.name.startsWith('.')) continue;
      out.push(rel);
    }
  }
  return out;
}

(async () => {
  if (!TOKEN) throw new Error('GITHUB_TOKEN не задан');
  const me = (await gh('/user')).data;
  const owner = OWNER || me.login;
  console.log(`Пользователь GitHub: ${owner}`);

  let repo;
  try {
    repo = (await gh('/repos/' + owner + '/' + REPO)).data;
    console.log(`Репозиторий уже есть: ${repo.html_url}`);
  } catch (_) {
    repo = (await gh('/user/repos', {
      method: 'POST',
      body: JSON.stringify({
        name: REPO, private: false,
        description: 'STALZONE artifact build designer (Electron, IceMan Free, stalzone.wiki API)',
        has_issues: true, has_wiki: false, auto_init: false
      })
    })).data;
    console.log(`Создан репозиторий: ${repo.html_url}`);
  }

  // Пустой репозиторий не принимает git/blobs — создаём начальный коммит через Contents API.
  const branch = repo.default_branch || 'main';
  try {
    await gh(`/repos/${owner}/${REPO}/contents/INIT.md`, {
      method: 'PUT',
      body: JSON.stringify({
        message: 'Initialize repository',
        content: Buffer.from('Initial commit for Stalzone Build Forge.\n').toString('base64'),
        branch
      })
    });
    console.log('Репозиторий инициализирован начальным коммитом');
  } catch (e) {
    if (!e.message.includes('422')) throw e; // файл уже есть — нормально
  }

  const files = collect(ROOT);
  console.log(`Файлов для загрузки: ${files.length}`);
  const tree = [];
  for (const rel of files) {
    const content = fs.readFileSync(path.join(ROOT, rel));
    const blob = (await gh(`/repos/${owner}/${REPO}/git/blobs`, {
      method: 'POST',
      body: JSON.stringify({ content: content.toString('base64'), encoding: 'base64' })
    })).data;
    tree.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
  }
  const createdTree = (await gh(`/repos/${owner}/${REPO}/git/trees`, {
    method: 'POST', body: JSON.stringify({ tree })
  })).data;
  const commit = (await gh(`/repos/${owner}/${REPO}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({ message: `Update build forge: auto 9Router setup (${new Date().toISOString()})`, tree: createdTree.sha })
  })).data;

  try {
    await gh(`/repos/${owner}/${REPO}/git/refs/heads/${branch}`, {
      method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: true })
    });
  } catch (_) {
    await gh(`/repos/${owner}/${REPO}/git/refs`, {
      method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha })
    });
  }
  console.log(`Код загружен в ветку ${branch}`);

  const installer = path.join(ROOT, 'dist', `АртеФорж Setup 1.0.0.exe`);
  if (fs.existsSync(installer)) {
    let release;
    try {
      release = (await gh(`/repos/${owner}/${REPO}/releases/tags/v1.0.0`)).data;
    } catch (_) {
      release = (await gh(`/repos/${owner}/${REPO}/releases`, {
        method: 'POST',
        body: JSON.stringify({
          tag_name: 'v1.0.0', name: 'Stalzone Build Forge 1.0.0',
          body: 'Установщик для Windows. Приложение само запускает 9Router и использует модель IceMan Free.\n\nСм. README.md.',
          draft: false, prerelease: false
        })
      })).data;
    }
    const name = path.basename(installer);
    const existing = (await gh(`/repos/${owner}/${REPO}/releases/${release.id}/assets`)).data;
    for (const old of existing) {
      await gh(`/repos/${owner}/${REPO}/releases/assets/${old.id}`, { method: 'DELETE' });
      console.log(`Удалён старый ассет: ${old.name}`);
    }
    const asset = await gh(release.upload_url.replace('{?name,label}', '') + `?name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(fs.readFileSync(installer))
    });
    console.log(`Релиз: ${release.html_url}`);
    console.log(`Установщик загружен: ${asset.data.browser_download_url}`);
  } else {
    console.log('Установщик не найден — загружен только код.');
  }
})().catch(e => { console.error('ПУБЛИКАЦИЯ НЕ УДАЛАСЬ:', e.message); process.exit(1); });
