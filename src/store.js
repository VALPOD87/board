// Локальное хранилище в IndexedDB: доски, картинки, настройки.
import { get, set, del, keys } from "idb-keyval";

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export async function getIndex() {
  return (await get("index")) || [];
}
export async function saveIndex(list) {
  await set("index", list);
}

export async function getBoard(id) {
  return (await get("board:" + id)) || null;
}
export async function saveBoard(id, data) {
  await set("board:" + id, data);
}
export async function removeBoard(id) {
  await del("board:" + id);
}

export async function getFile(id) {
  return (await get("file:" + id)) || null;
}
export async function saveFile(file) {
  await set("file:" + file.id, file);
}
export async function hasFile(id) {
  return !!(await get("file:" + id));
}
export async function getFiles(ids) {
  const out = {};
  for (const id of ids) {
    const f = await getFile(id);
    if (f) out[id] = f;
  }
  return out;
}

export async function getSettings() {
  return (await get("settings")) || { token: "", repo: "VALPOD87/boards" };
}
export async function saveSettings(s) {
  await set("settings", s);
}

export async function getPushedFiles() {
  return new Set((await get("pushedFiles")) || []);
}
export async function addPushedFile(id) {
  const s = await getPushedFiles();
  s.add(id);
  await set("pushedFiles", [...s]);
}

export async function getLastBoard() {
  return await get("lastBoard");
}
export async function setLastBoard(id) {
  await set("lastBoard", id);
}

export { keys };
