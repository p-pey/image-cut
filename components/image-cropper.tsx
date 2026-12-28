"use client";

/* eslint-disable @next/next/no-img-element */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type View = { scale: number; tx: number; ty: number };
type Rect = { x: number; y: number; w: number; h: number };
type AspectId = "free" | "original" | "1:1" | "4:3" | "3:2" | "16:9" | "3:4" | "9:16";
type Format = "png" | "jpeg" | "webp";

type DragState =
  | { kind: "pan"; startX: number; startY: number; startView: View }
  | { kind: "move"; startX: number; startY: number; startRect: Rect }
  | { kind: "resize"; handle: string; startX: number; startY: number; startRect: Rect };

// ---------------------------------------------------------------------------
// Constants & pure helpers
// ---------------------------------------------------------------------------

const MIN_RECT = 48; // smallest crop rectangle, in css px
const MAX_OUTPUT = 4096; // longest side of the exported file, in image px
const WHEEL_SENSITIVITY = 0.0016;

const ASPECT_OPTIONS: { id: AspectId; label: string }[] = [
  { id: "free", label: "Free" },
  { id: "original", label: "Original" },
  { id: "1:1", label: "1:1" },
  { id: "4:3", label: "4:3" },
  { id: "3:2", label: "3:2" },
  { id: "16:9", label: "16:9" },
  { id: "3:4", label: "3:4" },
  { id: "9:16", label: "9:16" },
];

const FORMAT_OPTIONS: { id: Format; label: string; mime: string }[] = [
  { id: "png", label: "PNG", mime: "image/png" },
  { id: "jpeg", label: "JPG", mime: "image/jpeg" },
  { id: "webp", label: "WebP", mime: "image/webp" },
];

