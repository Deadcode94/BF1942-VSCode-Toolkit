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
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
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
  <div class="stage bg-checker" id="stage">
    <canvas id="canvas"></canvas>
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

    function applyZoom() {
      if (zoomMode === "fit") {
        const pad = 40;
        const maxW = Math.max(64, stage.clientWidth - pad);
        const maxH = Math.max(64, stage.clientHeight - pad);
        zoomScale = Math.min(maxW / imgW, maxH / imgH, 4);
        if (zoomScale > 1 && Math.max(imgW, imgH) >= 256) zoomScale = 1;
        zoomLabel.textContent = Math.round(zoomScale * 100) + "%";
      } else {
        zoomLabel.textContent = Math.round(zoomScale * 100) + "%";
      }
      canvas.style.width = Math.max(1, Math.round(imgW * zoomScale)) + "px";
      canvas.style.height = Math.max(1, Math.round(imgH * zoomScale)) + "px";
      canvas.style.imageRendering = zoomScale >= 1.5 ? "pixelated" : "auto";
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
      applyZoom();
    };
    img.src = PNG_SRC;

    window.addEventListener("resize", () => { if (zoomMode === "fit") applyZoom(); });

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
      applyZoom();
    });

    const stepZoom = (factor) => {
      for (const b of document.querySelectorAll("#zoomGroup button[data-zoom]")) b.classList.remove("active");
      zoomMode = "fixed";
      zoomScale = Math.max(0.1, Math.min(16, zoomScale * factor));
      applyZoom();
    };
    document.getElementById("zoomIn").addEventListener("click", () => stepZoom(1.25));
    document.getElementById("zoomOut").addEventListener("click", () => stepZoom(0.8));
    stage.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.shiftKey) return;
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 1.2 : 0.83);
    }, { passive: false });

    document.getElementById("bgGroup").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-bg]");
      if (!btn) return;
      for (const b of document.querySelectorAll("#bgGroup button")) b.classList.remove("active");
      btn.classList.add("active");
      stage.className = "stage bg-" + btn.getAttribute("data-bg");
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
    const peaksJson = JSON.stringify(meta.peaks || []);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>BF1942 Audio Preview — ${escapeHtml(fileName)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px;
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
    color: var(--vscode-editor-foreground, #d4d4d4);
    background: var(--vscode-editor-background, #1e1e1e);
  }
  .card {
    max-width: 720px;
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
  .title { font-weight: 600; font-size: 15px; }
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
    gap: 10px;
    flex-wrap: wrap;
  }
  button {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
    border: none;
    border-radius: 4px;
    padding: 5px 11px;
    font-size: 12px;
    cursor: pointer;
  }
  button.primary {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
  }
  button:hover { opacity: 0.92; }
  label.loop {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    cursor: pointer;
    user-select: none;
  }
  .spacer { flex: 1; }
</style>
</head>
<body>
  <div class="card">
    <div class="title-row">
      <div class="title">&#9835; ${escapeHtml(fileName)}</div>
      <div class="pills">
        <span class="pill">${escapeHtml(formatDuration(meta.durationSec))}</span>
        <span class="pill">${meta.sampleRate} Hz</span>
        <span class="pill">${escapeHtml(meta.channelLabel)}</span>
        <span class="pill">${escapeHtml(meta.formatLabel)}</span>
        <span class="pill">${escapeHtml(formatBytes(meta.byteLength))}</span>
      </div>
    </div>
    <div class="source">${escapeHtml(sourceLabel)}</div>
    <canvas id="wave" width="680" height="110" title="Click anywhere to seek"></canvas>
    <audio id="player" controls autoplay src="data:audio/wav;base64,${wavBase64}"></audio>
    <div class="controls">
      <button class="primary" id="btnReplay">Replay</button>
      <label class="loop"><input type="checkbox" id="chkLoop" /> Loop</label>
      <div class="spacer"></div>
      ${hasRfa ? '<button id="btnLocate">Locate in RFA Inspector</button>' : ""}
      <button id="btnReveal">Reveal in Explorer</button>
    </div>
  </div>
  <script>
    const vscode = acquireVsCodeApi();
    const PEAKS = ${peaksJson};
    const canvas = document.getElementById("wave");
    const ctx = canvas.getContext("2d");
    const player = document.getElementById("player");
    const chkLoop = document.getElementById("chkLoop");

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

    const btnLocate = document.getElementById("btnLocate");
    if (btnLocate) btnLocate.addEventListener("click", () => vscode.postMessage({ type: "locate" }));
    document.getElementById("btnReveal").addEventListener("click", () => vscode.postMessage({ type: "reveal" }));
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
    let previewPanel = null;
    let panelDisposed = true;
    let loadSeq = 0;
    let currentPayload = null;
    let currentRsPayload = null;
    const thumbCache = new Map();
    const MAX_THUMB_CACHE = 64;

    function isPanelAlive(panel, seq) {
        return Boolean(panel && !panelDisposed && panel === previewPanel && seq === loadSeq);
    }

    function safeSetHtml(panel, seq, html) {
        if (!isPanelAlive(panel, seq)) return false;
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

    function ensurePanel(title, iconName = "tab-media.svg") {
        const iconUri = vscode.Uri.file(path.resolve(__dirname, "..", "icons", iconName));
        if (previewPanel && !panelDisposed) {
            try {
                previewPanel.title = title;
                previewPanel.iconPath = iconUri;
                previewPanel.reveal(vscode.ViewColumn.Beside, true);
                return previewPanel;
            } catch (_err) {
                previewPanel = null;
                panelDisposed = true;
            }
        }
        previewPanel = vscode.window.createWebviewPanel(
            "bf1942.mediaPreview",
            title,
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
            { enableScripts: true, retainContextWhenHidden: false }
        );
        panelDisposed = false;
        previewPanel.iconPath = iconUri;
        previewPanel.onDidDispose(() => {
            panelDisposed = true;
            previewPanel = null;
            currentPayload = null;
            currentRsPayload = null;
            loadSeq++;
        });
        previewPanel.webview.onDidReceiveMessage(async (msg) => {
            if (!msg || !currentPayload) return;
            if (msg.type === "openRs" && currentRsPayload) {
                await vscode.commands.executeCommand("bf1942.openRfaLink", currentRsPayload);
            } else if (msg.type === "locate" && currentPayload.rfaPath) {
                const targetName = path.posix.basename(String(currentPayload.rfaMember || currentPayload.relPath || "").replace(/\\/g, "/")).toLowerCase();
                await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                    rawPath: currentPayload.relPath || currentPayload.rfaMember || "",
                    filterPrefix: targetName,
                    isLevelFolder: Boolean(currentPayload.isLevelFolder),
                    levelName: currentPayload.levelName || "",
                    modName: currentPayload.modName || "bf1942",
                    rfaPath: currentPayload.rfaPath,
                    absDir: ""
                });
            } else if (msg.type === "openMaterialMatrix") {
                await vscode.commands.executeCommand("bf1942.openMaterialMatrix", { matId: msg.matId });
            } else if (msg.type === "saveRsMaterial") {
                await applyRsMaterialSave(currentRsPayload, msg, (p) => {
                    if (previewPanel && !panelDisposed) previewPanel.webview.postMessage(p);
                });
            } else if (msg.type === "saveSmColMatIds") {
                const smPath = (currentPayload && currentPayload.absPath && !currentPayload.rfaPath) ? currentPayload.absPath : "";
                await applySmColMatSave(smPath, msg.edits, (p) => {
                    if (previewPanel && !panelDisposed) previewPanel.webview.postMessage(p);
                });
            } else if (msg.type === "reveal") {
                await vscode.commands.executeCommand("bf1942.revealAsset", {
                    action: "reveal",
                    absPath: currentPayload.absPath || "",
                    rfaPath: currentPayload.rfaPath || ""
                });
            }
        });
        return previewPanel;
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
        if (!checkAlive()) return null;
        return {
            html: buildMeshPreviewHtml(meshData, rsInfo, payload, raw.length),
            rsPayload: rsInfo.rsPayload
        };
    }

    async function openPreview(payload) {
        if (!payload || typeof payload !== "object") return;
        const mySeq = ++loadSeq;
        currentPayload = payload;
        currentRsPayload = null;
        const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "Asset").replace(/\\/g, "/"));
        const lowName = fileName.toLowerCase();
        const kind = payload.kind || (lowName.endsWith(".sm") ? "mesh" : (lowName.endsWith(".wav") ? "audio" : "image"));
        const isMesh = kind === "mesh" || lowName.endsWith(".sm");
        const panel = ensurePanel(isMesh ? `3D Mesh: ${fileName}` : `Preview: ${fileName}`, isMesh ? "lang-sm.svg" : "tab-media.svg");
        safeSetHtml(panel, mySeq, buildLoadingHtml(fileName, isMesh ? "Parsing 3D mesh & resolving materials..." : "Loading asset..."));

        let raw = null;
        try {
            raw = await readAssetBytesFn(payload);
        } catch (err) {
            safeSetHtml(panel, mySeq, buildErrorHtml(fileName, `Failed to read asset: ${err && err.message ? err.message : String(err)}`));
            return;
        }
        if (!isPanelAlive(panel, mySeq)) return;
        if (!raw || !Buffer.isBuffer(raw) || raw.length === 0) {
            safeSetHtml(panel, mySeq, buildErrorHtml(fileName, "Could not load asset bytes (ensure RFA engine is configured if reading from .rfa)."));
            return;
        }

        if (isMesh) {
            const res = await buildMeshPreviewForPayload(payload, raw, () => isPanelAlive(panel, mySeq));
            if (!res || !isPanelAlive(panel, mySeq)) return;
            currentRsPayload = res.rsPayload;
            safeSetHtml(panel, mySeq, res.html);
            return;
        }

        if (kind === "audio" || lowName.endsWith(".wav")) {
            const info = parseWavInfo(raw);
            if (!info.ok) {
                safeSetHtml(panel, mySeq, buildErrorHtml(fileName, info.error || "Unsupported WAV format."));
                return;
            }
            safeSetHtml(panel, mySeq, buildAudioPreviewHtml(info, raw.toString("base64"), payload));
            return;
        }

        const decoded = decodeImageToPng(raw, fileName);
        if (!decoded.ok) {
            safeSetHtml(panel, mySeq, buildErrorHtml(fileName, decoded.error || "Unsupported image format."));
            return;
        }
        safeSetHtml(panel, mySeq, buildImagePreviewHtml(decoded, payload));
    }

    function registerSmCustomEditor() {
        const provider = {
            async openCustomDocument(uri) {
                return { uri, dispose: () => {} };
            },
            async resolveCustomEditor(document, webviewPanel) {
                let alive = true;
                let rsPayload = null;
                const absPath = document.uri.fsPath;
                const fileName = path.basename(absPath);
                const payload = {
                    kind: "mesh",
                    absPath,
                    rfaPath: "",
                    rfaMember: "",
                    relPath: fileName,
                    layer: "DISK"
                };

                webviewPanel.webview.options = { enableScripts: true };
                webviewPanel.onDidDispose(() => { alive = false; });
                webviewPanel.webview.onDidReceiveMessage(async (msg) => {
                    if (!msg) return;
                    if (msg.type === "openRs" && rsPayload) {
                        await vscode.commands.executeCommand("bf1942.openRfaLink", rsPayload);
                    } else if (msg.type === "openMaterialMatrix") {
                        await vscode.commands.executeCommand("bf1942.openMaterialMatrix", { matId: msg.matId });
                    } else if (msg.type === "saveRsMaterial") {
                        await applyRsMaterialSave(rsPayload, msg, (p) => {
                            if (alive) webviewPanel.webview.postMessage(p);
                        });
                    } else if (msg.type === "saveSmColMatIds") {
                        await applySmColMatSave(absPath, msg.edits, (p) => {
                            if (alive) webviewPanel.webview.postMessage(p);
                        });
                    } else if (msg.type === "reveal") {
                        await vscode.commands.executeCommand("bf1942.revealAsset", {
                            action: "reveal",
                            absPath,
                            rfaPath: ""
                        });
                    }
                });

                const setHtml = (html) => {
                    if (!alive) return;
                    try { webviewPanel.webview.html = html; } catch (_e) { /* disposed */ }
                };

                setHtml(buildLoadingHtml(fileName, "Parsing 3D mesh & resolving materials..."));
                let raw = null;
                try {
                    raw = await fs.promises.readFile(absPath);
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
            }
        };
        return vscode.window.registerCustomEditorProvider("bf1942.smPreview", provider, {
            webviewOptions: { retainContextWhenHidden: false },
            supportsMultipleEditorsPerDocument: false
        });
    }

    return {
        openPreview,
        getImageHoverThumbnail,
        registerSmCustomEditor
    };
}

module.exports = {
    createMediaPreviewController,
    buildImagePreviewHtml,
    buildAudioPreviewHtml
};
