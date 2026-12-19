// Пакетная вставка картинок: перетаскивание из Finder/браузера и Cmd+V.
// Картинки уменьшаются до 2000 px по длинной стороне и встают сеткой.
import {
  convertToExcalidrawElements,
  viewportCoordsToSceneCoords,
  CaptureUpdateAction,
} from "@excalidraw/excalidraw";

const MAX_SIDE = 2000;
const ROW_HEIGHT = 400;
const GAP = 24;

const isImage = (f) => f && f.type && f.type.startsWith("image/") && f.type !== "image/svg+xml";

export function imageFilesFrom(list) {
  return [...(list || [])].filter(isImage);
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Не удалось прочитать " + file.name));
    };
    img.src = url;
  });
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function sha1(str) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Возвращает { dataURL, mimeType, width, height } с длинной стороной ≤ 2000.
async function prepare(file) {
  const { img, url } = await loadImage(file);
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const keepPng = file.type === "image/png" || file.type === "image/webp" || file.type === "image/gif";
    const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
    // Маленькая картинка нужного формата — берём как есть, без пережатия.
    if (scale === 1 && (file.type === "image/png" || file.type === "image/jpeg")) {
      return { dataURL: await readAsDataURL(file), mimeType: file.type, width: w, height: h };
    }
    const cw = Math.round(w * scale);
    const ch = Math.round(h * scale);
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, cw, ch);
    const mimeType = keepPng ? "image/png" : "image/jpeg";
    const dataURL = canvas.toDataURL(mimeType, 0.9);
    return { dataURL, mimeType, width: cw, height: ch };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Раскладка сеткой: колонок ≈ √n (не больше 6), строки одной высоты.
function layout(items, originX, originY) {
  const cols = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(items.length))));
  const out = [];
  let y = originY;
  for (let i = 0; i < items.length; i += cols) {
    let x = originX;
    for (const it of items.slice(i, i + cols)) {
      const width = Math.round((it.width / it.height) * ROW_HEIGHT);
      out.push({ ...it, x, y, w: width, h: ROW_HEIGHT });
      x += width + GAP;
    }
    y += ROW_HEIGHT + GAP;
  }
  return out;
}

export async function insertImages(api, files, clientX, clientY) {
  const prepared = [];
  for (const f of files) {
    try {
      prepared.push(await prepare(f));
    } catch (e) {
      console.warn(e);
    }
  }
  if (!prepared.length) return;

  const appState = api.getAppState();
  let origin;
  if (clientX == null) {
    origin = viewportCoordsToSceneCoords(
      { clientX: appState.offsetLeft + appState.width / 2, clientY: appState.offsetTop + appState.height / 2 },
      appState
    );
  } else {
    origin = viewportCoordsToSceneCoords({ clientX, clientY }, appState);
  }

  const now = Date.now();
  const binaryFiles = [];
  for (const p of prepared) {
    p.fileId = await sha1(p.dataURL);
    binaryFiles.push({ id: p.fileId, dataURL: p.dataURL, mimeType: p.mimeType, created: now });
  }
  api.addFiles(binaryFiles);

  const placed = layout(prepared, origin.x, origin.y);
  const skeletons = placed.map((p) => ({
    type: "image",
    fileId: p.fileId,
    status: "saved",
    x: p.x,
    y: p.y,
    width: p.w,
    height: p.h,
  }));
  const newEls = convertToExcalidrawElements(skeletons, { regenerateIds: true });

  const selectedElementIds = {};
  newEls.forEach((e) => (selectedElementIds[e.id] = true));
  api.updateScene({
    elements: [...api.getSceneElementsIncludingDeleted(), ...newEls],
    appState: { selectedElementIds },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  // Отдалить вид, если сетка не помещается (приближать не будем — максимум 100%).
  requestAnimationFrame(() => {
    try {
      api.scrollToContent(newEls, { fitToContent: true, animate: true });
    } catch (e) {}
  });
}
