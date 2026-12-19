// Синхронизация с приватным репозиторием GitHub через Contents API.
// Раскладка в репозитории:
//   index.json            — список досок [{id,name,updatedAt,deleted?}]
//   boards/<id>.json      — элементы и вид доски
//   files/<fileId>.json   — картинки (dataURL), заливаются один раз
import * as store from "./store.js";

const API = "https://api.github.com";
const shaCache = new Map();

function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function headers(token, raw) {
  return {
    Authorization: "Bearer " + token,
    Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

const url = (repo, path) => `${API}/repos/${repo}/contents/${path}`;

export async function checkAccess({ token, repo }) {
  const r = await fetch(`${API}/repos/${repo}`, { headers: headers(token) });
  if (r.status === 404) throw new Error("Репозиторий не найден или у токена нет к нему доступа");
  if (r.status === 401) throw new Error("Токен не подходит");
  if (!r.ok) throw new Error("GitHub ответил " + r.status);
  const j = await r.json();
  if (!j.private) throw new Error("Репозиторий публичный — доски должны лежать в приватном");
  if (j.permissions && !j.permissions.push) throw new Error("У токена нет права на запись");
  return true;
}

async function readJSON(cfg, path) {
  const r = await fetch(url(cfg.repo, path) + "?t=" + Date.now(), {
    headers: headers(cfg.token, true),
    cache: "no-store",
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Чтение " + path + ": " + r.status);
  return await r.json();
}

async function fetchSha(cfg, path) {
  const r = await fetch(url(cfg.repo, path) + "?t=" + Date.now(), {
    headers: headers(cfg.token),
    cache: "no-store",
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("sha " + path + ": " + r.status);
  const j = await r.json();
  return j.sha;
}

async function writeJSON(cfg, path, data, message) {
  const content = b64encode(JSON.stringify(data));
  for (let attempt = 0; attempt < 3; attempt++) {
    let sha = shaCache.get(path);
    if (sha === undefined) sha = await fetchSha(cfg, path);
    const body = { message: message || "update " + path, content };
    if (sha) body.sha = sha;
    const r = await fetch(url(cfg.repo, path), {
      method: "PUT",
      headers: { ...headers(cfg.token), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (r.ok) {
      const j = await r.json();
      shaCache.set(path, j.content.sha);
      return;
    }
    if (r.status === 409 || r.status === 422) {
      shaCache.delete(path);
      continue; // sha устарел — перечитать и повторить
    }
    throw new Error("Запись " + path + ": " + r.status);
  }
  throw new Error("Не удалось записать " + path);
}

export function isConfigured(cfg) {
  return !!(cfg && cfg.token && cfg.repo);
}

// Залить одну доску (и её новые картинки) + обновить индекс.
export async function pushBoard(cfg, id) {
  const board = await store.getBoard(id);
  if (!board) return;
  const pushed = await store.getPushedFiles();
  for (const fid of board.fileIds || []) {
    if (pushed.has(fid)) continue;
    const f = await store.getFile(fid);
    if (!f) continue;
    await writeJSON(cfg, `files/${fid}.json`, f, "image " + fid);
    await store.addPushedFile(fid);
  }
  await writeJSON(cfg, `boards/${id}.json`, board, "board " + id);
  await pushIndex(cfg);
}

async function pushIndex(cfg) {
  const local = await store.getIndex();
  const remote = (await readJSON(cfg, "index.json")) || [];
  const merged = mergeIndex(local, remote);
  await writeJSON(cfg, "index.json", merged, "index");
}

function mergeIndex(a, b) {
  const map = new Map();
  for (const item of [...b, ...a]) {
    const cur = map.get(item.id);
    if (!cur || (item.updatedAt || 0) >= (cur.updatedAt || 0)) map.set(item.id, item);
  }
  return [...map.values()];
}

// Полная синхронизация: подтянуть новое из репозитория, отправить локально новое.
export async function syncAll(cfg) {
  const remote = (await readJSON(cfg, "index.json")) || [];
  const local = await store.getIndex();
  const localMap = new Map(local.map((x) => [x.id, x]));
  const toPush = [];
  let changed = false;

  for (const r of remote) {
    const l = localMap.get(r.id);
    if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) {
      if (!r.deleted) {
        const board = await readJSON(cfg, `boards/${r.id}.json`);
        if (board) {
          for (const fid of board.fileIds || []) {
            if (await store.hasFile(fid)) continue;
            const f = await readJSON(cfg, `files/${fid}.json`);
            if (f) {
              await store.saveFile(f);
              await store.addPushedFile(fid);
            }
          }
          await store.saveBoard(r.id, board);
        }
      } else {
        await store.removeBoard(r.id);
      }
      localMap.set(r.id, r);
      changed = true;
    }
  }
  const remoteMap = new Map(remote.map((x) => [x.id, x]));
  for (const l of local) {
    const r = remoteMap.get(l.id);
    if (!r || (l.updatedAt || 0) > (r.updatedAt || 0)) toPush.push(l);
  }
  await store.saveIndex([...localMap.values()]);
  for (const l of toPush) {
    if (l.deleted) continue;
    await pushBoard(cfg, l.id);
  }
  if (toPush.length) await pushIndex(cfg);
  return { changed };
}

export async function pushIndexOnly(cfg) {
  await pushIndex(cfg);
}
