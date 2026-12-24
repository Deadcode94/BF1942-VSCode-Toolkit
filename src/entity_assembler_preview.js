"use strict";

const crypto = require("crypto");
const { packFloat32B64, packIndicesB64 } = require("./mesh_preview");

function escapeHtml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

// --- Pure Refractor 1 (Left-Handed Y-Up) 4x4 Column-Major Transform Math ---

function mat4IdentityBf() {
    return [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1
    ];
}

function mat4MulColMajor(a, b) {
    const out = new Array(16);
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

/**
 * Build a local Refractor 1 (Direct3D left-handed Y-up) 4x4 column-major transform matrix
 * from ObjectTemplate.setPosition (x/y/z) and ObjectTemplate.setRotation (yaw/pitch/roll deg).
 * Intrinsic rotation order: R_y(yaw) * R_x(pitch) * R_z(roll).
 */
function mat4LocalBf(pos, rotDeg) {
    const tx = Number(pos && pos[0]) || 0;
    const ty = Number(pos && pos[1]) || 0;
    const tz = Number(pos && pos[2]) || 0;
    const deg2rad = Math.PI / 180;
    const yaw = (Number(rotDeg && rotDeg[0]) || 0) * deg2rad;
    const pitch = (Number(rotDeg && rotDeg[1]) || 0) * deg2rad;
    const roll = (Number(rotDeg && rotDeg[2]) || 0) * deg2rad;

    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);

    // Left-handed clockwise rotations around +Y (yaw), +X (pitch), +Z (roll)
    const rY = [
        cy, 0, -sy, 0,
        0, 1, 0, 0,
        sy, 0, cy, 0,
        0, 0, 0, 1
    ];
    const rX = [
        1, 0, 0, 0,
        0, cp, sp, 0,
        0, -sp, cp, 0,
        0, 0, 0, 1
    ];
    const rZ = [
        cr, -sr, 0, 0,
        sr, cr, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1
    ];

    const rot = mat4MulColMajor(mat4MulColMajor(rY, rX), rZ);
    rot[12] = tx;
    rot[13] = ty;
    rot[14] = tz;
    return rot;
}

/**
 * Convert a BF1942 left-handed column-major 4x4 matrix into WebGL right-handed space
 * via Z-reflection similarity transform: M_gl = S_z * M_bf * S_z, where S_z = diag(1, 1, -1, 1).
 */
function bfMatrixToWebGl(mBf) {
    const out = mBf.slice(0, 16);
    out[2] = -out[2];
    out[6] = -out[6];
    out[8] = -out[8];
    out[9] = -out[9];
    out[14] = -out[14];
    return out;
}

function transformPointBf(mBf, pt) {
    const x = pt[0], y = pt[1], z = pt[2];
    return [
        mBf[0] * x + mBf[4] * y + mBf[8] * z + mBf[12],
        mBf[1] * x + mBf[5] * y + mBf[9] * z + mBf[13],
        mBf[2] * x + mBf[6] * y + mBf[10] * z + mBf[14]
    ];
}

function fmtBfNum(n) {
    const v = Number(n) || 0;
    if (Math.abs(v) < 1e-6) return "0";
    return Number(v.toFixed(4)).toString();
}

function fmtBfVec3(v) {
    return `${fmtBfNum(v[0])}/${fmtBfNum(v[1])}/${fmtBfNum(v[2])}`;
}

/**
 * Surgically update `ObjectTemplate.setPosition` and `ObjectTemplate.setRotation` right after the
 * Nth `ObjectTemplate.addTemplate <childName>` inside `<parentName>`'s ObjectTemplate blocks.
 * Preserves all surrounding lines, comments, and formatting.
 * Returns `{ ok, text, matched, seenCount }` so callers can scan across split files (e.g. Objects.con + Physics.con).
 */