const CHECKER: CSSProperties = {
  backgroundColor: "#131316",
  backgroundImage:
    "linear-gradient(45deg, #26262b 25%, transparent 25%, transparent 75%, #26262b 75%), linear-gradient(45deg, #26262b 25%, transparent 25%, transparent 75%, #26262b 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0, 8px 8px",
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Zoom range for a given frame: min = whole image fits inside, max = 4x fill. */
function zoomLimits(rect: Rect, iw: number, ih: number) {
  const contain = Math.min(rect.w / iw, rect.h / ih);
  const cover = Math.max(rect.w / iw, rect.h / ih);
  return { contain, cover, min: contain, max: cover * 4 };
}

/**
 * Keep the image anchored over the crop frame: the frame always shows image
 * pixels when the image is large enough, otherwise the image is centered.
 */
function clampView(v: View, rect: Rect, iw: number, ih: number): View {
  const imgW = iw * v.scale;
  const imgH = ih * v.scale;
  const tx = imgW >= rect.w ? clamp(v.tx, rect.x + rect.w - imgW, rect.x) : rect.x + (rect.w - imgW) / 2;
  const ty = imgH >= rect.h ? clamp(v.ty, rect.y + rect.h - imgH, rect.y) : rect.y + (rect.h - imgH) / 2;
  return { ...v, tx, ty };
}

/** Largest rect with the given aspect ratio, centered on (cx, cy), inside the container. */
function rectForAspect(
  aspect: number,
  cw: number,
  ch: number,
  cx: number,
  cy: number,
  margin = 0.9,
): Rect {
  const maxW = cw * margin;
  const maxH = ch * margin;
  let w = maxW;
  let h = w / aspect;
  if (h > maxH) {
    h = maxH;
    w = h * aspect;
  }
  return {
    x: clamp(cx - w / 2, 0, Math.max(0, cw - w)),
    y: clamp(cy - h / 2, 0, Math.max(0, ch - h)),
    w,
    h,
  };
}

function clampRect(r: Rect, cw: number, ch: number): Rect {
  const w = clamp(r.w, MIN_RECT, cw);
  const h = clamp(r.h, MIN_RECT, ch);
  return { w, h, x: clamp(r.x, 0, Math.max(0, cw - w)), y: clamp(r.y, 0, Math.max(0, ch - h)) };
}

/** Resize the frame from one of its 8 handles, optionally keeping an aspect ratio. */
function resizeRect(
  start: Rect,
  handle: string,
  dx: number,
  dy: number,
  cw: number,
  ch: number,
  aspect: number | null,
): Rect {
  const hasW = handle.includes("w");
  const hasE = handle.includes("e");
  const hasN = handle.includes("n");
  const hasS = handle.includes("s");

  if (aspect) {
    // Corner handles only: anchor is the opposite corner.
    const anchorX = hasW ? start.x + start.w : start.x;
    const anchorY = hasN ? start.y + start.h : start.y;
    const maxW = hasW ? anchorX : cw - anchorX;
    const maxH = hasN ? anchorY : ch - anchorY;
    let w = hasW || hasE ? Math.abs((hasW ? start.x + dx : start.x + start.w + dx) - anchorX) : start.w;
    let h = hasN || hasS ? Math.abs((hasN ? start.y + dy : start.y + start.h + dy) - anchorY) : start.h;
    const widthDriven = Math.abs(dx) / Math.max(start.w, 1) > Math.abs(dy) / Math.max(start.h, 1);
    if (widthDriven) {
      w = clamp(w, MIN_RECT, maxW);
      h = w / aspect;
      if (h > maxH) {
        h = Math.max(maxH, MIN_RECT);
        w = h * aspect;
      }
    } else {
      h = clamp(h, MIN_RECT, maxH);
      w = h * aspect;
      if (w > maxW) {
        w = Math.max(maxW, MIN_RECT);
        h = w / aspect;
      }
    }
    return { x: hasW ? anchorX - w : anchorX, y: hasN ? anchorY - h : anchorY, w, h };
  }

  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;
  if (hasW) left = clamp(start.x + dx, 0, right - MIN_RECT);
  if (hasE) right = clamp(start.x + start.w + dx, left + MIN_RECT, cw);
  if (hasN) top = clamp(start.y + dy, 0, bottom - MIN_RECT);
  if (hasS) bottom = clamp(start.y + start.h + dy, top + MIN_RECT, ch);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// ---------------------------------------------------------------------------
// Small presentational helpers
// ---------------------------------------------------------------------------

const btn =
  "rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm font-medium text-zinc-100 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-40";

const btnPrimary =
  "rounded-lg bg-sky-500 px-3 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40";

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">{title}</h2>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ImageCropper() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ scale: 1, tx: 0, ty: 0 });
  const [rect, setRect] = useState<Rect | null>(null);
  const [aspect, setAspect] = useState<AspectId>("original");
  const [format, setFormat] = useState<Format>("png");
  const [dragOver, setDragOver] = useState(false);
  const [grabbing, setGrabbing] = useState(false);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const pinchRef = useRef<{ dist: number; midX: number; midY: number; view: View } | null>(null);
  const initializedForRef = useRef<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const dragDepthRef = useRef(0);

  const iw = image?.naturalWidth ?? 0;
  const ih = image?.naturalHeight ?? 0;

  const aspectValue = (() => {
    if (!iw || !ih || aspect === "free") return null;
    if (aspect === "original") return iw / ih;
    const [a, b] = aspect.split(":").map(Number);
    return a / b;
  })();

  // Frame clamped to the container and view clamped to the frame. Both are
  // derived during render, so no effect-driven state updates are needed.
  const safeRect = rect && size.w > 0 && size.h > 0 ? clampRect(rect, size.w, size.h) : rect;

  const safeView = (() => {
    if (!safeRect || !iw || !ih) return view;
    const { min, max } = zoomLimits(safeRect, iw, ih);
    const scale = clamp(view.scale, min, max);
    if (scale !== view.scale) {
      const cx = safeRect.x + safeRect.w / 2;
      const cy = safeRect.y + safeRect.h / 2;
      const k = scale / Math.max(view.scale, 0.0001);
      return clampView({ scale, tx: cx - (cx - view.tx) * k, ty: cy - (cy - view.ty) * k }, safeRect, iw, ih);
    }
    return clampView(view, safeRect, iw, ih);
  })();

  const limits = safeRect && iw && ih ? zoomLimits(safeRect, iw, ih) : null;

  const outInfo = (() => {
    if (!safeRect || !iw || !ih || safeView.scale <= 0) return null;
    const sw = safeRect.w / safeView.scale;
    const sh = safeRect.h / safeView.scale;
    const k = Math.min(1, MAX_OUTPUT / Math.max(sw, sh));
    return { w: Math.max(1, Math.round(sw * k)), h: Math.max(1, Math.round(sh * k)) };
  })();

  const handles = (() => {
    if (!safeRect) return [];
    const list = [
      { id: "nw", x: safeRect.x, y: safeRect.y, cursor: "nwse-resize" },
      { id: "ne", x: safeRect.x + safeRect.w, y: safeRect.y, cursor: "nesw-resize" },
      { id: "sw", x: safeRect.x, y: safeRect.y + safeRect.h, cursor: "nesw-resize" },
      { id: "se", x: safeRect.x + safeRect.w, y: safeRect.y + safeRect.h, cursor: "nwse-resize" },
    ];
    if (!aspectValue) {
      list.push(
        { id: "n", x: safeRect.x + safeRect.w / 2, y: safeRect.y, cursor: "ns-resize" },
        { id: "s", x: safeRect.x + safeRect.w / 2, y: safeRect.y + safeRect.h, cursor: "ns-resize" },
        { id: "w", x: safeRect.x, y: safeRect.y + safeRect.h / 2, cursor: "ew-resize" },
        { id: "e", x: safeRect.x + safeRect.w, y: safeRect.y + safeRect.h / 2, cursor: "ew-resize" },
      );
    }
    return list;
  })();

  // -- measurement -----------------------------------------------------------
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) setSize({ w: box.width, h: box.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Initialize frame + view once per loaded image.
  useEffect(() => {
    if (!image || !objectUrl || size.w === 0 || size.h === 0) return;
    if (initializedForRef.current === objectUrl) return;
    initializedForRef.current = objectUrl;
    setAspect("original");
    const r = rectForAspect(iw / ih, size.w, size.h, size.w / 2, size.h / 2);
    setRect(r);
    const { cover } = zoomLimits(r, iw, ih);
    setView(clampView({ scale: cover, tx: 0, ty: 0 }, r, iw, ih));
  }, [image, objectUrl, size.w, size.h, iw, ih]);

  // Revoke object URLs.
  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  // Clear notices.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(t);
  }, [notice]);

  // -- zoom ------------------------------------------------------------------
  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      if (!safeRect || !iw || !ih) return;
      const { min, max } = zoomLimits(safeRect, iw, ih);
      const scale = clamp(safeView.scale * factor, min, max);
      const k = scale / Math.max(safeView.scale, 0.0001);
      setView(clampView({ scale, tx: px - (px - safeView.tx) * k, ty: py - (py - safeView.ty) * k }, safeRect, iw, ih));
    },
    [safeRect, safeView, iw, ih],
  );

  const zoomTo = useCallback(
    (which: "contain" | "cover") => {
      if (!safeRect || !iw || !ih) return;
      const { contain, cover } = zoomLimits(safeRect, iw, ih);
      const target = which === "contain" ? contain : cover;
      const cx = safeRect.x + safeRect.w / 2;
      const cy = safeRect.y + safeRect.h / 2;
      const k = target / Math.max(safeView.scale, 0.0001);
      setView(clampView({ scale: target, tx: cx - (cx - safeView.tx) * k, ty: cy - (cy - safeView.ty) * k }, safeRect, iw, ih));
    },
    [safeRect, safeView, iw, ih],
  );

  // Wheel zoom (native listener so we can prevent page scrolling).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = el.getBoundingClientRect();
      zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * WHEEL_SENSITIVITY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // -- pointer interactions ---------------------------------------------------
  const localPos = (e: { clientX: number; clientY: number }) => {
    const box = containerRef.current?.getBoundingClientRect();
    return { x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0) };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!image || !safeRect || !iw || !ih) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    const p = localPos(e);
    pointersRef.current.set(e.pointerId, p);
    try {
      containerRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }

    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
        view: safeView,
      };
      dragRef.current = null;
      return;
    }
    if (pointersRef.current.size > 2) return;

    const handle = (e.target as HTMLElement).dataset?.handle;
    if (handle) {
      dragRef.current = { kind: "resize", handle, startX: p.x, startY: p.y, startRect: safeRect };
    } else if (
      p.x >= safeRect.x &&
      p.x <= safeRect.x + safeRect.w &&
      p.y >= safeRect.y &&
      p.y <= safeRect.y + safeRect.h
    ) {
      dragRef.current = { kind: "move", startX: p.x, startY: p.y, startRect: safeRect };
    } else {
      dragRef.current = { kind: "pan", startX: p.x, startY: p.y, startView: safeView };
      setGrabbing(true);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const p = localPos(e);
    pointersRef.current.set(e.pointerId, p);
    if (!image || !safeRect || !iw || !ih || size.w === 0) return;

    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()];
      const s = pinchRef.current;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const { min, max } = zoomLimits(safeRect, iw, ih);
      const scale = clamp(s.view.scale * (dist / Math.max(s.dist, 1)), min, max);
      const k = scale / s.view.scale;
      setView(
        clampView(
          { scale, tx: midX - (s.midX - s.view.tx) * k, ty: midY - (s.midY - s.view.ty) * k },
          safeRect,
          iw,
          ih,
        ),
      );
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    const dx = p.x - drag.startX;
    const dy = p.y - drag.startY;
    if (drag.kind === "pan") {
      setView(
        clampView(
          { ...drag.startView, tx: drag.startView.tx + dx, ty: drag.startView.ty + dy },
          safeRect,
          iw,
          ih,
        ),
      );
    } else if (drag.kind === "move") {
      setRect(
        clampRect({ ...drag.startRect, x: drag.startRect.x + dx, y: drag.startRect.y + dy }, size.w, size.h),
      );
    } else {
      setRect(resizeRect(drag.startRect, drag.handle, dx, dy, size.w, size.h, aspectValue));
    }
  };

  const endPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.delete(e.pointerId);
    try {
      containerRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 0) {
      dragRef.current = null;
      setGrabbing(false);
    } else if (pointersRef.current.size === 1) {
      const [p] = [...pointersRef.current.values()];
      dragRef.current = { kind: "pan", startX: p.x, startY: p.y, startView: safeView };
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!safeRect || !iw || !ih) return;
    const step = e.shiftKey ? 40 : 10;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = delta[e.key];
    if (!d) return;
    e.preventDefault();
    setView(clampView({ ...safeView, tx: safeView.tx + d[0], ty: safeView.ty + d[1] }, safeRect, iw, ih));
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLImageElement>) => {
    if (!safeRect || !iw || !ih) return;
    const p = localPos(e);
    const { contain, cover } = zoomLimits(safeRect, iw, ih);
    zoomAt(p.x, p.y, (safeView.scale < cover * 1.4 ? cover * 2 : contain) / Math.max(safeView.scale, 0.0001));
  };

  // -- file handling ----------------------------------------------------------
  const loadFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError("That file is not an image.");
      return;
    }
    setError(null);
    setNotice(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = url;
      setObjectUrl(url);
      setImage(img);
      setFileName(file.name);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError("Could not load that image.");
    };
    img.src = url;
  };

  // -- actions ----------------------------------------------------------------
  const chooseAspect = (id: AspectId) => {
    setAspect(id);
    if (!safeRect || !iw || !ih || size.w === 0) return;
    if (id === "free") return;
    const value = id === "original" ? iw / ih : Number(id.split(":")[0]) / Number(id.split(":")[1]);
    const cx = safeRect.x + safeRect.w / 2;
    const cy = safeRect.y + safeRect.h / 2;
    const r = rectForAspect(value, size.w, size.h, cx, cy, id === "original" ? 0.9 : 0.85);
    setRect(clampRect(r, size.w, size.h));
    const { cover } = zoomLimits(r, iw, ih);
    const k = cover / Math.max(safeView.scale, 0.0001);
    setView(clampView({ scale: cover, tx: cx - (cx - safeView.tx) * k, ty: cy - (cy - safeView.ty) * k }, r, iw, ih));
  };

  const reset = () => {
    if (!image || size.w === 0) return;
    const r = rectForAspect(iw / ih, size.w, size.h, size.w / 2, size.h / 2);
    setAspect("original");
    setRect(r);
    const { cover } = zoomLimits(r, iw, ih);
    setView(clampView({ scale: cover, tx: 0, ty: 0 }, r, iw, ih));
  };

  /** Draw the cropped region to a canvas, scaled so the longest side is <= maxSide. */
  const renderCrop = (maxSide: number): { canvas: HTMLCanvasElement; w: number; h: number } | null => {
    if (!image || !safeRect) return null;
    const sx = (safeRect.x - safeView.tx) / safeView.scale;
    const sy = (safeRect.y - safeView.ty) / safeView.scale;
    const sw = safeRect.w / safeView.scale;
    const sh = safeRect.h / safeView.scale;
    const k = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k));
    const h = Math.max(1, Math.round(sh * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    if (format === "jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, -sx * k, -sy * k, iw * k, ih * k);
    return { canvas, w, h };
  };

  const download = () => {
    const result = renderCrop(MAX_OUTPUT);
    if (!result) return;
    const mime = FORMAT_OPTIONS.find((f) => f.id === format)?.mime ?? "image/png";
    result.canvas.toBlob(
      (blob) => {
        if (!blob) {
          setNotice("Export failed");
          return;
        }
        const base = fileName.replace(/\.[^.]+$/, "") || "image";
        const ext = format === "jpeg" ? "jpg" : format;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${base}-cropped.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice("Cropped image saved");
      },
      mime,
      0.92,
    );
  };

  const copy = async () => {
    const result = renderCrop(MAX_OUTPUT);
    if (!result) return;
    const mime = FORMAT_OPTIONS.find((f) => f.id === format)?.mime ?? "image/png";
    const blob = await new Promise<Blob | null>((resolve) => result.canvas.toBlob(resolve, mime, 0.92));
    if (!blob) {
      setNotice("Copy failed");
      return;
    }
    try {
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      setNotice("Cropped image copied");
    } catch {
      setNotice("Copy is not available in this browser");
    }
  };

  // Live preview of the cropped result.
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!image || !safeRect || safeView.scale <= 0) return;
    const box = canvas.width;
    const sx = (safeRect.x - safeView.tx) / safeView.scale;
    const sy = (safeRect.y - safeView.ty) / safeView.scale;
    const sw = safeRect.w / safeView.scale;
    const sh = safeRect.h / safeView.scale;
    const k = Math.min(box / sw, box / sh);
    const dw = sw * k;
    const dh = sh * k;
    const dx = (box - dw) / 2;
    const dy = (box - dh) / 2;
    if (format === "jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(dx, dy, dw, dh);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh);
  }, [image, safeRect, safeView, format]);

  const slider = limits ?? { min: 0, max: 1 };

  // -- render -----------------------------------------------------------------
  return (
    <div className="flex min-h-screen flex-col bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800/80 px-5 py-4">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight">ImageCut</h1>
            <p className="mt-0.5 text-sm text-zinc-400">
              Fit your image inside a rectangle, then save only what&apos;s inside it.
            </p>
          </div>
          <button className={btnPrimary} onClick={() => fileInputRef.current?.click()}>
            Open image
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 lg:flex-row">
        <section className="flex h-[58vh] min-h-[340px] max-h-[620px] flex-1 flex-col lg:h-auto lg:max-h-none">
          <div
            ref={containerRef}
            tabIndex={0}
            aria-label="Image crop area"
            className={`relative w-full flex-1 select-none overflow-hidden rounded-xl border outline-none transition focus-visible:ring-2 focus-visible:ring-sky-400/60 ${
              dragOver ? "border-sky-400 ring-2 ring-sky-400/40" : "border-zinc-800"
            } ${grabbing ? "cursor-grabbing" : "cursor-grab"}`}
            style={{ touchAction: "none", ...CHECKER }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endPointer}
            onPointerCancel={endPointer}
            onLostPointerCapture={endPointer}
            onKeyDown={onKeyDown}
            onDragEnter={(e) => {
              e.preventDefault();
              dragDepthRef.current += 1;
              setDragOver(true);
            }}
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={() => {
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) setDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              dragDepthRef.current = 0;
              setDragOver(false);
              loadFile(e.dataTransfer.files?.[0]);
            }}
            onDragStart={(e) => e.preventDefault()}
          >
            {image && objectUrl ? (
              <>
                <img
                  src={objectUrl}
                  alt={fileName || "Selected image"}
                  draggable={false}
                  onDoubleClick={onDoubleClick}
                  className="absolute left-0 top-0 [-webkit-user-drag:none]"
                  style={{
                    width: iw,
                    height: ih,
                    transform: `translate3d(${safeView.tx}px, ${safeView.ty}px, 0) scale(${safeView.scale})`,
                    transformOrigin: "0 0",
                    willChange: "transform",
                    touchAction: "none",
                  }}
                />
                {safeRect && (
                  <>
                    <div
                      className="absolute z-10 border-2 border-sky-400"
                      style={{
                        left: safeRect.x,
                        top: safeRect.y,
                        width: safeRect.w,
                        height: safeRect.h,
                        boxShadow: "0 0 0 9999px rgba(2, 6, 23, 0.72)",
                        cursor: "move",
                      }}
                    >
                      <div className="pointer-events-none absolute inset-0">
                        <div className="absolute left-1/3 top-0 h-full w-px bg-white/40" />
                        <div className="absolute left-2/3 top-0 h-full w-px bg-white/40" />
                        <div className="absolute left-0 top-1/3 h-px w-full bg-white/40" />
                        <div className="absolute left-0 top-2/3 h-px w-full bg-white/40" />
                      </div>
                      {outInfo && (
                        <div className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-zinc-950/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-100">
                          {outInfo.w} × {outInfo.h}
                        </div>
                      )}
                    </div>
                    {handles.map((h) => (
                      <div
                        key={h.id}
                        data-handle={h.id}
                        className="absolute z-20 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-[3px] border border-zinc-900/70 bg-white shadow-md"
                        style={{ left: h.x, top: h.y, cursor: h.cursor, touchAction: "none" }}
                      />
                    ))}
                  </>
                )}
              </>
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <svg
                  className="h-10 w-10 text-zinc-600"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={1.5}
                  stroke="currentColor"
                  aria-hidden
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5"
                  />
                </svg>
                <p className="text-sm text-zinc-300">Drag &amp; drop an image here</p>
                <p className="text-xs text-zinc-500">or</p>
                <button className={btnPrimary} onClick={() => fileInputRef.current?.click()}>
                  Choose image
                </button>
                <p className="text-xs text-zinc-600">PNG, JPG, WebP</p>
              </div>
            )}
          </div>
          <p className="mt-2 text-xs leading-5 text-zinc-500">
            Drag the image to position it · Scroll or pinch to zoom · Drag the frame to move it · Drag its
            corners to resize · Double-click to zoom · Arrow keys nudge
          </p>
        </section>

        <aside className="flex w-full shrink-0 flex-col gap-3 lg:w-80">
          <Panel title="Image">
            <p className="mb-3 truncate text-sm text-zinc-300" title={fileName}>
              {fileName || "No image selected"}
            </p>
            {error ? <p className="mb-3 text-sm text-rose-400">{error}</p> : null}
            <div className="flex gap-2">
              <button className={`${btn} flex-1`} onClick={() => fileInputRef.current?.click()}>
                {image ? "Replace" : "Choose"}
              </button>
              <button className={btn} onClick={reset} disabled={!image || size.w === 0}>
                Reset
              </button>
            </div>
          </Panel>

          <Panel title="Rectangle">
            <div className="grid grid-cols-4 gap-1.5">
              {ASPECT_OPTIONS.map((o) => (
                <button
                  key={o.id}
                  disabled={!image}
                  onClick={() => chooseAspect(o.id)}
                  className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    aspect === o.id
                      ? "border-sky-400 bg-sky-500/15 text-sky-300"
                      : "border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <p className="mt-2 text-xs text-zinc-500">
              {aspectValue ? "Corner handles keep the ratio." : "Drag corners or edges to resize."}
            </p>
          </Panel>

          <Panel title="Zoom">
            <input
              type="range"
              min={slider.min}
              max={slider.max}
              step={Math.max((slider.max - slider.min) / 200, 0.0001)}
              value={clamp(safeView.scale, slider.min, slider.max)}
              disabled={!image}
              onChange={(e) => {
                const cx = safeRect ? safeRect.x + safeRect.w / 2 : 0;
                const cy = safeRect ? safeRect.y + safeRect.h / 2 : 0;
                zoomAt(cx, cy, Number(e.target.value) / Math.max(safeView.scale, 0.0001));
              }}
              className="w-full accent-sky-400 disabled:opacity-40"
              aria-label="Zoom"
            />
            <div className="mt-3 grid grid-cols-4 gap-1.5">
              <button
                className={btn}
                disabled={!image}
                onClick={() => {
                  const cx = safeRect ? safeRect.x + safeRect.w / 2 : 0;
                  const cy = safeRect ? safeRect.y + safeRect.h / 2 : 0;
                  zoomAt(cx, cy, 0.8);
                }}
              >
                −
              </button>
              <button
                className={btn}
                disabled={!image}
                onClick={() => {
                  const cx = safeRect ? safeRect.x + safeRect.w / 2 : 0;
                  const cy = safeRect ? safeRect.y + safeRect.h / 2 : 0;
                  zoomAt(cx, cy, 1.25);
                }}
              >
                +
              </button>
              <button className={btn} disabled={!image} onClick={() => zoomTo("contain")}>
                Fit
              </button>
              <button className={btn} disabled={!image} onClick={() => zoomTo("cover")}>
                Fill
              </button>
            </div>
            <p className="mt-2 text-xs text-zinc-500">
              {Math.round(safeView.scale * 100)}% · {Math.round((limits?.contain ?? 0) * 100)}% shows the
              whole image
            </p>
          </Panel>

          <Panel title="Preview">
            <div className="flex items-center gap-3">
              <canvas
                ref={previewRef}
                width={180}
                height={180}
                style={CHECKER}
                className="h-[120px] w-[120px] shrink-0 rounded-lg border border-zinc-800"
              />
              <div className="text-xs text-zinc-400">
                <p>Output size</p>
                <p className="mt-0.5 text-sm font-semibold text-zinc-100">
                  {outInfo ? `${outInfo.w} × ${outInfo.h} px` : "—"}
                </p>
                <p className="mt-2">
                  Format: {FORMAT_OPTIONS.find((f) => f.id === format)?.label}
                </p>
              </div>
            </div>
          </Panel>

          <Panel title="Save">
            <div className="grid grid-cols-3 gap-1.5">
              {FORMAT_OPTIONS.map((f) => (
                <button
                  key={f.id}
                  disabled={!image}
                  onClick={() => setFormat(f.id)}
                  className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    format === f.id
                      ? "border-sky-400 bg-sky-500/15 text-sky-300"
                      : "border-zinc-700 bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <button className={`${btnPrimary} mt-3 w-full`} onClick={download} disabled={!image}>
              Download cropped image
            </button>
            <button className={`${btn} mt-2 w-full`} onClick={copy} disabled={!image}>
              Copy to clipboard
            </button>
            {notice ? <p className="mt-2 text-xs text-emerald-400">{notice}</p> : null}
          </Panel>
        </aside>
      </main>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          loadFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}
