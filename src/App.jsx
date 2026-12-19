import React, { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw, MainMenu, restoreElements } from "@excalidraw/excalidraw";
import * as store from "./store.js";
import * as sync from "./sync.js";
import { imageFilesFrom, insertImages } from "./images.js";

const KEEP_APPSTATE = ["viewBackgroundColor", "gridSize", "gridModeEnabled", "scrollX", "scrollY", "zoom", "objectsSnapModeEnabled"];
const DEFAULTS = { currentItemRoughness: 0, currentItemFontFamily: 6, objectsSnapModeEnabled: true };

const versionOf = (els) => els.reduce((a, e) => a + e.version * 31 + (e.isDeleted ? 7 : 0), els.length);

export default function App() {
  const [index, setIndex] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [initialData, setInitialData] = useState(null);
  const [tick, setTick] = useState(0);
  const [cfg, setCfg] = useState(null);
  const [status, setStatus] = useState("local");
  const [error, setError] = useState("");
  const [sidebar, setSidebar] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const lastVersion = useRef(0);
  const lastBg = useRef("");
  const pending = useRef(null);
  const saveTimer = useRef(null);
  const pushTimer = useRef(null);
  const dirty = useRef(new Set());
  const cfgRef = useRef(null);
  const currentRef = useRef(null);
  const knownFiles = useRef(new Set());
  const apiRef = useRef(null);
  const canvasRef = useRef(null);
  const pointer = useRef(null);

  const visible = index.filter((b) => !b.deleted).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  // ---------- загрузка доски ----------
  const openBoard = useCallback(async (id) => {
    await flushSave();
    const board = (await store.getBoard(id)) || { elements: [], appState: {}, fileIds: [] };
    const files = await store.getFiles(board.fileIds || []);
    knownFiles.current = new Set(Object.keys(files));
    lastVersion.current = versionOf(board.elements || []);
    lastBg.current = null; // первый onChange после открытия запомнит текущее состояние
    currentRef.current = id;
    setInitialData({
      elements: board.elements || [],
      appState: { ...DEFAULTS, ...(board.appState || {}) },
      files,
    });
    setCurrentId(id);
    setTick((t) => t + 1);
    store.setLastBoard(id);
  }, []);

  async function refreshIndex() {
    const list = await store.getIndex();
    setIndex(list);
    return list;
  }

  async function createBoard(name, autoRename = true) {
    const id = store.uid();
    const now = Date.now();
    await store.saveBoard(id, { elements: [], appState: {}, fileIds: [], updatedAt: now });
    const list = await store.getIndex();
    list.push({ id, name: name || "Новая доска", updatedAt: now });
    await store.saveIndex(list);
    await refreshIndex();
    markDirty(id);
    await openBoard(id);
    if (autoRename) setEditing(id);
  }

  // ---------- старт ----------
  useEffect(() => {
    (async () => {
      const s = await store.getSettings();
      setCfg(s);
      cfgRef.current = s;
      let list = await refreshIndex();
      if (sync.isConfigured(s)) {
        try {
          setStatus("syncing");
          await sync.syncAll(s);
          setStatus("ok");
          list = await refreshIndex();
        } catch (e) {
          setStatus("error");
          setError(e.message);
        }
      }
      const alive = list.filter((b) => !b.deleted);
      if (!alive.length) return createBoard("Первая доска", false);
      const last = await store.getLastBoard();
      const target = alive.find((b) => b.id === last) || alive[0];
      openBoard(target.id);
    })();
    const onUnload = () => flushSave();
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  // ---------- пакетная вставка картинок ----------
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onMove = (e) => (pointer.current = { x: e.clientX, y: e.clientY });
    const onDrop = (e) => {
      const files = imageFilesFrom(e.dataTransfer && e.dataTransfer.files);
      if (!files.length || !apiRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      insertImages(apiRef.current, files, e.clientX, e.clientY);
    };
    const onPaste = (e) => {
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const files = imageFilesFrom(e.clipboardData && e.clipboardData.files);
      if (!files.length || !apiRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const p = pointer.current;
      const r = el.getBoundingClientRect();
      const inside = p && p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
      insertImages(apiRef.current, files, inside ? p.x : null, inside ? p.y : null);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("drop", onDrop, true);
    document.addEventListener("paste", onPaste, true);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("drop", onDrop, true);
      document.removeEventListener("paste", onPaste, true);
    };
  }, []);

  // ---------- рамка выделяет всё, чего касается ----------
  const box = useRef(null); // { rect, additive, prev }
  const shiftAtDown = useRef(false);
  const prevSelection = useRef({});

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onDown = (e) => {
      shiftAtDown.current = e.shiftKey;
      const api = apiRef.current;
      prevSelection.current = api ? { ...api.getAppState().selectedElementIds } : {};
    };
    el.addEventListener("pointerdown", onDown, true);
    return () => el.removeEventListener("pointerdown", onDown, true);
  }, []);

  function trackBoxSelection(elements, appState) {
    const sel = appState.selectionElement;
    if (sel && sel.type === "selection") {
      const x1 = Math.min(sel.x, sel.x + sel.width);
      const x2 = Math.max(sel.x, sel.x + sel.width);
      const y1 = Math.min(sel.y, sel.y + sel.height);
      const y2 = Math.max(sel.y, sel.y + sel.height);
      box.current = { x1, y1, x2, y2, additive: shiftAtDown.current, prev: prevSelection.current };
      return;
    }
    if (!box.current) return;
    const b = box.current;
    box.current = null;
    if (b.x2 - b.x1 < 2 && b.y2 - b.y1 < 2) return;
    const api = apiRef.current;
    if (!api) return;

    const live = elements.filter((e) => !e.isDeleted && !e.locked);
    const byId = new Map(live.map((e) => [e.id, e]));
    const bounds = (e) => {
      if (Array.isArray(e.points) && e.points.length) {
        const xs = e.points.map((p) => p[0]);
        const ys = e.points.map((p) => p[1]);
        return [e.x + Math.min(...xs), e.y + Math.min(...ys), e.x + Math.max(...xs), e.y + Math.max(...ys)];
      }
      return [Math.min(e.x, e.x + e.width), Math.min(e.y, e.y + e.height), Math.max(e.x, e.x + e.width), Math.max(e.y, e.y + e.height)];
    };
    const hit = new Set();
    for (const e of live) {
      const target = e.containerId && byId.has(e.containerId) ? byId.get(e.containerId) : e;
      const [ex1, ey1, ex2, ey2] = bounds(e);
      if (ex1 <= b.x2 && ex2 >= b.x1 && ey1 <= b.y2 && ey2 >= b.y1) hit.add(target.id);
    }
    if (!hit.size && !b.additive) return;

    const selectedElementIds = b.additive ? { ...b.prev } : {};
    const selectedGroupIds = {};
    for (const id of hit) {
      const e = byId.get(id);
      const gid = e.groupIds && e.groupIds.length ? e.groupIds[e.groupIds.length - 1] : null;
      if (gid) {
        selectedGroupIds[gid] = true;
        for (const g of live) if (g.groupIds && g.groupIds.includes(gid)) selectedElementIds[g.id] = true;
      } else {
        selectedElementIds[id] = true;
      }
    }
    const same =
      Object.keys(selectedElementIds).length === Object.keys(appState.selectedElementIds || {}).length &&
      Object.keys(selectedElementIds).every((k) => appState.selectedElementIds[k]);
    if (same) return;
    setTimeout(() => api.updateScene({ appState: { selectedElementIds, selectedGroupIds } }), 0);
  }

  // ---------- сохранение ----------
  function markDirty(id) {
    dirty.current.add(id);
    if (!sync.isConfigured(cfgRef.current)) return;
    setStatus("pending");
    clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(pushDirty, 4000);
  }

  async function pushDirty() {
    const c = cfgRef.current;
    if (!sync.isConfigured(c)) return;
    if (pending.current) await flushSave();
    const ids = [...dirty.current];
    dirty.current.clear();
    if (!ids.length) return;
    setStatus("syncing");
    try {
      for (const id of ids) await sync.pushBoard(c, id);
      setStatus(dirty.current.size ? "pending" : "ok");
      setError("");
    } catch (e) {
      ids.forEach((id) => dirty.current.add(id));
      setStatus("error");
      setError(e.message);
    }
  }

  async function flushSave() {
    clearTimeout(saveTimer.current);
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    const { id, elements, appState, files } = p;
    const live = elements.filter((e) => !e.isDeleted);
    const fileIds = [...new Set(live.filter((e) => e.type === "image" && e.fileId).map((e) => e.fileId))];
    for (const fid of fileIds) {
      if (knownFiles.current.has(fid)) continue;
      const f = files[fid];
      if (f) {
        await store.saveFile({ id: f.id, mimeType: f.mimeType, dataURL: f.dataURL, created: f.created || Date.now() });
        knownFiles.current.add(fid);
      }
    }
    const keep = {};
    for (const k of KEEP_APPSTATE) if (appState[k] !== undefined) keep[k] = appState[k];
    const now = Date.now();
    await store.saveBoard(id, { elements: live, appState: keep, fileIds, updatedAt: now });
    const list = await store.getIndex();
    const item = list.find((b) => b.id === id);
    if (item) item.updatedAt = now;
    await store.saveIndex(list);
    setIndex(list);
    markDirty(id);
  }

  const onChange = useCallback((elements, appState, files) => {
    trackBoxSelection(elements, appState);
    const id = currentRef.current;
    if (!id) return;
    const v = versionOf(elements);
    const bg = appState.viewBackgroundColor + "|" + appState.objectsSnapModeEnabled;
    if (lastBg.current === null) {
      lastBg.current = bg;
      if (v === lastVersion.current) return;
    }
    if (v === lastVersion.current && bg === lastBg.current) return;
    lastVersion.current = v;
    lastBg.current = bg;
    pending.current = { id, elements, appState, files };
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, 700);
  }, []);

  // Кириллица в шрифте Nunito грузится лениво — подгружаем заранее и
  // пересчитываем ширину текстов, чтобы надписи не обрезались.
  const onApi = useCallback((api) => {
    apiRef.current = api;
    if (!api) return;
    let tries = 0;
    const tick = () => {
      const faces = [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "Nunito");
      if (!faces.length && tries++ < 40) return setTimeout(tick, 100);
      Promise.all(faces.map((f) => f.load().catch(() => null))).then(() => {
        const els = api.getSceneElementsIncludingDeleted();
        if (!els.some((e) => e.type === "text")) return;
        api.updateScene({ elements: restoreElements(els, null, { refreshDimensions: true, repairBindings: true }) });
      });
    };
    tick();
  }, []);

  // ---------- действия со списком ----------
  async function rename(id, name) {
    const list = await store.getIndex();
    const item = list.find((b) => b.id === id);
    if (item && name.trim() && item.name !== name.trim()) {
      item.name = name.trim();
      item.updatedAt = Date.now();
      const board = await store.getBoard(id);
      if (board) await store.saveBoard(id, { ...board, updatedAt: item.updatedAt });
      await store.saveIndex(list);
      setIndex([...list]);
      markDirty(id);
    }
    setEditing(null);
  }

  async function removeBoard(id) {
    const item = index.find((b) => b.id === id);
    if (!confirm(`Удалить доску «${item?.name}»? Она исчезнет и на других устройствах.`)) return;
    const list = await store.getIndex();
    const it = list.find((b) => b.id === id);
    it.deleted = true;
    it.updatedAt = Date.now();
    await store.saveIndex(list);
    await store.removeBoard(id);
    setIndex([...list]);
    if (sync.isConfigured(cfgRef.current)) sync.pushIndexOnly(cfgRef.current).catch(() => {});
    const alive = list.filter((b) => !b.deleted);
    if (id === currentId) {
      if (alive.length) openBoard(alive[0].id);
      else createBoard("Новая доска");
    }
  }

  async function manualSync() {
    const c = cfgRef.current;
    if (!sync.isConfigured(c)) return setSettingsOpen(true);
    await flushSave();
    setStatus("syncing");
    try {
      await pushDirty();
      const { changed } = await sync.syncAll(c);
      const list = await refreshIndex();
      if (changed) {
        const cur = list.find((b) => b.id === currentRef.current && !b.deleted);
        const alive = list.filter((b) => !b.deleted);
        openBoard(cur ? cur.id : alive[0]?.id);
      }
      setStatus("ok");
      setError("");
    } catch (e) {
      setStatus("error");
      setError(e.message);
    }
  }

  async function saveCfg(next) {
    await sync.checkAccess(next);
    await store.saveSettings(next);
    setCfg(next);
    cfgRef.current = next;
    setSettingsOpen(false);
    const list = await store.getIndex();
    list.forEach((b) => dirty.current.add(b.id));
    await manualSync();
  }

  const statusText = {
    local: "Только в браузере",
    pending: "Есть изменения…",
    syncing: "Синхронизирую…",
    ok: "Синхронизировано",
    error: "Ошибка синхронизации",
  }[status];

  return (
    <div className={"app" + (sidebar ? "" : " collapsed")}>
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" />
          <span>ДОСКИ</span>
          <button className="icon" title="Свернуть" onClick={() => setSidebar(false)}>‹</button>
        </div>
        <button className="new" onClick={() => createBoard()}>+ Новая доска</button>
        <ul className="list">
          {visible.map((b) => (
            <li key={b.id} className={b.id === currentId ? "active" : ""} onClick={() => b.id !== currentId && openBoard(b.id)}>
              {editing === b.id ? (
                <input
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  defaultValue={b.name}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => rename(b.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.target.blur();
                    if (e.key === "Escape") setEditing(null);
                  }}
                />
              ) : (
                <>
                  <span className="name" onDoubleClick={(e) => { e.stopPropagation(); setEditing(b.id); }}>{b.name}</span>
                  <span className="actions">
                    <button className="icon" title="Переименовать" onClick={(e) => { e.stopPropagation(); setEditing(b.id); }}>✎</button>
                    <button className="icon" title="Удалить" onClick={(e) => { e.stopPropagation(); removeBoard(b.id); }}>×</button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
        <div className="footer">
          <button className={"status " + status} onClick={manualSync} title={error || "Синхронизировать сейчас"}>
            <span className="dot" />
            {statusText}
          </button>
          <button className="icon gear" title="Синхронизация" onClick={() => setSettingsOpen(true)}>⚙</button>
        </div>
      </aside>

      <main className="canvas" ref={canvasRef}>
        {!sidebar && (
          <button className="open-sidebar" onClick={() => setSidebar(true)} title="Список досок">☰</button>
        )}
        {initialData && (
          <Excalidraw
            key={currentId + ":" + tick}
            initialData={initialData}
            onChange={onChange}
            excalidrawAPI={onApi}
            theme="dark"
            langCode="ru-RU"
            UIOptions={{ canvasActions: { toggleTheme: false } }}
          >
            <MainMenu>
              <MainMenu.DefaultItems.LoadScene />
              <MainMenu.DefaultItems.Export />
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
              <MainMenu.DefaultItems.Help />
            </MainMenu>
          </Excalidraw>
        )}
      </main>

      {settingsOpen && <Settings cfg={cfg} onClose={() => setSettingsOpen(false)} onSave={saveCfg} />}
    </div>
  );
}

function Settings({ cfg, onClose, onSave }) {
  const [token, setToken] = useState(cfg?.token || "");
  const [repo, setRepo] = useState(cfg?.repo || "VALPOD87/boards");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Синхронизация между устройствами</h3>
        <p>Доски хранятся в браузере и копируются в приватный репозиторий GitHub. Токен остаётся только в этом браузере.</p>
        <label>Приватный репозиторий</label>
        <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="VALPOD87/boards" />
        <label>Токен GitHub (fine-grained, доступ Contents: Read and write только к этому репозиторию)</label>
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" />
        {err && <div className="err">{err}</div>}
        <div className="row">
          <button className="ghost" onClick={onClose}>Отмена</button>
          <button
            className="primary"
            disabled={busy || !token || !repo}
            onClick={async () => {
              setBusy(true);
              setErr("");
              try {
                await onSave({ token: token.trim(), repo: repo.trim() });
              } catch (e) {
                setErr(e.message);
              }
              setBusy(false);
            }}
          >
            {busy ? "Проверяю…" : "Подключить"}
          </button>
        </div>
      </div>
    </div>
  );
}