function patchConPartTransformText(conText, parentName, childName, targetOccurrenceIdx, newPos, newRot) {
    if (typeof conText !== "string" || !parentName || !childName) {
        return { ok: false, matched: false, seenCount: 0, error: "Invalid arguments." };
    }
    const eol = conText.includes("\r\n") ? "\r\n" : "\n";
    const lines = conText.split(/\r?\n/);
    const wantParent = String(parentName).toLowerCase();
    const wantChild = String(childName).toLowerCase();

    let inBlockRem = false;
    let curTpl = "";
    let seen = 0;
    let matchIdx = -1;

    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        const low = t.toLowerCase();
        if (!t) continue;
        if (low === "beginrem" || low.startsWith("beginrem ")) { inBlockRem = true; continue; }
        if (low === "endrem" || low.startsWith("endrem ")) { inBlockRem = false; continue; }
        if (inBlockRem || low === "rem" || low.startsWith("rem ")) continue;

        let m;
        if ((m = /^ObjectTemplate\.create\s+\S+\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            continue;
        }
        if ((m = /^ObjectTemplate\.active\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            continue;
        }
        if (curTpl === wantParent && (m = /^ObjectTemplate\.addTemplate\s+(\S+)/i.exec(t))) {
            if (m[1].toLowerCase() === wantChild) {
                if (seen === targetOccurrenceIdx) {
                    matchIdx = i;
                    seen++;
                    break;
                }
                seen++;
            }
        }
    }

    if (matchIdx < 0) {
        return { ok: false, matched: false, seenCount: seen, error: `addTemplate ${childName} (#${targetOccurrenceIdx}) not found under ${parentName}.` };
    }

    // Scan lines immediately following addTemplate until next addTemplate/create/active/setActiveTemplate/removeTemplate
    let posLine = -1;
    let rotLine = -1;
    let insertAfter = matchIdx;
    const mInd = /^(\s*)/.exec(lines[matchIdx]);
    const indent = (mInd && mInd[1]) ? mInd[1] : "";

    for (let j = matchIdx + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        const low = t.toLowerCase();
        if (!t) break;
        if (low === "rem" || low.startsWith("rem ") || low.startsWith("beginrem")) break;
        if (/^ObjectTemplate\.(?:create|active|addTemplate|setActiveTemplate|removeTemplate)\b/i.test(t)) break;
        if (/^ObjectTemplate\.(?:setPosition|position)\s+/i.test(t)) {
            posLine = j;
            insertAfter = j;
        } else if (/^ObjectTemplate\.(?:setRotation|rotation)\s+/i.test(t)) {
            rotLine = j;
            insertAfter = j;
        } else if (!/^ObjectTemplate\./i.test(t)) {
            break;
        }
    }

    const posStr = fmtBfVec3(newPos || [0, 0, 0]);
    const rotStr = fmtBfVec3(newRot || [0, 0, 0]);
    const hasNonZeroPos = (newPos || [0, 0, 0]).some((v) => Math.abs(Number(v) || 0) > 1e-6);
    const hasNonZeroRot = (newRot || [0, 0, 0]).some((v) => Math.abs(Number(v) || 0) > 1e-6);

    const out = lines.slice();
    if (posLine >= 0) {
        out[posLine] = `${indent}ObjectTemplate.setPosition ${posStr}`;
    }
    if (rotLine >= 0) {
        out[rotLine] = `${indent}ObjectTemplate.setRotation ${rotStr}`;
    }
    const toInsert = [];
    if (posLine < 0 && hasNonZeroPos) {
        toInsert.push(`${indent}ObjectTemplate.setPosition ${posStr}`);
    }
    if (rotLine < 0 && hasNonZeroRot) {
        toInsert.push(`${indent}ObjectTemplate.setRotation ${rotStr}`);
    }
    if (toInsert.length > 0) {
        out.splice(insertAfter + 1, 0, ...toInsert);
    }

    return { ok: true, matched: true, seenCount: seen, text: out.join(eol) };
}

/**
 * Surgically update (or insert) `ObjectTemplate.setEntryRadius <val>` inside an EntryPoint template block.
 */
function patchConEntryRadiusText(conText, templateName, newRadius) {
    if (typeof conText !== "string" || !templateName) {
        return { ok: false, error: "Invalid arguments." };
    }
    const eol = conText.includes("\r\n") ? "\r\n" : "\n";
    const lines = conText.split(/\r?\n/);
    const want = String(templateName).toLowerCase();

    let inBlockRem = false;
    let curTpl = "";
    let createLine = -1;
    let radiusLine = -1;

    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        const low = t.toLowerCase();
        if (!t) continue;
        if (low === "beginrem" || low.startsWith("beginrem ")) { inBlockRem = true; continue; }
        if (low === "endrem" || low.startsWith("endrem ")) { inBlockRem = false; continue; }
        if (inBlockRem || low === "rem" || low.startsWith("rem ")) continue;

        let m;
        if ((m = /^ObjectTemplate\.create\s+\S+\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            if (curTpl === want && createLine < 0) createLine = i;
            continue;
        }
        if ((m = /^ObjectTemplate\.active\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            if (curTpl === want && createLine < 0) createLine = i;
            continue;
        }
        if (curTpl === want && /^ObjectTemplate\.(?:setEntryRadius|entryRadius)\s+/i.test(t)) {
            radiusLine = i;
        }
    }

    if (createLine < 0 && radiusLine < 0) {
        return { ok: false, error: `EntryPoint template '${templateName}' not found.` };
    }
    const valStr = fmtBfNum(Math.max(0.05, Number(newRadius) || 1.0));
    const out = lines.slice();
    if (radiusLine >= 0) {
        const mInd = /^(\s*)/.exec(out[radiusLine]);
        const ind = (mInd && mInd[1]) ? mInd[1] : "";
        out[radiusLine] = `${ind}ObjectTemplate.setEntryRadius ${valStr}`;
    } else {
        const mInd = /^(\s*)/.exec(out[createLine]);
        const ind = (mInd && mInd[1]) ? mInd[1] : "";
        out.splice(createLine + 1, 0, `${ind}ObjectTemplate.setEntryRadius ${valStr}`);
    }
    return { ok: true, text: out.join(eol) };
}

/**
 * Build a self-contained zero-dependency WebGL 1.0 Assembled 3D Entity Preview webview HTML.
 * Renders all child StandardMesh parts at their exact hierarchical 4x4 transforms, plus
 * EntryPoint radius wireframe spheres and component helper gizmos.
 */
function buildAssembledEntityHtml(assembly) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const rootName = String(assembly.rootName || "Entity");
    const rootType = String(assembly.rootType || "ObjectTemplate");
    const modName = String(assembly.modName || "bf1942");

    // Pack deduplicated mesh library (all LODs + shadow LODs + all collision meshes) as compact base64 typed arrays
    const packedMeshes = {};
    let totalUniqueMeshes = 0;
    let maxLodCount = 0;
    let hasShadowLods = false;
    let maxColCount = 0;
    const packLodMats = (lod) => (lod && lod.materials ? lod.materials : []).map((m) => {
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
    });
    for (const [meshId, mEntry] of Object.entries(assembly.meshes || {})) {
        const md = mEntry && mEntry.meshData;
        if (!md || !md.ok) continue;
        totalUniqueMeshes++;
        const lods = (md.lods || []).map((l) => ({ label: l.label, materials: packLodMats(l) }));
        const shadowLods = (md.shadowLods || []).map((l) => ({ label: l.label, materials: packLodMats(l) }));
        if (lods.length > maxLodCount) maxLodCount = lods.length;
        if (shadowLods.length > 0) hasShadowLods = true;
        const packedCols = (md.collisionMeshes || []).map((c) => {
            const idxPack = packIndicesB64(c.indices, c.numVertices || 0);
            const matArr = new Uint16Array(c.matIds || []);
            const matIdsB64 = Buffer.from(matArr.buffer, matArr.byteOffset, matArr.byteLength).toString("base64");
            return {
                posB64: packFloat32B64(c.positions),
                idxB64: idxPack.idxB64,
                idx32: idxPack.idx32,
                matIdsB64
            };
        });
        if (packedCols.length > maxColCount) maxColCount = packedCols.length;
        packedMeshes[meshId] = {
            name: mEntry.name || meshId,
            boundingBox: md.boundingBox,
            lods,
            shadowLods,
            rsMaterials: mEntry.rsMaterials || {},
            collisionMeshes: packedCols
        };
    }

    const parts = Array.isArray(assembly.parts) ? assembly.parts : [];
    const meshPartCount = parts.filter((p) => Boolean(p.meshId && packedMeshes[p.meshId])).length;
    const helperCount = parts.filter((p) => p.helperKind).length;

    const lodBtns = [];
    for (let li = 0; li < maxLodCount; li++) {
        lodBtns.push(`<button class="btn${li === 0 ? " active" : ""}" data-lod="${li}" title="Show LOD ${li}">LOD ${li}</button>`);
    }
    if (hasShadowLods) {
        lodBtns.push(`<button class="btn" data-lod="shadow" title="Show Shadow LOD meshes">Shadow</button>`);
    }
    if (maxLodCount > 0 || hasShadowLods) {
        lodBtns.push(`<button class="btn" data-lod="off" title="Hide visual LOD meshes (inspect COL or Helpers only)">Off</button>`);
    }
    const lodGroupHtml = lodBtns.length > 0
        ? `<span class="controls"><span class="grp-lbl">LOD:</span>${lodBtns.join("")}</span><span class="sep"></span>`
        : "";

    let colGroupHtml = "";
    if (maxColCount === 1) {
        colGroupHtml = `<button class="btn" data-col="0" title="Toggle Collision Mesh (COL 0)">COL 0</button>`;
    } else if (maxColCount > 1) {
        const colRole = (i) => i === 0 ? "Projectile/Bullet hitmesh" : (i === 1 ? "Physics/Movement hull" : `Collision mesh #${i}`);
        colGroupHtml = `<span class="controls"><span class="grp-lbl">COL:</span>` +
            `<button class="btn active" data-col="-1" title="Hide collision meshes">Off</button>` +
            Array.from({ length: maxColCount }, (_, ci) =>
                `<button class="btn" data-col="${ci}" title="Show COL ${ci} (${colRole(ci)})">${ci}</button>`
            ).join("") +
            `<button class="btn" data-col="all" title="Show all collision layers together">All</button></span>`;
    }

    const scenePayload = {
        rootName,
        rootType,
        modName,
        boundingBox: assembly.boundingBox || [-2, -1, -2, 2, 2, 2],
        center: assembly.center || [0, 0.5, 0],
        radius: Math.max(0.5, Number(assembly.radius) || 3),
        maxLodCount,
        hasShadowLods,
        maxColCount,
        meshes: packedMeshes,
        textures: assembly.textures || {},
        collisionMaterials: assembly.collisionMaterials || {},
        parts
    };
    const safeJson = JSON.stringify(scenePayload).replace(/</g, "\\u003c");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<title>3D Assembly: ${escapeHtml(rootName)}</title>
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
    .main-split {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        overflow: hidden;
    }
    .viewport {
        flex: 1 1 auto;
        min-width: 240px;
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
        color: rgba(255,255,255,0.62);
        pointer-events: none;
        background: rgba(0,0,0,0.4);
        padding: 3px 7px;
        border-radius: 3px;
    }
    .parts-pane {
        flex: 0 0 300px;
        border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.32));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        display: flex;
        flex-direction: column;
        overflow: hidden;
    }
    .parts-pane.hidden { display: none; }
    .parts-hdr {
        padding: 7px 10px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-weight: 600;
        font-size: 11.5px;
    }
    .parts-filter-bar {
        padding: 6px 8px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
        display: flex;
        flex-direction: column;
        gap: 5px;
    }
    .parts-search {
        width: 100%;
        box-sizing: border-box;
        background: var(--vscode-input-background, rgba(0,0,0,0.25));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 3px 6px;
        font-size: 11px;
        outline: none;
    }
    .parts-chips { display: flex; gap: 4px; flex-wrap: wrap; }
    .parts-chips .btn { padding: 1px 6px; font-size: 10px; }
    .twisty {
        display: inline-block;
        width: 12px;
        text-align: center;
        font-size: 10px;
        opacity: 0.72;
        cursor: pointer;
        flex: 0 0 auto;
    }
    .twisty:hover { opacity: 1; }
    .col-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin-right: 6px;
        padding: 1px 5px;
        border-radius: 3px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
        background: rgba(128,128,128,0.14);
        cursor: pointer;
    }
    .col-pill:hover { background: rgba(128,128,128,0.28); }
    .col-pill.active-pill { background: rgba(55, 148, 255, 0.28); box-shadow: 0 0 0 1px rgba(100, 190, 255, 0.8); }
    .col-pill.undef-col { background: rgba(240, 165, 30, 0.16); }
    .undef-tag { color: #ffc857; font-weight: 600; font-size: 10px; margin-left: 2px; }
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
    .parts-list {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 4px 6px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
    }
    .part-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        padding: 3px 5px;
        border-radius: 3px;
        cursor: pointer;
    }
    .part-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    .part-row.selected { background: var(--vscode-list-activeSelectionBackground, rgba(55, 148, 255, 0.24)); }
    .part-row.dimmed { opacity: 0.45; }
    .part-left {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .part-left input[type="checkbox"] { margin: 0; cursor: pointer; flex: 0 0 auto; }
    .part-type {
        font-size: 9.5px;
        padding: 0 4px;
        border-radius: 2px;
        background: rgba(128,128,128,0.18);
        color: var(--vscode-descriptionForeground);
        flex: 0 0 auto;
    }
    .part-detail {
        flex: 0 0 auto;
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        padding: 8px 10px;
        background: rgba(128,128,128,0.06);
        font-size: 11px;
    }
    .part-detail code {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
    }
    .detail-row { margin-top: 3px; color: var(--vscode-descriptionForeground); }
    .detail-actions { margin-top: 6px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .ed-grid { display: grid; grid-template-columns: 36px repeat(3, 1fr); gap: 4px; align-items: center; margin-top: 5px; }
    .ed-grid label { font-size: 10.5px; color: var(--vscode-descriptionForeground); }
    .ed-grid input[type="number"], .ed-single input[type="number"] {
        width: 100%;
        box-sizing: border-box;
        background: var(--vscode-input-background, rgba(0,0,0,0.28));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.38));
        border-radius: 3px;
        padding: 2px 4px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        outline: none;
    }
    .ed-single { display: flex; align-items: center; gap: 6px; margin-top: 5px; }
    .ed-single input[type="number"] { width: 78px; }
    .btn.primary {
        background: var(--vscode-button-background, #0e639c);
        color: var(--vscode-button-foreground, #fff);
        border-color: var(--vscode-button-background, #0e639c);
    }
    .ed-status { font-size: 10.5px; color: var(--vscode-descriptionForeground); margin-top: 4px; }
    .footer {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        padding: 5px 12px;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        flex: 0 0 auto;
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
</style>
</head>
<body>
<div class="toolbar">
    <div class="title-col">
        <div class="title">3D Assembly: ${escapeHtml(rootName)}</div>
        <div class="sub">${escapeHtml(rootType)} &middot; ${escapeHtml(modName)} &middot; ${meshPartCount} mesh part(s) (${totalUniqueMeshes} unique .sm)${helperCount > 0 ? ` &middot; ${helperCount} helper(s)` : ""}</div>
    </div>
    <div class="controls">
        <button class="btn active" data-shade="textured">Textured</button>
        <button class="btn" data-shade="clay">Clay</button>
        <button class="btn" data-shade="normals">Normals</button>
        <span class="sep"></span>
        ${lodGroupHtml}
        <button class="btn" id="btn-wire">Wire</button>
        ${colGroupHtml}
        <button class="btn active" id="btn-helpers" title="Show EntryPoint spheres and Camera/Seat/Weapon/Engine pivot markers">Helpers</button>
        <button class="btn active" id="btn-hide-extra" title="Hide *Wreck*, *Simple*, armor-effect and projectile templates">Hide Wreck/Simple</button>
        <button class="btn" id="btn-bbox">BBox</button>
        <button class="btn active" id="btn-grid">Grid</button>
        <button class="btn" id="btn-reset">Reset</button>
        <button class="btn" id="btn-refresh" title="Re-parse .con scripts and refresh 3D assembly (keeps camera angle)">&#8635; Refresh</button>
        <span class="sep"></span>
        <button class="btn active" id="btn-parts">Parts (${parts.length})</button>
    </div>
</div>
<div class="main-split">
    <div class="viewport" id="viewport">
        <canvas id="glcanvas"></canvas>
        <div class="hud-hint">Left-drag: Orbit &middot; Right-drag / Shift-drag: Pan &middot; Wheel: Zoom &middot; F: Focus Part &middot; Double-click: Reset</div>
    </div>
    <aside class="parts-pane" id="parts-pane">
        <div class="parts-hdr">
            <span>Assembled Parts (${parts.length})</span>
            <span class="controls">
                <button class="btn" id="btn-all-on" style="padding:1px 5px;font-size:10px">All</button>
                <button class="btn" id="btn-all-off" style="padding:1px 5px;font-size:10px">None</button>
            </span>
        </div>
        <div class="parts-filter-bar">
            <input type="text" class="parts-search" id="parts-search" placeholder="Filter parts by name or type..." />
            <div class="parts-chips" id="parts-chips">
                <button class="btn active" data-pfilter="all">All</button>
                <button class="btn" data-pfilter="mesh">Meshes</button>
                <button class="btn" data-pfilter="helper">Helpers</button>
                <button class="btn" data-pfilter="col">With COL</button>
            </div>
        </div>
        <div class="parts-list" id="parts-list"></div>
        <div class="part-detail" id="part-detail">Click a part to highlight it (double-click or press <code>F</code> to focus camera).</div>
    </aside>
</div>
<div class="footer">
    <span id="stats-text"></span>
    <span id="footer-legend">Legend: Cyan sphere = EntryPoint radius &middot; Yellow = Camera &middot; Green = Seat &middot; Orange = FireArms &middot; Magenta = Engine</span>
</div>
<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const SCENE = ${safeJson};
    const canvas = document.getElementById("glcanvas");
    const viewport = document.getElementById("viewport");
    const partsPane = document.getElementById("parts-pane");
    const partsListEl = document.getElementById("parts-list");
    const partDetailEl = document.getElementById("part-detail");
    const statsEl = document.getElementById("stats-text");
    const legendEl = document.getElementById("footer-legend");

    const gl = canvas.getContext("webgl", { antialias: true, alpha: false }) ||
               canvas.getContext("experimental-webgl", { antialias: true, alpha: false });
    if (!gl) {
        viewport.innerHTML = '<div class="webgl-err">WebGL is unavailable in this VS Code environment.</div>';
        return;
    }
    const extUint = gl.getExtension("OES_element_index_uint");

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
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "Shader error");
        return s;
    }
    function createProgram(vsSrc, fsSrc) {
        const p = gl.createProgram();
        gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vsSrc));
        gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fsSrc));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "Link error");
        return p;
    }

    const meshProg = createProgram(
        "attribute vec3 aPos; attribute vec3 aNorm; attribute vec2 aUv;" +
        "uniform mat4 uMvp; uniform mat4 uModel;" +
        "varying vec3 vNorm; varying vec2 vUv;" +
        "void main() {" +
        "  vNorm = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aNorm;" +
        "  vUv = aUv;" +
        "  gl_Position = uMvp * vec4(aPos, 1.0);" +
        "}",

        "precision mediump float;" +
        "varying vec3 vNorm; varying vec2 vUv;" +
        "uniform sampler2D uTex; uniform int uMode; uniform int uHasTex; uniform int uUnlit; uniform int uHighlight;" +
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
        "  vec4 baseCol = (uMode == 1) ? vec4(0.76, 0.78, 0.82, 1.0) : vec4(uDiffuse, 1.0);" +
        "  if (uMode == 0 && uHasTex == 1) {" +
        "    vec4 tex = texture2D(uTex, vUv);" +
        "    if (uAlphaCut > 0.01 && tex.a < uAlphaCut) discard;" +
        "    baseCol = tex;" +
        "  }" +
        "  vec3 rgb = baseCol.rgb * lit;" +
        "  if (uHighlight == 1) rgb = mix(rgb, vec3(0.25, 0.88, 1.0), 0.45);" +
        "  gl_FragColor = vec4(rgb, baseCol.a);" +
        "}"
    );

    const lineProg = createProgram(
        "attribute vec3 aPos; uniform mat4 uMvp; void main() { gl_Position = uMvp * vec4(aPos, 1.0); }",
        "precision mediump float; uniform vec4 uColor; void main() { gl_FragColor = uColor; }"
    );

    const colFaceProg = createProgram(
        "attribute vec3 aPos; attribute vec3 aNorm; uniform mat4 uMvp; uniform mat4 uModel; varying vec3 vNorm;" +
        "void main() { vNorm = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aNorm; gl_Position = uMvp * vec4(aPos, 1.0); }",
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
    for (const [key, dataUri] of Object.entries(SCENE.textures || {})) {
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
        for (let i = 0; i < triIndices.length; i++) if (triIndices[i] > maxIdx) maxIdx = triIndices[i];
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
    function makeIndexBuffer(typed) {
        const is32 = typed instanceof Uint32Array;
        const use32 = Boolean(extUint) && is32;
        const data = use32 ? typed : (typed instanceof Uint16Array ? typed : new Uint16Array(typed));
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
        return { buf, count: data.length, type: use32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT };
    }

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
        if (!colMatColorMap.has(matId)) colMatColorMap.set(matId, colPalette[colMatColorMap.size % colPalette.length]);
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

    // --- Upload Unique Meshes (all LODs + Shadow LODs + all COL layers) ---
    function uploadLodMatList(rawMats, rsMaterials) {
        return (rawMats || []).map((m) => {
            const posBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
            gl.bufferData(gl.ARRAY_BUFFER, flipZInPlace(b64ToFloat32(m.posB64)), gl.STATIC_DRAW);

            const normBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
            gl.bufferData(gl.ARRAY_BUFFER, flipZInPlace(b64ToFloat32(m.normB64)), gl.STATIC_DRAW);

            const uvBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
            gl.bufferData(gl.ARRAY_BUFFER, b64ToFloat32(m.uvB64), gl.STATIC_DRAW);

            const flippedIdx = b64ToIndices(m.idxB64, m.idx32);
            for (let i = 0; i + 2 < flippedIdx.length; i += 3) {
                const tmp = flippedIdx[i + 1];
                flippedIdx[i + 1] = flippedIdx[i + 2];
                flippedIdx[i + 2] = tmp;
            }
            const triIdx = makeIndexBuffer(flippedIdx);
            const rsMat = (rsMaterials && rsMaterials[String(m.name || "").toLowerCase()]) || null;
            const texKey = rsMat && rsMat.textureKey ? rsMat.textureKey : "";
            const glTex = texKey ? (glTextures.get(texKey) || null) : null;
            return {
                numVertices: m.numVertices,
                numTriangles: m.numTriangles,
                posBuf, normBuf, uvBuf, triIdx,
                _triSrc: flippedIdx,
                wireIdx: null,
                glTex,
                diffuse: (rsMat && rsMat.diffuse) || [0.76, 0.78, 0.82],
                transparent: Boolean(rsMat && rsMat.transparent),
                alphaCut: (rsMat && rsMat.alphaTestRef > 0) ? rsMat.alphaTestRef : (rsMat && rsMat.transparent ? 0.15 : 0),
                unlit: Boolean(rsMat && rsMat.lighting === false)
            };
        });
    }
    const gpuMeshes = new Map();
    for (const [meshId, mObj] of Object.entries(SCENE.meshes || {})) {
        const lods = (mObj.lods || []).map((l) => uploadLodMatList(l.materials, mObj.rsMaterials));
        const shadowLods = (mObj.shadowLods || []).map((l) => uploadLodMatList(l.materials, mObj.rsMaterials));
        const cols = (mObj.collisionMeshes || []).map((c) => {
            const posF32 = flipZInPlace(b64ToFloat32(c.posB64));
            const posBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
            gl.bufferData(gl.ARRAY_BUFFER, posF32, gl.STATIC_DRAW);
            return { posBuf, _posF32: posF32, _idxB64: c.idxB64, _idx32: c.idx32, _matIdsB64: c.matIdsB64 || "", matGroups: null };
        });
        gpuMeshes.set(meshId, { lods, shadowLods, cols });
    }
    function getMeshMaterialsForMode(gm, lodMode) {
        if (!gm || lodMode === "off") return null;
        if (lodMode === "shadow") return gm.shadowLods.length > 0 ? gm.shadowLods[0] : null;
        const idx = parseInt(lodMode, 10);
        if (!Number.isFinite(idx) || idx < 0 || gm.lods.length === 0) return null;
        return gm.lods[Math.min(idx, gm.lods.length - 1)] || null;
    }
    function getMeshColsForMode(gm, colMode) {
        if (!gm || !gm.cols.length || colMode === "-1") return [];
        if (colMode === "all") return gm.cols;
        const idx = parseInt(colMode, 10);
        return (idx >= 0 && idx < gm.cols.length) ? [gm.cols[idx]] : [];
    }

    // --- Unit Wireframe Sphere (3 orthogonal circles) & Cross Gizmo buffers for Helpers ---
    const sphereVerts = [];
    const segs = 28;
    for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        sphereVerts.push(c0, 0, s0, c1, 0, s1);
        sphereVerts.push(c0, s0, 0, c1, s1, 0);
        sphereVerts.push(0, c0, s0, 0, c1, s1);
    }
    const sphereBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, sphereBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(sphereVerts), gl.STATIC_DRAW);
    const sphereVertCount = sphereVerts.length / 3;

    const crossVerts = new Float32Array([
        -0.35, 0, 0,  0.35, 0, 0,
        0, -0.35, 0,  0, 0.35, 0,
        0, 0, -0.35,  0, 0, 0.35,
        0, 0, 0,      0, 0, -0.65 // forward indicator in WebGL (-Z)
    ]);
    const crossBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, crossBuf);
    gl.bufferData(gl.ARRAY_BUFFER, crossVerts, gl.STATIC_DRAW);

    // --- Bounding Box & Grid ---
    const bb = SCENE.boundingBox || [-2, -1, -2, 2, 2, 2];
    const bx0 = bb[0], by0 = bb[1], bz0 = -bb[2], bx1 = bb[3], by1 = bb[4], bz1 = -bb[5];
    const bboxLines = new Float32Array([
        bx0,by0,bz0, bx1,by0,bz0,  bx1,by0,bz0, bx1,by0,bz1,  bx1,by0,bz1, bx0,by0,bz1,  bx0,by0,bz1, bx0,by0,bz0,
        bx0,by1,bz0, bx1,by1,bz0,  bx1,by1,bz0, bx1,by1,bz1,  bx1,by1,bz1, bx0,by1,bz1,  bx0,by1,bz1, bx0,by1,bz0,
        bx0,by0,bz0, bx0,by1,bz0,  bx1,by0,bz0, bx1,by1,bz0,  bx1,by0,bz1, bx1,by1,bz1,  bx0,by0,bz1, bx0,by1,bz1
    ]);
    const bboxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, bboxBuf);
    gl.bufferData(gl.ARRAY_BUFFER, bboxLines, gl.STATIC_DRAW);

    const gridR = Math.max(2, Math.ceil(SCENE.radius * 1.6));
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

    // --- State ---
    let shadeMode = 0; // 0=textured, 1=clay, 2=normals
    let activeLodMode = (SCENE.maxLodCount > 0) ? "0" : (SCENE.hasShadowLods ? "shadow" : "off");
    let showWire = false;
    let activeColMode = "-1"; // "-1"=Off, "0"=COL 0, "1"=COL 1, "all"=All
    let isolatedColMatId = null;
    let showHelpers = true;
    let hideExtra = true;
    let showBbox = false;
    let showGrid = true;
    let selectedPartIdx = -1;
    let partsFilterKind = "all"; // all | mesh | helper | col
    let partsSearchText = "";
    const collapsedParts = new Set();
    const partVisible = (SCENE.parts || []).map(() => true);
    const origPartTransforms = (SCENE.parts || []).map((p) => ({
        pos: (p.pos || [0, 0, 0]).slice(0, 3),
        rot: (p.rot || [0, 0, 0]).slice(0, 3),
        entryRadius: Number(p.entryRadius) || 0
    }));
    const dirtyParts = new Set();
    let conEdStatus = "";

    function mat4LocalBfWeb(pos, rotDeg) {
        const tx = Number(pos && pos[0]) || 0;
        const ty = Number(pos && pos[1]) || 0;
        const tz = Number(pos && pos[2]) || 0;
        const d2r = Math.PI / 180;
        const yaw = (Number(rotDeg && rotDeg[0]) || 0) * d2r;
        const pitch = (Number(rotDeg && rotDeg[1]) || 0) * d2r;
        const roll = (Number(rotDeg && rotDeg[2]) || 0) * d2r;
        const cy = Math.cos(yaw), sy = Math.sin(yaw);
        const cp = Math.cos(pitch), sp = Math.sin(pitch);
        const cr = Math.cos(roll), sr = Math.sin(roll);
        const rY = [cy,0,-sy,0, 0,1,0,0, sy,0,cy,0, 0,0,0,1];
        const rX = [1,0,0,0, 0,cp,sp,0, 0,-sp,cp,0, 0,0,0,1];
        const rZ = [cr,-sr,0,0, sr,cr,0,0, 0,0,1,0, 0,0,0,1];
        const rot = mat4Mul(mat4Mul(rY, rX), rZ);
        rot[12] = tx; rot[13] = ty; rot[14] = tz;
        return rot;
    }
    function bfMatToGlWeb(mBf) {
        const out = Array.from(mBf);
        out[2] = -out[2]; out[6] = -out[6]; out[8] = -out[8]; out[9] = -out[9]; out[14] = -out[14];
        return out;
    }
    function recomputeHierarchyTransforms() {
        const worldBfs = new Array(SCENE.parts.length);
        for (let i = 0; i < SCENE.parts.length; i++) {
            const p = SCENE.parts[i];
            const loc = mat4LocalBfWeb(p.pos, p.rot);
            const parIdx = partParentIdx[i];
            const wBf = (parIdx >= 0 && worldBfs[parIdx]) ? mat4Mul(worldBfs[parIdx], loc) : loc;
            worldBfs[i] = wBf;
            p.worldMatrixGl = bfMatToGlWeb(wBf);
            p.worldCenterGl = [p.worldMatrixGl[12], p.worldMatrixGl[13], p.worldMatrixGl[14]];
        }
    }

    const baseCenter = [SCENE.center[0], SCENE.center[1], -SCENE.center[2]];
    const baseDist = Math.max(1.2, SCENE.radius * 2.5);
    let camYaw = 0.68;
    let camPitch = 0.34;
    let camDist = baseDist;
    let camTarget = baseCenter.slice();
    let renderQueued = false;
    let stateSaveTimer = null;
    const entityKeyLow = String(SCENE.rootName || "").toLowerCase();

    function saveViewStateNow() {
        try {
            vscode.setState({
                key: entityKeyLow,
                camYaw, camPitch, camDist, camTarget,
                shadeMode, activeLodMode, showWire, activeColMode, showHelpers, hideExtra, showBbox, showGrid,
                partsHidden: partsPane.classList.contains("hidden")
            });
        } catch (_e) {}
    }
    function scheduleSaveViewState() {
        if (stateSaveTimer) clearTimeout(stateSaveTimer);
        stateSaveTimer = setTimeout(saveViewStateNow, 150);
    }

    try {
        const prev = vscode.getState();
        if (prev && prev.key === entityKeyLow) {
            if (Number.isFinite(prev.camYaw)) camYaw = prev.camYaw;
            if (Number.isFinite(prev.camPitch)) camPitch = prev.camPitch;
            if (Number.isFinite(prev.camDist) && prev.camDist > 0) camDist = prev.camDist;
            if (Array.isArray(prev.camTarget) && prev.camTarget.length === 3 && prev.camTarget.every(Number.isFinite)) {
                camTarget = prev.camTarget.slice();
            }
            if (prev.shadeMode === 0 || prev.shadeMode === 1 || prev.shadeMode === 2) shadeMode = prev.shadeMode;
            if (typeof prev.activeLodMode === "string") activeLodMode = prev.activeLodMode;
            if (typeof prev.showWire === "boolean") showWire = prev.showWire;
            if (typeof prev.activeColMode === "string") activeColMode = prev.activeColMode;
            if (typeof prev.showHelpers === "boolean") showHelpers = prev.showHelpers;
            if (typeof prev.hideExtra === "boolean") hideExtra = prev.hideExtra;
            if (typeof prev.showBbox === "boolean") showBbox = prev.showBbox;
            if (typeof prev.showGrid === "boolean") showGrid = prev.showGrid;
            if (prev.partsHidden) partsPane.classList.add("hidden");
        }
    } catch (_e) {}

    function syncToolbarButtons() {
        const shadeName = shadeMode === 1 ? "clay" : (shadeMode === 2 ? "normals" : "textured");
        for (const o of document.querySelectorAll("button[data-shade]")) {
            o.classList.toggle("active", o.getAttribute("data-shade") === shadeName);
        }
        for (const o of document.querySelectorAll("button[data-lod]")) {
            o.classList.toggle("active", o.getAttribute("data-lod") === activeLodMode);
        }
        for (const o of document.querySelectorAll("button[data-col]")) {
            if (SCENE.maxColCount === 1) {
                o.classList.toggle("active", activeColMode === "0");
            } else {
                o.classList.toggle("active", o.getAttribute("data-col") === activeColMode);
            }
        }
        document.getElementById("btn-wire").classList.toggle("active", showWire);
        document.getElementById("btn-helpers").classList.toggle("active", showHelpers);
        document.getElementById("btn-hide-extra").classList.toggle("active", hideExtra);
        document.getElementById("btn-bbox").classList.toggle("active", showBbox);
        document.getElementById("btn-grid").classList.toggle("active", showGrid);
        document.getElementById("btn-parts").classList.toggle("active", !partsPane.classList.contains("hidden"));
    }

    function focusPart(idx) {
        if (idx < 0 || idx >= SCENE.parts.length) return;
        const p = SCENE.parts[idx];
        const m = p.worldMatrixGl || [];
        const ctr = (Array.isArray(p.worldCenterGl) && p.worldCenterGl.length === 3)
            ? p.worldCenterGl
            : [m[12] || 0, m[13] || 0, m[14] || 0];
        const rad = Math.max(0.4, Number(p.partRadius) || (p.entryRadius > 0 ? p.entryRadius : 1.0));
        camTarget = [ctr[0], ctr[1], ctr[2]];
        camDist = Math.max(SCENE.radius * 0.15, Math.min(SCENE.radius * 12, rad * 2.8));
        saveViewStateNow();
        requestRender();
    }

    function isPartEffectivelyVisible(idx) {
        const p = SCENE.parts[idx];
        if (!p || !partVisible[idx]) return false;
        if (hideExtra && p.isExtra) return false;
        return true;
    }

    function updateStats() {
        let drawnParts = 0, tris = 0, verts = 0;
        for (let i = 0; i < SCENE.parts.length; i++) {
            if (!isPartEffectivelyVisible(i)) continue;
            const p = SCENE.parts[i];
            const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
            const mats = getMeshMaterialsForMode(gm, activeLodMode);
            if (!mats) continue;
            drawnParts++;
            for (const m of mats) {
                tris += m.numTriangles || 0;
                verts += m.numVertices || 0;
            }
        }
        const lodTag = activeLodMode === "off" ? "Mesh Off" : (activeLodMode === "shadow" ? "Shadow" : ("LOD " + activeLodMode));
        statsEl.textContent = lodTag + " · " + drawnParts + " visible part(s) · " + tris.toLocaleString() + " tris · " + verts.toLocaleString() + " verts";
        if (legendEl) {
            if (activeColMode !== "-1") {
                const agg = new Map();
                for (let i = 0; i < SCENE.parts.length; i++) {
                    if (!isPartEffectivelyVisible(i)) continue;
                    const p = SCENE.parts[i];
                    const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
                    const cols = getMeshColsForMode(gm, activeColMode);
                    for (const c of cols) {
                        if (!c.matGroups && c._idxB64) c.matGroups = buildColMatGroups(c);
                        for (const g of (c.matGroups || [])) {
                            const prev = agg.get(g.matId) || { triCount: 0, color: g.color };
                            prev.triCount += g.triCount;
                            agg.set(g.matId, prev);
                        }
                    }
                }
                if (isolatedColMatId !== null && !agg.has(isolatedColMatId)) isolatedColMatId = null;
                const colDefs = SCENE.collisionMaterials || {};
                const hasColDefs = Object.keys(colDefs).length > 0;
                legendEl.innerHTML = "";
                const sorted = Array.from(agg.entries()).sort((a, b) => a[0] - b[0]);
                if (sorted.length === 0) {
                    legendEl.textContent = "COL " + activeColMode + " active (no matching collision meshes on visible parts)";
                } else {
                    for (const [mid, info] of sorted) {
                        const def = colDefs[String(mid)];
                        const isUndef = hasColDefs && !def;
                        const sp = document.createElement("span");
                        sp.className = "col-pill" + (isolatedColMatId === mid ? " active-pill" : "") + (isUndef ? " undef-col" : "");
                        sp.style.border = "1px solid " + (isUndef ? "#f0a51e" : rgbCss(info.color));
                        sp.title = (def
                            ? ("Material #" + mid + ": " + def.name)
                            : (isUndef
                                ? ("⚠ Material #" + mid + " is NOT defined in Game.rfa — faces are solid but take 0 damage with no FX/sound")
                                : ("Material #" + mid))) + "\\nClick to isolate/highlight in 3D";
                        const dot = document.createElement("span");
                        dot.style.cssText = "width:7px;height:7px;border-radius:50%;background:" + rgbCss(info.color);
                        sp.appendChild(dot);
                        sp.appendChild(document.createTextNode("#" + mid + (def && def.name ? " " + def.name : "") + " (" + info.triCount + "t)"));
                        if (isUndef) {
                            const ut = document.createElement("span");
                            ut.className = "undef-tag";
                            ut.textContent = "⚠ undef";
                            sp.appendChild(ut);
                        }
                        sp.addEventListener("click", () => {
                            isolatedColMatId = (isolatedColMatId === mid) ? null : mid;
                            updateStats();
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
                        legendEl.appendChild(sp);
                    }
                }
            } else {
                legendEl.textContent = "Legend: Cyan = EntryPoint · Yellow = Camera · Green = Seat · Orange = FireArms · Magenta = Engine";
            }
        }
    }

    // Precompute parent-child relationships from preorder depth sequence for collapsible hierarchy
    const partHasChildren = SCENE.parts.map((p, idx) =>
        idx + 1 < SCENE.parts.length && (SCENE.parts[idx + 1].depth || 0) > (p.depth || 0)
    );
    const partParentIdx = new Array(SCENE.parts.length).fill(-1);
    {
        const stack = [];
        for (let i = 0; i < SCENE.parts.length; i++) {
            const d = SCENE.parts[i].depth || 0;
            while (stack.length > 0 && stack[stack.length - 1].depth >= d) stack.pop();
            partParentIdx[i] = stack.length > 0 ? stack[stack.length - 1].idx : -1;
            stack.push({ idx: i, depth: d });
        }
    }
    function isCollapsedByAncestor(idx) {
        let cur = partParentIdx[idx];
        while (cur >= 0) {
            if (collapsedParts.has(cur)) return true;
            cur = partParentIdx[cur];
        }
        return false;
    }

    function renderPartsList() {
        partsListEl.innerHTML = "";
        const frag = document.createDocumentFragment();
        const q = partsSearchText.trim().toLowerCase();
        const filtering = Boolean(q) || partsFilterKind !== "all";

        SCENE.parts.forEach((p, idx) => {
            if (!filtering && isCollapsedByAncestor(idx)) return;
            const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
            const hasCol = Boolean(gm && gm.cols && gm.cols.length > 0);
            if (partsFilterKind === "mesh" && !p.meshId) return;
            if (partsFilterKind === "helper" && !p.helperKind) return;
            if (partsFilterKind === "col" && !hasCol) return;
            if (q) {
                const hay = (p.name + " " + p.type + " " + (p.meshName || "")).toLowerCase();
                if (!hay.includes(q)) return;
            }

            const row = document.createElement("div");
            const hiddenByExtra = hideExtra && p.isExtra;
            row.className = "part-row" + (selectedPartIdx === idx ? " selected" : "") + (hiddenByExtra || !partVisible[idx] ? " dimmed" : "");
            row.style.paddingLeft = (filtering ? 5 : (5 + Math.min(8, p.depth || 0) * 12)) + "px";

            const left = document.createElement("span");
            left.className = "part-left";
            if (!filtering) {
                const tw = document.createElement("span");
                tw.className = "twisty";
                if (partHasChildren[idx]) {
                    tw.textContent = collapsedParts.has(idx) ? "▸" : "▾";
                    tw.title = collapsedParts.has(idx) ? "Expand children" : "Collapse children";
                    tw.addEventListener("click", (ev) => {
                        ev.stopPropagation();
                        if (collapsedParts.has(idx)) collapsedParts.delete(idx);
                        else collapsedParts.add(idx);
                        renderPartsList();
                    });
                } else {
                    tw.textContent = "";
                }
                left.appendChild(tw);
            }

            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = partVisible[idx] && !hiddenByExtra;
            cb.disabled = hiddenByExtra;
            cb.addEventListener("click", (ev) => ev.stopPropagation());
            cb.addEventListener("change", () => {
                partVisible[idx] = cb.checked;
                row.classList.toggle("dimmed", !partVisible[idx]);
                updateStats();
                requestRender();
            });
            left.appendChild(cb);

            const ico = document.createElement("span");
            ico.textContent = p.meshId ? "🧊" : (p.helperKind === "entrypoint" ? "⭕" : (p.helperKind ? "✚" : "·"));
            left.appendChild(ico);

            const nm = document.createElement("span");
            nm.textContent = p.name;
            nm.title = p.name + " (" + p.type + ")" + (hasCol ? (" · " + gm.cols.length + " COL") : "") + "\\nClick to select · Double-click to focus camera";
            left.appendChild(nm);
            row.appendChild(left);

            const tp = document.createElement("span");
            tp.className = "part-type";
            tp.textContent = p.type;
            row.appendChild(tp);

            row.addEventListener("click", () => {
                selectedPartIdx = (selectedPartIdx === idx) ? -1 : idx;
                renderPartsList();
                renderPartDetail();
                requestRender();
            });
            row.addEventListener("dblclick", (ev) => {
                ev.stopPropagation();
                selectedPartIdx = idx;
                renderPartsList();
                renderPartDetail();
                focusPart(idx);
            });
            frag.appendChild(row);
        });
        partsListEl.appendChild(frag);
    }

    function renderPartDetail() {
        if (selectedPartIdx < 0 || selectedPartIdx >= SCENE.parts.length) {
            partDetailEl.innerHTML = 'Click a part to highlight it and view its local <code>setPosition</code> / <code>setRotation</code>.';
            return;
        }
        const p = SCENE.parts[selectedPartIdx];
        const fmtV = (v) => (v || [0, 0, 0]).map((n) => Number(n || 0).toFixed(3).replace(/\.?0+$/, "") || "0").join("/");
        partDetailEl.innerHTML = "";
        const title = document.createElement("div");
        title.style.fontWeight = "600";
        title.textContent = p.name + " (" + p.type + ")" + (dirtyParts.has(selectedPartIdx) ? " ●" : "");
        partDetailEl.appendChild(title);

        if (p.canEditTransform) {
            const grid = document.createElement("div");
            grid.className = "ed-grid";
            const mkNum = (val, step, onCh) => {
                const inp = document.createElement("input");
                inp.type = "number";
                inp.step = String(step);
                inp.value = String(Number(val || 0).toFixed(3).replace(/\.?0+$/, "") || "0");
                inp.addEventListener("input", () => {
                    const nv = parseFloat(inp.value);
                    if (!Number.isFinite(nv)) return;
                    onCh(nv);
                    dirtyParts.add(selectedPartIdx);
                    conEdStatus = "";
                    recomputeHierarchyTransforms();
                    requestRender();
                    const saveBtn = document.getElementById("btn-apply-con");
                    if (saveBtn) saveBtn.style.display = "";
                    const revBtn = document.getElementById("btn-revert-con");
                    if (revBtn) revBtn.style.display = "";
                });
                return inp;
            };
            const lPos = document.createElement("label"); lPos.textContent = "Pos";
            grid.appendChild(lPos);
            for (let ax = 0; ax < 3; ax++) {
                const i = mkNum((p.pos || [0,0,0])[ax], 0.05, (v) => { if (!p.pos) p.pos = [0,0,0]; p.pos[ax] = v; });
                i.title = ["X (right/left, m)", "Y (up/down, m)", "Z (forward/back, m)"][ax];
                grid.appendChild(i);
            }
            const lRot = document.createElement("label"); lRot.textContent = "Rot°";
            grid.appendChild(lRot);
            for (let ax = 0; ax < 3; ax++) {
                const i = mkNum((p.rot || [0,0,0])[ax], 1, (v) => { if (!p.rot) p.rot = [0,0,0]; p.rot[ax] = v; });
                i.title = ["Yaw (deg)", "Pitch (deg)", "Roll (deg)"][ax];
                grid.appendChild(i);
            }
            partDetailEl.appendChild(grid);
        } else {
            const r1 = document.createElement("div");
            r1.className = "detail-row";
            r1.innerHTML = "local pos: <code>" + fmtV(p.pos) + "</code> &middot; rot: <code>" + fmtV(p.rot) + "</code>";
            partDetailEl.appendChild(r1);
        }

        if (p.canEditEntryRadius && p.helperKind === "entrypoint") {
            const wrap = document.createElement("div");
            wrap.className = "ed-single";
            const lbl = document.createElement("span");
            lbl.className = "detail-row";
            lbl.style.marginTop = "0";
            lbl.textContent = "EntryRadius (m):";
            const inp = document.createElement("input");
            inp.type = "number"; inp.step = "0.1"; inp.min = "0.1";
            inp.value = String(Number(p.entryRadius || 1.5).toFixed(2).replace(/\.?0+$/, ""));
            inp.addEventListener("input", () => {
                const nv = parseFloat(inp.value);
                if (!Number.isFinite(nv) || nv <= 0) return;
                p.entryRadius = nv;
                dirtyParts.add(selectedPartIdx);
                conEdStatus = "";
                requestRender();
                const saveBtn = document.getElementById("btn-apply-con");
                if (saveBtn) saveBtn.style.display = "";
                const revBtn = document.getElementById("btn-revert-con");
                if (revBtn) revBtn.style.display = "";
            });
            wrap.appendChild(lbl);
            wrap.appendChild(inp);
            partDetailEl.appendChild(wrap);
        } else if (p.entryRadius > 0) {
            const rEr = document.createElement("div");
            rEr.className = "detail-row";
            rEr.innerHTML = "entryRadius: <code>" + p.entryRadius + "m</code> (3D sphere, &Oslash; " + (p.entryRadius * 2).toFixed(2).replace(/\.?0+$/, "") + "m)";
            partDetailEl.appendChild(rEr);
        }
        if (p.meshName) {
            const rM = document.createElement("div");
            rM.className = "detail-row";
            rM.innerHTML = "mesh: <code>" + String(p.meshName).replace(/</g, "&lt;") + "</code>";
            partDetailEl.appendChild(rM);
        }

        const acts = document.createElement("div");
        acts.className = "detail-actions";
        if (p.canEditTransform || p.canEditEntryRadius) {
            const isDirty = dirtyParts.has(selectedPartIdx);
            const bApply = document.createElement("button");
            bApply.id = "btn-apply-con";
            bApply.className = "btn primary";
            bApply.textContent = "Apply to .con";
            bApply.style.display = isDirty ? "" : "none";
            bApply.title = "Write live edits to unpacked .con via VS Code WorkspaceEdit (supports Ctrl+Z)";
            bApply.addEventListener("click", () => {
                conEdStatus = "Saving to .con...";
                renderPartDetail();
                vscode.postMessage({
                    type: "applyConTransform",
                    partIdx: selectedPartIdx,
                    parentName: p.parentName || "",
                    parentAbsPaths: p.parentAbsPaths || [],
                    childName: p.name,
                    occurrenceIdx: p.occurrenceIdx || 0,
                    pos: p.pos || [0, 0, 0],
                    rot: p.rot || [0, 0, 0],
                    canEditTransform: Boolean(p.canEditTransform),
                    canEditEntryRadius: Boolean(p.canEditEntryRadius),
                    selfAbsPath: p.selfAbsPath || "",
                    entryRadius: p.entryRadius || 0
                });
            });
            acts.appendChild(bApply);

            const bRev = document.createElement("button");
            bRev.id = "btn-revert-con";
            bRev.className = "btn";
            bRev.textContent = "Revert";
            bRev.style.display = isDirty ? "" : "none";
            bRev.addEventListener("click", () => {
                const o = origPartTransforms[selectedPartIdx];
                if (o) {
                    p.pos = o.pos.slice();
                    p.rot = o.rot.slice();
                    p.entryRadius = o.entryRadius;
                }
                dirtyParts.delete(selectedPartIdx);
                conEdStatus = "";
                recomputeHierarchyTransforms();
                renderPartDetail();
                requestRender();
            });
            acts.appendChild(bRev);
        }
        const bFocus = document.createElement("button");
        bFocus.className = "btn";
        bFocus.textContent = "Focus (F)";
        bFocus.addEventListener("click", () => focusPart(selectedPartIdx));
        acts.appendChild(bFocus);
        if (p.loc) {
            const bOpen = document.createElement("button");
            bOpen.className = "btn";
            bOpen.textContent = "Open .con ↗";
            bOpen.addEventListener("click", () => vscode.postMessage({ type: "openSymbol", ...p.loc }));
            acts.appendChild(bOpen);
        }
        partDetailEl.appendChild(acts);
        if (conEdStatus) {
            const st = document.createElement("div");
            st.className = "ed-status";
            st.textContent = conEdStatus;
            partDetailEl.appendChild(st);
        }
    }

    function resize() {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = Math.max(1, Math.floor(viewport.clientWidth * dpr));
        const h = Math.max(1, Math.floor(viewport.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
        gl.viewport(0, 0, w, h);
    }

    const HELPER_COLORS = {
        entrypoint: [0.15, 0.9, 0.98, 0.85],
        camera: [0.98, 0.86, 0.2, 0.95],
        seat: [0.28, 0.92, 0.48, 0.95],
        weapon: [1.0, 0.52, 0.2, 0.95],
        engine: [0.92, 0.35, 0.88, 0.95],
        other: [0.75, 0.8, 0.9, 0.7]
    };

    function render() {
        renderQueued = false;
        resize();
        gl.clearColor(0.09, 0.105, 0.13, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);

        const aspect = canvas.width / Math.max(1, canvas.height);
        const proj = mat4Perspective(45 * Math.PI / 180, aspect, Math.max(0.02, SCENE.radius * 0.01), Math.max(200, SCENE.radius * 60));
        const cp = Math.cos(camPitch), sp = Math.sin(camPitch);
        const cy = Math.cos(camYaw), sy = Math.sin(camYaw);
        const eye = [
            camTarget[0] + camDist * cp * sy,
            camTarget[1] + camDist * sp,
            camTarget[2] + camDist * cp * cy
        ];
        const view = mat4LookAt(eye, camTarget, [0, 1, 0]);
        const vp = mat4Mul(proj, view);

        // 1. Ground Grid
        if (showGrid) {
            gl.useProgram(lineProg);
            const loc = gl.getAttribLocation(lineProg, "aPos");
            gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, vp);
            gl.uniform4f(gl.getUniformLocation(lineProg, "uColor"), 0.35, 0.4, 0.48, 0.35);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.LINES, 0, gridCount);
            gl.disable(gl.BLEND);
        }

        // 2. Assembled Mesh Parts (opaque pass then transparent pass)
        const showMesh = activeLodMode !== "off";
        const showCol = activeColMode !== "-1";
        if (showMesh) {
            gl.useProgram(meshProg);
            const locPos = gl.getAttribLocation(meshProg, "aPos");
            const locNorm = gl.getAttribLocation(meshProg, "aNorm");
            const locUv = gl.getAttribLocation(meshProg, "aUv");
            const uMvp = gl.getUniformLocation(meshProg, "uMvp");
            const uModel = gl.getUniformLocation(meshProg, "uModel");
            const uMode = gl.getUniformLocation(meshProg, "uMode");
            const uTex = gl.getUniformLocation(meshProg, "uTex");
            const uHasTex = gl.getUniformLocation(meshProg, "uHasTex");
            const uDiffuse = gl.getUniformLocation(meshProg, "uDiffuse");
            const uAlphaCut = gl.getUniformLocation(meshProg, "uAlphaCut");
            const uUnlit = gl.getUniformLocation(meshProg, "uUnlit");
            const uHighlight = gl.getUniformLocation(meshProg, "uHighlight");

            gl.uniform1i(uMode, shadeMode);
            gl.uniform1i(uTex, 0);
            if (showCol) {
                gl.enable(gl.POLYGON_OFFSET_FILL);
                gl.polygonOffset(2.0, 2.0);
            }

            for (const transPass of [false, true]) {
                if (transPass && shadeMode === 0) {
                    gl.enable(gl.BLEND);
                    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                } else {
                    gl.disable(gl.BLEND);
                }
                for (let i = 0; i < SCENE.parts.length; i++) {
                    if (!isPartEffectivelyVisible(i)) continue;
                    const p = SCENE.parts[i];
                    const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
                    const mats = getMeshMaterialsForMode(gm, activeLodMode);
                    if (!mats || mats.length === 0) continue;
                    const model = new Float32Array(p.worldMatrixGl);
                    const mvp = mat4Mul(vp, model);
                    gl.uniformMatrix4fv(uModel, false, model);
                    gl.uniformMatrix4fv(uMvp, false, mvp);
                    gl.uniform1i(uHighlight, selectedPartIdx === i ? 1 : 0);

                    for (const m of mats) {
                        if (Boolean(m.transparent) !== transPass) continue;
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

                        gl.uniform3f(uDiffuse, m.diffuse[0], m.diffuse[1], m.diffuse[2]);
                        gl.uniform1f(uAlphaCut, m.alphaCut);
                        gl.uniform1i(uUnlit, m.unlit ? 1 : 0);
                        if (m.glTex && shadeMode === 0) {
                            gl.activeTexture(gl.TEXTURE0);
                            gl.bindTexture(gl.TEXTURE_2D, m.glTex);
                            gl.uniform1i(uHasTex, 1);
                        } else {
                            gl.uniform1i(uHasTex, 0);
                        }
                        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.triIdx.buf);
                        gl.drawElements(gl.TRIANGLES, m.triIdx.count, m.triIdx.type, 0);
                    }
                }
            }
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.disable(gl.BLEND);
            if (locNorm >= 0) gl.disableVertexAttribArray(locNorm);
            if (locUv >= 0) gl.disableVertexAttribArray(locUv);

            // 3. Optional Wireframe Overlay
            if (showWire) {
                gl.useProgram(lineProg);
                const lPos = gl.getAttribLocation(lineProg, "aPos");
                const lMvp = gl.getUniformLocation(lineProg, "uMvp");
                const lCol = gl.getUniformLocation(lineProg, "uColor");
                gl.uniform4f(lCol, 0.85, 0.95, 1.0, 0.36);
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
                for (let i = 0; i < SCENE.parts.length; i++) {
                    if (!isPartEffectivelyVisible(i)) continue;
                    const p = SCENE.parts[i];
                    const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
                    const mats = getMeshMaterialsForMode(gm, activeLodMode);
                    if (!mats || mats.length === 0) continue;
                    gl.uniformMatrix4fv(lMvp, false, mat4Mul(vp, new Float32Array(p.worldMatrixGl)));
                    for (const m of mats) {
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
                }
                gl.disable(gl.BLEND);
            }
        }

        // 4. Optional Collision Meshes (shaded faces + subtle crease edges, COL layer select & material isolation!)
        if (showCol) {
            const colOpaque = !showMesh;
            const faceAlpha = colOpaque ? 1.0 : 0.62;
            gl.useProgram(colFaceProg);
            const fPos = gl.getAttribLocation(colFaceProg, "aPos");
            const fNorm = gl.getAttribLocation(colFaceProg, "aNorm");
            const fMvp = gl.getUniformLocation(colFaceProg, "uMvp");
            const fModel = gl.getUniformLocation(colFaceProg, "uModel");
            const fCol = gl.getUniformLocation(colFaceProg, "uColor");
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
            for (let i = 0; i < SCENE.parts.length; i++) {
                if (!isPartEffectivelyVisible(i)) continue;
                const p = SCENE.parts[i];
                const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
                const cols = getMeshColsForMode(gm, activeColMode);
                if (!cols.length) continue;
                const model = new Float32Array(p.worldMatrixGl);
                gl.uniformMatrix4fv(fModel, false, model);
                gl.uniformMatrix4fv(fMvp, false, mat4Mul(vp, model));
                for (const c of cols) {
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
            }
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.depthMask(true);
            if (fNorm >= 0) gl.disableVertexAttribArray(fNorm);

            // Subtle crease lines over collision faces (+ ghost wireframe for non-isolated mats)
            gl.useProgram(lineProg);
            const lPos = gl.getAttribLocation(lineProg, "aPos");
            const lMvp = gl.getUniformLocation(lineProg, "uMvp");
            const lCol = gl.getUniformLocation(lineProg, "uColor");
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            for (let i = 0; i < SCENE.parts.length; i++) {
                if (!isPartEffectivelyVisible(i)) continue;
                const p = SCENE.parts[i];
                const gm = p.meshId ? gpuMeshes.get(p.meshId) : null;
                const cols = getMeshColsForMode(gm, activeColMode);
                if (!cols.length) continue;
                gl.uniformMatrix4fv(lMvp, false, mat4Mul(vp, new Float32Array(p.worldMatrixGl)));
                for (const c of cols) {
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
            }
            gl.disable(gl.BLEND);
        }

        // 5. Optional Helpers (always visible via 2-pass X-ray depth rendering: dim through hull, bright in front)
        if (showHelpers) {
            gl.useProgram(lineProg);
            const lPos = gl.getAttribLocation(lineProg, "aPos");
            const lMvp = gl.getUniformLocation(lineProg, "uMvp");
            const lCol = gl.getUniformLocation(lineProg, "uColor");
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.depthMask(false);

            const drawHelperPass = (xray) => {
                if (xray) {
                    gl.disable(gl.DEPTH_TEST);
                } else {
                    gl.enable(gl.DEPTH_TEST);
                    gl.depthFunc(gl.LEQUAL);
                }
                for (let i = 0; i < SCENE.parts.length; i++) {
                    if (!isPartEffectivelyVisible(i)) continue;
                    const p = SCENE.parts[i];
                    if (!p.helperKind) continue;
                    const isSel = selectedPartIdx === i;
                    const base = isSel ? [1.0, 1.0, 1.0, 1.0] : (HELPER_COLORS[p.helperKind] || HELPER_COLORS.other);
                    const model = new Float32Array(p.worldMatrixGl);
                    if (p.helperKind === "entrypoint" && p.entryRadius > 0) {
                        // Draw center pivot crosshair so EntryPoint origin inside hull is always crisp
                        const pivotAlpha = isSel ? (xray ? 0.65 : 1.0) : (xray ? 0.45 : 0.95);
                        gl.uniform4f(lCol, base[0], base[1], base[2], pivotAlpha);
                        gl.uniformMatrix4fv(lMvp, false, mat4Mul(vp, model));
                        gl.bindBuffer(gl.ARRAY_BUFFER, crossBuf);
                        gl.enableVertexAttribArray(lPos);
                        gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
                        gl.drawArrays(gl.LINES, 0, 8);

                        // Draw true 1:1 3D sphere of radius entryRadius (subtle when unselected, bright when selected)
                        const sphereAlpha = isSel ? (xray ? 0.55 : 0.98) : (xray ? 0.16 : 0.44);
                        gl.uniform4f(lCol, base[0], base[1], base[2], sphereAlpha);
                        const r = p.entryRadius;
                        const sMat = new Float32Array([r,0,0,0, 0,r,0,0, 0,0,r,0, 0,0,0,1]);
                        gl.uniformMatrix4fv(lMvp, false, mat4Mul(vp, mat4Mul(model, sMat)));
                        gl.bindBuffer(gl.ARRAY_BUFFER, sphereBuf);
                        gl.enableVertexAttribArray(lPos);
                        gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
                        gl.drawArrays(gl.LINES, 0, sphereVertCount);
                    } else {
                        const alpha = isSel ? (xray ? 0.65 : 1.0) : (xray ? 0.42 : base[3]);
                        gl.uniform4f(lCol, base[0], base[1], base[2], alpha);
                        gl.uniformMatrix4fv(lMvp, false, mat4Mul(vp, model));
                        gl.bindBuffer(gl.ARRAY_BUFFER, crossBuf);
                        gl.enableVertexAttribArray(lPos);
                        gl.vertexAttribPointer(lPos, 3, gl.FLOAT, false, 0, 0);
                        gl.drawArrays(gl.LINES, 0, 8);
                    }
                }
            };

            drawHelperPass(true);
            drawHelperPass(false);
            gl.depthFunc(gl.LESS);
            gl.depthMask(true);
            gl.enable(gl.DEPTH_TEST);
            gl.disable(gl.BLEND);
        }

        // 6. Bounding Box
        if (showBbox) {
            gl.useProgram(lineProg);
            const lPos = gl.getAttribLocation(lineProg, "aPos");
            gl.uniformMatrix4fv(gl.getUniformLocation(lineProg, "uMvp"), false, vp);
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

    // --- Orbit / Pan / Zoom ---
    let dragging = false, dragMode = "orbit", lastX = 0, lastY = 0;
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("pointerdown", (e) => {
        dragging = true;
        dragMode = (e.button === 2 || e.shiftKey) ? "pan" : "orbit";
        lastX = e.clientX; lastY = e.clientY;
        canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        lastX = e.clientX; lastY = e.clientY;
        if (dragMode === "orbit") {
            camYaw -= dx * 0.009;
            camPitch = Math.max(-1.52, Math.min(1.52, camPitch + dy * 0.009));
        } else {
            const panScale = camDist * 0.0018;
            const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
            camTarget[0] -= dx * panScale * rx;
            camTarget[2] -= dx * panScale * rz;
            camTarget[1] += dy * panScale;
        }
        requestRender();
        scheduleSaveViewState();
    });
    canvas.addEventListener("pointerup", () => { dragging = false; saveViewStateNow(); });
    canvas.addEventListener("pointercancel", () => { dragging = false; });
    canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        camDist = Math.max(SCENE.radius * 0.12, Math.min(SCENE.radius * 28, camDist * (e.deltaY > 0 ? 1.12 : 0.89)));
        requestRender();
        scheduleSaveViewState();
    }, { passive: false });
    canvas.addEventListener("dblclick", () => {
        camYaw = 0.68; camPitch = 0.34; camDist = baseDist; camTarget = baseCenter.slice();
        requestRender();
        saveViewStateNow();
    });

    // --- Toolbar Bindings ---
    for (const b of document.querySelectorAll("button[data-shade]")) {
        b.addEventListener("click", () => {
            for (const o of document.querySelectorAll("button[data-shade]")) o.classList.remove("active");
            b.classList.add("active");
            const s = b.getAttribute("data-shade");
            shadeMode = s === "clay" ? 1 : (s === "normals" ? 2 : 0);
            saveViewStateNow();
            requestRender();
        });
    }
    for (const lb of document.querySelectorAll("button[data-lod]")) {
        lb.addEventListener("click", () => {
            activeLodMode = lb.getAttribute("data-lod") || "0";
            syncToolbarButtons();
            updateStats();
            saveViewStateNow();
            requestRender();
        });
    }
    for (const cb of document.querySelectorAll("button[data-col]")) {
        cb.addEventListener("click", () => {
            const val = cb.getAttribute("data-col") || "-1";
            if (SCENE.maxColCount === 1) {
                activeColMode = (activeColMode === "0") ? "-1" : "0";
            } else {
                activeColMode = val;
            }
            isolatedColMatId = null;
            syncToolbarButtons();
            updateStats();
            saveViewStateNow();
            requestRender();
        });
    }
    document.getElementById("btn-wire").addEventListener("click", (e) => { showWire = !showWire; e.target.classList.toggle("active", showWire); saveViewStateNow(); requestRender(); });
    document.getElementById("btn-helpers").addEventListener("click", (e) => { showHelpers = !showHelpers; e.target.classList.toggle("active", showHelpers); saveViewStateNow(); requestRender(); });

    const partsSearchInput = document.getElementById("parts-search");
    if (partsSearchInput) {
        partsSearchInput.addEventListener("input", () => {
            partsSearchText = partsSearchInput.value || "";
            renderPartsList();
        });
    }
    for (const pf of document.querySelectorAll("button[data-pfilter]")) {
        pf.addEventListener("click", () => {
            for (const o of document.querySelectorAll("button[data-pfilter]")) o.classList.remove("active");
            pf.classList.add("active");
            partsFilterKind = pf.getAttribute("data-pfilter") || "all";
            renderPartsList();
        });
    }
    window.addEventListener("keydown", (ev) => {
        if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "TEXTAREA" || ev.target.tagName === "SELECT")) return;
        if ((ev.key === "f" || ev.key === "F") && selectedPartIdx >= 0) {
            ev.preventDefault();
            focusPart(selectedPartIdx);
        }
    });

    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "applyConResult") {
            if (msg.ok && Number.isInteger(msg.partIdx) && SCENE.parts[msg.partIdx]) {
                const p = SCENE.parts[msg.partIdx];
                origPartTransforms[msg.partIdx] = {
                    pos: (p.pos || [0, 0, 0]).slice(0, 3),
                    rot: (p.rot || [0, 0, 0]).slice(0, 3),
                    entryRadius: Number(p.entryRadius) || 0
                };
                dirtyParts.delete(msg.partIdx);
                conEdStatus = msg.message || "Saved to .con!";
            } else {
                conEdStatus = "Error: " + (msg.error || "failed to save .con");
            }
            renderPartDetail();
        }
    });
    document.getElementById("btn-hide-extra").addEventListener("click", (e) => {
        hideExtra = !hideExtra;
        e.target.classList.toggle("active", hideExtra);
        renderPartsList();
        updateStats();
        saveViewStateNow();
        requestRender();
    });
    document.getElementById("btn-bbox").addEventListener("click", (e) => { showBbox = !showBbox; e.target.classList.toggle("active", showBbox); saveViewStateNow(); requestRender(); });
    document.getElementById("btn-grid").addEventListener("click", (e) => { showGrid = !showGrid; e.target.classList.toggle("active", showGrid); saveViewStateNow(); requestRender(); });
    document.getElementById("btn-reset").addEventListener("click", () => {
        camYaw = 0.68; camPitch = 0.34; camDist = baseDist; camTarget = baseCenter.slice();
        saveViewStateNow();
        requestRender();
    });
    document.getElementById("btn-refresh").addEventListener("click", () => {
        saveViewStateNow();
        vscode.postMessage({ type: "refresh" });
    });
    document.getElementById("btn-parts").addEventListener("click", (e) => {
        const hidden = partsPane.classList.toggle("hidden");
        e.target.classList.toggle("active", !hidden);
        saveViewStateNow();
        requestRender();
    });
    document.getElementById("btn-all-on").addEventListener("click", () => {
        for (let i = 0; i < partVisible.length; i++) partVisible[i] = true;
        renderPartsList(); updateStats(); requestRender();
    });
    document.getElementById("btn-all-off").addEventListener("click", () => {
        for (let i = 0; i < partVisible.length; i++) partVisible[i] = false;
        renderPartsList(); updateStats(); requestRender();
    });

    if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => requestRender()).observe(viewport);
    } else {
        window.addEventListener("resize", requestRender);
    }

    syncToolbarButtons();
    renderPartsList();
    renderPartDetail();
    updateStats();
    requestRender();
})();
</script>
</body>
</html>`;
}

module.exports = {
    mat4IdentityBf,
    mat4LocalBf,
    mat4MulColMajor,
    bfMatrixToWebGl,
    transformPointBf,
    patchConPartTransformText,
    patchConEntryRadiusText,
    buildAssembledEntityHtml
};
