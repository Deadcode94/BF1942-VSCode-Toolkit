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
        textures: (rsInfo && rsInfo.textures) || {}
    };
    const safeJson = JSON.stringify(scenePayload).replace(/</g, "\\u003c");

    const lodButtonsHtml = rawLods.map((l, idx) =>
        `<button class="btn btn-sm${idx === 0 ? " active" : ""}" data-lod="${idx}">${escapeHtml(l.label)}</button>`
    ).join("");
    const colCount = compactCols.length;
    const colBtnHtml = colCount > 0
        ? `<button class="btn btn-sm" id="btn-col" title="Toggle Collision Mesh overlay (${colCount} mesh${colCount > 1 ? "es" : ""})">COL (${colCount})</button>`
        : "";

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
        padding: 1px 6px;
        border-radius: 3px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
        background: rgba(128,128,128,0.16);
        border: 1px solid rgba(128,128,128,0.3);
    }
    .mat-pill.has-tex { border-color: rgba(46, 160, 67, 0.55); }
    .mat-pill.no-tex { border-color: rgba(204, 167, 0, 0.55); }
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
        <button class="btn active" id="btn-mesh" title="Show/hide visual LOD mesh (turn off to inspect COL only)">Mesh</button>
        <button class="btn" id="btn-wire" title="Toggle wireframe overlay">Wire</button>
        ${colBtnHtml}
        <button class="btn" id="btn-bbox" title="Toggle bounding box">BBox</button>
        <button class="btn active" id="btn-grid" title="Toggle ground grid & axes">Grid</button>
        <button class="btn" id="btn-reset" title="Reset orbit camera">Reset</button>
        ${rawLods.length > 1 ? `<span class="sep"></span><span id="lod-group" class="controls">${lodButtonsHtml}</span>` : ""}
        <span class="sep"></span>
        ${rsBtn}${locateBtn}${revealBtn}
    </div>
