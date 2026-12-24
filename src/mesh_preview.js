"use strict";

const crypto = require("crypto");
const path = require("path");

function escapeHtml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function packFloat32B64(arr) {
    const f32 = arr instanceof Float32Array ? arr : new Float32Array(arr || []);
    return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString("base64");
}

function packIndicesB64(arr, maxVert) {
    const list = arr || [];
    const use32 = maxVert > 65535 || list.some((v) => v > 65535);
    const typed = use32 ? new Uint32Array(list) : new Uint16Array(list);
    return {
        idxB64: Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString("base64"),
        idx32: use32 ? 1 : 0
    };
}

/**
 * Build a self-contained zero-dependency WebGL 1.0 3D StandardMesh (.sm) preview webview HTML.
 */
function buildMeshPreviewHtml(meshData, rsInfo, payload, rawByteLength) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const fileName = path.posix.basename(String(payload.rfaMember || payload.relPath || payload.absPath || "mesh.sm").replace(/\\/g, "/"));
    const sourceText = payload.rfaPath
        ? `${path.basename(payload.rfaPath)} :: ${payload.rfaMember}`
        : (payload.absPath || payload.relPath || "");

    const locateBtn = payload.rfaPath
        ? `<button class="btn" id="btn-locate" title="Open archive inspector filtered to this file">Locate in RFA</button>`
        : "";
    const rsBtn = (rsInfo && rsInfo.rsPayload)
        ? `<button class="btn" id="btn-open-rs" title="Open companion .rs material shader file">Open .rs Shader</button>`
        : "";
    const revealBtn = (payload.absPath || payload.rfaPath)
        ? `<button class="btn" id="btn-reveal" title="Reveal in OS file explorer">Reveal</button>`
        : "";

    const rawLods = [
        ...(meshData.lods || []),
        ...(meshData.shadowLods || [])
    ];
    const compactLods = rawLods.map((lod) => ({
        label: lod.label,
        totalVertices: lod.totalVertices,
        totalTriangles: lod.totalTriangles,
        materials: (lod.materials || []).map((m) => {
            const idxPack = packIndicesB64(m.indices, m.numVertices || 0);
            return {
                name: m.name,
                numVertices: m.numVertices,
                numTriangles: m.numTriangles,
                posB64: packFloat32B64(m.positions),
                normB64: packFloat32B64(m.normals),
                uvB64: packFloat32B64(m.uvs),
                idxB64: idxPack.idxB64,
                idx32: idxPack.idx32
            };
        })
    }));
    const compactCols = (meshData.collisionMeshes || []).map((c) => {
        const idxPack = packIndicesB64(c.indices, c.numVertices || 0);
        const matArr = new Uint16Array(c.matIds || []);
        const matIdsB64 = Buffer.from(matArr.buffer, matArr.byteOffset, matArr.byteLength).toString("base64");
        return {
            numVertices: c.numVertices,
            numTriangles: c.numTriangles,
            posB64: packFloat32B64(c.positions),
            idxB64: idxPack.idxB64,
            idx32: idxPack.idx32,
            matIdsB64
        };
    });

    const dims = meshData.dimensions || [0, 0, 0];
    const scenePayload = {
        version: meshData.version,
        boundingBox: meshData.boundingBox,
        center: meshData.center,
        radius: meshData.radius,
        dimensions: dims,
        lods: compactLods,
        collisionMeshes: compactCols,
        collisionMaterials: (rsInfo && rsInfo.collisionMaterials) || {},
        materials: (rsInfo && rsInfo.materials) || {},
        textures: (rsInfo && rsInfo.textures) || {},
        isUnpackedSm: Boolean(payload && payload.absPath && !payload.rfaPath),
        isUnpackedRs: Boolean(rsInfo && rsInfo.rsPayload && rsInfo.rsPayload.absPath && !rsInfo.rsPayload.rfaPath)
    };
    const safeJson = JSON.stringify(scenePayload).replace(/</g, "\\u003c");

    const lodButtonsHtml = rawLods.length > 0
        ? rawLods.map((l, idx) =>
            `<button class="btn btn-sm${idx === 0 ? " active" : ""}" data-lod="${idx}" title="Show ${escapeHtml(l.label)}">${escapeHtml(l.label)}</button>`
        ).join("") + `<button class="btn btn-sm" data-lod="-1" title="Hide visual LOD mesh (inspect COL/BBox only)">Off</button>`
        : "";
    const colCount = compactCols.length;
    let colBtnHtml = "";
    if (colCount === 1) {
        colBtnHtml = `<button class="btn btn-sm" data-col="0" title="Toggle Collision Mesh (COL 0)">COL 0</button>`;
    } else if (colCount > 1) {
        const colRole = (i) => i === 0 ? "Projectile/Bullet hitmesh" : (i === 1 ? "Physics/Movement hull" : `Collision mesh #${i}`);
        colBtnHtml = `<span class="controls" id="col-group"><span class="grp-lbl">COL:</span>` +
            `<button class="btn btn-sm active" data-col="-1" title="Hide collision meshes">Off</button>` +
            compactCols.map((_, idx) =>
                `<button class="btn btn-sm" data-col="${idx}" title="Show COL ${idx} (${colRole(idx)})">${idx}</button>`
            ).join("") +
            `<button class="btn btn-sm" data-col="all" title="Show all ${colCount} collision meshes together">All</button></span>`;
    }

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<title>3D Preview: ${escapeHtml(fileName)}</title>
<style nonce="${nonce}">
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
    body {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: 12px;
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        display: flex;
        flex-direction: column;
        user-select: none;
    }
    .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 12px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        flex: 0 0 auto;
    }
    .title-col { min-width: 0; }
    .title { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sub { font-size: 11px; color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
    .grp-lbl { font-size: 10.5px; color: var(--vscode-descriptionForeground); margin-right: 1px; }
    .sep { width: 1px; height: 16px; background: var(--vscode-panel-border, rgba(128,128,128,0.35)); margin: 0 2px; }
    .btn {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 3px;
        padding: 3px 8px;
        cursor: pointer;
        font-size: 11px;
    }
    .btn:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.34)); }
    .btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
    }
    .viewport {
        flex: 1 1 auto;
        min-height: 0;
        position: relative;
        background: radial-gradient(circle at 50% 40%, #262b33 0%, #15181d 100%);
    }
    canvas {
        width: 100%;
        height: 100%;
        display: block;
        cursor: grab;
    }
    canvas:active { cursor: grabbing; }
    .hud-hint {
        position: absolute;
        left: 10px;
        bottom: 8px;
        font-size: 11px;
        color: rgba(255,255,255,0.58);
        pointer-events: none;
        background: rgba(0,0,0,0.35);
        padding: 3px 7px;
        border-radius: 3px;
    }
    .webgl-err {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        text-align: center;
        color: var(--vscode-errorForeground, #f14c4c);
    }
    .footer {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        padding: 6px 12px;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 14px;
        font-size: 11px;
        flex: 0 0 auto;
    }
    .mat-pills { display: flex; flex-wrap: wrap; gap: 5px; margin-left: auto; }
    .mat-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 6px;
        border-radius: 3px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
        background: rgba(128,128,128,0.16);
        border: 1px solid rgba(128,128,128,0.3);
        cursor: pointer;
    }
    .mat-pill:hover { background: rgba(128,128,128,0.28); }
    .mat-pill.active-pill { background: rgba(55, 148, 255, 0.28); box-shadow: 0 0 0 1px rgba(100, 190, 255, 0.8); }
    .mat-pill.has-tex { border-color: rgba(46, 160, 67, 0.55); }
    .mat-pill.no-tex { border-color: rgba(204, 167, 0, 0.55); }
    .mat-pill.undef-col { background: rgba(240, 165, 30, 0.16); }
    .undef-tag {
        color: #ffc857;
        font-weight: 600;
        font-size: 10px;
        margin-left: 2px;
    }
    .pill-act {
        background: transparent;
        border: none;
        color: inherit;
        cursor: pointer;
        font-size: 10.5px;
        padding: 0 2px;
        opacity: 0.72;
    }
    .pill-act:hover { opacity: 1; }
    .mat-inspector {
        position: absolute;
        right: 10px;
        bottom: 10px;
        width: 280px;
        max-width: calc(100% - 20px);
        background: var(--vscode-sideBar-background, rgba(28, 32, 38, 0.96));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.4));
        border-radius: 5px;
        padding: 9px 11px;
        font-size: 11px;
        box-shadow: 0 6px 20px rgba(0,0,0,0.45);
        z-index: 10;
    }
    .mat-inspector.hidden { display: none; }
    .mat-insp-hdr { display: flex; align-items: center; justify-content: space-between; font-weight: 600; margin-bottom: 6px; }
    .mat-insp-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 4px; color: var(--vscode-descriptionForeground); }
    .mat-insp-row code { color: var(--vscode-foreground); font-family: var(--vscode-editor-font-family, monospace); word-break: break-all; }
    .mat-insp-row input[type="text"], .mat-insp-row input[type="number"], .mat-insp-row select, .col-ed-bar select, .col-ed-bar input {
        background: var(--vscode-input-background, rgba(0,0,0,0.28));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.38));
        border-radius: 3px;
        padding: 2px 5px;
        font-size: 11px;
        outline: none;
    }
    .mat-insp-row input[type="color"] { width: 28px; height: 20px; border: 1px solid rgba(128,128,128,0.4); padding: 0; background: transparent; cursor: pointer; }
    .mat-insp-acts { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
    .status-msg { font-size: 10.5px; color: var(--vscode-descriptionForeground); }
    .col-ed-bar {
        position: absolute;
        left: 10px;
        top: 10px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 9px;
        background: var(--vscode-sideBar-background, rgba(24, 28, 34, 0.94));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.4));
        border-radius: 5px;
        font-size: 11px;
        box-shadow: 0 4px 14px rgba(0,0,0,0.4);
        z-index: 10;
    }
    .col-ed-bar.hidden { display: none; }
    .btn.primary {
        background: var(--vscode-button-background, #0e639c);
        color: var(--vscode-button-foreground, #fff);
        border-color: var(--vscode-button-background, #0e639c);
    }
</style>
</head>
<body>
<div class="toolbar">
    <div class="title-col">
        <div class="title">${escapeHtml(fileName)}</div>
        <div class="sub">${escapeHtml(sourceText)} &middot; ${escapeHtml(formatBytes(rawByteLength))} &middot; StandardMesh v${meshData.version}</div>
    </div>
    <div class="controls">
        <button class="btn active" data-shade="textured" title="Render with .rs textures & lighting">Textured</button>
        <button class="btn" data-shade="clay" title="Solid clay shading">Clay</button>
        <button class="btn" data-shade="normals" title="Visualize vertex normals (RGB)">Normals</button>
        <span class="sep"></span>
        ${rawLods.length > 0 ? `<span id="lod-group" class="controls"><span class="grp-lbl">LOD:</span>${lodButtonsHtml}</span><span class="sep"></span>` : ""}
        <button class="btn" id="btn-wire" title="Toggle wireframe overlay">Wire</button>
        ${colBtnHtml}
        <button class="btn" id="btn-bbox" title="Toggle bounding box">BBox</button>
        <button class="btn active" id="btn-grid" title="Toggle ground grid & axes">Grid</button>
        <button class="btn" id="btn-reset" title="Reset orbit camera">Reset</button>
        <span class="sep"></span>
        ${rsBtn}${locateBtn}${revealBtn}
    </div>
</div>
<div class="viewport" id="viewport">
    <canvas id="glcanvas"></canvas>
    <div class="col-ed-bar hidden" id="col-ed-bar"></div>
    <div class="mat-inspector hidden" id="mat-inspector"></div>
    <div class="hud-hint">Left-drag: Orbit &middot; Right-drag / Shift-drag: Pan &middot; Wheel: Zoom &middot; Double-click: Reset</div>
</div>
<div class="footer">
    <span id="stats-text"></span>
    <div class="mat-pills" id="mat-pills"></div>
</div>
<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const SCENE = ${safeJson};
    const canvas = document.getElementById("glcanvas");
    const viewport = document.getElementById("viewport");
    const statsEl = document.getElementById("stats-text");
    const matPillsEl = document.getElementById("mat-pills");
    const matInspectorEl = document.getElementById("mat-inspector");
    const colEdBarEl = document.getElementById("col-ed-bar");

    const openRsBtn = document.getElementById("btn-open-rs");
    if (openRsBtn) openRsBtn.addEventListener("click", () => vscode.postMessage({ type: "openRs" }));
    const locBtn = document.getElementById("btn-locate");
    if (locBtn) locBtn.addEventListener("click", () => vscode.postMessage({ type: "locate" }));
    const revBtn = document.getElementById("btn-reveal");
    if (revBtn) revBtn.addEventListener("click", () => vscode.postMessage({ type: "reveal" }));

    const gl = canvas.getContext("webgl", { antialias: true, alpha: false }) ||
               canvas.getContext("experimental-webgl", { antialias: true, alpha: false });
    if (!gl) {
        viewport.innerHTML = '<div class="webgl-err">WebGL is unavailable in this VS Code environment.</div>';
        return;
    }
    const extUint = gl.getExtension("OES_element_index_uint");

    // --- Minimal mat4 helpers (column-major) ---
    function mat4Perspective(fovy, aspect, near, far) {
        const f = 1.0 / Math.tan(fovy * 0.5);
        const nf = 1.0 / (near - far);
        return new Float32Array([
            f / aspect, 0, 0, 0,
            0, f, 0, 0,
            0, 0, (far + near) * nf, -1,
            0, 0, 2 * far * near * nf, 0
        ]);
    }
    function mat4LookAt(eye, target, up) {
        let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
        let len = Math.hypot(zx, zy, zz) || 1;
        zx /= len; zy /= len; zz /= len;
        let xx = up[1] * zz - up[2] * zy;
        let xy = up[2] * zx - up[0] * zz;
        let xz = up[0] * zy - up[1] * zx;
        len = Math.hypot(xx, xy, xz) || 1;
        xx /= len; xy /= len; xz /= len;
        const yx = zy * xz - zz * xy;
        const yy = zz * xx - zx * xz;
        const yz = zx * xy - zy * xx;
        return new Float32Array([
            xx, yx, zx, 0,
            xy, yy, zy, 0,
            xz, yz, zz, 0,
            -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
            -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
            -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
            1
        ]);
    }
    function mat4Mul(a, b) {
        const out = new Float32Array(16);
        for (let col = 0; col < 4; col++) {
            for (let row = 0; row < 4; row++) {
                out[col * 4 + row] =
                    a[row] * b[col * 4] +
                    a[4 + row] * b[col * 4 + 1] +
                    a[8 + row] * b[col * 4 + 2] +
                    a[12 + row] * b[col * 4 + 3];
            }
        }
        return out;
    }
    function mat4Invert(m) {
        const inv = new Float32Array(16);
        inv[0] = m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
        inv[4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
        inv[8] = m[4]*m[9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
        inv[12] = -m[4]*m[9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
        inv[1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
        inv[5] = m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
        inv[9] = -m[0]*m[9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9];
        inv[13] = m[0]*m[9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9];
        inv[2] = m[1]*m[6]*m[15] - m[1]*m[7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7] - m[13]*m[3]*m[6];
        inv[6] = -m[0]*m[6]*m[15] + m[0]*m[7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7] + m[12]*m[3]*m[6];
        inv[10] = m[0]*m[5]*m[15] - m[0]*m[7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7] - m[12]*m[3]*m[5];
        inv[14] = -m[0]*m[5]*m[14] + m[0]*m[6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6] + m[12]*m[2]*m[5];
        inv[3] = -m[1]*m[6]*m[11] + m[1]*m[7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7] + m[9]*m[3]*m[6];
        inv[7] = m[0]*m[6]*m[11] - m[0]*m[7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7] - m[8]*m[3]*m[6];
        inv[11] = -m[0]*m[5]*m[11] + m[0]*m[7]*m[9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[9] - m[8]*m[1]*m[7] + m[8]*m[3]*m[5];
        inv[15] = m[0]*m[5]*m[10] - m[0]*m[6]*m[9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[9] + m[8]*m[1]*m[6] - m[8]*m[2]*m[5];
        let det = m[0]*inv[0] + m[1]*inv[4] + m[2]*inv[8] + m[3]*inv[12];
        if (!det || Math.abs(det) < 1e-12) return null;
        det = 1.0 / det;
        for (let i = 0; i < 16; i++) inv[i] *= det;
        return inv;
    }

    function compileShader(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
            throw new Error(gl.getShaderInfoLog(s) || "Shader compile error");
        }
        return s;
    }
    function createProgram(vsSrc, fsSrc) {
        const p = gl.createProgram();
        gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vsSrc));
        gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fsSrc));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(p) || "Program link error");
        }
        return p;
    }

    const meshProg = createProgram(
        "attribute vec3 aPos; attribute vec3 aNorm; attribute vec2 aUv;" +
        "uniform mat4 uMvp;" +
        "varying vec3 vNorm; varying vec2 vUv;" +
        "void main() { vNorm = aNorm; vUv = aUv; gl_Position = uMvp * vec4(aPos, 1.0); }",

        "precision mediump float;" +
        "varying vec3 vNorm; varying vec2 vUv;" +
        "uniform sampler2D uTex; uniform int uMode; uniform int uHasTex; uniform int uUnlit;" +
        "uniform vec3 uDiffuse; uniform float uAlphaCut;" +
        "void main() {" +
        "  vec3 n = normalize(vNorm);" +
        "  if (!gl_FrontFacing) n = -n;" +
        "  if (uMode == 2) { gl_FragColor = vec4(n * 0.5 + 0.5, 1.0); return; }" +
        "  vec3 keyDir = normalize(vec3(0.55, 0.85, 0.65));" +
        "  vec3 fillDir = normalize(vec3(-0.65, 0.25, -0.55));" +
        "  float key = max(dot(n, keyDir), 0.0);" +
        "  float fill = max(dot(n, fillDir), 0.0) * 0.32;" +
        "  float hemi = 0.28 + 0.14 * (n.y * 0.5 + 0.5);" +
        "  float lit = (uUnlit == 1 && uMode == 0) ? 1.0 : clamp(hemi + key * 0.72 + fill, 0.18, 1.25);" +
        "  if (uMode == 1) { gl_FragColor = vec4(vec3(0.76, 0.78, 0.82) * lit, 1.0); return; }" +
        "  vec4 baseCol = vec4(uDiffuse, 1.0);" +
        "  if (uHasTex == 1) {" +
        "    vec4 tex = texture2D(uTex, vUv);" +
        "    if (uAlphaCut > 0.01 && tex.a < uAlphaCut) discard;" +
        "    baseCol = tex;" +
        "  }" +
        "  gl_FragColor = vec4(baseCol.rgb * lit, baseCol.a);" +
        "}"
    );

    const lineProg = createProgram(
        "attribute vec3 aPos; uniform mat4 uMvp; void main() { gl_Position = uMvp * vec4(aPos, 1.0); }",
        "precision mediump float; uniform vec4 uColor; void main() { gl_FragColor = uColor; }"
    );

    const colFaceProg = createProgram(
        "attribute vec3 aPos; attribute vec3 aNorm; uniform mat4 uMvp; varying vec3 vNorm;" +
        "void main() { vNorm = aNorm; gl_Position = uMvp * vec4(aPos, 1.0); }",
        "precision mediump float; varying vec3 vNorm; uniform vec4 uColor;" +
        "void main() {" +
        "  vec3 n = normalize(vNorm);" +
        "  if (!gl_FrontFacing) n = -n;" +
        "  float key = max(dot(n, normalize(vec3(0.55, 0.85, 0.65))), 0.0);" +
        "  float fill = max(dot(n, normalize(vec3(-0.65, 0.25, -0.55))), 0.0) * 0.35;" +
        "  float hemi = 0.34 + 0.14 * (n.y * 0.5 + 0.5);" +
        "  float lit = clamp(hemi + key * 0.65 + fill, 0.25, 1.15);" +
        "  gl_FragColor = vec4(uColor.rgb * lit, uColor.a);" +
        "}"
    );

    // --- Upload Textures ---
    function isPow2(v) { return v > 0 && (v & (v - 1)) === 0; }
    const glTextures = new Map();
    const texEntries = Object.entries(SCENE.textures || {});
    for (const [key, dataUri] of texEntries) {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([180, 180, 180, 255]));
        glTextures.set(key, tex);
        const img = new Image();
        img.onload = () => {
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
            if (isPow2(img.width) && isPow2(img.height)) {
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
                gl.generateMipmap(gl.TEXTURE_2D);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            } else {
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            }
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            requestRender();
        };
        img.src = dataUri;
    }

    function b64ToBytes(b64) {
        if (!b64) return new Uint8Array(0);
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    function b64ToFloat32(b64) {
        const bytes = b64ToBytes(b64);
        return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
    }
    function b64ToIndices(b64, is32) {
        const bytes = b64ToBytes(b64);
        return is32
            ? new Uint32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4))
            : new Uint16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    }

    function flipZInPlace(f32) {
        for (let i = 2; i < f32.length; i += 3) f32[i] = -f32[i];
        return f32;
    }

    function buildWireIndices(triIndices) {
        const edgeSet = new Set();
        const out = [];
        let maxIdx = 0;
        for (let i = 0; i < triIndices.length; i++) {
            if (triIndices[i] > maxIdx) maxIdx = triIndices[i];
        }
        const stride = maxIdx + 1;
        for (let i = 0; i + 2 < triIndices.length; i += 3) {
            const a = triIndices[i], b = triIndices[i + 1], c = triIndices[i + 2];
            const e1 = a < b ? (a * stride + b) : (b * stride + a);
            if (!edgeSet.has(e1)) { edgeSet.add(e1); out.push(a, b); }
            const e2 = b < c ? (b * stride + c) : (c * stride + b);
            if (!edgeSet.has(e2)) { edgeSet.add(e2); out.push(b, c); }
            const e3 = c < a ? (c * stride + a) : (a * stride + c);
            if (!edgeSet.has(e3)) { edgeSet.add(e3); out.push(c, a); }
        }
        return maxIdx > 65535 ? new Uint32Array(out) : new Uint16Array(out);
    }

    function makeIndexBuffer(typedOrArr) {
        const isTyped32 = typedOrArr instanceof Uint32Array;
        const isTyped16 = typedOrArr instanceof Uint16Array;
        const use32 = Boolean(extUint) && (isTyped32 || (!isTyped16 && typedOrArr.some((v) => v > 65535)));
        const data = use32
            ? (isTyped32 ? typedOrArr : new Uint32Array(typedOrArr))
            : (isTyped16 ? typedOrArr : new Uint16Array(typedOrArr));
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
        return { buf, count: data.length, type: use32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT };
    }

    // --- Build GPU buffers for all LODs ---
    const gpuLods = (SCENE.lods || []).map((lod) => {
        const mats = (lod.materials || []).map((m) => {
            const posBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
            gl.bufferData(gl.ARRAY_BUFFER, flipZInPlace(b64ToFloat32(m.posB64)), gl.STATIC_DRAW);

            const normBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
            gl.bufferData(gl.ARRAY_BUFFER, flipZInPlace(b64ToFloat32(m.normB64)), gl.STATIC_DRAW);

            const uvBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
            gl.bufferData(gl.ARRAY_BUFFER, b64ToFloat32(m.uvB64), gl.STATIC_DRAW);

            // Flip triangle winding in place to match Z negation
            const flippedIdx = b64ToIndices(m.idxB64, m.idx32);
            for (let i = 0; i + 2 < flippedIdx.length; i += 3) {
                const tmp = flippedIdx[i + 1];
                flippedIdx[i + 1] = flippedIdx[i + 2];
                flippedIdx[i + 2] = tmp;
            }
            const triIdx = makeIndexBuffer(flippedIdx);

            const rsMat = (SCENE.materials && SCENE.materials[String(m.name || "").toLowerCase()]) || null;
            const texKey = rsMat && rsMat.textureKey ? rsMat.textureKey : "";
            const glTex = texKey ? (glTextures.get(texKey) || null) : null;
            return {
                name: m.name,
                numVertices: m.numVertices,
                numTriangles: m.numTriangles,
                posBuf, normBuf, uvBuf, triIdx,
                _triSrc: flippedIdx,
                wireIdx: null,
                rsMat, glTex,
                diffuse: (rsMat && rsMat.diffuse) || [0.76, 0.78, 0.82],
                transparent: Boolean(rsMat && rsMat.transparent),
                alphaCut: (rsMat && rsMat.alphaTestRef > 0) ? rsMat.alphaTestRef : (rsMat && rsMat.transparent ? 0.15 : 0),
                unlit: Boolean(rsMat && rsMat.lighting === false)
            };
        });
        return { label: lod.label, totalVertices: lod.totalVertices, totalTriangles: lod.totalTriangles, materials: mats };
    });

    // --- Collision Meshes: Shaded Faces + Edge Outlines (color-coded by BF1942 material ID!) ---
    const colPalette = [
        [0.15, 0.85, 0.95, 1.0],
        [0.98, 0.70, 0.14, 1.0],
        [0.95, 0.34, 0.72, 1.0],
        [0.36, 0.88, 0.36, 1.0],
        [0.98, 0.42, 0.22, 1.0],
        [0.62, 0.48, 0.98, 1.0],
        [0.94, 0.92, 0.26, 1.0],
        [0.22, 0.92, 0.66, 1.0],
        [0.96, 0.26, 0.32, 1.0],
        [0.32, 0.62, 0.98, 1.0],
        [0.86, 0.62, 0.42, 1.0],
        [0.72, 0.88, 0.45, 1.0]
    ];
    const colMatColorMap = new Map();
    function getColMatColor(matId) {
        if (!colMatColorMap.has(matId)) {
            colMatColorMap.set(matId, colPalette[colMatColorMap.size % colPalette.length]);
        }
        return colMatColorMap.get(matId);
    }
    function rgbCss(c) {
        return "rgb(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + ")";
    }
    function buildFlatFaceBuffers(posF32, tris) {
        const triCount = Math.floor(tris.length / 3);
        const fPos = new Float32Array(triCount * 9);
        const fNorm = new Float32Array(triCount * 9);
        for (let t = 0; t < triCount; t++) {
            // Flip winding (i0, i2, i1) to match Z negation
            const i0 = tris[t * 3] * 3;
            const i1 = tris[t * 3 + 2] * 3;
            const i2 = tris[t * 3 + 1] * 3;
            const x0 = posF32[i0], y0 = posF32[i0 + 1], z0 = posF32[i0 + 2];
            const x1 = posF32[i1], y1 = posF32[i1 + 1], z1 = posF32[i1 + 2];
            const x2 = posF32[i2], y2 = posF32[i2 + 1], z2 = posF32[i2 + 2];
            const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
            const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            const len = Math.hypot(nx, ny, nz);
            if (len > 1e-6) { nx /= len; ny /= len; nz /= len; } else { nx = 0; ny = 1; nz = 0; }
            const o = t * 9;
            fPos[o] = x0; fPos[o + 1] = y0; fPos[o + 2] = z0;
            fPos[o + 3] = x1; fPos[o + 4] = y1; fPos[o + 5] = z1;
            fPos[o + 6] = x2; fPos[o + 7] = y2; fPos[o + 8] = z2;
            fNorm[o] = nx; fNorm[o + 1] = ny; fNorm[o + 2] = nz;
            fNorm[o + 3] = nx; fNorm[o + 4] = ny; fNorm[o + 5] = nz;
            fNorm[o + 6] = nx; fNorm[o + 7] = ny; fNorm[o + 8] = nz;
        }
        const facePosBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, facePosBuf);
        gl.bufferData(gl.ARRAY_BUFFER, fPos, gl.STATIC_DRAW);
        const faceNormBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, faceNormBuf);
        gl.bufferData(gl.ARRAY_BUFFER, fNorm, gl.STATIC_DRAW);
        return { facePosBuf, faceNormBuf, faceVertCount: triCount * 3 };
    }
    function buildColMatGroups(c) {
        if (!c._idxArr && c._idxB64) {
            c._idxArr = b64ToIndices(c._idxB64, c._idx32);
            c._matArr = new Uint16Array(b64ToIndices(c._matIdsB64, 0));
            c._origMatArr = new Uint16Array(c._matArr);
            c._idxB64 = null;
            c._matIdsB64 = null;
        }
        const idxArr = c._idxArr || [];
        const matArr = c._matArr || [];
        // Free previous GPU buffers if rebuilding after an edit
        if (Array.isArray(c.matGroups)) {
            for (const old of c.matGroups) {
                if (old.facePosBuf) gl.deleteBuffer(old.facePosBuf);
                if (old.faceNormBuf) gl.deleteBuffer(old.faceNormBuf);
                if (old.wireIdx && old.wireIdx.buf) gl.deleteBuffer(old.wireIdx.buf);
            }
        }
        const byMat = new Map();
        const triCount = Math.floor(idxArr.length / 3);
        for (let t = 0; t < triCount; t++) {
            const mid = t < matArr.length ? matArr[t] : 0;
            let list = byMat.get(mid);
            if (!list) { list = []; byMat.set(mid, list); }
            list.push(idxArr[t * 3], idxArr[t * 3 + 1], idxArr[t * 3 + 2]);
        }
        const groups = [];
        for (const [mid, tris] of Array.from(byMat.entries()).sort((a, b) => a[0] - b[0])) {
            const faces = buildFlatFaceBuffers(c._posF32, tris);
            groups.push({
                matId: mid,
                triCount: Math.floor(tris.length / 3),
                facePosBuf: faces.facePosBuf,
                faceNormBuf: faces.faceNormBuf,
                faceVertCount: faces.faceVertCount,
                wireIdx: makeIndexBuffer(buildWireIndices(tris)),
                color: getColMatColor(mid)
            });
        }
        if (!SCENE.isUnpackedSm) {
            c._posF32 = null;
            c._idxArr = null;
            c._matArr = null;
            c._origMatArr = null;
        }
        return groups;
    }

    const gpuCols = (SCENE.collisionMeshes || []).map((c, idx) => {
        const posF32 = flipZInPlace(b64ToFloat32(c.posB64));
        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, posF32, gl.STATIC_DRAW);
        return { colIdx: idx, posBuf, _posF32: posF32, _idxB64: c.idxB64, _idx32: c.idx32, _matIdsB64: c.matIdsB64 || "", _idxArr: null, _matArr: null, _origMatArr: null, matGroups: null };
    });

    // --- Bounding Box + Ground Grid Buffers ---
    const bb = SCENE.boundingBox || [-1, -1, -1, 1, 1, 1];
    const bx0 = bb[0], by0 = bb[1], bz0 = -bb[2], bx1 = bb[3], by1 = bb[4], bz1 = -bb[5];
    const bboxLines = new Float32Array([
        bx0,by0,bz0, bx1,by0,bz0,  bx1,by0,bz0, bx1,by0,bz1,  bx1,by0,bz1, bx0,by0,bz1,  bx0,by0,bz1, bx0,by0,bz0,
        bx0,by1,bz0, bx1,by1,bz0,  bx1,by1,bz0, bx1,by1,bz1,  bx1,by1,bz1, bx0,by1,bz1,  bx0,by1,bz1, bx0,by1,bz0,
        bx0,by0,bz0, bx0,by1,bz0,  bx1,by0,bz0, bx1,by1,bz0,  bx1,by0,bz1, bx1,by1,bz1,  bx0,by0,bz1, bx0,by1,bz1
    ]);
    const bboxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bboxBuf);
    gl.bufferData(gl.ARRAY_BUFFER, bboxLines, gl.STATIC_DRAW);

    const gridR = Math.max(1, Math.ceil(SCENE.radius * 1.6));
    const gridY = Math.min(0, by0);
    const gridStep = gridR > 25 ? 5 : (gridR > 10 ? 2 : 1);
    const gridVerts = [];
    for (let g = -gridR; g <= gridR; g += gridStep) {
        gridVerts.push(g, gridY, -gridR, g, gridY, gridR);
        gridVerts.push(-gridR, gridY, g, gridR, gridY, g);
    }
    const gridBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gridVerts), gl.STATIC_DRAW);
    const gridCount = gridVerts.length / 3;

    // --- Orbit Camera State ---
    const baseCenter = [SCENE.center[0], SCENE.center[1], -SCENE.center[2]];
    const baseDist = Math.max(0.6, SCENE.radius * 2.55);
    let camYaw = 0.68;
    let camPitch = 0.36;
    let camDist = baseDist;
    let camTarget = baseCenter.slice();

    let shadeMode = 0; // 0=textured, 1=clay, 2=normals
    let showWire = false;
    let activeColMode = "-1"; // "-1"=Off, "0"=COL 0, "1"=COL 1, "all"=All COL
    let isolatedColMatId = null;
    let inspectedRsMatName = null;
    let showBbox = false;
    let showGrid = true;
    let activeLodIdx = gpuLods.length > 0 ? 0 : -1;
    let renderQueued = false;
    let lastMvp = null;
    let paintMode = false;
    let paintMatId = 50;
    let colEdStatus = "";
    let rsEdStatus = "";
    const colUndoStack = []; // each entry: Array<{ colIdx, faceIdx, oldMatId, newMatId }>

    function getActiveCols() {
        if (activeColMode === "-1" || gpuCols.length === 0) return [];
        if (activeColMode === "all") return gpuCols;
        const idx = parseInt(activeColMode, 10);
        return (idx >= 0 && idx < gpuCols.length) ? [gpuCols[idx]] : [];
    }

    function countDirtyColFaces() {
        let dirty = 0;
        for (const c of gpuCols) {
            if (!c._matArr || !c._origMatArr) continue;
            for (let i = 0; i < c._matArr.length; i++) {
                if (c._matArr[i] !== c._origMatArr[i]) dirty++;
            }
        }
        return dirty;
    }

    function collectDirtyColEdits() {
        const edits = [];
        for (const c of gpuCols) {
            if (!c._matArr || !c._origMatArr) continue;
            for (let i = 0; i < c._matArr.length; i++) {
                if (c._matArr[i] !== c._origMatArr[i]) {
                    edits.push({ colIdx: c.colIdx, faceIdx: i, matId: c._matArr[i] });
                }
            }
        }
        return edits;
    }

    function renderColEditorBar() {
        if (!colEdBarEl) return;
        const activeCols = getActiveCols();
        if (!SCENE.isUnpackedSm || activeCols.length === 0) {
            paintMode = false;
            colEdBarEl.classList.add("hidden");
            colEdBarEl.innerHTML = "";
            return;
        }
        colEdBarEl.classList.remove("hidden");
        colEdBarEl.innerHTML = "";

        // Ensure matGroups & _matArr are initialized
        const curIds = new Set();
        for (const c of activeCols) {
            if (!c.matGroups && (c._idxB64 || c._idxArr)) c.matGroups = buildColMatGroups(c);
            for (const g of (c.matGroups || [])) curIds.add(g.matId);
        }
        const sortedCur = Array.from(curIds).sort((a, b) => a - b);
        const colDefs = SCENE.collisionMaterials || {};
        const matLabel = (id) => {
            const d = colDefs[String(id)];
            return "#" + id + (d && d.name ? (" " + d.name) : "");
        };

        const lbl = document.createElement("strong");
        lbl.textContent = "COL Edit:";
        colEdBarEl.appendChild(lbl);

        const selFrom = document.createElement("select");
        selFrom.title = "Existing material ID to replace";
        for (const id of sortedCur) {
            const opt = document.createElement("option");
            opt.value = String(id);
            opt.textContent = matLabel(id);
            selFrom.appendChild(opt);
        }
        colEdBarEl.appendChild(selFrom);

        const arr = document.createElement("span");
        arr.textContent = "→";
        colEdBarEl.appendChild(arr);

        const selTo = document.createElement("select");
        selTo.title = "Target MaterialManager ID (for Remap & Paint)";
        const allKnownIds = Array.from(new Set([
            ...sortedCur,
            ...Object.keys(colDefs).map(Number).filter(Number.isFinite)
        ])).sort((a, b) => a - b);
        if (allKnownIds.length === 0) allKnownIds.push(0, 50, 52);
        if (!allKnownIds.includes(paintMatId) && allKnownIds.length > 0) paintMatId = allKnownIds[0];
        for (const id of allKnownIds) {
            const opt = document.createElement("option");
            opt.value = String(id);
            opt.textContent = matLabel(id);
            if (id === paintMatId) opt.selected = true;
            selTo.appendChild(opt);
        }
        selTo.addEventListener("change", () => { paintMatId = parseInt(selTo.value, 10) || 0; });
        colEdBarEl.appendChild(selTo);

        const btnRemap = document.createElement("button");
        btnRemap.className = "btn";
        btnRemap.textContent = "Remap All";
        btnRemap.title = "Replace all faces of the left material ID with the right material ID in active COL layer(s)";
        btnRemap.addEventListener("click", () => {
            const fromId = parseInt(selFrom.value, 10);
            const toId = parseInt(selTo.value, 10);
            if (!Number.isFinite(fromId) || !Number.isFinite(toId) || fromId === toId) return;
            const batch = [];
            for (const c of activeCols) {
                if (!c._matArr) continue;
                let changed = false;
                for (let f = 0; f < c._matArr.length; f++) {
                    if (c._matArr[f] === fromId) {
                        batch.push({ colIdx: c.colIdx, faceIdx: f, oldMatId: fromId, newMatId: toId });
                        c._matArr[f] = toId;
                        changed = true;
                    }
                }
                if (changed) c.matGroups = buildColMatGroups(c);
            }
            if (batch.length > 0) {
                colUndoStack.push(batch);
                colEdStatus = "Remapped " + batch.length + " face(s) (unsaved)";
                updateFooter();
                renderColEditorBar();
                requestRender();
            }
        });
        colEdBarEl.appendChild(btnRemap);

        const btnPaint = document.createElement("button");
        btnPaint.className = "btn" + (paintMode ? " active" : "");
        btnPaint.textContent = paintMode ? "Paint: ON (Click Faces)" : "Paint Faces";
        btnPaint.title = "Click any collision triangle in 3D to paint its Material ID";
        btnPaint.addEventListener("click", () => {
            paintMode = !paintMode;
            canvas.style.cursor = paintMode ? "crosshair" : "";
            renderColEditorBar();
        });
        colEdBarEl.appendChild(btnPaint);

        if (colUndoStack.length > 0) {
            const btnUndo = document.createElement("button");
            btnUndo.className = "btn";
            btnUndo.textContent = "Undo";
            btnUndo.addEventListener("click", () => {
                const batch = colUndoStack.pop();
                if (!batch) return;
                const touched = new Set();
                for (let i = batch.length - 1; i >= 0; i--) {
                    const it = batch[i];
                    const c = gpuCols[it.colIdx];
                    if (c && c._matArr && it.faceIdx < c._matArr.length) {
                        c._matArr[it.faceIdx] = it.oldMatId;
                        touched.add(c);
                    }
                }
                for (const c of touched) c.matGroups = buildColMatGroups(c);
                colEdStatus = "";
                updateFooter();
                renderColEditorBar();
                requestRender();
            });
            colEdBarEl.appendChild(btnUndo);
        }

        const dirtyCount = countDirtyColFaces();
        if (dirtyCount > 0) {
            const btnSave = document.createElement("button");
            btnSave.className = "btn primary";
            btnSave.textContent = "Save .sm (" + dirtyCount + " face" + (dirtyCount > 1 ? "s" : "") + ")";
            btnSave.title = "Surgically patch uint16 Material IDs into unpacked .sm file (preserves vertices & BSP tree)";
            btnSave.addEventListener("click", () => {
                const edits = collectDirtyColEdits();
                if (edits.length === 0) return;
                colEdStatus = "Saving .sm...";
                renderColEditorBar();
                vscode.postMessage({ type: "saveSmColMatIds", edits });
            });
            colEdBarEl.appendChild(btnSave);
        }
        if (colEdStatus) {
            const st = document.createElement("span");
            st.className = "status-msg";
            st.textContent = colEdStatus;
            colEdBarEl.appendChild(st);
        }
    }

    function pickAndPaintColFace(clientX, clientY) {
        if (!paintMode || !SCENE.isUnpackedSm || !lastMvp) return false;
        const activeCols = getActiveCols();
        if (activeCols.length === 0) return false;
        const invMvp = mat4Invert(lastMvp);
        if (!invMvp) return false;

        const rect = canvas.getBoundingClientRect();
        const ndcX = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
        const ndcY = 1 - ((clientY - rect.top) / Math.max(1, rect.height)) * 2;
        const unproject = (z) => {
            const x = invMvp[0]*ndcX + invMvp[4]*ndcY + invMvp[8]*z + invMvp[12];
            const y = invMvp[1]*ndcX + invMvp[5]*ndcY + invMvp[9]*z + invMvp[13];
            const zz = invMvp[2]*ndcX + invMvp[6]*ndcY + invMvp[10]*z + invMvp[14];
            const w = invMvp[3]*ndcX + invMvp[7]*ndcY + invMvp[11]*z + invMvp[15] || 1;
            return [x / w, y / w, zz / w];
        };
        const p0 = unproject(-1);
        const p1 = unproject(1);
        let dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
        const dlen = Math.hypot(dx, dy, dz) || 1;
        dx /= dlen; dy /= dlen; dz /= dlen;

        let bestT = Infinity;
        let bestCol = null;
        let bestFace = -1;

        for (const c of activeCols) {
            if (!c.matGroups && (c._idxB64 || c._idxArr)) c.matGroups = buildColMatGroups(c);
            const pos = c._posF32;
            const idx = c._idxArr;
            if (!pos || !idx) continue;
            const triCount = Math.floor(idx.length / 3);
            for (let t = 0; t < triCount; t++) {
                if (isolatedColMatId !== null && c._matArr && c._matArr[t] !== isolatedColMatId) continue;
                const a = idx[t * 3] * 3, b = idx[t * 3 + 2] * 3, cc = idx[t * 3 + 1] * 3;
                const v0x = pos[a], v0y = pos[a + 1], v0z = pos[a + 2];
                const e1x = pos[b] - v0x, e1y = pos[b + 1] - v0y, e1z = pos[b + 2] - v0z;
                const e2x = pos[cc] - v0x, e2y = pos[cc + 1] - v0y, e2z = pos[cc + 2] - v0z;
                const px = dy * e2z - dz * e2y;
                const py = dz * e2x - dx * e2z;
                const pz = dx * e2y - dy * e2x;
                const det = e1x * px + e1y * py + e1z * pz;
                if (Math.abs(det) < 1e-7) continue;
                const invDet = 1.0 / det;
                const tx = p0[0] - v0x, ty = p0[1] - v0y, tz = p0[2] - v0z;
                const u = (tx * px + ty * py + tz * pz) * invDet;
                if (u < 0 || u > 1) continue;
                const qx = ty * e1z - tz * e1y;
                const qy = tz * e1x - tx * e1z;
                const qz = tx * e1y - ty * e1x;
                const v = (dx * qx + dy * qy + dz * qz) * invDet;
                if (v < 0 || u + v > 1) continue;
                const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
                if (dist > 0 && dist < bestT) {
                    bestT = dist;
                    bestCol = c;
                    bestFace = t;
                }
            }
        }
        if (!bestCol || bestFace < 0 || !bestCol._matArr) return false;
        const oldId = bestCol._matArr[bestFace];
        if (oldId === paintMatId) return true;
        bestCol._matArr[bestFace] = paintMatId;
        colUndoStack.push([{ colIdx: bestCol.colIdx, faceIdx: bestFace, oldMatId: oldId, newMatId: paintMatId }]);
        bestCol.matGroups = buildColMatGroups(bestCol);
        colEdStatus = "Painted face #" + bestFace + " -> #" + paintMatId;
        updateFooter();
        renderColEditorBar();
        requestRender();
        return true;
    }

    function renderRsMatInspector() {
        if (!matInspectorEl) return;
        const lod = activeLodIdx >= 0 ? gpuLods[activeLodIdx] : null;
        const mat = (lod && inspectedRsMatName) ? lod.materials.find((m) => m.name === inspectedRsMatName) : null;
        if (!mat) {
            matInspectorEl.classList.add("hidden");
            matInspectorEl.innerHTML = "";
            return;
        }
        matInspectorEl.classList.remove("hidden");
        const rs = mat.rsMat || {};
        const diff = mat.diffuse || [0.76, 0.78, 0.82];
        const diffHex = "#" + diff.map((v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, "0")).join("");
        matInspectorEl.innerHTML = "";

        const hdr = document.createElement("div");
        hdr.className = "mat-insp-hdr";
        const title = document.createElement("span");
        title.textContent = "Material: " + (mat.name || "(unnamed)");
        const closeBtn = document.createElement("button");
        closeBtn.className = "btn";
        closeBtn.style.cssText = "padding:0 6px;font-size:10px";
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => { inspectedRsMatName = null; rsEdStatus = ""; renderRsMatInspector(); updateFooter(); });
        hdr.appendChild(title);
        hdr.appendChild(closeBtn);
        matInspectorEl.appendChild(hdr);

        const addRow = (k, v, swatch) => {
            const r = document.createElement("div");
            r.className = "mat-insp-row";
            const sk = document.createElement("span"); sk.textContent = k;
            const sv = document.createElement("code");
            if (swatch) {
                const sw = document.createElement("span");
                sw.style.cssText = "display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:4px;vertical-align:middle;border:1px solid rgba(255,255,255,0.35);background:" + swatch;
                sv.appendChild(sw);
            }
            sv.appendChild(document.createTextNode(v));
            r.appendChild(sk); r.appendChild(sv);
            matInspectorEl.appendChild(r);
        };
        addRow("Geometry", mat.numTriangles + " tris · " + mat.numVertices + " verts");

        if (!SCENE.isUnpackedRs) {
            addRow("Texture", rs.texture || "(none)");
            addRow("Diffuse", diff.map((x) => x.toFixed(2)).join(" "), diffHex);
            addRow("Flags", "lit=" + (mat.unlit ? "false" : "true") + " · transp=" + Boolean(mat.transparent) + " · 2sided=" + Boolean(rs.twosided));
            if (mat.alphaCut > 0) addRow("AlphaTestRef", String(mat.alphaCut));
            const ro = document.createElement("div");
            ro.className = "status-msg";
            ro.style.marginTop = "6px";
            ro.textContent = "Read-only (packed .rfa or no unpacked .rs found)";
            matInspectorEl.appendChild(ro);
            return;
        }

        // Editable .rs Material Inspector (unpacked .rs on disk!)
        const mkRow = (labelText, el) => {
            const r = document.createElement("div");
            r.className = "mat-insp-row";
            const sk = document.createElement("span"); sk.textContent = labelText;
            r.appendChild(sk);
            r.appendChild(el);
            matInspectorEl.appendChild(r);
        };

        const texInp = document.createElement("input");
        texInp.type = "text";
        texInp.style.width = "175px";
        texInp.value = rs.texture || "";
        mkRow("Texture", texInp);

        const colInp = document.createElement("input");
        colInp.type = "color";
        colInp.value = diffHex;
        colInp.addEventListener("input", () => {
            const h = colInp.value;
            mat.diffuse = [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
            requestRender();
        });
        mkRow("Diffuse", colInp);

        const flagsWrap = document.createElement("span");
        flagsWrap.style.cssText = "display:inline-flex;gap:8px;align-items:center";
        const mkChk = (txt, checked, onChange) => {
            const l = document.createElement("label");
            l.style.cssText = "display:inline-flex;align-items:center;gap:3px;cursor:pointer";
            const c = document.createElement("input");
            c.type = "checkbox"; c.checked = checked;
            c.addEventListener("change", () => { onChange(c.checked); requestRender(); });
            l.appendChild(c); l.appendChild(document.createTextNode(txt));
            return { l, c };
        };
        const chkLit = mkChk("Lit", !mat.unlit, (v) => { mat.unlit = !v; });
        const chkTr = mkChk("Transp", Boolean(mat.transparent), (v) => { mat.transparent = v; });
        const chk2s = mkChk("2Sided", Boolean(rs.twosided), (v) => { rs.twosided = v; });
        flagsWrap.appendChild(chkLit.l); flagsWrap.appendChild(chkTr.l); flagsWrap.appendChild(chk2s.l);
        mkRow("Flags", flagsWrap);

        const alphaInp = document.createElement("input");
        alphaInp.type = "number";
        alphaInp.min = "0"; alphaInp.max = "1"; alphaInp.step = "0.05";
        alphaInp.style.width = "64px";
        alphaInp.value = String(mat.alphaCut || 0);
        alphaInp.addEventListener("input", () => {
            mat.alphaCut = Math.max(0, Math.min(1, parseFloat(alphaInp.value) || 0));
            requestRender();
        });
        mkRow("AlphaCut", alphaInp);

        const acts = document.createElement("div");
        acts.className = "mat-insp-acts";
        const btnApply = document.createElement("button");
        btnApply.className = "btn primary";
        btnApply.textContent = "Apply to .rs";
        btnApply.title = "Save edits to unpacked .rs via VS Code WorkspaceEdit (supports Ctrl+Z)";
        btnApply.addEventListener("click", () => {
            rsEdStatus = "Saving .rs...";
            renderRsMatInspector();
            vscode.postMessage({
                type: "saveRsMaterial",
                subshaderName: mat.name,
                updates: {
                    texture: texInp.value,
                    diffuse: mat.diffuse,
                    lighting: !mat.unlit,
                    transparent: Boolean(mat.transparent),
                    twosided: Boolean(rs.twosided),
                    alphaTestRef: Math.max(0, Math.min(1, parseFloat(alphaInp.value) || 0))
                }
            });
        });
        acts.appendChild(btnApply);
        if (rsEdStatus) {
            const st = document.createElement("span");
            st.className = "status-msg";
            st.textContent = rsEdStatus;
            acts.appendChild(st);
        }
        matInspectorEl.appendChild(acts);
    }

    function updateFooter() {
        const lod = activeLodIdx >= 0 ? gpuLods[activeLodIdx] : null;
        const activeCols = getActiveCols();
        const d = SCENE.dimensions || [0, 0, 0];
        const dimStr = d.map((v) => v.toFixed(2) + "m").join(" × ");
        const vCnt = lod ? lod.totalVertices.toLocaleString() : "0";
        const tCnt = lod ? lod.totalTriangles.toLocaleString() : "0";
        const colLbl = activeColMode === "-1"
            ? (gpuCols.length > 0 ? (" · " + gpuCols.length + " COL") : "")
            : (activeColMode === "all" ? (" · COL All (" + gpuCols.length + ")") : (" · COL " + activeColMode));
        statsEl.textContent = (lod ? (lod.label + " · " + vCnt + " verts · " + tCnt + " tris") : "Mesh Off") + " · " + dimStr + colLbl;

        matPillsEl.innerHTML = "";
        if (activeCols.length > 0) {
            const agg = new Map();
            for (const c of activeCols) {
                if (!c.matGroups && c._idxB64) c.matGroups = buildColMatGroups(c);
                for (const g of (c.matGroups || [])) {
                    const prev = agg.get(g.matId) || { triCount: 0, color: g.color };
                    prev.triCount += g.triCount;
                    agg.set(g.matId, prev);
                }
            }
            if (isolatedColMatId !== null && !agg.has(isolatedColMatId)) isolatedColMatId = null;
            const colDefs = SCENE.collisionMaterials || {};
            const hasColDefs = Object.keys(colDefs).length > 0;
            for (const [mid, info] of Array.from(agg.entries()).sort((a, b) => a[0] - b[0])) {
                const def = colDefs[String(mid)];
                const isUndef = hasColDefs && !def;
                const sp = document.createElement("span");
                sp.className = "mat-pill" + (isolatedColMatId === mid ? " active-pill" : "") + (isUndef ? " undef-col" : "");
                sp.style.borderColor = isUndef ? "#f0a51e" : rgbCss(info.color);
                const dot = document.createElement("span");
                dot.style.cssText = "display:inline-block;width:8px;height:8px;border-radius:50%;background:" + rgbCss(info.color);
                sp.appendChild(dot);
                const label = def && def.name ? ("COL #" + mid + " " + def.name) : ("COL #" + mid);
                sp.appendChild(document.createTextNode(label + " (" + info.triCount + "t)"));
                if (isUndef) {
                    const ut = document.createElement("span");
                    ut.className = "undef-tag";
                    ut.textContent = "⚠ undef";
                    sp.appendChild(ut);
                }
                sp.title = (def
                    ? ("MaterialManager ID " + mid + ": " + def.name + " (AttGroup " + def.attGroup + ", DefGroup " + def.defGroup + ", Dmg " + def.damage + ")")
                    : (isUndef
                        ? ("⚠ Material #" + mid + " is NOT defined in Game.rfa — faces are solid but take 0 damage with no FX/sound")
                        : ("Collision Material ID " + mid))) + "\\nClick to isolate/highlight in 3D";
                sp.addEventListener("click", () => {
                    isolatedColMatId = (isolatedColMatId === mid) ? null : mid;
                    updateFooter();
                    requestRender();
                });
                const mtxBtn = document.createElement("button");
                mtxBtn.className = "pill-act";
                mtxBtn.textContent = "⊞";
                mtxBtn.title = "Inspect Material #" + mid + " in Game.rfa Damage Matrix";
                mtxBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    vscode.postMessage({ type: "openMaterialMatrix", matId: mid });
                });
                sp.appendChild(mtxBtn);
                matPillsEl.appendChild(sp);
            }
        } else if (lod) {
            for (const m of lod.materials) {
                const sp = document.createElement("span");
                sp.className = "mat-pill " + (m.glTex ? "has-tex" : "no-tex") + (inspectedRsMatName === m.name ? " active-pill" : "");
                sp.textContent = (m.name || "material") + " (" + m.numTriangles + "t)";
                sp.title = (m.rsMat && m.rsMat.texture
                    ? (m.glTex ? ("Texture loaded: " + m.rsMat.texture) : ("Texture not resolved: " + m.rsMat.texture))
                    : "No .rs texture bound") + "\\nClick to inspect .rs material properties";
                sp.addEventListener("click", () => {
                    inspectedRsMatName = (inspectedRsMatName === m.name) ? null : m.name;
                    renderRsMatInspector();
                    updateFooter();
                });
                matPillsEl.appendChild(sp);
            }
        }
    }

    function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
    }

    function render() {
        renderQueued = false;
        resize();
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0.11, 0.13, 0.16, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);

        const cp = Math.cos(camPitch), sp = Math.sin(camPitch);
        const cy = Math.cos(camYaw), sy = Math.sin(camYaw);
        const eye = [
            camTarget[0] + camDist * cp * sy,
            camTarget[1] + camDist * sp,
            camTarget[2] + camDist * cp * cy
        ];
        const aspect = canvas.width / Math.max(1, canvas.height);
        const near = Math.max(0.01, camDist * 0.01);
        const far = Math.max(200, camDist * 20 + SCENE.radius * 8);
        const mvp = mat4Mul(mat4Perspective(0.82, aspect, near, far), mat4LookAt(eye, camTarget, [0, 1, 0]));
        lastMvp = mvp;

        // 1. Floor Grid
        if (showGrid) {
            gl.useProgram(lineProg);
            const locPos = gl.getAttribLocation(lineProg, "aPos");
            gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, mvp);
            gl.uniform4f(gl.getUniformLocation(lineProg, "uColor"), 1, 1, 1, 0.12);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
            gl.enableVertexAttribArray(locPos);
            gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.LINES, 0, gridCount);
            gl.disable(gl.BLEND);
        }

        // 2. Active LOD Solid / Textured Mesh
        const lod = activeLodIdx >= 0 ? gpuLods[activeLodIdx] : null;
        const activeCols = getActiveCols();
        const showMesh = Boolean(lod);
        if (showMesh) {
            gl.useProgram(meshProg);
            const locPos = gl.getAttribLocation(meshProg, "aPos");
            const locNorm = gl.getAttribLocation(meshProg, "aNorm");
            const locUv = gl.getAttribLocation(meshProg, "aUv");
            gl.uniformMatrix4fv(gl.getUniformLocation(meshProg, "uMvp"), false, mvp);
            gl.uniform1i(gl.getUniformLocation(meshProg, "uMode"), shadeMode);
            gl.uniform1i(gl.getUniformLocation(meshProg, "uTex"), 0);
            if (activeCols.length > 0) {
                gl.enable(gl.POLYGON_OFFSET_FILL);
                gl.polygonOffset(2.0, 2.0);
            }

            // Draw opaque materials first, then transparent materials
            const ordered = [
                ...lod.materials.filter((m) => !m.transparent),
                ...lod.materials.filter((m) => m.transparent)
            ];
            for (const m of ordered) {
                if (m.triIdx.count === 0) continue;
                gl.bindBuffer(gl.ARRAY_BUFFER, m.posBuf);
                gl.enableVertexAttribArray(locPos);
                gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, 0, 0);

                gl.bindBuffer(gl.ARRAY_BUFFER, m.normBuf);
                gl.enableVertexAttribArray(locNorm);
                gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, 0, 0);

                gl.bindBuffer(gl.ARRAY_BUFFER, m.uvBuf);
                gl.enableVertexAttribArray(locUv);
                gl.vertexAttribPointer(locUv, 2, gl.FLOAT, false, 0, 0);

                gl.uniform3f(gl.getUniformLocation(meshProg, "uDiffuse"), m.diffuse[0], m.diffuse[1], m.diffuse[2]);
                gl.uniform1f(gl.getUniformLocation(meshProg, "uAlphaCut"), m.alphaCut);
                gl.uniform1i(gl.getUniformLocation(meshProg, "uUnlit"), m.unlit ? 1 : 0);
                if (m.glTex && shadeMode === 0) {
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindTexture(gl.TEXTURE_2D, m.glTex);
                    gl.uniform1i(gl.getUniformLocation(meshProg, "uHasTex"), 1);
                } else {
                    gl.uniform1i(gl.getUniformLocation(meshProg, "uHasTex"), 0);
                }

                if (m.transparent && shadeMode === 0) {
                    gl.enable(gl.BLEND);
                    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                } else {
                    gl.disable(gl.BLEND);
                }
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.triIdx.buf);
                gl.drawElements(gl.TRIANGLES, m.triIdx.count, m.triIdx.type, 0);
            }
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.disable(gl.BLEND);
            if (locNorm >= 0) gl.disableVertexAttribArray(locNorm);
            if (locUv >= 0) gl.disableVertexAttribArray(locUv);

            // 3. Optional Wireframe Overlay
            if (showWire) {
                gl.useProgram(lineProg);
                const lPos = gl.getAttribLocation(lineProg, "aPos");
                gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, mvp);
                gl.uniform4f(gl.getUniformLocation(lineProg, "uColor"), 0.85, 0.95, 1.0, 0.42);
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                for (const m of lod.materials) {
                    if (!m.wireIdx && m._triSrc) {
                        m.wireIdx = makeIndexBuffer(buildWireIndices(m._triSrc));
                        m._triSrc = null;
                    }
                    if (!m.wireIdx || m.wireIdx.count === 0) continue;
                    gl.bindBuffer(gl.ARRAY_BUFFER, m.posBuf);
                    gl.enableVertexAttribArray(lPos);
                    gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.wireIdx.buf);
                    gl.drawElements(gl.LINES, m.wireIdx.count, m.wireIdx.type, 0);
                }
                gl.disable(gl.BLEND);
            }
        }

        // 4. Optional Collision Mesh Shaded Faces + Subtle Edge Creases (per-material-ID colors & isolation)
        if (activeCols.length > 0) {
            const colOpaque = !showMesh;
            const faceAlpha = colOpaque ? 1.0 : 0.62;
            gl.useProgram(colFaceProg);
            const fPos = gl.getAttribLocation(colFaceProg, "aPos");
            const fNorm = gl.getAttribLocation(colFaceProg, "aNorm");
            const fCol = gl.getUniformLocation(colFaceProg, "uColor");
            gl.uniformMatrix4fv(gl.getUniformLocation(colFaceProg, "uMvp"), false, mvp);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(1.0, 1.0);
            if (colOpaque && isolatedColMatId === null) {
                gl.disable(gl.BLEND);
                gl.depthMask(true);
            } else {
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                gl.depthMask(colOpaque);
            }
            for (const c of activeCols) {
                if (!c.matGroups && c._idxB64) c.matGroups = buildColMatGroups(c);
                for (const g of (c.matGroups || [])) {
                    if (!g.facePosBuf || g.faceVertCount === 0) continue;
                    if (isolatedColMatId !== null && g.matId !== isolatedColMatId) continue;
                    const a = isolatedColMatId !== null ? 0.95 : faceAlpha;
                    gl.uniform4f(fCol, g.color[0], g.color[1], g.color[2], a);
                    gl.bindBuffer(gl.ARRAY_BUFFER, g.facePosBuf);
                    gl.enableVertexAttribArray(fPos);
                    gl.vertexAttribPointer(fPos, 3, gl.FLOAT, false, 0, 0);
                    gl.bindBuffer(gl.ARRAY_BUFFER, g.faceNormBuf);
                    gl.enableVertexAttribArray(fNorm);
                    gl.vertexAttribPointer(fNorm, 3, gl.FLOAT, false, 0, 0);
                    gl.drawArrays(gl.TRIANGLES, 0, g.faceVertCount);
                }
            }
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.depthMask(true);
            if (fNorm >= 0) gl.disableVertexAttribArray(fNorm);

            // Subtle crease lines over collision faces (and faint ghost wireframes for non-isolated mats)
            gl.useProgram(lineProg);
            const lPos = gl.getAttribLocation(lineProg, "aPos");
            const lCol = gl.getUniformLocation(lineProg, "uColor");
            gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, mvp);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            for (const c of activeCols) {
                gl.bindBuffer(gl.ARRAY_BUFFER, c.posBuf);
                gl.enableVertexAttribArray(lPos);
                gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
                for (const g of (c.matGroups || [])) {
                    if (!g.wireIdx || g.wireIdx.count === 0) continue;
                    if (isolatedColMatId !== null && g.matId !== isolatedColMatId) {
                        gl.uniform4f(lCol, 0.75, 0.8, 0.9, 0.14);
                    } else if (colOpaque) {
                        gl.uniform4f(lCol, 0.05, 0.07, 0.1, 0.36);
                    } else {
                        gl.uniform4f(lCol, g.color[0], g.color[1], g.color[2], 0.55);
                    }
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.wireIdx.buf);
                    gl.drawElements(gl.LINES, g.wireIdx.count, g.wireIdx.type, 0);
                }
            }
            gl.disable(gl.BLEND);
        }

        // 5. Optional Bounding Box
        if (showBbox) {
            gl.useProgram(lineProg);
            const lPos = gl.getAttribLocation(lineProg, "aPos");
            gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, mvp);
            gl.uniform4f(gl.getUniformLocation(lineProg, "uColor"), 0.95, 0.85, 0.25, 0.75);
            gl.bindBuffer(gl.ARRAY_BUFFER, bboxBuf);
            gl.enableVertexAttribArray(lPos);
            gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.LINES, 0, 24);
        }
    }

    function requestRender() {
        if (!renderQueued) {
            renderQueued = true;
            requestAnimationFrame(render);
        }
    }

    // --- Pointer Orbit / Pan / Zoom (+ Click-to-Paint COL faces when Paint Mode is ON) ---
    let dragging = false;
    let dragMode = "orbit";
    let lastX = 0, lastY = 0;
    let downX = 0, downY = 0;

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
        dragging = true;
        dragMode = (e.button === 2 || e.shiftKey) ? "pan" : "orbit";
        lastX = downX = e.clientX;
        lastY = downY = e.clientY;
        canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        if (dragMode === "orbit") {
            camYaw -= dx * 0.0085;
            camPitch = Math.max(-1.48, Math.min(1.48, camPitch + dy * 0.0085));
        } else {
            const scale = camDist * 0.0018;
            const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
            const ux = -Math.sin(camYaw) * Math.sin(camPitch);
            const uy = Math.cos(camPitch);
            const uz = -Math.cos(camYaw) * Math.sin(camPitch);
            camTarget[0] -= (dx * rx - dy * ux) * scale;
            camTarget[1] += (dy * uy) * scale;
            camTarget[2] -= (dx * rz - dy * uz) * scale;
        }
        requestRender();
    });
    canvas.addEventListener("pointerup", (e) => {
        const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
        dragging = false;
        if (paintMode && e.button === 0 && moved < 4) {
            pickAndPaintColFace(e.clientX, e.clientY);
        }
    });
    canvas.addEventListener("pointercancel", () => { dragging = false; });
    canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        const factor = Math.exp(e.deltaY * 0.0012);
        camDist = Math.max(SCENE.radius * 0.25, Math.min(SCENE.radius * 25, camDist * factor));
        requestRender();
    }, { passive: false });
    canvas.addEventListener("dblclick", () => {
        camYaw = 0.68; camPitch = 0.36; camDist = baseDist; camTarget = baseCenter.slice();
        requestRender();
    });

    // --- Toolbar Bindings ---
    for (const b of document.querySelectorAll("button[data-shade]")) {
        b.addEventListener("click", () => {
            for (const o of document.querySelectorAll("button[data-shade]")) o.classList.remove("active");
            b.classList.add("active");
            const s = b.getAttribute("data-shade");
            shadeMode = s === "clay" ? 1 : (s === "normals" ? 2 : 0);
            requestRender();
        });
    }
    const wireBtn = document.getElementById("btn-wire");
    if (wireBtn) wireBtn.addEventListener("click", () => { showWire = !showWire; wireBtn.classList.toggle("active", showWire); requestRender(); });
    for (const cb of document.querySelectorAll("button[data-col]")) {
        cb.addEventListener("click", () => {
            const val = cb.getAttribute("data-col");
            if (gpuCols.length === 1) {
                activeColMode = (activeColMode === "0") ? "-1" : "0";
                cb.classList.toggle("active", activeColMode === "0");
            } else {
                for (const o of document.querySelectorAll("button[data-col]")) o.classList.remove("active");
                cb.classList.add("active");
                activeColMode = val || "-1";
            }
            isolatedColMatId = null;
            colEdStatus = "";
            updateFooter();
            renderColEditorBar();
            requestRender();
        });
    }

    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "saveRsResult") {
            rsEdStatus = msg.ok ? "Saved to .rs!" : ("Error: " + (msg.error || "save failed"));
            renderRsMatInspector();
        } else if (msg.type === "saveSmResult") {
            if (msg.ok) {
                for (const c of gpuCols) {
                    if (c._matArr) c._origMatArr = new Uint16Array(c._matArr);
                }
                colUndoStack.length = 0;
                colEdStatus = "Saved " + (msg.patchedFaces || 0) + " face(s) to .sm!";
            } else {
                colEdStatus = "Error: " + (msg.error || "save failed");
            }
            renderColEditorBar();
        }
    });
    const bboxBtn = document.getElementById("btn-bbox");
    if (bboxBtn) bboxBtn.addEventListener("click", () => { showBbox = !showBbox; bboxBtn.classList.toggle("active", showBbox); requestRender(); });
    const gridBtn = document.getElementById("btn-grid");
    if (gridBtn) gridBtn.addEventListener("click", () => { showGrid = !showGrid; gridBtn.classList.toggle("active", showGrid); requestRender(); });
    const resetBtn = document.getElementById("btn-reset");
    if (resetBtn) resetBtn.addEventListener("click", () => {
        camYaw = 0.68; camPitch = 0.36; camDist = baseDist; camTarget = baseCenter.slice();
        requestRender();
    });
    for (const lb of document.querySelectorAll("button[data-lod]")) {
        lb.addEventListener("click", () => {
            for (const o of document.querySelectorAll("button[data-lod]")) o.classList.remove("active");
            lb.classList.add("active");
            const v = parseInt(lb.getAttribute("data-lod"), 10);
            activeLodIdx = Number.isFinite(v) ? v : -1;
            inspectedRsMatName = null;
            renderRsMatInspector();
            updateFooter();
            requestRender();
        });
    }

    if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => requestRender()).observe(viewport);
    } else {
        window.addEventListener("resize", requestRender);
    }

    updateFooter();
    requestRender();
})();
</script>
</body>
</html>`;
}

module.exports = {
    packFloat32B64,
    packIndicesB64,
    buildMeshPreviewHtml
};
