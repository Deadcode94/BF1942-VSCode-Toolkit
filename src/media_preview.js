"use strict";

const fs = require("fs");
const path = require("path");
const { decodeImageToPng, parseWavInfo } = require("./asset_decoder");
const { parseStandardMesh, parseRsMaterials, patchSmCollisionMatIds, patchRsSubshaderText } = require("./sm_parser");
const { buildMeshPreviewHtml } = require("./mesh_preview");

function escapeHtml(s) {
    return String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function formatBytes(n) {
    if (!n || n <= 0) return "0 B";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec) {
    if (!sec || !Number.isFinite(sec)) return "0.00s";
    if (sec < 60) return `${sec.toFixed(2)}s`;
    const m = Math.floor(sec / 60);
    const s = (sec % 60).toFixed(1).padStart(4, "0");
    return `${m}:${s}`;
}

function buildImagePreviewHtml(meta, payload) {
    const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "texture").replace(/\\/g, "/"));
    const sourceLabel = payload.rfaPath
        ? `[${payload.layer || "RFA"}] ${path.basename(payload.rfaPath)} :: ${payload.rfaMember || payload.relPath || ""}`
        : `[${payload.layer || "DISK"}] ${payload.absPath || ""}`;
    const hasRfa = Boolean(payload.rfaPath);
    const mipText = meta.mipCount > 1 ? `${meta.mipCount} mips` : "1 mip";
    const alphaText = meta.hasAlpha ? "Alpha" : "Opaque";

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>BF1942 Image Preview — ${escapeHtml(fileName)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
    color: var(--vscode-editor-foreground, #d4d4d4);
    background: var(--vscode-editor-background, #1e1e1e);
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  .header {
    padding: 10px 14px;
    border-bottom: 1px solid var(--vscode-panel-border, #333);
    background: var(--vscode-sideBar-background, #252526);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .title-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .title { font-weight: 600; font-size: 14px; }
  .source {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    opacity: 0.78;
    word-break: break-all;
  }
  .pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .pill {
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 10px;
    background: var(--vscode-badge-background, #3a3d41);
    color: var(--vscode-badge-foreground, #fff);
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .group {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--vscode-panel-border, #444);
    border-radius: 4px;
    overflow: hidden;
  }
  button {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
    border: none;
    padding: 4px 9px;
    font-size: 12px;
    cursor: pointer;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, #4e5257); }
  button.active {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
  }
  .group button + button { border-left: 1px solid var(--vscode-panel-border, #444); }
  .spacer { flex: 1; }
  .zoom-label { font-size: 11.5px; opacity: 0.8; min-width: 44px; text-align: center; }
  .stage {
    flex: 1;
    position: relative;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    user-select: none;
    cursor: grab;
    touch-action: none;
  }
  .stage.dragging { cursor: grabbing; }
  .stage.bg-checker {
    background-image:
      linear-gradient(45deg, #2c2c2c 25%, transparent 25%),
      linear-gradient(-45deg, #2c2c2c 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #2c2c2c 75%),
      linear-gradient(-45deg, transparent 75%, #2c2c2c 75%);
    background-size: 16px 16px;
    background-position: 0 0, 0 8px, 8px -8px, -8px 0;
    background-color: #1f1f1f;
  }
  .stage.bg-dark { background: #101010; }
  .stage.bg-light { background: #e8e8e8; }
  canvas {
    image-rendering: pixelated;
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45);
    border: 1px solid rgba(128, 128, 128, 0.35);
    transform-origin: center center;
    will-change: transform;
    flex-shrink: 0;
  }
  .hint-bar {
    position: absolute;
    right: 10px;
    bottom: 8px;
    font-size: 11px;
    opacity: 0.65;
    pointer-events: none;
    background: rgba(0, 0, 0, 0.45);
    color: #fff;
    padding: 2px 7px;
    border-radius: 3px;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="title-row">
      <div class="title">${escapeHtml(fileName)}</div>
      <div class="pills">
        <span class="pill">${meta.origWidth} &times; ${meta.origHeight}</span>
        <span class="pill">${escapeHtml(meta.format)}</span>
        <span class="pill">${escapeHtml(mipText)}</span>
        <span class="pill">${escapeHtml(alphaText)}</span>
        <span class="pill">${escapeHtml(formatBytes(meta.byteLength))}</span>
      </div>
    </div>
    <div class="source">${escapeHtml(sourceLabel)}</div>
    <div class="toolbar">
      <div class="group" id="zoomGroup">
        <button data-zoom="fit" class="active">Fit</button>
        <button data-zoom="1">100%</button>
        <button data-zoom="2">200%</button>
        <button data-zoom="4">400%</button>
        <button id="zoomOut">&minus;</button>
        <button id="zoomIn">+</button>
      </div>
      <span class="zoom-label" id="zoomLabel">Fit</span>
      <div class="group" id="bgGroup">
        <button data-bg="checker" class="active">Checker</button>
        <button data-bg="dark">Dark</button>
        <button data-bg="light">Light</button>
      </div>
      <div class="group" id="chanGroup">
        <button data-ch="rgba" class="active">RGBA</button>
        <button data-ch="rgb">RGB</button>
        <button data-ch="alpha">Alpha</button>
      </div>
      <div class="spacer"></div>
      ${hasRfa ? '<button id="btnLocate">Locate in RFA Inspector</button>' : ""}
      <button id="btnReveal">Reveal in Explorer</button>
    </div>
  </div>
  <div class="stage bg-checker" id="stage" tabindex="0">
    <canvas id="canvas"></canvas>
    <div class="hint-bar">Scroll: zoom &middot; Drag: pan &middot; Double-click: Fit / 100%</div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    const PNG_SRC = "data:image/png;base64,${meta.pngBase64}";
    const canvas = document.getElementById("canvas");
    const ctx = canvas.getContext("2d");
    const stage = document.getElementById("stage");
    const zoomLabel = document.getElementById("zoomLabel");

    let origImageData = null;
    let imgW = ${meta.width};
    let imgH = ${meta.height};
    let channelMode = "rgba";
    let zoomMode = "fit";
    let zoomScale = 1;
    let panX = 0;
    let panY = 0;
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let panStartX = 0;
    let panStartY = 0;

    function updateCanvasTransform() {
      canvas.style.width = imgW + "px";
      canvas.style.height = imgH + "px";
      canvas.style.transform = "translate(" + panX.toFixed(1) + "px, " + panY.toFixed(1) + "px) scale(" + zoomScale + ")";
      canvas.style.imageRendering = zoomScale >= 1.5 ? "pixelated" : "auto";
      zoomLabel.textContent = Math.round(zoomScale * 100) + "%";
    }

    function applyZoom(resetPan = false) {
      if (zoomMode === "fit") {
        const pad = 40;
        const maxW = Math.max(64, stage.clientWidth - pad);
        const maxH = Math.max(64, stage.clientHeight - pad);
        zoomScale = Math.min(maxW / imgW, maxH / imgH, 4);
        if (zoomScale > 1 && Math.max(imgW, imgH) >= 256) zoomScale = 1;
        panX = 0;
        panY = 0;
      } else if (resetPan) {
        panX = 0;
        panY = 0;
      }
      updateCanvasTransform();
    }

    function renderChannel() {
      if (!origImageData) return;
      if (channelMode === "rgba") {
        ctx.putImageData(origImageData, 0, 0);
        return;
      }
      const src = origImageData.data;
      const out = ctx.createImageData(imgW, imgH);
      const dst = out.data;
      if (channelMode === "rgb") {
        for (let i = 0; i < src.length; i += 4) {
          dst[i] = src[i];
          dst[i + 1] = src[i + 1];
          dst[i + 2] = src[i + 2];
          dst[i + 3] = 255;
        }
      } else {
        for (let i = 0; i < src.length; i += 4) {
          const a = src[i + 3];
          dst[i] = a;
          dst[i + 1] = a;
          dst[i + 2] = a;
          dst[i + 3] = 255;
        }
      }
      ctx.putImageData(out, 0, 0);
    }

    const img = new Image();
    img.onload = () => {
      imgW = img.naturalWidth || imgW;
      imgH = img.naturalHeight || imgH;
      canvas.width = imgW;
      canvas.height = imgH;
      ctx.drawImage(img, 0, 0);
      origImageData = ctx.getImageData(0, 0, imgW, imgH);
      renderChannel();
      applyZoom(true);
    };
    img.src = PNG_SRC;

    window.addEventListener("resize", () => { if (zoomMode === "fit") applyZoom(true); });

    document.getElementById("zoomGroup").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      const z = btn.getAttribute("data-zoom");
      if (!z) return;
      for (const b of document.querySelectorAll("#zoomGroup button[data-zoom]")) b.classList.remove("active");
      btn.classList.add("active");
      if (z === "fit") {
        zoomMode = "fit";
      } else {
        zoomMode = "fixed";
        zoomScale = parseFloat(z) || 1;
      }
      applyZoom(true);
    });

    const stepZoom = (factor, anchorClientX, anchorClientY) => {
      for (const b of document.querySelectorAll("#zoomGroup button[data-zoom]")) b.classList.remove("active");
      const oldScale = zoomScale;
      const nextScale = Math.max(0.1, Math.min(16, oldScale * factor));
      zoomMode = "fixed";
      if (typeof anchorClientX === "number" && typeof anchorClientY === "number" && oldScale > 0) {
        const rect = stage.getBoundingClientRect();
        const cx = anchorClientX - (rect.left + rect.width / 2);
        const cy = anchorClientY - (rect.top + rect.height / 2);
        const ratio = nextScale / oldScale;
        panX = cx - (cx - panX) * ratio;
        panY = cy - (cy - panY) * ratio;
      }
      zoomScale = nextScale;
      updateCanvasTransform();
    };
    document.getElementById("zoomIn").addEventListener("click", () => stepZoom(1.25));
    document.getElementById("zoomOut").addEventListener("click", () => stepZoom(0.8));

    // Support both plain scroll wheel and Ctrl/Shift+wheel zoom reliably even when opened beside .con
    window.addEventListener("wheel", (e) => {
      if (!stage.contains(e.target) && e.target !== stage) return;
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 1.18 : 0.85, e.clientX, e.clientY);
    }, { passive: false });

    // Mouse click + drag panning
    stage.addEventListener("mousedown", (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      e.preventDefault();
      stage.focus({ preventScroll: true });
      isDragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      panStartX = panX;
      panStartY = panY;
      stage.classList.add("dragging");
    });
    window.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      panX = panStartX + (e.clientX - dragStartX);
      panY = panStartY + (e.clientY - dragStartY);
      updateCanvasTransform();
    });
    const endDrag = () => {
      if (!isDragging) return;
      isDragging = false;
      stage.classList.remove("dragging");
    };
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("blur", endDrag);

    // Double-click toggles Fit <-> 100%
    stage.addEventListener("dblclick", (e) => {
      e.preventDefault();
      for (const b of document.querySelectorAll("#zoomGroup button[data-zoom]")) b.classList.remove("active");
      if (zoomMode === "fit") {
        zoomMode = "fixed";
        zoomScale = 1;
        const b1 = document.querySelector('#zoomGroup button[data-zoom="1"]');
        if (b1) b1.classList.add("active");
        applyZoom(true);
      } else {
        zoomMode = "fit";
        const bf = document.querySelector('#zoomGroup button[data-zoom="fit"]');
        if (bf) bf.classList.add("active");
        applyZoom(true);
      }
    });

    document.getElementById("bgGroup").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-bg]");
      if (!btn) return;
      for (const b of document.querySelectorAll("#bgGroup button")) b.classList.remove("active");
      btn.classList.add("active");
      stage.className = "stage bg-" + btn.getAttribute("data-bg") + (isDragging ? " dragging" : "");
    });

    document.getElementById("chanGroup").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-ch]");
      if (!btn) return;
      for (const b of document.querySelectorAll("#chanGroup button")) b.classList.remove("active");
      btn.classList.add("active");
      channelMode = btn.getAttribute("data-ch") || "rgba";
      renderChannel();
    });

    const btnLocate = document.getElementById("btnLocate");
    if (btnLocate) btnLocate.addEventListener("click", () => vscode.postMessage({ type: "locate" }));
    document.getElementById("btnReveal").addEventListener("click", () => vscode.postMessage({ type: "reveal" }));
  </script>
</body>
</html>`;
}

function buildAudioPreviewHtml(meta, wavBase64, payload) {
    const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "sound.wav").replace(/\\/g, "/"));
    const sourceLabel = payload.rfaPath
        ? `[${payload.layer || "RFA"}] ${path.basename(payload.rfaPath)} :: ${payload.rfaMember || payload.relPath || ""}`
        : `[${payload.layer || "DISK"}] ${payload.absPath || ""}`;
    const hasRfa = Boolean(payload.rfaPath);
    const playlist = Array.isArray(payload.playlist) ? payload.playlist : [];
    const hasPlaylist = playlist.length > 1;
    const activeIndex = (typeof payload.activeIndex === "number" && payload.activeIndex >= 0 && payload.activeIndex < playlist.length)
        ? payload.activeIndex
        : 0;
    const sscTitle = String(payload.sscTitle || "");
    const safePlaylistJson = JSON.stringify(playlist.map((p, idx) => ({
        index: idx,
        fileName: p.fileName || p.label || "sound.wav",
        group: p.group || "Sounds",
        lang: p.lang || "",
        layer: p.layer || ""
    }))).replace(/</g, "\\u003c");
    const initMetaJson = JSON.stringify({
        fileName,
        sourceLabel,
        hasRfa,
        durationStr: formatDuration(meta.durationSec),
        sampleRate: meta.sampleRate,
        channelLabel: meta.channelLabel,
        formatLabel: meta.formatLabel,
        sizeStr: formatBytes(meta.byteLength),
        peaks: meta.peaks || [],
        activeIndex,
        sscTitle
    }).replace(/</g, "\\u003c");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>BF1942 Audio Preview — ${escapeHtml(sscTitle || fileName)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
  body {
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
    color: var(--vscode-editor-foreground, #d4d4d4);
    background: var(--vscode-editor-background, #1e1e1e);
    display: flex;
    flex-direction: column;
  }
  .layout {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .sidebar {
    flex: 0 0 300px;
    border-right: 1px solid var(--vscode-panel-border, #333);
    background: var(--vscode-sideBar-background, #252526);
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
  }
  .sidebar.collapsed { display: none; }
  .sb-hdr {
    padding: 9px 10px 7px 10px;
    border-bottom: 1px solid var(--vscode-panel-border, #333);
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 0 0 auto;
  }
  .sb-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-weight: 600;
    font-size: 12px;
  }
  .sb-search {
    width: 100%;
    background: var(--vscode-input-background, rgba(0,0,0,0.22));
    color: var(--vscode-input-foreground, inherit);
    border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
    border-radius: 3px;
    padding: 4px 7px;
    font-size: 11.5px;
    outline: none;
  }
  .lang-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .lang-pill {
    background: rgba(128,128,128,0.16);
    color: inherit;
    border: 1px solid rgba(128,128,128,0.3);
    border-radius: 10px;
    padding: 1px 7px;
    font-size: 10.5px;
    cursor: pointer;
  }
  .lang-pill.active {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
    border-color: var(--vscode-button-background, #0e639c);
  }
  .sb-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 0 12px 0;
  }
  .sb-group {
    font-size: 10.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.3px;
    color: var(--vscode-descriptionForeground, #999);
    padding: 8px 10px 3px 10px;
  }
  .sb-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 5px 10px;
    cursor: pointer;
    font-size: 12px;
    border-left: 2px solid transparent;
  }
  .sb-item:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
  .sb-item.active {
    background: var(--vscode-list-activeSelectionBackground, rgba(55,148,255,0.24));
    border-left-color: #4ea1f3;
    font-weight: 600;
  }
  .sb-name {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sb-lang {
    flex: 0 0 auto;
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(78,201,176,0.18);
    color: #73e2cb;
  }
  .main-stage {
    flex: 1 1 auto;
    min-width: 0;
    overflow-y: auto;
    padding: 20px;
  }
  .card {
    max-width: 740px;
    margin: 0 auto;
    padding: 18px 20px;
    border: 1px solid var(--vscode-panel-border, #333);
    border-radius: 6px;
    background: var(--vscode-sideBar-background, #252526);
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .title-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .title { font-weight: 600; font-size: 15px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .source {
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    opacity: 0.78;
    word-break: break-all;
  }
  .pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .pill {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 10px;
    background: var(--vscode-badge-background, #3a3d41);
    color: var(--vscode-badge-foreground, #fff);
  }
  canvas {
    width: 100%;
    height: 110px;
    border-radius: 4px;
    background: var(--vscode-editor-background, #181818);
    border: 1px solid var(--vscode-panel-border, #333);
    cursor: pointer;
  }
  audio { width: 100%; }
  .controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  button {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
    border: none;
    border-radius: 4px;
    padding: 5px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  button.primary {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
  }
  button:hover { opacity: 0.92; }
  button:disabled { opacity: 0.4; cursor: default; }
  label.loop {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    cursor: pointer;
    user-select: none;
  }
  .spacer { flex: 1; }
  .status-msg { font-size: 11px; color: var(--vscode-descriptionForeground, #aaa); }
</style>
</head>
<body>
  <div class="layout">
    <aside class="sidebar${hasPlaylist ? "" : " collapsed"}" id="sidebar">
      <div class="sb-hdr">
        <div class="sb-title-row">
          <span id="sbTitle">${escapeHtml(sscTitle || "Sounds")} (${playlist.length})</span>
          <button id="btnCollapseSb" style="padding:2px 6px;font-size:11px" title="Hide playlist sidebar">◀</button>
        </div>
        <input class="sb-search" id="sbSearch" type="text" placeholder="Filter sounds or nationality..." />
        <div class="lang-pills" id="langPills"></div>
      </div>
      <div class="sb-list" id="sbList"></div>
    </aside>
    <main class="main-stage">
      <div class="card">
        <div class="title-row">
          <div class="title">
            ${hasPlaylist ? '<button id="btnToggleSb" style="padding:2px 7px;font-size:11.5px" title="Toggle sounds sidebar">☰ Playlist</button>' : ""}
            <span id="trackTitle">&#9835; ${escapeHtml(fileName)}</span>
          </div>
          <div class="pills" id="metaPills">
            <span class="pill">${escapeHtml(formatDuration(meta.durationSec))}</span>
            <span class="pill">${meta.sampleRate} Hz</span>
            <span class="pill">${escapeHtml(meta.channelLabel)}</span>
            <span class="pill">${escapeHtml(meta.formatLabel)}</span>
            <span class="pill">${escapeHtml(formatBytes(meta.byteLength))}</span>
          </div>
        </div>
        <div class="source" id="sourceLabel">${escapeHtml(sourceLabel)}</div>
        <canvas id="wave" width="680" height="110" title="Click anywhere to seek"></canvas>
        <audio id="player" controls autoplay src="data:audio/wav;base64,${wavBase64}"></audio>
        <div class="controls">
          ${hasPlaylist ? '<button id="btnPrev" title="Previous sound (↑)">◀ Prev</button><button id="btnNext" title="Next sound (↓)">Next ▶</button>' : ""}
          <button class="primary" id="btnReplay">Replay</button>
          <label class="loop"><input type="checkbox" id="chkLoop" /> Loop</label>
          <span class="status-msg" id="statusMsg"></span>
          <div class="spacer"></div>
          <button id="btnLocate" style="${hasRfa ? "" : "display:none"}">Locate in RFA Inspector</button>
          <button id="btnReveal">Reveal in Explorer</button>
        </div>
      </div>
    </main>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    const PLAYLIST = ${safePlaylistJson};
    const INIT = ${initMetaJson};
    let PEAKS = INIT.peaks || [];
    let activeIndex = INIT.activeIndex || 0;
    let searchQuery = "";
    let langFilter = "ALL";
    let visibleIndices = [];

    const canvas = document.getElementById("wave");
    const ctx = canvas.getContext("2d");
    const player = document.getElementById("player");
    const chkLoop = document.getElementById("chkLoop");
    const sidebar = document.getElementById("sidebar");
    const sbList = document.getElementById("sbList");
    const sbSearch = document.getElementById("sbSearch");
    const langPills = document.getElementById("langPills");
    const trackTitle = document.getElementById("trackTitle");
    const sourceLabelEl = document.getElementById("sourceLabel");
    const metaPillsEl = document.getElementById("metaPills");
    const statusMsg = document.getElementById("statusMsg");
    const btnLocate = document.getElementById("btnLocate");
    const btnPrev = document.getElementById("btnPrev");
    const btnNext = document.getElementById("btnNext");

    function drawWave(progress) {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      const mid = h / 2;
      ctx.strokeStyle = "rgba(128,128,128,0.25)";
      ctx.beginPath();
      ctx.moveTo(0, mid);
      ctx.lineTo(w, mid);
      ctx.stroke();

      if (!PEAKS.length) return;
      const barW = w / PEAKS.length;
      const gap = Math.max(1, barW * 0.25);
      for (let i = 0; i < PEAKS.length; i++) {
        const frac = i / PEAKS.length;
        const amp = Math.max(0.03, PEAKS[i]) * (h * 0.44);
        ctx.fillStyle = frac <= progress ? "#4ea1f3" : "rgba(160, 175, 195, 0.45)";
        ctx.fillRect(i * barW, mid - amp, Math.max(1, barW - gap), amp * 2);
      }
      if (progress > 0 && progress <= 1) {
        const px = Math.round(progress * w);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(px, 0, 2, h);
      }
    }

    function tick() {
      const prog = (player.duration && Number.isFinite(player.duration))
        ? (player.currentTime / player.duration)
        : 0;
      drawWave(prog);
      if (!player.paused && !player.ended) {
        requestAnimationFrame(tick);
      }
    }

    drawWave(0);
    player.addEventListener("play", () => requestAnimationFrame(tick));
    player.addEventListener("timeupdate", () => {
      const prog = (player.duration && Number.isFinite(player.duration)) ? (player.currentTime / player.duration) : 0;
      drawWave(prog);
    });
    player.addEventListener("ended", () => drawWave(1));

    canvas.addEventListener("click", (e) => {
      if (!player.duration || !Number.isFinite(player.duration)) return;
      const rect = canvas.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      player.currentTime = frac * player.duration;
      drawWave(frac);
      player.play().catch(() => {});
    });

    document.getElementById("btnReplay").addEventListener("click", () => {
      player.currentTime = 0;
      player.play().catch(() => {});
    });
    chkLoop.addEventListener("change", () => {
      player.loop = chkLoop.checked;
    });

    if (btnLocate) btnLocate.addEventListener("click", () => vscode.postMessage({ type: "locate" }));
    document.getElementById("btnReveal").addEventListener("click", () => vscode.postMessage({ type: "reveal" }));

    const btnToggleSb = document.getElementById("btnToggleSb");
    const btnCollapseSb = document.getElementById("btnCollapseSb");
    if (btnToggleSb) btnToggleSb.addEventListener("click", () => sidebar.classList.toggle("collapsed"));
    if (btnCollapseSb) btnCollapseSb.addEventListener("click", () => sidebar.classList.add("collapsed"));

    function selectTrack(idx) {
      if (idx < 0 || idx >= PLAYLIST.length) return;
      activeIndex = idx;
      statusMsg.textContent = "Loading...";
      renderSidebarList();
      vscode.postMessage({ type: "selectTrack", index: idx });
    }

    function stepTrack(delta) {
      if (!visibleIndices.length) return;
      const pos = visibleIndices.indexOf(activeIndex);
      const nextPos = pos < 0 ? 0 : (pos + delta + visibleIndices.length) % visibleIndices.length;
      selectTrack(visibleIndices[nextPos]);
    }

    if (btnPrev) btnPrev.addEventListener("click", () => stepTrack(-1));
    if (btnNext) btnNext.addEventListener("click", () => stepTrack(1));

    window.addEventListener("keydown", (e) => {
      if (document.activeElement === sbSearch) return;
      if (PLAYLIST.length > 1) {
        if (e.key === "ArrowDown") { e.preventDefault(); stepTrack(1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); stepTrack(-1); }
      }
    });

    function renderLangPills() {
      const langs = Array.from(new Set(PLAYLIST.map((p) => p.lang).filter(Boolean)));
      langPills.innerHTML = "";
      if (langs.length <= 1) return;
      const opts = ["ALL", ...langs];
      for (const l of opts) {
        const b = document.createElement("button");
        b.className = "lang-pill" + (langFilter === l ? " active" : "");
        b.textContent = l === "ALL" ? "All (" + PLAYLIST.length + ")" : l;
        b.addEventListener("click", () => {
          langFilter = l;
          renderLangPills();
          renderSidebarList();
        });
        langPills.appendChild(b);
      }
    }

    function renderSidebarList() {
      if (PLAYLIST.length <= 1) return;
      const q = searchQuery.trim().toLowerCase();
      sbList.innerHTML = "";
      visibleIndices = [];
      let lastGroup = null;
      for (const item of PLAYLIST) {
        if (langFilter !== "ALL" && item.lang !== langFilter) continue;
        if (q && !(item.fileName + " " + item.lang + " " + item.group).toLowerCase().includes(q)) continue;
        visibleIndices.push(item.index);
        if (item.group !== lastGroup) {
          lastGroup = item.group;
          const gh = document.createElement("div");
          gh.className = "sb-group";
          gh.textContent = item.group;
          sbList.appendChild(gh);
        }
        const row = document.createElement("div");
        row.className = "sb-item" + (item.index === activeIndex ? " active" : "");
        row.title = item.fileName + (item.lang ? (" [" + item.lang + "]") : "");
        const nm = document.createElement("span");
        nm.className = "sb-name";
        nm.textContent = (item.index === activeIndex ? "▶ " : "") + item.fileName;
        row.appendChild(nm);
        if (item.lang) {
          const lg = document.createElement("span");
          lg.className = "sb-lang";
          lg.textContent = item.lang;
          row.appendChild(lg);
        }
        row.addEventListener("click", () => selectTrack(item.index));
        sbList.appendChild(row);
      }
      if (btnPrev) btnPrev.disabled = visibleIndices.length <= 1;
      if (btnNext) btnNext.disabled = visibleIndices.length <= 1;
      const actEl = sbList.querySelector(".sb-item.active");
      if (actEl) actEl.scrollIntoView({ block: "nearest" });
    }

    if (sbSearch) {
      sbSearch.addEventListener("input", () => {
        searchQuery = sbSearch.value;
        renderSidebarList();
      });
    }

    window.addEventListener("message", (ev) => {
      const msg = ev.data;
      if (!msg || msg.type !== "trackLoaded") return;
      statusMsg.textContent = msg.error ? ("Error: " + msg.error) : "";
      if (msg.error) return;
      activeIndex = msg.index;
      PEAKS = msg.peaks || [];
      trackTitle.textContent = "♫ " + msg.fileName + (msg.lang ? (" [" + msg.lang + "]") : "");
      sourceLabelEl.textContent = msg.sourceLabel || "";
      metaPillsEl.innerHTML =
        '<span class="pill">' + msg.durationStr + '</span>' +
        '<span class="pill">' + msg.sampleRate + ' Hz</span>' +
        '<span class="pill">' + msg.channelLabel + '</span>' +
        '<span class="pill">' + msg.formatLabel + '</span>' +
        '<span class="pill">' + msg.sizeStr + '</span>';
      if (btnLocate) btnLocate.style.display = msg.hasRfa ? "" : "none";
      player.src = "data:audio/wav;base64," + msg.wavBase64;
      player.loop = chkLoop.checked;
      drawWave(0);
      player.play().catch(() => {});
      renderSidebarList();
    });

    if (PLAYLIST.length > 1) {
      renderLangPills();
      renderSidebarList();
    }
  </script>
</body>
</html>`;
}

function buildErrorHtml(title, message) {
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>${escapeHtml(title)}</title>
<style>
  body { font-family: var(--vscode-font-family, sans-serif); padding: 24px; color: var(--vscode-editor-foreground, #ccc); background: var(--vscode-editor-background, #1e1e1e); }
  .err { padding: 14px 16px; border-left: 3px solid #e5534b; background: rgba(229,83,75,0.12); border-radius: 4px; }
</style></head>
<body><h3>${escapeHtml(title)}</h3><div class="err">${escapeHtml(message)}</div></body></html>`;
}

function buildLoadingHtml(title, subtitle) {
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>${escapeHtml(title)}</title>
<style>
  html, body { height: 100%; margin: 0; }
  body {
    font-family: var(--vscode-font-family, sans-serif);
    color: var(--vscode-foreground, #ccc);
    background: var(--vscode-editor-background, #1e1e1e);
    display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 10px;
  }
  .spin {
    width: 24px; height: 24px; border-radius: 50%;
    border: 2.5px solid rgba(128,128,128,0.28);
    border-top-color: var(--vscode-progressBar-background, #0e70c0);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .lbl { font-size: 13px; font-weight: 600; }
  .sub { font-size: 11.5px; color: var(--vscode-descriptionForeground, #999); }
</style></head>
<body>
  <div class="spin"></div>
  <div class="lbl">${escapeHtml(title)}</div>
  <div class="sub">${escapeHtml(subtitle || "Loading asset...")}</div>
</body></html>`;
}

function createMediaPreviewController(vscode, readAssetBytesFn, meshCompanionHooks = null) {
    function createSlot(viewType) {
        return {
            viewType,
            panel: null,
            disposed: true,
            loadSeq: 0,
            currentPayload: null,
            currentRsPayload: null
        };
    }
    const mediaSlot = createSlot("bf1942.mediaPreview");
    const meshSlot = createSlot("bf1942.meshPreview");
    const thumbCache = new Map();
    const MAX_THUMB_CACHE = 64;

    function isSlotAlive(slot, panel, seq) {
        return Boolean(slot && panel && !slot.disposed && panel === slot.panel && seq === slot.loadSeq);
    }

    function safeSetHtml(slot, panel, seq, html) {
        if (!isSlotAlive(slot, panel, seq)) return false;
        try {
            panel.webview.html = html;
            return true;
        } catch (_err) {
            return false;
        }
    }

    function getCacheKey(payload) {
        if (!payload) return "";
        if (payload.rfaPath && payload.rfaMember) {
            return `rfa:${payload.rfaPath.toLowerCase()}::${payload.rfaMember.toLowerCase()}`;
        }
        if (payload.absPath) {
            return `disk:${payload.absPath.toLowerCase()}`;
        }
        return "";
    }

    async function getFileStamp(payload) {
        const target = payload && (payload.absPath || payload.rfaPath);
        if (!target) return null;
        try {
            const st = await fs.promises.stat(target);
            return `${st.mtimeMs}:${st.size}`;
        } catch (_e) {
            return null;
        }
    }

    function setThumbCache(key, stamp, val) {
        if (thumbCache.has(key)) thumbCache.delete(key);
        thumbCache.set(key, { stamp, val });
        if (thumbCache.size > MAX_THUMB_CACHE) {
            const oldest = thumbCache.keys().next().value;
            thumbCache.delete(oldest);
        }
    }

    async function getImageHoverThumbnail(payload) {
        const key = getCacheKey(payload);
        if (!key) return null;
        const stamp = await getFileStamp(payload);
        if (!stamp) {
            thumbCache.delete(key);
            return null;
        }
        if (thumbCache.has(key)) {
            const cached = thumbCache.get(key);
            if (cached && cached.stamp === stamp) {
                thumbCache.delete(key);
                thumbCache.set(key, cached);
                return cached.val;
            }
            thumbCache.delete(key);
        }
        try {
            const raw = await readAssetBytesFn(payload);
            if (!raw || !Buffer.isBuffer(raw) || raw.length === 0 || raw.length > 16 * 1024 * 1024) {
                return null;
            }
            const name = payload.rfaMember || payload.relPath || payload.absPath || "";
            const decoded = decodeImageToPng(raw, name, { maxDim: 180 });
            if (!decoded || !decoded.ok) {
                setThumbCache(key, stamp, null);
                return null;
            }
            setThumbCache(key, stamp, decoded);
            return decoded;
        } catch (_err) {
            return null;
        }
    }

    async function applyRsMaterialSave(rsPayload, msg, postBack) {
        if (!rsPayload || !rsPayload.absPath || rsPayload.rfaPath) {
            postBack({ type: "saveRsResult", ok: false, error: "Companion .rs file is inside a packed .rfa (read-only)." });
            return;
        }
        try {
            const uri = vscode.Uri.file(rsPayload.absPath);
            const doc = await vscode.workspace.openTextDocument(uri);
            const res = patchRsSubshaderText(doc.getText(), msg.subshaderName, msg.updates);
            if (!res.ok) {
                postBack({ type: "saveRsResult", ok: false, error: res.error || "Failed to patch .rs text." });
                return;
            }
            const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
            const edit = new vscode.WorkspaceEdit();
            edit.replace(uri, fullRange, res.text);
            const applied = await vscode.workspace.applyEdit(edit);
            if (!applied) {
                postBack({ type: "saveRsResult", ok: false, error: "VS Code rejected workspace edit." });
                return;
            }
            await doc.save();
            postBack({ type: "saveRsResult", ok: true, subshaderName: msg.subshaderName });
        } catch (err) {
            postBack({ type: "saveRsResult", ok: false, error: err && err.message ? err.message : String(err) });
        }
    }

    async function applySmColMatSave(smAbsPath, edits, postBack) {
        if (!smAbsPath || !fs.existsSync(smAbsPath)) {
            postBack({ type: "saveSmResult", ok: false, error: "Only unpacked .sm files on disk can be edited." });
            return;
        }
        try {
            const raw = await fs.promises.readFile(smAbsPath);
            const patched = patchSmCollisionMatIds(raw, edits);
            if (!patched.ok) {
                postBack({ type: "saveSmResult", ok: false, error: patched.error || "Patch failed." });
                return;
            }
            await fs.promises.writeFile(smAbsPath, patched.buffer);
            postBack({ type: "saveSmResult", ok: true, patchedFaces: patched.patchedFaces });
        } catch (err) {
            postBack({ type: "saveSmResult", ok: false, error: err && err.message ? err.message : String(err) });
        }
    }

    function ensurePanel(slot, title, iconName = "tab-media.svg", targetColumn = vscode.ViewColumn.Active) {
        const iconUri = vscode.Uri.file(path.resolve(__dirname, "..", "icons", iconName));
        if (slot.panel && !slot.disposed) {
            try {
                slot.panel.title = title;
                slot.panel.iconPath = iconUri;
                slot.panel.reveal(slot.panel.viewColumn || targetColumn, false);
                return slot.panel;
            } catch (_err) {
                slot.panel = null;
                slot.disposed = true;
            }
        }
        const created = vscode.window.createWebviewPanel(
            slot.viewType,
            title,
            { viewColumn: targetColumn, preserveFocus: false },
            { enableScripts: true, retainContextWhenHidden: true }
        );
        slot.panel = created;
        slot.disposed = false;
        created.iconPath = iconUri;
        created.onDidDispose(() => {
            if (slot.panel === created) {
                slot.disposed = true;
                slot.panel = null;
                slot.currentPayload = null;
                slot.currentRsPayload = null;
                slot.loadSeq++;
            }
        });
        created.webview.onDidReceiveMessage(async (msg) => {
            const payload = slot.currentPayload;
            if (!msg || !payload) return;
            if (msg.type === "openRs") {
                const targetRs = msg.rsPayload || slot.currentRsPayload;
                if (targetRs) await vscode.commands.executeCommand("bf1942.openRfaLink", targetRs);
            } else if (msg.type === "assembleEntity" && msg.key) {
                await vscode.commands.executeCommand("bf1942.assembleEntity3D", msg.key);
            } else if (msg.type === "locate" && payload.rfaPath) {
                const targetName = path.posix.basename(String(payload.rfaMember || payload.relPath || "").replace(/\\/g, "/")).toLowerCase();
                await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                    rawPath: payload.relPath || payload.rfaMember || "",
                    filterPrefix: targetName,
                    isLevelFolder: Boolean(payload.isLevelFolder),
                    levelName: payload.levelName || "",
                    modName: payload.modName || "bf1942",
                    rfaPath: payload.rfaPath,
                    absDir: ""
                });
            } else if (msg.type === "loadEnvmap") {
                if (meshCompanionHooks && typeof meshCompanionHooks.loadEnvmapCubemap === "function") {
                    const res = await meshCompanionHooks.loadEnvmapCubemap(String(msg.envId || "studio"));
                    if (slot.panel === created && !slot.disposed) {
                        created.webview.postMessage(Object.assign({ type: "envmapLoaded" }, res));
                    }
                }
            } else if (msg.type === "openMaterialMatrix") {
                await vscode.commands.executeCommand("bf1942.openMaterialMatrix", { matId: msg.matId });
            } else if (msg.type === "saveRsMaterial") {
                await applyRsMaterialSave(msg.rsPayload || slot.currentRsPayload, msg, (p) => {
                    if (slot.panel === created && !slot.disposed) created.webview.postMessage(p);
                });
            } else if (msg.type === "saveSmColMatIds") {
                const smPath = msg.smAbsPath || ((payload && payload.absPath && !payload.rfaPath) ? payload.absPath : "");
                await applySmColMatSave(smPath, msg.edits, (p) => {
                    if (slot.panel === created && !slot.disposed) created.webview.postMessage(p);
                });
            } else if (msg.type === "selectTrack") {
                const idx = Number(msg.index);
                const pl = payload && Array.isArray(payload.playlist) ? payload.playlist : null;
                if (!pl || !Number.isInteger(idx) || idx < 0 || idx >= pl.length) return;
                const item = pl[idx];
                slot.currentPayload = {
                    ...payload,
                    absPath: item.absPath || "",
                    rfaPath: item.rfaPath || "",
                    rfaMember: item.rfaMember || "",
                    relPath: item.relPath || item.fileName || "",
                    layer: item.layer || "",
                    isLevelFolder: Boolean(item.isLevelFolder),
                    levelName: item.levelName || "",
                    activeIndex: idx
                };
                try {
                    const raw = await readAssetBytesFn(item);
                    if (slot.panel !== created || slot.disposed) return;
                    if (!raw || !Buffer.isBuffer(raw) || raw.length === 0) {
                        created.webview.postMessage({ type: "trackLoaded", index: idx, error: "Could not read WAV bytes." });
                        return;
                    }
                    const info = parseWavInfo(raw);
                    if (!info.ok) {
                        created.webview.postMessage({ type: "trackLoaded", index: idx, error: info.error || "Unsupported WAV format." });
                        return;
                    }
                    const fn = path.posix.basename(String(item.rfaMember || item.relPath || item.absPath || item.fileName || "sound.wav").replace(/\\/g, "/"));
                    const srcLbl = item.rfaPath
                        ? `[${item.layer || "RFA"}] ${path.basename(item.rfaPath)} :: ${item.rfaMember || item.relPath || ""}`
                        : `[${item.layer || "DISK"}] ${item.absPath || ""}`;
                    created.title = slot.currentPayload.sscTitle
                        ? `Audio: ${slot.currentPayload.sscTitle} (${fn})`
                        : `Preview: ${fn}`;
                    created.webview.postMessage({
                        type: "trackLoaded",
                        index: idx,
                        fileName: fn,
                        lang: item.lang || "",
                        sourceLabel: srcLbl,
                        hasRfa: Boolean(item.rfaPath),
                        durationStr: formatDuration(info.durationSec),
                        sampleRate: info.sampleRate,
                        channelLabel: info.channelLabel,
                        formatLabel: info.formatLabel,
                        sizeStr: formatBytes(info.byteLength),
                        peaks: info.peaks || [],
                        wavBase64: raw.toString("base64")
                    });
                } catch (err) {
                    if (slot.panel === created && !slot.disposed) {
                        created.webview.postMessage({ type: "trackLoaded", index: idx, error: err && err.message ? err.message : String(err) });
                    }
                }
            } else if (msg.type === "reveal") {
                await vscode.commands.executeCommand("bf1942.revealAsset", {
                    action: "reveal",
                    absPath: payload.absPath || "",
                    rfaPath: payload.rfaPath || ""
                });
            }
        });
        return created;
    }

    async function buildMeshPreviewForPayload(payload, raw, checkAlive) {
        const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "mesh.sm").replace(/\\/g, "/"));
        const meshData = parseStandardMesh(raw);
        if (!meshData.ok) {
            return { html: buildErrorHtml(fileName, meshData.error || "Unsupported StandardMesh (.sm) format."), rsPayload: null };
        }
        const rsInfo = { materials: {}, textures: {}, rsPayload: null };
        if (meshCompanionHooks && typeof meshCompanionHooks.resolveRsForMesh === "function") {
            try {
                const rsRes = await meshCompanionHooks.resolveRsForMesh(payload);
                if (!checkAlive()) return null;
                if (rsRes && rsRes.text) {
                    rsInfo.rsPayload = rsRes.rsPayload || null;
                    const parsedMats = parseRsMaterials(rsRes.text);
                    rsInfo.materials = parsedMats;
                    if (typeof meshCompanionHooks.resolveTextureForRs === "function") {
                        const byTexKey = new Map();
                        for (const mat of Object.values(parsedMats)) {
                            const rawTex = String(mat.texture || "").trim();
                            if (!rawTex) continue;
                            const texKey = rawTex.toLowerCase();
                            if (!byTexKey.has(texKey)) byTexKey.set(texKey, { rawTex, mats: [] });
                            byTexKey.get(texKey).mats.push(mat);
                        }
                        const queue = Array.from(byTexKey.entries());
                        let cursor = 0;
                        const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
                            while (cursor < queue.length) {
                                if (!checkAlive()) return;
                                const [texKey, entry] = queue[cursor++];
                                try {
                                    const texRes = await meshCompanionHooks.resolveTextureForRs(entry.rawTex, payload);
                                    if (!checkAlive()) return;
                                    if (texRes && Buffer.isBuffer(texRes.buf) && texRes.buf.length > 0 && texRes.buf.length <= 16 * 1024 * 1024) {
                                        const dec = decodeImageToPng(texRes.buf, texRes.name || entry.rawTex, { maxDim: 512 });
                                        if (dec && dec.ok && dec.pngBase64) {
                                            rsInfo.textures[texKey] = `data:image/png;base64,${dec.pngBase64}`;
                                            for (const m of entry.mats) m.textureKey = texKey;
                                        }
                                    }
                                } catch (_texErr) { /* skip broken texture gracefully */ }
                            }
                        });
                        await Promise.all(workers);
                    }
                }
            } catch (_rsErr) { /* render clay fallback cleanly */ }
        }
        if (meshData.collisionMeshes && meshData.collisionMeshes.length > 0 &&
            meshCompanionHooks && typeof meshCompanionHooks.resolveCollisionMaterials === "function") {
            try {
                rsInfo.collisionMaterials = await meshCompanionHooks.resolveCollisionMaterials();
            } catch (_e) { /* ignore */ }
        }
        if (meshCompanionHooks && typeof meshCompanionHooks.findParentPcos === "function") {
            try {
                const meshName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "").replace(/\\/g, "/"));
                rsInfo.parentPcos = meshCompanionHooks.findParentPcos(meshName) || [];
            } catch (_e) { /* ignore */ }
        }
        if (meshCompanionHooks && typeof meshCompanionHooks.listAvailableEnvmaps === "function") {
            try {
                const envInfo = meshCompanionHooks.listAvailableEnvmaps(payload);
                if (envInfo && Array.isArray(envInfo.options)) {
                    rsInfo.envmapOptions = envInfo.options;
                    rsInfo.defaultEnvmapId = envInfo.defaultId || "studio";
                    if (rsInfo.defaultEnvmapId !== "studio" && typeof meshCompanionHooks.loadEnvmapCubemap === "function") {
                        const loadedEnv = await meshCompanionHooks.loadEnvmapCubemap(rsInfo.defaultEnvmapId);
                        if (!checkAlive()) return null;
                        if (loadedEnv && loadedEnv.ok && loadedEnv.faces) {
                            rsInfo.initialEnvmap = loadedEnv;
                        } else {
                            rsInfo.defaultEnvmapId = "studio";
                        }
                    }
                }
            } catch (_e) { /* ignore */ }
        }
        if (!checkAlive()) return null;
        return {
            html: buildMeshPreviewHtml(meshData, rsInfo, payload, raw.length),
            rsPayload: rsInfo.rsPayload
        };
    }

    async function openPreview(payload) {
        if (!payload || typeof payload !== "object") return;
        const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "Asset").replace(/\\/g, "/"));
        const lowName = fileName.toLowerCase();
        const kind = payload.kind || (lowName.endsWith(".sm") ? "mesh" : (lowName.endsWith(".wav") ? "audio" : "image"));
        const isMesh = kind === "mesh" || lowName.endsWith(".sm");
        const slot = isMesh ? meshSlot : mediaSlot;
        const mySeq = ++slot.loadSeq;
        slot.currentPayload = payload;
        slot.currentRsPayload = null;
        const tabTitle = isMesh
            ? `3D Mesh: ${fileName}`
            : (payload.sscTitle && Array.isArray(payload.playlist) && payload.playlist.length > 1
                ? `Audio: ${payload.sscTitle} (${fileName})`
                : `Preview: ${fileName}`);
        const targetColumn = (meshCompanionHooks && typeof meshCompanionHooks.resolveViewColumn === "function")
            ? meshCompanionHooks.resolveViewColumn(payload)
            : vscode.ViewColumn.Active;
        const panel = ensurePanel(slot, tabTitle, isMesh ? "lang-sm.svg" : "tab-media.svg", targetColumn);
        safeSetHtml(slot, panel, mySeq, buildLoadingHtml(fileName, isMesh ? "Parsing 3D mesh & resolving materials..." : "Loading asset..."));

        let raw = null;
        try {
            raw = await readAssetBytesFn(payload);
        } catch (err) {
            safeSetHtml(slot, panel, mySeq, buildErrorHtml(fileName, `Failed to read asset: ${err && err.message ? err.message : String(err)}`));
            return;
        }
        if (!isSlotAlive(slot, panel, mySeq)) return;
        if (!raw || !Buffer.isBuffer(raw) || raw.length === 0) {
            safeSetHtml(slot, panel, mySeq, buildErrorHtml(fileName, "Could not load asset bytes (ensure RFA engine is configured if reading from .rfa)."));
            return;
        }

        if (isMesh) {
            const res = await buildMeshPreviewForPayload(payload, raw, () => isSlotAlive(slot, panel, mySeq));
            if (!res || !isSlotAlive(slot, panel, mySeq)) return;
            slot.currentRsPayload = res.rsPayload;
            safeSetHtml(slot, panel, mySeq, res.html);
            return;
        }

        if (kind === "audio" || lowName.endsWith(".wav")) {
            const info = parseWavInfo(raw);
            if (!info.ok) {
                safeSetHtml(slot, panel, mySeq, buildErrorHtml(fileName, info.error || "Unsupported WAV format."));
                return;
            }
            safeSetHtml(slot, panel, mySeq, buildAudioPreviewHtml(info, raw.toString("base64"), payload));
            return;
        }

        const decoded = decodeImageToPng(raw, fileName);
        if (!decoded.ok) {
            safeSetHtml(slot, panel, mySeq, buildErrorHtml(fileName, decoded.error || "Unsupported image format."));
            return;
        }
        safeSetHtml(slot, panel, mySeq, buildImagePreviewHtml(decoded, payload));
    }

    function buildPayloadFromUri(uri, kind) {
        if (meshCompanionHooks && typeof meshCompanionHooks.resolveUriToPayload === "function") {
            const resolved = meshCompanionHooks.resolveUriToPayload(uri, kind);
            if (resolved) return resolved;
        }
        const absPath = uri && uri.fsPath ? uri.fsPath : "";
        const fileName = path.basename(absPath || "asset");
        return {
            kind,
            absPath,
            rfaPath: "",
            rfaMember: "",
            relPath: fileName,
            layer: "DISK"
        };
    }

    function registerSmCustomEditor() {
        const provider = {
            async openCustomDocument(uri) {
                return { uri, dispose: () => {} };
            },
            async resolveCustomEditor(document, webviewPanel) {
                let alive = true;
                let rsPayload = null;
                const payload = buildPayloadFromUri(document.uri, "mesh");
                const absPath = payload.absPath || "";
                const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || absPath || "mesh.sm").replace(/\\/g, "/"));

                webviewPanel.webview.options = { enableScripts: true };
                webviewPanel.onDidDispose(() => { alive = false; });
                webviewPanel.webview.onDidReceiveMessage(async (msg) => {
                    if (!msg) return;
                    if (msg.type === "openRs") {
                        const targetRs = msg.rsPayload || rsPayload;
                        if (targetRs) await vscode.commands.executeCommand("bf1942.openRfaLink", targetRs);
                    } else if (msg.type === "assembleEntity" && msg.key) {
                        await vscode.commands.executeCommand("bf1942.assembleEntity3D", msg.key);
                    } else if (msg.type === "loadEnvmap") {
                        if (meshCompanionHooks && typeof meshCompanionHooks.loadEnvmapCubemap === "function") {
                            const res = await meshCompanionHooks.loadEnvmapCubemap(String(msg.envId || "studio"));
                            if (alive) webviewPanel.webview.postMessage(Object.assign({ type: "envmapLoaded" }, res));
                        }
                    } else if (msg.type === "openMaterialMatrix") {
                        await vscode.commands.executeCommand("bf1942.openMaterialMatrix", { matId: msg.matId });
                    } else if (msg.type === "saveRsMaterial") {
                        await applyRsMaterialSave(msg.rsPayload || rsPayload, msg, (p) => {
                            if (alive) webviewPanel.webview.postMessage(p);
                        });
                    } else if (msg.type === "saveSmColMatIds") {
                        await applySmColMatSave(msg.smAbsPath || absPath, msg.edits, (p) => {
                            if (alive) webviewPanel.webview.postMessage(p);
                        });
                    } else if (msg.type === "selectTrack") {
                const idx = Number(msg.index);
                const pl = currentPayload && Array.isArray(currentPayload.playlist) ? currentPayload.playlist : null;
                if (!pl || !Number.isInteger(idx) || idx < 0 || idx >= pl.length) return;
                const item = pl[idx];
                currentPayload = {
                    ...currentPayload,
                    absPath: item.absPath || "",
                    rfaPath: item.rfaPath || "",
                    rfaMember: item.rfaMember || "",
                    relPath: item.relPath || item.fileName || "",
                    layer: item.layer || "",
                    isLevelFolder: Boolean(item.isLevelFolder),
                    levelName: item.levelName || "",
                    activeIndex: idx
                };
                try {
                    const raw = await readAssetBytesFn(item);
                    if (!previewPanel || panelDisposed) return;
                    if (!raw || !Buffer.isBuffer(raw) || raw.length === 0) {
                        previewPanel.webview.postMessage({ type: "trackLoaded", index: idx, error: "Could not read WAV bytes." });
                        return;
                    }
                    const info = parseWavInfo(raw);
                    if (!info.ok) {
                        previewPanel.webview.postMessage({ type: "trackLoaded", index: idx, error: info.error || "Unsupported WAV format." });
                        return;
                    }
                    const fn = path.posix.basename(String(item.rfaMember || item.relPath || item.absPath || item.fileName || "sound.wav").replace(/\\/g, "/"));
                    const srcLbl = item.rfaPath
                        ? `[${item.layer || "RFA"}] ${path.basename(item.rfaPath)} :: ${item.rfaMember || item.relPath || ""}`
                        : `[${item.layer || "DISK"}] ${item.absPath || ""}`;
                    previewPanel.title = currentPayload.sscTitle
                        ? `Audio: ${currentPayload.sscTitle} (${fn})`
                        : `Preview: ${fn}`;
                    previewPanel.webview.postMessage({
                        type: "trackLoaded",
                        index: idx,
                        fileName: fn,
                        lang: item.lang || "",
                        sourceLabel: srcLbl,
                        hasRfa: Boolean(item.rfaPath),
                        durationStr: formatDuration(info.durationSec),
                        sampleRate: info.sampleRate,
                        channelLabel: info.channelLabel,
                        formatLabel: info.formatLabel,
                        sizeStr: formatBytes(info.byteLength),
                        peaks: info.peaks || [],
                        wavBase64: raw.toString("base64")
                    });
                } catch (err) {
                    if (previewPanel && !panelDisposed) {
                        previewPanel.webview.postMessage({ type: "trackLoaded", index: idx, error: err && err.message ? err.message : String(err) });
                    }
                }
            } else if (msg.type === "reveal") {
                        await vscode.commands.executeCommand("bf1942.revealAsset", {
                            action: "reveal",
                            absPath,
                            rfaPath: payload.rfaPath || ""
                        });
                    }
                });

                const setHtml = (html) => {
                    if (!alive) return;
                    try { webviewPanel.webview.html = html; } catch (_e) { /* disposed */ }
                };

                const loadAndRenderMesh = async (showLoading) => {
                    if (showLoading) {
                        setHtml(buildLoadingHtml(fileName, "Parsing 3D mesh & resolving materials..."));
                    }
                    let raw = null;
                    try {
                        raw = payload.rfaPath
                            ? await readAssetBytesFn(payload)
                            : await fs.promises.readFile(absPath);
                    } catch (err) {
                        setHtml(buildErrorHtml(fileName, `Failed to read .sm file: ${err && err.message ? err.message : String(err)}`));
                        return;
                    }
                    if (!alive) return;
                    if (!raw || raw.length === 0) {
                        setHtml(buildErrorHtml(fileName, "Empty .sm file."));
                        return;
                    }
                    const res = await buildMeshPreviewForPayload(payload, raw, () => alive);
                    if (!res || !alive) return;
                    rsPayload = res.rsPayload;
                    setHtml(res.html);
                };

                // Live auto-refresh this 3D Studio tab whenever its paired .rs shader is saved on disk!
                const rsSaveSub = vscode.workspace.onDidSaveTextDocument((doc) => {
                    if (!alive || !doc || !doc.uri || doc.uri.scheme !== "file") return;
                    const savedLow = path.resolve(doc.uri.fsPath).toLowerCase();
                    if (!savedLow.endsWith(".rs")) return;
                    const matchedPairedRs = Boolean(rsPayload && rsPayload.absPath && path.resolve(rsPayload.absPath).toLowerCase() === savedLow);
                    const matchedStem = absPath
                        ? path.basename(savedLow, ".rs") === path.basename(absPath, path.extname(absPath)).toLowerCase()
                        : path.basename(savedLow, ".rs") === path.posix.basename(fileName, path.posix.extname(fileName)).toLowerCase();
                    if (matchedPairedRs || matchedStem) {
                        loadAndRenderMesh(false).catch(() => {});
                    }
                });
                webviewPanel.onDidDispose(() => {
                    alive = false;
                    try { rsSaveSub.dispose(); } catch (_e) { /* ignore */ }
                });

                await loadAndRenderMesh(true);
            }
        };
        return vscode.window.registerCustomEditorProvider("bf1942.smPreview", provider, {
            webviewOptions: { retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false
        });
    }

    function registerTextureCustomEditor() {
        const provider = {
            async openCustomDocument(uri) {
                return { uri, dispose: () => {} };
            },
            async resolveCustomEditor(document, webviewPanel) {
                let alive = true;
                const payload = buildPayloadFromUri(document.uri, "image");
                const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "texture.dds").replace(/\\/g, "/"));

                webviewPanel.webview.options = { enableScripts: true };
                webviewPanel.onDidDispose(() => { alive = false; });
                webviewPanel.webview.onDidReceiveMessage(async (msg) => {
                    if (!msg) return;
                    if (msg.type === "reveal" || msg.type === "openRfa") {
                        await vscode.commands.executeCommand("bf1942.revealAsset", {
                            action: msg.type,
                            absPath: payload.absPath || "",
                            rfaPath: payload.rfaPath || ""
                        });
                    }
                });

                const setHtml = (html) => {
                    if (!alive) return;
                    try { webviewPanel.webview.html = html; } catch (_e) { /* disposed */ }
                };

                setHtml(buildLoadingHtml(fileName, "Decoding BF1942 texture..."));
                let raw = null;
                try {
                    raw = payload.rfaPath
                        ? await readAssetBytesFn(payload)
                        : await fs.promises.readFile(payload.absPath);
                } catch (err) {
                    setHtml(buildErrorHtml(fileName, `Failed to read texture: ${err && err.message ? err.message : String(err)}`));
                    return;
                }
                if (!alive) return;
                if (!raw || raw.length === 0) {
                    setHtml(buildErrorHtml(fileName, "Empty texture file."));
                    return;
                }
                const decoded = decodeImageBuffer(raw, fileName);
                if (!decoded || !decoded.ok) {
                    setHtml(buildErrorHtml(fileName, (decoded && decoded.error) || "Unsupported or corrupt texture format."));
                    return;
                }
                setHtml(buildImagePreviewHtml(decoded, payload));
            }
        };
        return vscode.window.registerCustomEditorProvider("bf1942.texturePreview", provider, {
            webviewOptions: { retainContextWhenHidden: true },
            supportsMultipleEditorsPerDocument: false
        });
    }

    return {
        openPreview,
        getImageHoverThumbnail,
        registerSmCustomEditor,
        registerTextureCustomEditor
    };
}

module.exports = {
    createMediaPreviewController,
    buildImagePreviewHtml,
    buildAudioPreviewHtml
};