</div>
<div class="viewport" id="viewport">
    <canvas id="glcanvas"></canvas>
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
        const idxArr = b64ToIndices(c._idxB64, c._idx32);
        const matArr = b64ToIndices(c._matIdsB64, 0);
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
        c._posF32 = null;
        c._idxB64 = null;
        c._matIdsB64 = null;
        return groups;
    }

    const gpuCols = (SCENE.collisionMeshes || []).map((c) => {
        const posF32 = flipZInPlace(b64ToFloat32(c.posB64));
        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, posF32, gl.STATIC_DRAW);
        return { posBuf, _posF32: posF32, _idxB64: c.idxB64, _idx32: c.idx32, _matIdsB64: c.matIdsB64 || "", matGroups: null };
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
    let showMesh = true;
    let showWire = false;
    let showCol = false;
    let showBbox = false;
    let showGrid = true;
    let activeLodIdx = 0;
    let renderQueued = false;

    function updateFooter() {
        const lod = gpuLods[activeLodIdx];
        const d = SCENE.dimensions || [0, 0, 0];
        const dimStr = d.map((v) => v.toFixed(2) + "m").join(" × ");
        const vCnt = lod ? lod.totalVertices.toLocaleString() : "0";
        const tCnt = lod ? lod.totalTriangles.toLocaleString() : "0";
        const cStr = gpuCols.length > 0 ? (" · " + gpuCols.length + " COL") : "";
        statsEl.textContent = (lod ? lod.label : "Mesh") + " · " + vCnt + " verts · " + tCnt + " tris · " + dimStr + cStr;

        matPillsEl.innerHTML = "";
        if (showCol && gpuCols.length > 0) {
            const agg = new Map();
            for (const c of gpuCols) {
                if (!c.matGroups && c._idxB64) c.matGroups = buildColMatGroups(c);
                for (const g of (c.matGroups || [])) {
                    const prev = agg.get(g.matId) || { triCount: 0, color: g.color };
                    prev.triCount += g.triCount;
                    agg.set(g.matId, prev);
                }
            }
            const colDefs = SCENE.collisionMaterials || {};
            for (const [mid, info] of Array.from(agg.entries()).sort((a, b) => a[0] - b[0])) {
                const def = colDefs[String(mid)];
                const sp = document.createElement("span");
                sp.className = "mat-pill";
                sp.style.borderColor = rgbCss(info.color);
                const dot = document.createElement("span");
                dot.style.cssText = "display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;vertical-align:middle;background:" + rgbCss(info.color);
                sp.appendChild(dot);
                const label = def && def.name ? ("COL #" + mid + " " + def.name) : ("COL #" + mid);
                sp.appendChild(document.createTextNode(label + " (" + info.triCount + "t)"));
                sp.title = def
                    ? ("MaterialManager ID " + mid + ": " + def.name + " (AttGroup " + def.attGroup + ", DefGroup " + def.defGroup + ", Dmg " + def.damage + ")")
                    : ("Collision Material ID " + mid);
                matPillsEl.appendChild(sp);
            }
        } else if (lod) {
            for (const m of lod.materials) {
                const sp = document.createElement("span");
                sp.className = "mat-pill " + (m.glTex ? "has-tex" : "no-tex");
                sp.textContent = (m.name || "material") + " (" + m.numTriangles + "t)";
                sp.title = m.rsMat && m.rsMat.texture
                    ? (m.glTex ? ("Texture loaded: " + m.rsMat.texture) : ("Texture not resolved: " + m.rsMat.texture))
                    : "No .rs texture bound";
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
        const lod = gpuLods[activeLodIdx];
        if (showMesh && lod) {
            gl.useProgram(meshProg);
            const locPos = gl.getAttribLocation(meshProg, "aPos");
            const locNorm = gl.getAttribLocation(meshProg, "aNorm");
            const locUv = gl.getAttribLocation(meshProg, "aUv");
            gl.uniformMatrix4fv(gl.getUniformLocation(meshProg, "uMvp"), false, mvp);
            gl.uniform1i(gl.getUniformLocation(meshProg, "uMode"), shadeMode);
            gl.uniform1i(gl.getUniformLocation(meshProg, "uTex"), 0);
            if (showCol && gpuCols.length > 0) {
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

        // 4. Optional Collision Mesh Shaded Faces + Subtle Edge Creases (per-material-ID colors)
        if (showCol && gpuCols.length > 0) {
            const colOpaque = !showMesh;
            const faceAlpha = colOpaque ? 1.0 : 0.62;
            gl.useProgram(colFaceProg);
            const fPos = gl.getAttribLocation(colFaceProg, "aPos");
            const fNorm = gl.getAttribLocation(colFaceProg, "aNorm");
            const fCol = gl.getUniformLocation(colFaceProg, "uColor");
            gl.uniformMatrix4fv(gl.getUniformLocation(colFaceProg, "uMvp"), false, mvp);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(1.0, 1.0);
            if (colOpaque) {
                gl.disable(gl.BLEND);
                gl.depthMask(true);
            } else {
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                gl.depthMask(false);
            }
            for (const c of gpuCols) {
                if (!c.matGroups && c._idxB64) c.matGroups = buildColMatGroups(c);
                for (const g of (c.matGroups || [])) {
                    if (!g.facePosBuf || g.faceVertCount === 0) continue;
                    gl.uniform4f(fCol, g.color[0], g.color[1], g.color[2], faceAlpha);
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

            // Subtle crease lines over collision faces so facet boundaries remain readable
            gl.useProgram(lineProg);
            const lPos = gl.getAttribLocation(lineProg, "aPos");
            const lCol = gl.getUniformLocation(lineProg, "uColor");
            gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, mvp);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            for (const c of gpuCols) {
                gl.bindBuffer(gl.ARRAY_BUFFER, c.posBuf);
                gl.enableVertexAttribArray(lPos);
                gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
                for (const g of (c.matGroups || [])) {
                    if (!g.wireIdx || g.wireIdx.count === 0) continue;
                    if (colOpaque) {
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

    // --- Pointer Orbit / Pan / Zoom ---
    let dragging = false;
    let dragMode = "orbit";
    let lastX = 0, lastY = 0;

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
        dragging = true;
        dragMode = (e.button === 2 || e.shiftKey) ? "pan" : "orbit";
        lastX = e.clientX;
        lastY = e.clientY;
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
    canvas.addEventListener("pointerup", () => { dragging = false; });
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
    const meshBtn = document.getElementById("btn-mesh");
    if (meshBtn) meshBtn.addEventListener("click", () => { showMesh = !showMesh; meshBtn.classList.toggle("active", showMesh); requestRender(); });
    const wireBtn = document.getElementById("btn-wire");
    if (wireBtn) wireBtn.addEventListener("click", () => { showWire = !showWire; wireBtn.classList.toggle("active", showWire); requestRender(); });
    const colBtn = document.getElementById("btn-col");
    if (colBtn) colBtn.addEventListener("click", () => { showCol = !showCol; colBtn.classList.toggle("active", showCol); updateFooter(); requestRender(); });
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
            activeLodIdx = Number(lb.getAttribute("data-lod")) || 0;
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
