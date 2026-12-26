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
 * Compact a parsed StandardMesh (.sm) entry into base64-packed typed arrays for fast webview transfer.
 */
function compactMeshForWebview(meshEntry) {
    const md = meshEntry && meshEntry.meshData ? meshEntry.meshData : meshEntry;
    if (!md) return null;
    const rawLods = [...(md.lods || []), ...(md.shadowLods || [])];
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
    const compactCols = (md.collisionMeshes || []).map((c) => {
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
    const rsPayload = meshEntry && meshEntry.rsPayload ? meshEntry.rsPayload : null;
    const smPayload = meshEntry && meshEntry.smPayload ? meshEntry.smPayload : null;
    const smAbsPath = (meshEntry && meshEntry.smAbsPath) ||
        (smPayload && smPayload.absPath && !smPayload.rfaPath ? smPayload.absPath : "");
    const rsAbsPath = (meshEntry && meshEntry.rsAbsPath) ||
        (rsPayload && rsPayload.absPath && !rsPayload.rfaPath ? rsPayload.absPath : "");

    return {
        name: (meshEntry && meshEntry.name) || "mesh.sm",
        version: md.version || 10,
        boundingBox: md.boundingBox || [-1, 0, -1, 1, 1, 1],
        center: md.center || [0, 0.5, 0],
        radius: md.radius || 1,
        dimensions: md.dimensions || [0, 0, 0],
        lods: compactLods,
        cols: compactCols,
        rsMaterials: (meshEntry && meshEntry.rsMaterials) || {},
        smAbsPath,
        rsAbsPath,
        rsPayload: rsPayload || null,
        smPayload: smPayload || null,
        isUnpackedSm: Boolean(smAbsPath),
        isUnpackedRs: Boolean(rsAbsPath)
    };
}

/**
 * Find owning top-level PlayerControlObjects (or parent ObjectTemplates) for a given `.sm` mesh stem
 * or child ObjectTemplate key using `state.symbols`. Pure, deterministic graph traversal.
 *
 * @param {object} symbols - Parsed symbols payload from bf42_tool.py
 * @param {{ meshStem?: string, templateKey?: string }} query
 * @returns {Array<{ key: string, name: string, type: string, isPco: boolean }>}
 */
function findParentPcosForAsset(symbols, query = {}) {
    if (!symbols || !symbols.object_templates) return [];
    const objReg = symbols.object_templates || {};
    const geomReg = symbols.geometry_templates || {};

    // Build reverse parent map: childKey -> Set<parentKey>
    const parentsOf = new Map();
    for (const [pKey, rec] of Object.entries(objReg)) {
        for (const ch of (rec && Array.isArray(rec.c) ? rec.c : [])) {
            if (!Array.isArray(ch) || !ch[0]) continue;
            const cRel = String(ch[1] || "");
            if (!cRel.startsWith("addTemplate")) continue;
            const cKey = String(ch[0]).toLowerCase();
            if (!parentsOf.has(cKey)) parentsOf.set(cKey, new Set());
            parentsOf.get(cKey).add(pKey);
        }
    }

    const seedKeys = new Set();
    const excludeKey = query.templateKey ? String(query.templateKey).toLowerCase() : "";

    if (query.templateKey) {
        const tk = String(query.templateKey).toLowerCase();
        if (objReg[tk]) {
            for (const pk of (parentsOf.get(tk) || [])) {
                seedKeys.add(pk);
            }
        }
    }

    if (query.meshStem) {
        const wantStem = String(query.meshStem).replace(/\.sm$/i, "").replace(/\\/g, "/").split("/").pop().toLowerCase();
        const matchingGeoms = new Set();
        for (const [gKey, gRec] of Object.entries(geomReg)) {
            for (const mf of (gRec && Array.isArray(gRec.m) ? gRec.m : [])) {
                const mStem = String(mf).replace(/\.sm$/i, "").replace(/\\/g, "/").split("/").pop().toLowerCase();
                if (mStem === wantStem) {
                    matchingGeoms.add(gKey);
                    break;
                }
            }
        }
        for (const [oKey, rec] of Object.entries(objReg)) {
            for (const gk of (rec && Array.isArray(rec.g) ? rec.g : [])) {
                if (matchingGeoms.has(String(gk).toLowerCase())) {
                    seedKeys.add(oKey);
                    break;
                }
            }
        }
    }

    if (seedKeys.size === 0) return [];

    // BFS upward to find all owning PCOs (and root ancestors if no PCO owns them)
    const visited = new Set();
    const queue = Array.from(seedKeys);
    const pcoHits = new Map();
    const rootHits = new Map();

    while (queue.length > 0 && visited.size < 300) {
        const cur = queue.shift();
        if (visited.has(cur)) continue;
        visited.add(cur);
        const rec = objReg[cur];
        if (!rec) continue;
        const typeLow = String(rec.t || "").toLowerCase();
        const item = {
            key: cur,
            name: rec.n || cur,
            type: rec.t || "ObjectTemplate",
            isPco: typeLow === "playercontrolobject"
        };
        if (item.isPco && cur !== excludeKey) {
            pcoHits.set(cur, item);
        }
        const ps = parentsOf.get(cur);
        if (!ps || ps.size === 0) {
            if (cur !== excludeKey) rootHits.set(cur, item);
        } else {
            for (const pk of ps) {
                if (!visited.has(pk)) queue.push(pk);
            }
        }
    }

    const chosen = pcoHits.size > 0 ? Array.from(pcoHits.values()) : Array.from(rootHits.values());
    chosen.sort((a, b) => (Number(b.isPco) - Number(a.isPco)) || a.name.localeCompare(b.name));
    return chosen.slice(0, 12);
}

/**
 * Build the unified BF1942 3D Studio HTML/WebGL webview for BOTH:
 *   - `mode: "single"` (standalone `.sm` Custom Editor / RFA preview)
 *   - `mode: "assembly"` (hierarchical `ObjectTemplate` 3D assembly)
 */
function buildUnified3dHtml(scene) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const isSingle = scene.mode === "single";
    const rootName = scene.rootName || "Mesh";
    const rootType = scene.rootType || (isSingle ? "StandardMesh" : "ObjectTemplate");
    const modName = scene.modName || "";
    const subtitle = scene.subtitle || "";
    const parentPcos = Array.isArray(scene.parentPcos) ? scene.parentPcos : [];

    const compactMeshes = {};
    let maxLodCount = 0;
    let maxColCount = 0;
    let lodLabels = [];
    for (const [meshId, mEntry] of Object.entries(scene.meshes || {})) {
        const cm = compactMeshForWebview(mEntry);
        if (!cm) continue;
        compactMeshes[meshId] = cm;
        if (cm.lods.length > maxLodCount) {
            maxLodCount = cm.lods.length;
            lodLabels = cm.lods.map((l) => l.label);
        }
        if (cm.cols.length > maxColCount) {
            maxColCount = cm.cols.length;
        }
    }

    const parts = Array.isArray(scene.parts) ? scene.parts : [];
    const bb = scene.boundingBox || [-1, 0, -1, 1, 1, 1];
    const dims = [
        Math.max(0, (bb[3] || 0) - (bb[0] || 0)),
        Math.max(0, (bb[4] || 0) - (bb[1] || 0)),
        Math.max(0, (bb[5] || 0) - (bb[2] || 0))
    ];

    const envmapOptions = Array.isArray(scene.envmapOptions) && scene.envmapOptions.length > 0
        ? scene.envmapOptions
        : [{ id: "studio", label: "Studio Default" }];
    const defaultEnvmapId = String(scene.defaultEnvmapId || "studio");

    const payload = {
        mode: isSingle ? "single" : "assembly",
        rootName,
        rootType,
        modName,
        boundingBox: bb,
        center: scene.center || [(bb[0] + bb[3]) * 0.5, (bb[1] + bb[4]) * 0.5, (bb[2] + bb[5]) * 0.5],
        radius: Math.max(0.4, Number(scene.radius) || 2),
        dimensions: dims,
        meshes: compactMeshes,
        textures: scene.textures || {},
        collisionMaterials: scene.collisionMaterials || {},
        envmapOptions,
        defaultEnvmapId,
        initialEnvmap: scene.initialEnvmap || null,
        parts,
        parentPcos,
        sourceActions: scene.sourceActions || {}
    };
    const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");

    const lodBtnsHtml = maxLodCount > 0
        ? `<span class="ctrl-group"><span class="grp-lbl">LOD:</span>` +
          lodLabels.map((lbl, idx) =>
              `<button class="btn btn-sm${idx === 0 ? " active" : ""}" data-lod="${idx}" title="Show ${escapeHtml(lbl)}">${escapeHtml(lbl)}</button>`
          ).join("") +
          `<button class="btn btn-sm" data-lod="-1" title="Hide visual mesh">Off</button></span>`
        : "";

    let colBtnsHtml = "";
    if (maxColCount === 1) {
        colBtnsHtml = `<span class="ctrl-group"><span class="grp-lbl">COL:</span>` +
            `<button class="btn btn-sm active" data-col="-1" title="Hide collision mesh">Off</button>` +
            `<button class="btn btn-sm" data-col="0" title="Show COL 0 (Hitmesh)">0</button></span>`;
    } else if (maxColCount > 1) {
        colBtnsHtml = `<span class="ctrl-group"><span class="grp-lbl">COL:</span>` +
            `<button class="btn btn-sm active" data-col="-1" title="Hide collision meshes">Off</button>` +
            Array.from({ length: maxColCount }, (_, idx) =>
                `<button class="btn btn-sm" data-col="${idx}" title="Show COL ${idx} (${idx === 0 ? "Projectile hitmesh" : idx === 1 ? "Physics hull" : "Collision #" + idx})">${idx}</button>`
            ).join("") +
            `<button class="btn btn-sm" data-col="all" title="Show all collision meshes together">All</button></span>`;
    }

    let parentPcoHtml = "";
    if (parentPcos.length === 1) {
        const p = parentPcos[0];
        parentPcoHtml = `<button class="btn btn-accent" id="btn-assemble-pco" data-pco-key="${escapeHtml(p.key)}" title="Open full 3D Assembly for ${escapeHtml(p.name)} (${escapeHtml(p.type)})">↑ Assemble ${escapeHtml(p.name)}</button>`;
    } else if (parentPcos.length > 1) {
        parentPcoHtml = `<span class="ctrl-group"><select class="pco-select" id="sel-parent-pco" title="Assemble owning PCO">` +
            `<option value="">↑ Assemble PCO (${parentPcos.length})...</option>` +
            parentPcos.map((p) => `<option value="${escapeHtml(p.key)}">${escapeHtml(p.name)} (${escapeHtml(p.type)})</option>`).join("") +
            `</select></span>`;
    }

    const envSelectHtml = `<span class="ctrl-group"><span class="grp-lbl">Env:</span>` +
        `<select class="pco-select" id="sel-envmap" title="Environment reflection cubemap for materials with envmap true">` +
        `<option value="off"${defaultEnvmapId === "off" ? " selected" : ""}>Off</option>` +
        envmapOptions.map((o) =>
            `<option value="${escapeHtml(o.id)}"${o.id === defaultEnvmapId ? " selected" : ""}>${escapeHtml(o.label)}</option>`
        ).join("") +
        `</select></span>`;

    const sa = scene.sourceActions || {};
    const extraBtns = [];
    if (sa.canLocate) extraBtns.push(`<button class="btn btn-sm" id="btn-locate" title="Locate in RFA Archive Inspector">RFA</button>`);
    if (sa.canReveal) extraBtns.push(`<button class="btn btn-sm" id="btn-reveal" title="Reveal in OS Explorer">Reveal</button>`);
    if (!isSingle) extraBtns.push(`<button class="btn btn-sm" id="btn-refresh" title="Reload .con/.sm/.rs from disk">↻ Refresh</button>`);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<title>3D Studio: ${escapeHtml(rootName)}</title>
<style nonce="${nonce}">
    * { box-sizing: border-box; }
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
        gap: 6px;
        padding: 6px 10px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        flex: 0 0 auto;
    }
    .title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .title-col { min-width: 0; }
    .title { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sub { font-size: 10.5px; color: var(--vscode-descriptionForeground); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
    .ctrl-group {
        display: inline-flex; align-items: center; gap: 2px;
        padding: 1px 4px; border-radius: 4px;
        background: rgba(128,128,128,0.08);
        border: 1px solid rgba(128,128,128,0.18);
    }
    .grp-lbl { font-size: 10px; color: var(--vscode-descriptionForeground); margin-right: 2px; font-weight: 600; }
    .btn {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.18));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        border-radius: 3px;
        padding: 3px 7px;
        font-size: 11px;
        cursor: pointer;
        white-space: nowrap;
    }
    .btn:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.32)); }
    .btn.active {
        background: var(--vscode-button-background, #0e639c);
        color: var(--vscode-button-foreground, #fff);
        border-color: transparent;
    }
    .btn-accent {
        background: var(--vscode-button-background, #0e639c);
        color: var(--vscode-button-foreground, #fff);
        border-color: transparent;
        font-weight: 600;
    }
    .btn-accent:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
    .btn-sm { padding: 2px 6px; font-size: 10.5px; }
    .btn-warn { background: rgba(217, 119, 6, 0.25); border-color: rgba(245, 158, 11, 0.6); color: #fbbf24; }
    .btn-warn.active { background: #d97706; color: #fff; border-color: transparent; }
    .pco-select {
        background: var(--vscode-dropdown-background, #252526);
        color: var(--vscode-dropdown-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-dropdown-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 2px 5px;
        font-size: 11px;
        cursor: pointer;
    }

    .workspace {
        flex: 1 1 auto;
        display: flex;
        min-height: 0;
        position: relative;
        overflow: hidden;
    }

    /* Left Hierarchy Tree (Assembly mode) */
    .left-pane {
        width: 255px;
        flex: 0 0 255px;
        display: flex;
        flex-direction: column;
        border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        min-height: 0;
    }
    .left-pane.collapsed { display: none; }
    .pane-hdr {
        display: flex; align-items: center; justify-content: space-between;
        padding: 5px 8px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        font-size: 11px; font-weight: 600;
        background: rgba(128,128,128,0.06);
    }
    .search-box {
        padding: 5px 7px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
    }
    .search-box input {
        width: 100%;
        background: var(--vscode-input-background, rgba(128,128,128,0.12));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.28));
        border-radius: 3px;
        padding: 3px 6px;
        font-size: 11px;
        outline: none;
    }
    .tree-scroll {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 4px 0;
    }
    .sec-hdr {
        display: flex; align-items: center; gap: 5px;
        padding: 4px 8px;
        font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.4px;
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
        border-top: 1px solid rgba(128,128,128,0.16);
        margin-top: 4px;
    }
    .sec-hdr:first-child { border-top: none; margin-top: 0; }
    .sec-hdr:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12)); }
    .sec-body.collapsed { display: none; }

    /* Tree rows with connector lines */
    .tree-row {
        display: flex;
        align-items: center;
        gap: 3px;
        padding: 2px 6px 2px 4px;
        cursor: pointer;
        font-size: 11.5px;
        line-height: 20px;
        white-space: nowrap;
        position: relative;
    }
    .tree-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    .tree-row.selected {
        background: var(--vscode-list-activeSelectionBackground, rgba(14, 99, 156, 0.45));
        color: var(--vscode-list-activeSelectionForeground, #fff);
    }
    .tree-row.hidden-part { opacity: 0.45; }
    .tree-guides { display: inline-flex; align-items: stretch; height: 20px; flex: 0 0 auto; }
    .tg-cell {
        width: 13px; height: 20px; position: relative; flex: 0 0 13px;
    }
    .tg-line::before {
        content: ""; position: absolute; left: 6px; top: 0; bottom: 0;
        border-left: 1px solid rgba(128,128,128,0.35);
    }
    .tg-branch::before {
        content: ""; position: absolute; left: 6px; top: 0; bottom: 0;
        border-left: 1px solid rgba(128,128,128,0.35);
    }
    .tg-branch::after {
        content: ""; position: absolute; left: 6px; top: 10px; right: 0;
        border-top: 1px solid rgba(128,128,128,0.35);
    }
    .tg-last::before {
        content: ""; position: absolute; left: 6px; top: 0; height: 10px;
        border-left: 1px solid rgba(128,128,128,0.35);
    }
    .tg-last::after {
        content: ""; position: absolute; left: 6px; top: 10px; right: 0;
        border-top: 1px solid rgba(128,128,128,0.35);
    }
    .twisty {
        width: 14px; text-align: center; font-size: 10px; opacity: 0.75; flex: 0 0 14px;
    }
    .twisty:hover { opacity: 1; }
    .part-dot {
        width: 7px; height: 7px; border-radius: 50%; flex: 0 0 7px; margin-right: 2px;
    }
    .part-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; }
    .part-tag { font-size: 9.5px; opacity: 0.7; padding: 0 3px; border-radius: 2px; background: rgba(128,128,128,0.16); }
    .eye-btn {
        background: none; border: none; color: inherit; cursor: pointer;
        opacity: 0.55; padding: 0 3px; font-size: 11px; flex: 0 0 auto;
    }
    .eye-btn:hover { opacity: 1; }

    /* Center Viewport */
    .viewport-wrap {
        flex: 1 1 auto;
        position: relative;
        display: flex;
        flex-direction: column;
        min-width: 220px;
        min-height: 0;
        background: radial-gradient(circle at 50% 42%, #2b3038 0%, #1a1d22 100%);
    }
    canvas#gl { flex: 1 1 auto; width: 100%; min-height: 0; display: block; cursor: grab; }
    canvas#gl:active { cursor: grabbing; }
    canvas#gl.paint-cursor { cursor: crosshair; }
    .hud-bar {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 4px 10px;
        font-size: 10.5px;
        color: rgba(230,235,245,0.82);
        background: rgba(16,18,22,0.86);
        border-top: 1px solid rgba(128,128,128,0.22);
        min-height: 22px;
        overflow: hidden;
    }
    .hud-info { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .hud-help { white-space: nowrap; opacity: 0.72; flex: 0 0 auto; }
    @media (max-width: 960px) { .hud-help { display: none; } }
    .tree-filters {
        display: flex; align-items: center; gap: 3px;
        padding: 4px 7px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
    }
    .col-pill.hidden-pill { opacity: 0.42; text-decoration: line-through; background: rgba(128,128,128,0.06); }

    /* Right Unified Inspector */
    .right-pane {
        width: 300px;
        flex: 0 0 300px;
        display: flex;
        flex-direction: column;
        border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        min-height: 0;
    }
    .right-pane.collapsed { display: none; }
    .tabs {
        display: flex;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: rgba(128,128,128,0.05);
    }
    .tab-btn {
        flex: 1 1 0;
        background: none; border: none; border-bottom: 2px solid transparent;
        color: var(--vscode-descriptionForeground);
        padding: 6px 4px; font-size: 11px; font-weight: 600; cursor: pointer;
    }
    .tab-btn:hover { color: var(--vscode-foreground); }
    .tab-btn.active {
        color: var(--vscode-foreground);
        border-bottom-color: var(--vscode-focusBorder, #0e70c0);
        background: rgba(128,128,128,0.08);
    }
    .tab-btn.hidden { display: none; }
    .insp-scroll {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 8px 10px;
    }
    .card {
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.24));
        border-radius: 5px;
        padding: 8px;
        margin-bottom: 8px;
        background: rgba(128,128,128,0.05);
    }
    .card-hdr {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        margin-bottom: 6px; font-weight: 600; font-size: 11.5px;
    }
    .kv-row {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        font-size: 11px; margin: 3px 0;
    }
    .kv-lbl { color: var(--vscode-descriptionForeground); }

    /* Drag Scrubber Inputs */
    .vec3-grid {
        display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin: 4px 0 6px;
    }
    .scrub-wrap {
        display: flex; align-items: center;
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.32));
        border-radius: 3px;
        background: var(--vscode-input-background, rgba(128,128,128,0.1));
        overflow: hidden;
    }
    .scrub-lbl {
        padding: 2px 5px; font-size: 10px; font-weight: 700;
        cursor: ew-resize;
        background: rgba(128,128,128,0.16);
        flex: 0 0 auto;
    }
    .scrub-lbl.ax-x { color: #f87171; }
    .scrub-lbl.ax-y { color: #4ade80; }
    .scrub-lbl.ax-z { color: #60a5fa; }
    .scrub-inp {
        width: 100%; min-width: 0; border: none; outline: none;
        background: transparent; color: var(--vscode-input-foreground, var(--vscode-foreground));
        font-size: 11px; padding: 2px 4px; font-family: var(--vscode-editor-font-family, monospace);
    }
    .btn-row { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
    .status-msg { font-size: 10.5px; margin-top: 5px; min-height: 14px; color: var(--vscode-descriptionForeground); }
    .status-msg.ok { color: #4ade80; }
    .status-msg.err { color: #f87171; }

    /* Surface Materials */
    .mat-card { cursor: default; transition: border-color 0.12s; }
    .mat-card:hover { border-color: var(--vscode-focusBorder, #3794ff); }
    .tex-thumb {
        width: 34px; height: 34px; object-fit: cover; border-radius: 3px;
        border: 1px solid rgba(128,128,128,0.35); background: #111; flex: 0 0 34px;
    }
    .mat-flags { display: flex; flex-wrap: wrap; gap: 6px; margin: 5px 0; font-size: 11px; }
    .mat-flags label { display: inline-flex; align-items: center; gap: 3px; cursor: pointer; }
    .rs-inp {
        width: 100%;
        background: var(--vscode-input-background, rgba(128,128,128,0.12));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.3));
        border-radius: 3px; padding: 2px 5px; font-size: 11px;
    }

    /* COL Pills */
    .col-pills { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0; }
    .col-pill {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 2px 6px; border-radius: 10px; font-size: 10.5px;
        border: 1px solid rgba(128,128,128,0.35);
        background: rgba(128,128,128,0.12);
        cursor: pointer;
    }
    .col-pill:hover { border-color: var(--vscode-focusBorder, #3794ff); }
    .col-pill.active-pill {
        background: var(--vscode-button-background, #0e639c);
        color: #fff; border-color: transparent;
    }
    .col-pill.undef-pill { border-color: rgba(245, 158, 11, 0.75); }
    .col-swatch { width: 8px; height: 8px; border-radius: 2px; flex: 0 0 8px; }
    .undef-tag { font-size: 9.5px; color: #fbbf24; font-weight: 700; }
    .mtx-btn {
        background: none; border: none; color: inherit; cursor: pointer;
        opacity: 0.7; padding: 0 1px; font-size: 10.5px;
    }
    .mtx-btn:hover { opacity: 1; }
    .hint { font-size: 10.5px; color: var(--vscode-descriptionForeground); line-height: 1.4; }
</style>
</head>
<body>
<div class="toolbar">
    <div class="title-wrap">
        ${isSingle ? "" : `<button class="btn btn-sm active" id="btn-toggle-left" title="Show/Hide Parts &amp; Helpers Hierarchy Panel">Hierarchy</button>`}
        <div class="title-col">
            <div class="title">${escapeHtml(rootName)} <span style="opacity:.6;font-weight:400">(${escapeHtml(rootType)})</span></div>
            <div class="sub">${escapeHtml(subtitle || (modName ? `Mod: ${modName}` : ""))}</div>
        </div>
        ${parentPcoHtml}
    </div>
    <div class="controls">
        ${lodBtnsHtml}
        ${colBtnsHtml}
        <span class="ctrl-group">
            <button class="btn btn-sm" id="btn-col-trans" title="Toggle Collision Mesh Transparent vs Opaque (default: Opaque)">COL Trans</button>
            <button class="btn btn-sm active" id="btn-col-wire" title="Toggle Collision Mesh Wireframe Edges (default: On)">COL Wire</button>
            <button class="btn btn-sm" id="btn-col-xray" title="Draw Collision Mesh On Top (X-Ray)">COL X-Ray</button>
            <button class="btn btn-sm active" id="btn-tex" title="Toggle Textures">Tex</button>
            <button class="btn btn-sm" id="btn-wire" title="Wireframe (W)">Wire</button>
            <button class="btn btn-sm active" id="btn-grid" title="Ground Grid (G)">Grid</button>
            <button class="btn btn-sm active" id="btn-axes" title="World Axes (+X Red, +Y Green, +Z Blue)">Axes</button>
            <button class="btn btn-sm" id="btn-bbox" title="Bounding Box">BBox</button>
            ${isSingle ? "" : `<button class="btn btn-sm active" id="btn-helpers" title="Toggle EntryPoint/Camera/Seat Helpers (H)">Helpers</button>`}
            ${isSingle ? "" : `<button class="btn btn-sm" id="btn-extras" title="Show Wreck / Simple / Effect Attachments">Extras</button>`}
            ${isSingle ? "" : `<button class="btn btn-sm active" id="btn-dim-others" title="Dim unselected parts when a child part or helper is selected">Dim Others</button>`}
            ${isSingle ? "" : `<button class="btn btn-sm" id="btn-solo" title="Solo Selected Part (S)">Solo</button>`}
        </span>
        ${envSelectHtml}
        <span class="ctrl-group">
            <button class="btn btn-sm" data-cam="iso" title="Isometric view">Iso</button>
            <button class="btn btn-sm" data-cam="front" title="Front view">Front</button>
            <button class="btn btn-sm" data-cam="right" title="Right side view">Right</button>
            <button class="btn btn-sm" data-cam="top" title="Top view">Top</button>
            <button class="btn btn-sm" id="btn-focus" title="Focus Selected Part (F)">Focus</button>
            <button class="btn btn-sm" id="btn-reset-cam" title="Reset Camera (R)">Reset</button>
        </span>
        ${extraBtns.join("")}
        <button class="btn btn-sm active" id="btn-toggle-right" title="Show/Hide Inspector Panel">Inspector</button>
    </div>
</div>

<div class="workspace">
    ${isSingle ? "" : `
    <div class="left-pane" id="left-pane">
        <div class="pane-hdr">
            <span>Hierarchy</span>
            <span id="tree-counts" style="font-weight:400;opacity:.75"></span>
        </div>
        <div class="search-box">
            <input type="text" id="tree-filter" placeholder="Filter parts / helpers..." />
        </div>
        <div class="tree-filters">
            <button class="btn btn-sm active" data-tree-kind="all" title="Show all parts and helpers in hierarchy">All</button>
            <button class="btn btn-sm" data-tree-kind="meshes" title="Show mesh parts only">Meshes</button>
            <button class="btn btn-sm" data-tree-kind="helpers" title="Show helpers (EntryPoints, Cameras, Seats, Weapons, Engines)">Helpers</button>
            <span style="flex:1"></span>
            <button class="btn btn-sm" id="btn-tree-expand" title="Expand all branches">+</button>
            <button class="btn btn-sm" id="btn-tree-collapse" title="Collapse all branches">−</button>
        </div>
        <div class="tree-scroll" id="tree-scroll"></div>
    </div>`}

    <div class="viewport-wrap">
        <canvas id="gl"></canvas>
        <div class="hud-bar">
            <div class="hud-info" id="hud-info"></div>
            <div class="hud-help" id="hud-help">L-Drag: Orbit · R-Drag: Pan · Wheel: Zoom · Click: Select · DblClick: Focus / Camera POV</div>
        </div>
    </div>

    <div class="right-pane" id="right-pane">
        <div class="tabs">
            <button class="tab-btn${isSingle ? " hidden" : " active"}" data-tab="transform">Transform</button>
            <button class="tab-btn${isSingle ? " active" : ""}" data-tab="materials">Materials</button>
            <button class="tab-btn" data-tab="collision">Collision</button>
        </div>
        <div class="insp-scroll" id="insp-scroll"></div>
    </div>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const SCENE = ${safeJson};
    const IS_SINGLE = SCENE.mode === "single";

    // Restore persisted UI & viewport state (preserves camera, toggles & selection across live .con/.rs reloads!)
    const sceneKey = String(SCENE.mode || "") + ":" + String(SCENE.title || "");
    const savedState = vscode.getState() || {};
    const sameScene = savedState.sceneKey === sceneKey;
    let activeTab = savedState.activeTab || (IS_SINGLE ? "materials" : "transform");
    if (IS_SINGLE && activeTab === "transform") activeTab = "materials";
    let treeSectionCollapsed = Boolean(savedState.treeSectionCollapsed);
    let treeKindFilter = savedState.treeKindFilter || "all"; // "all" | "meshes" | "helpers"
    const collapsedNodes = new Set(Array.isArray(savedState.collapsedNodes) ? savedState.collapsedNodes : []);

    let uiPersistTimer = null;
    function persistUiState(immediate) {
        const writeNow = () => {
            uiPersistTimer = null;
            const selPart = (typeof selectedIdx === "number" && selectedIdx >= 0 && PARTS && PARTS[selectedIdx]) ? PARTS[selectedIdx] : null;
            vscode.setState({
                sceneKey,
                activeTab,
                treeSectionCollapsed,
                treeKindFilter,
                collapsedNodes: Array.from(collapsedNodes),
                cam: (typeof cam !== "undefined" && cam) ? { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, target: cam.target.slice() } : null,
                activeLod: typeof activeLod === "number" ? activeLod : 0,
                activeCol: typeof activeCol !== "undefined" ? activeCol : -1,
                colTransparent: typeof colTransparent === "boolean" ? colTransparent : false,
                colWireframe: typeof colWireframe === "boolean" ? colWireframe : true,
                colXray: typeof colXray === "boolean" ? colXray : false,
                showTextures: typeof showTextures === "boolean" ? showTextures : true,
                activeEnvmapId: typeof activeEnvmapId === "string" ? activeEnvmapId : "studio",
                showWireframe: typeof showWireframe === "boolean" ? showWireframe : false,
                showGrid: typeof showGrid === "boolean" ? showGrid : true,
                showAxes: typeof showAxes === "boolean" ? showAxes : true,
                showBBox: typeof showBBox === "boolean" ? showBBox : false,
                showHelpers: typeof showHelpers === "boolean" ? showHelpers : !IS_SINGLE,
                showExtras: typeof showExtras === "boolean" ? showExtras : false,
                dimOthers: typeof dimOthers === "boolean" ? dimOthers : true,
                soloSelected: typeof soloSelected === "boolean" ? soloSelected : false,
                selectedPartKey: selPart ? (String(selPart.key || "") + "#" + String(selPart.depth || 0)) : ""
            });
        };
        if (immediate) {
            if (uiPersistTimer) clearTimeout(uiPersistTimer);
            writeNow();
        } else {
            if (uiPersistTimer) clearTimeout(uiPersistTimer);
            uiPersistTimer = setTimeout(writeNow, 150);
        }
    }

    // --- Typed Array Decoding ---
    function b64ToBytes(b64) {
        const bin = atob(b64 || "");
        const len = bin.length;
        const out = new Uint8Array(len);
        for (let i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    function b64ToF32(b64) {
        const b = b64ToBytes(b64);
        return new Float32Array(b.buffer, b.byteOffset, b.byteLength >> 2);
    }
    function b64ToIdx(b64, is32) {
        const b = b64ToBytes(b64);
        return is32
            ? new Uint32Array(b.buffer, b.byteOffset, b.byteLength >> 2)
            : new Uint16Array(b.buffer, b.byteOffset, b.byteLength >> 1);
    }
    function b64ToU16(b64) {
        const b = b64ToBytes(b64);
        return new Uint16Array(b.buffer, b.byteOffset, b.byteLength >> 1);
    }

    // --- 4x4 Column-Major Math ---
    function m4Identity() {
        return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
    }
    function m4Mul(a, b) {
        const o = new Float32Array(16);
        for (let c = 0; c < 4; c++) {
            for (let r = 0; r < 4; r++) {
                o[c*4+r] = a[r]*b[c*4] + a[4+r]*b[c*4+1] + a[8+r]*b[c*4+2] + a[12+r]*b[c*4+3];
            }
        }
        return o;
    }
    function m4Perspective(fovRad, aspect, near, far) {
        const f = 1 / Math.tan(fovRad / 2);
        const nf = 1 / (near - far);
        return new Float32Array([
            f / aspect, 0, 0, 0,
            0, f, 0, 0,
            0, 0, (far + near) * nf, -1,
            0, 0, (2 * far * near) * nf, 0
        ]);
    }
    function m4LookAt(eye, target, up) {
        let zx = eye[0]-target[0], zy = eye[1]-target[1], zz = eye[2]-target[2];
        let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
        let xx = up[1]*zz - up[2]*zy, xy = up[2]*zx - up[0]*zz, xz = up[0]*zy - up[1]*zx;
        let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
        const yx = zy*xz - zz*xy, yy = zz*xx - zx*xz, yz = zx*xy - zy*xx;
        return new Float32Array([
            xx, yx, zx, 0,
            xy, yy, zy, 0,
            xz, yz, zz, 0,
            -(xx*eye[0]+xy*eye[1]+xz*eye[2]),
            -(yx*eye[0]+yy*eye[1]+yz*eye[2]),
            -(zx*eye[0]+zy*eye[1]+zz*eye[2]),
            1
        ]);
    }
    function m4Invert(m) {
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
        if (!det) return m4Identity();
        det = 1 / det;
        for (let i = 0; i < 16; i++) inv[i] *= det;
        return inv;
    }
    function m4LocalBf(pos, rotDeg) {
        const tx = Number(pos[0])||0, ty = Number(pos[1])||0, tz = Number(pos[2])||0;
        const d2r = Math.PI / 180;
        const yaw = (Number(rotDeg[0])||0)*d2r, pitch = (Number(rotDeg[1])||0)*d2r, roll = (Number(rotDeg[2])||0)*d2r;
        const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
        const rY = new Float32Array([cy,0,-sy,0, 0,1,0,0, sy,0,cy,0, 0,0,0,1]);
        const rX = new Float32Array([1,0,0,0, 0,cp,sp,0, 0,-sp,cp,0, 0,0,0,1]);
        const rZ = new Float32Array([cr,-sr,0,0, sr,cr,0,0, 0,0,1,0, 0,0,0,1]);
        const r = m4Mul(m4Mul(rY, rX), rZ);
        r[12] = tx; r[13] = ty; r[14] = tz;
        return r;
    }
    function bfToGlMat(mBf) {
        const o = new Float32Array(mBf);
        o[2] = -o[2]; o[6] = -o[6]; o[8] = -o[8]; o[9] = -o[9]; o[14] = -o[14];
        return o;
    }
    function transformPt(m, p) {
        return [
            m[0]*p[0] + m[4]*p[1] + m[8]*p[2] + m[12],
            m[1]*p[0] + m[5]*p[1] + m[9]*p[2] + m[13],
            m[2]*p[0] + m[6]*p[1] + m[10]*p[2] + m[14]
        ];
    }
    function transformDir(m, d) {
        return [
            m[0]*d[0] + m[4]*d[1] + m[8]*d[2],
            m[1]*d[0] + m[5]*d[1] + m[9]*d[2],
            m[2]*d[0] + m[6]*d[1] + m[10]*d[2]
        ];
    }

    // --- Prepare Parts Hierarchy & Initial Snapshots (for Reset!) ---
    const PARTS = SCENE.parts || [];
    const parentIdxOf = new Array(PARTS.length).fill(-1);
    const childrenOf = PARTS.map(() => []);
    const depthStack = [];
    for (let i = 0; i < PARTS.length; i++) {
        const p = PARTS[i];
        p._idx = i;
        p._visible = true;
        p._origPos = (p.pos || [0,0,0]).slice();
        p._origRot = (p.rot || [0,0,0]).slice();
        p._origEntryRadius = Number(p.entryRadius) || 0;
        p.pos = p._origPos.slice();
        p.rot = p._origRot.slice();
        const d = p.depth || 0;
        while (depthStack.length > d) depthStack.pop();
        if (depthStack.length > 0) {
            const par = depthStack[depthStack.length - 1];
            parentIdxOf[i] = par;
            childrenOf[par].push(i);
        }
        depthStack.push(i);
    }

    function getSubtreeSet(rootIdx) {
        const out = new Set();
        if (rootIdx < 0 || rootIdx >= PARTS.length) return out;
        const stack = [rootIdx];
        while (stack.length > 0) {
            const cur = stack.pop();
            if (out.has(cur)) continue;
            out.add(cur);
            const kids = childrenOf[cur];
            if (kids) {
                for (let k = 0; k < kids.length; k++) stack.push(kids[k]);
            }
        }
        return out;
    }

    function recomputeWorldMatrices() {
        const worldBf = new Array(PARTS.length);
        for (let i = 0; i < PARTS.length; i++) {
            const p = PARTS[i];
            const par = parentIdxOf[i];
            const localBf = m4LocalBf(p.pos, p.rot);
            worldBf[i] = par >= 0 ? m4Mul(worldBf[par], localBf) : localBf;
            p._worldBf = worldBf[i];
            p.worldMatrixGl = bfToGlMat(worldBf[i]);
            p._invWorldGl = m4Invert(p.worldMatrixGl);
            const lm = p.meshId ? SCENE.meshes[p.meshId] : null;
            const cLocal = (lm && Array.isArray(lm.center)) ? lm.center : [0,0,0];
            const wcBf = transformPt(worldBf[i], cLocal);
            p.worldCenterGl = [wcBf[0], wcBf[1], -wcBf[2]];
            p.partRadius = (lm && lm.radius) ? Math.max(0.35, lm.radius) : (p.entryRadius > 0 ? Math.max(0.6, p.entryRadius) : 0.6);
        }
    }
    recomputeWorldMatrices();

    // Snapshot original .rs material properties per mesh so each material has a true Reset button
    const origRsByMesh = {};
    for (const [mid, m] of Object.entries(SCENE.meshes || {})) {
        origRsByMesh[mid] = JSON.parse(JSON.stringify(m.rsMaterials || {}));
    }

    // --- Viewer State (restored seamlessly on same-scene live .con/.rs auto-refresh) ---
    let selectedIdx = PARTS.length > 0 ? 0 : -1;
    if (sameScene && savedState.selectedPartKey) {
        const hitIdx = PARTS.findIndex((p) => (String(p.key || "") + "#" + String(p.depth || 0)) === savedState.selectedPartKey);
        if (hitIdx >= 0) selectedIdx = hitIdx;
    }
    let hoveredIdx = -1;
    let hoveredMatKey = "";
    let activeLod = (sameScene && typeof savedState.activeLod === "number") ? savedState.activeLod : 0;
    let activeCol = (sameScene && savedState.activeCol !== undefined) ? savedState.activeCol : -1;
    let colTransparent = (sameScene && typeof savedState.colTransparent === "boolean") ? savedState.colTransparent : false;
    let colWireframe = (sameScene && typeof savedState.colWireframe === "boolean") ? savedState.colWireframe : true;
    let colXray = (sameScene && typeof savedState.colXray === "boolean") ? savedState.colXray : false;
    let povPartIdx = -1;        // >= 0 when locked to a Camera helper's exact POV
    const hiddenColMatIds = new Set(); // multi-select COL filter: any matId in this set is hidden
    let showTextures = (sameScene && typeof savedState.showTextures === "boolean") ? savedState.showTextures : true;
    let activeEnvmapId = (sameScene && typeof savedState.activeEnvmapId === "string") ? savedState.activeEnvmapId : (SCENE.defaultEnvmapId || "studio");
    let showWireframe = (sameScene && typeof savedState.showWireframe === "boolean") ? savedState.showWireframe : false;
    let showGrid = (sameScene && typeof savedState.showGrid === "boolean") ? savedState.showGrid : true;
    let showAxes = (sameScene && typeof savedState.showAxes === "boolean") ? savedState.showAxes : true;
    let showBBox = (sameScene && typeof savedState.showBBox === "boolean") ? savedState.showBBox : false;
    let showHelpers = (sameScene && typeof savedState.showHelpers === "boolean") ? savedState.showHelpers : !IS_SINGLE;
    let showExtras = (sameScene && typeof savedState.showExtras === "boolean") ? savedState.showExtras : false;
    let dimOthers = (sameScene && typeof savedState.dimOthers === "boolean") ? savedState.dimOthers : true;
    let soloSelected = (sameScene && typeof savedState.soloSelected === "boolean") ? savedState.soloSelected : false;

    // COL Select / Paint State (works in BOTH Single & Assembly on unpacked .sm!)
    let paintMode = false;
    let instantPaint = false; // Default false: clicking COL faces selects/deselects them; true: paints immediately
    let paintTargetMatId = 45;
    // Per meshId -> Set<"colIdx:faceIdx"> of selected COL triangles
    const selectedColFaces = new Map();
    function getSelectedFacesSet(meshId) {
        if (!selectedColFaces.has(meshId)) selectedColFaces.set(meshId, new Set());
        return selectedColFaces.get(meshId);
    }
    // Per meshId -> { origMatIds: [Uint16Array...], edits: Map<"col:face", {colIdx, faceIdx, matId}>, undo: Array<Array<{colIdx,faceIdx,prevMat}>> }
    const colEditState = new Map();
    function getColEditState(meshId) {
        if (!colEditState.has(meshId)) {
            const m = SCENE.meshes[meshId];
            const orig = (m && m.cols || []).map((c) => c._matIds ? new Uint16Array(c._matIds) : new Uint16Array(0));
            colEditState.set(meshId, { orig, edits: new Map(), undo: [] });
        }
        return colEditState.get(meshId);
    }

    // --- COL Palette ---
    const colPalette = [
        [0.24, 0.72, 0.98], [0.98, 0.56, 0.22], [0.34, 0.85, 0.48], [0.95, 0.34, 0.44],
        [0.72, 0.48, 0.98], [0.96, 0.84, 0.25], [0.22, 0.88, 0.82], [0.98, 0.46, 0.78],
        [0.64, 0.88, 0.28], [0.46, 0.62, 0.98]
    ];
    const colColorMap = new Map();
    function getColColor(matId) {
        if (!colColorMap.has(matId)) {
            colColorMap.set(matId, colPalette[colColorMap.size % colPalette.length]);
        }
        return colColorMap.get(matId);
    }
    function rgbCss(c) {
        return "rgb(" + Math.round(c[0]*255) + "," + Math.round(c[1]*255) + "," + Math.round(c[2]*255) + ")";
    }

    // --- WebGL 1.0 Initialization ---
    const canvas = document.getElementById("gl");
    const gl = canvas.getContext("webgl", { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) {
        document.getElementById("hud-info").textContent = "WebGL 1.0 unavailable.";
        return;
    }
    const extIdx32 = gl.getExtension("OES_element_index_uint");

    function compileShader(type, src) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        return sh;
    }
    function createProgram(vs, fs) {
        const p = gl.createProgram();
        gl.attachShader(p, compileShader(gl.VERTEX_SHADER, vs));
        gl.attachShader(p, compileShader(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(p);
        return p;
    }

    const meshProg = createProgram(
        "attribute vec3 aPos; attribute vec3 aNorm; attribute vec2 aUv;" +
        "uniform mat4 uMvp; uniform mat4 uModel;" +
        "varying vec3 vN; varying vec2 vUv; varying vec3 vWorldPos;" +
        "void main(){ vec4 wp = uModel * vec4(aPos, 1.0); vWorldPos = wp.xyz; vN = normalize(mat3(uModel) * aNorm); vUv = aUv; gl_Position = uMvp * vec4(aPos, 1.0); }",
        "precision mediump float;" +
        "varying vec3 vN; varying vec2 vUv; varying vec3 vWorldPos;" +
        "uniform sampler2D uTex; uniform samplerCube uEnvMap; uniform vec3 uCamPos;" +
        "uniform float uUseTex; uniform float uUseTexAlpha; uniform float uAlphaTest; uniform float uAlphaPass;" +
        "uniform float uUseEnvmap; uniform float uIsTransparent; uniform float uUseSpec; uniform vec3 uSpecColor; uniform float uSpecPower;" +
        "uniform vec3 uColor; uniform float uAlpha; uniform vec3 uTint; uniform float uTintAmt; uniform float uLighting;" +
        "void main(){" +
        "  vec3 n = normalize(vN);" +
        "  vec3 fn = gl_FrontFacing ? n : -n;" +
        "  vec3 l1 = normalize(vec3(0.55, 0.82, 0.45));" +
        "  vec3 l2 = normalize(vec3(-0.6, 0.35, -0.55));" +
        "  float d1 = max(dot(fn, l1), 0.0);" +
        "  float d2 = max(dot(fn, l2), 0.0) * 0.35;" +
        "  float shade = uLighting > 0.5 ? (0.34 + 0.66 * (d1 + d2)) : 1.0;" +
        "  vec4 tc = uUseTex > 0.5 ? texture2D(uTex, vUv) : vec4(1.0);" +
        "  if (uUseTex > 0.5 && uAlphaTest > 0.0 && tc.a < uAlphaTest) discard;" +
        "  float texA = (uUseTex > 0.5 && uUseTexAlpha > 0.5) ? tc.a : 1.0;" +
        "  if (uAlphaPass > 0.5 && uAlphaPass < 1.5) {" +
        "    if (texA < 0.95) discard;" +
        "    texA = 1.0;" +
        "  } else if (uAlphaPass > 1.5) {" +
        "    if (texA >= 0.95 || texA < 0.01) discard;" +
        "  }" +
        "  vec3 col = tc.rgb * uColor * shade;" +
        "  vec3 V = normalize(uCamPos - vWorldPos);" +
        "  if (uUseSpec > 0.5) {" +
        "    vec3 H = normalize(l1 + V);" +
        "    float sp = pow(max(dot(fn, H), 0.0), max(1.0, uSpecPower));" +
        "    col += uSpecColor * sp * 0.85;" +
        "  }" +
        "  if (uUseEnvmap > 0.5) {" +
        "    vec3 R = reflect(-V, fn);" +
        "    vec3 envCol = textureCube(uEnvMap, vec3(R.x, R.y, -R.z)).rgb;" +
        "    float ndv = clamp(abs(dot(fn, V)), 0.0, 1.0);" +
        "    float fresnel = 0.22 + 0.78 * pow(1.0 - ndv, 3.0);" +
        "    if (uIsTransparent > 0.5) {" +
        "      float glassMask = uUseTex > 0.5 ? clamp(1.0 - tc.a, 0.0, 1.0) : 0.65;" +
        "      float reflAmt = glassMask * (0.45 + 0.55 * fresnel);" +
        "      col = mix(col, envCol, clamp(reflAmt * 0.72, 0.0, 0.85)) + envCol * (reflAmt * 0.24);" +
        "    } else {" +
        "      float mask = uUseTex > 0.5 ? clamp(1.0 - tc.a, 0.0, 1.0) : 0.35;" +
        "      col = mix(col, envCol, mask);" +
        "    }" +
        "  }" +
        "  col = mix(col, uTint, uTintAmt);" +
        "  float a = texA * uAlpha;" +
        "  if (a < 0.01) discard;" +
        "  gl_FragColor = vec4(col, a);" +
        "}"
    );

    function glBlendFactor(name, fallback) {
        switch (String(name || "").toLowerCase()) {
            case "zero": return gl.ZERO;
            case "one": return gl.ONE;
            case "sourcecolor": return gl.SRC_COLOR;
            case "invsourcecolor": return gl.ONE_MINUS_SRC_COLOR;
            case "sourcealpha": return gl.SRC_ALPHA;
            case "invsourcealpha": return gl.ONE_MINUS_SRC_ALPHA;
            case "sourcealphasat": return gl.SRC_ALPHA_SATURATE;
            case "destcolor": return gl.DST_COLOR;
            case "invdestcolor": return gl.ONE_MINUS_DST_COLOR;
            case "destalpha": return gl.DST_ALPHA;
            case "invdestalpha": return gl.ONE_MINUS_DST_ALPHA;
            default: return fallback;
        }
    }

    const flatProg = createProgram(
        "attribute vec3 aPos; uniform mat4 uMvp; void main(){ gl_Position = uMvp * vec4(aPos, 1.0); }",
        "precision mediump float; uniform vec4 uColor; void main(){ gl_FragColor = uColor; }"
    );

    const colProg = createProgram(
        "attribute vec3 aPos; attribute vec3 aNorm; uniform mat4 uMvp; uniform mat4 uModel; varying vec3 vN;" +
        "void main(){ vN = normalize(mat3(uModel) * aNorm); gl_Position = uMvp * vec4(aPos, 1.0); }",
        "precision mediump float; varying vec3 vN; uniform vec4 uColor;" +
        "void main(){ vec3 n = normalize(vN); float l = 0.42 + 0.58 * abs(dot(n, normalize(vec3(0.5,0.8,0.4)))); gl_FragColor = vec4(uColor.rgb * l, uColor.a); }"
    );

    // Environment cubemap texture (unit 1) — procedural studio default + dynamic BF1942 .rcm 6-face loader
    const envCubeTex = gl.createTexture();
    let envLoadSeq = 0;
    const cubeTargets = [
        ["px", gl.TEXTURE_CUBE_MAP_POSITIVE_X],
        ["nx", gl.TEXTURE_CUBE_MAP_NEGATIVE_X],
        ["py", gl.TEXTURE_CUBE_MAP_POSITIVE_Y],
        ["ny", gl.TEXTURE_CUBE_MAP_NEGATIVE_Y],
        ["pz", gl.TEXTURE_CUBE_MAP_POSITIVE_Z],
        ["nz", gl.TEXTURE_CUBE_MAP_NEGATIVE_Z]
    ];

    function sampleStudioSky(dx, dy, dz) {
        const l = Math.hypot(dx, dy, dz) || 1;
        const x = dx / l, y = dy / l, z = dz / l;
        let r, g, b;
        if (y >= 0) {
            const t = Math.pow(y, 0.55);
            r = 0.84 * (1 - t) + 0.20 * t;
            g = 0.89 * (1 - t) + 0.44 * t;
            b = 0.96 * (1 - t) + 0.82 * t;
        } else {
            const t = Math.pow(-y, 0.45);
            r = 0.72 * (1 - t) + 0.22 * t;
            g = 0.73 * (1 - t) + 0.21 * t;
            b = 0.75 * (1 - t) + 0.20 * t;
        }
        // Primary studio/sun key reflection highlight
        const s1 = Math.max(0, x * 0.55 + y * 0.65 + z * 0.52);
        const sun = Math.pow(s1, 36) * 0.95 + Math.pow(s1, 6) * 0.22;
        // Cool secondary rim softbox
        const s2 = Math.max(0, -x * 0.62 + y * 0.48 - z * 0.62);
        const rim = Math.pow(s2, 14) * 0.32;
        r = Math.min(1, r + sun * 1.0 + rim * 0.75);
        g = Math.min(1, g + sun * 0.96 + rim * 0.88);
        b = Math.min(1, b + sun * 0.85 + rim * 1.0);
        return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
    }

    function uploadProceduralStudioCubemap() {
        envLoadSeq++;
        const sz = 48;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, envCubeTex);
        for (const [fk, tgt] of cubeTargets) {
            const pix = new Uint8Array(sz * sz * 4);
            for (let j = 0; j < sz; j++) {
                const v = (2 * (j + 0.5) / sz) - 1;
                for (let i = 0; i < sz; i++) {
                    const u = (2 * (i + 0.5) / sz) - 1;
                    let dx = 0, dy = 0, dz = 0;
                    if (fk === "px") { dx = 1; dy = -v; dz = -u; }
                    else if (fk === "nx") { dx = -1; dy = -v; dz = u; }
                    else if (fk === "py") { dx = u; dy = 1; dz = v; }
                    else if (fk === "ny") { dx = u; dy = -1; dz = -v; }
                    else if (fk === "pz") { dx = u; dy = -v; dz = 1; }
                    else { dx = -u; dy = -v; dz = -1; }
                    const rgb = sampleStudioSky(dx, dy, dz);
                    const off = (j * sz + i) * 4;
                    pix[off] = rgb[0]; pix[off + 1] = rgb[1]; pix[off + 2] = rgb[2]; pix[off + 3] = 255;
                }
            }
            gl.texImage2D(tgt, 0, gl.RGBA, sz, sz, 0, gl.RGBA, gl.UNSIGNED_BYTE, pix);
        }
        gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.activeTexture(gl.TEXTURE0);
    }

    function uploadEnvmapFaces(facesObj) {
        if (!facesObj) { uploadProceduralStudioCubemap(); requestRender(); return; }
        const seq = ++envLoadSeq;
        const loadedImgs = {};
        let remaining = cubeTargets.length;
        for (const [fk, tgt] of cubeTargets) {
            const url = facesObj[fk];
            if (!url) { remaining--; continue; }
            const img = new Image();
            img.onload = () => {
                if (seq !== envLoadSeq) return;
                loadedImgs[fk] = img;
                remaining--;
                if (remaining <= 0) {
                    gl.activeTexture(gl.TEXTURE1);
                    gl.bindTexture(gl.TEXTURE_CUBE_MAP, envCubeTex);
                    for (const [fk2, tgt2] of cubeTargets) {
                        if (loadedImgs[fk2]) {
                            gl.texImage2D(tgt2, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, loadedImgs[fk2]);
                        }
                    }
                    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                    gl.activeTexture(gl.TEXTURE0);
                    requestRender();
                }
            };
            img.onerror = () => { remaining--; };
            img.src = url;
        }
    }

    uploadProceduralStudioCubemap();
    if (activeEnvmapId && activeEnvmapId !== "studio" && activeEnvmapId !== "off") {
        if (SCENE.initialEnvmap && SCENE.initialEnvmap.id === activeEnvmapId && SCENE.initialEnvmap.faces) {
            uploadEnvmapFaces(SCENE.initialEnvmap.faces);
        } else {
            vscode.postMessage({ type: "loadEnvmap", envId: activeEnvmapId });
        }
    }

    // Upload textures
    const glTextures = {};
    for (const [tk, dataUrl] of Object.entries(SCENE.textures || {})) {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([180,180,180,255]));
        glTextures[tk] = tex;
        const img = new Image();
        img.onload = () => {
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            requestRender();
        };
        img.src = dataUrl;
    }

    // Build GPU buffers for every mesh LOD & COL
    function buildColGroupsForMeshCol(c) {
        if (c._groups) {
            for (const g of c._groups) {
                if (g.posBuf) gl.deleteBuffer(g.posBuf);
                if (g.normBuf) gl.deleteBuffer(g.normBuf);
                if (g.wireBuf) gl.deleteBuffer(g.wireBuf);
            }
        }
        const pos = c._pos;
        const idx = c._idx;
        const matIds = c._matIds;
        const byMat = new Map();
        const triCount = Math.floor(idx.length / 3);
        for (let t = 0; t < triCount; t++) {
            const mid = matIds && t < matIds.length ? matIds[t] : 0;
            let bucket = byMat.get(mid);
            if (!bucket) { bucket = { pos: [], norm: [], wire: [], faces: 0 }; byMat.set(mid, bucket); }
            const i0 = idx[t*3]*3, i1 = idx[t*3+1]*3, i2 = idx[t*3+2]*3;
            const ax = pos[i0], ay = pos[i0+1], az = -pos[i0+2];
            const bx = pos[i1], by = pos[i1+1], bz = -pos[i1+2];
            const cx = pos[i2], cy = pos[i2+1], cz = -pos[i2+2];
            const ux = bx-ax, uy = by-ay, uz = bz-az;
            const vx = cx-ax, vy = cy-ay, vz = cz-az;
            let nx = uy*vz - uz*vy, ny = uz*vx - ux*vz, nz = ux*vy - uy*vx;
            const nl = Math.hypot(nx, ny, nz) || 1;
            nx /= nl; ny /= nl; nz /= nl;
            bucket.pos.push(ax,ay,az, bx,by,bz, cx,cy,cz);
            bucket.norm.push(nx,ny,nz, nx,ny,nz, nx,ny,nz);
            bucket.wire.push(ax,ay,az, bx,by,bz,  bx,by,bz, cx,cy,cz,  cx,cy,cz, ax,ay,az);
            bucket.faces++;
        }
        const groups = [];
        for (const [mid, b] of byMat.entries()) {
            const pBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, pBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.pos), gl.STATIC_DRAW);
            const nBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, nBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.norm), gl.STATIC_DRAW);
            const wBuf = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, wBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.wire), gl.STATIC_DRAW);
            groups.push({
                matId: mid, posBuf: pBuf, normBuf: nBuf, wireBuf: wBuf,
                vertCount: b.pos.length / 3, wireVertCount: b.wire.length / 3,
                faces: b.faces, color: getColColor(mid)
            });
        }
        groups.sort((a, b) => a.matId - b.matId);
        c._groups = groups;
    }

    // Dynamic GPU highlight buffers for currently selected COL faces
    const selColTriBuf = gl.createBuffer();
    const selColLineBuf = gl.createBuffer();
    let selColCacheKey = "";
    let selColTriCount = 0;
    let selColLineCount = 0;
    function invalidateSelColBuf() { selColCacheKey = ""; }
    function ensureSelColBuffers(meshId, m, colIndices) {
        const selSet = selectedColFaces.get(meshId);
        if (!selSet || selSet.size === 0) {
            selColTriCount = 0; selColLineCount = 0; selColCacheKey = "";
            return;
        }
        const key = meshId + "|" + String(activeCol) + "|" + selSet.size + "|" + Array.from(selSet).join(",");
        if (key === selColCacheKey) return;
        selColCacheKey = key;
        const allowedCols = new Set(colIndices);
        const tris = [];
        const lines = [];
        for (const k of selSet) {
            const sep = k.indexOf(":");
            const ci = Number(k.slice(0, sep));
            const f = Number(k.slice(sep + 1));
            if (!allowedCols.has(ci)) continue;
            const c = m.cols[ci];
            if (!c || !c._pos || !c._idx || f * 3 + 2 >= c._idx.length) continue;
            const pos = c._pos, idx = c._idx;
            const i0 = idx[f*3]*3, i1 = idx[f*3+1]*3, i2 = idx[f*3+2]*3;
            const ax = pos[i0], ay = pos[i0+1], az = -pos[i0+2];
            const bx = pos[i1], by = pos[i1+1], bz = -pos[i1+2];
            const cx = pos[i2], cy = pos[i2+1], cz = -pos[i2+2];
            tris.push(ax,ay,az, bx,by,bz, cx,cy,cz);
            lines.push(ax,ay,az, bx,by,bz,  bx,by,bz, cx,cy,cz,  cx,cy,cz, ax,ay,az);
        }
        selColTriCount = tris.length / 3;
        selColLineCount = lines.length / 3;
        if (selColTriCount > 0) {
            gl.bindBuffer(gl.ARRAY_BUFFER, selColTriBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(tris), gl.DYNAMIC_DRAW);
            gl.bindBuffer(gl.ARRAY_BUFFER, selColLineBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(lines), gl.DYNAMIC_DRAW);
        }
    }

    for (const m of Object.values(SCENE.meshes || {})) {
        for (const lod of (m.lods || [])) {
            for (const mat of (lod.materials || [])) {
                const rawPos = b64ToF32(mat.posB64);
                const glPos = new Float32Array(rawPos.length);
                for (let i = 0; i < rawPos.length; i += 3) {
                    glPos[i] = rawPos[i]; glPos[i+1] = rawPos[i+1]; glPos[i+2] = -rawPos[i+2];
                }
                const rawNorm = b64ToF32(mat.normB64);
                const glNorm = new Float32Array(rawNorm.length);
                for (let i = 0; i < rawNorm.length; i += 3) {
                    glNorm[i] = rawNorm[i]; glNorm[i+1] = rawNorm[i+1]; glNorm[i+2] = -rawNorm[i+2];
                }
                const uv = b64ToF32(mat.uvB64);
                const idx = b64ToIdx(mat.idxB64, mat.idx32 && extIdx32);
                mat._glPos = glPos;
                mat._idx = idx;
                mat._posBuf = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, mat._posBuf);
                gl.bufferData(gl.ARRAY_BUFFER, glPos, gl.STATIC_DRAW);
                mat._normBuf = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, mat._normBuf);
                gl.bufferData(gl.ARRAY_BUFFER, glNorm, gl.STATIC_DRAW);
                mat._uvBuf = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, mat._uvBuf);
                gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
                mat._idxBuf = gl.createBuffer();
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mat._idxBuf);
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
                mat._idxType = (mat.idx32 && extIdx32) ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
                mat._idxCount = idx.length;

                // Wireframe edge buffer
                const edges = new Uint32Array(idx.length * 2);
                for (let i = 0, w = 0; i + 2 < idx.length; i += 3) {
                    edges[w++] = idx[i]; edges[w++] = idx[i+1];
                    edges[w++] = idx[i+1]; edges[w++] = idx[i+2];
                    edges[w++] = idx[i+2]; edges[w++] = idx[i];
                }
                const edgeTyped = (mat.idx32 && extIdx32) ? edges : new Uint16Array(edges);
                mat._wireBuf = gl.createBuffer();
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mat._wireBuf);
                gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, edgeTyped, gl.STATIC_DRAW);
                mat._wireCount = edgeTyped.length;
            }
        }
        for (const c of (m.cols || [])) {
            c._pos = b64ToF32(c.posB64);
            c._idx = b64ToIdx(c.idxB64, c.idx32 && extIdx32);
            c._matIds = b64ToU16(c.matIdsB64);
            buildColGroupsForMeshCol(c);
        }
    }

    // Build static Grid, Axes, Unit Sphere Wireframe, and Unit Diamond buffers
    function makeLineBuf(verts) {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
        return { buf: b, count: verts.length / 3 };
    }
    const gridExtent = Math.max(4, Math.ceil(SCENE.radius * 2.2));
    const gridStep = SCENE.radius > 15 ? 2 : 1;
    const gridVerts = [];
    for (let x = -gridExtent; x <= gridExtent; x += gridStep) {
        gridVerts.push(x, 0, -gridExtent, x, 0, gridExtent);
        gridVerts.push(-gridExtent, 0, x, gridExtent, 0, x);
    }
    const gridGeo = makeLineBuf(gridVerts);
    const axisLen = Math.max(1.2, SCENE.radius * 0.65);
    const axisX = makeLineBuf([0,0,0, axisLen,0,0]);
    const axisY = makeLineBuf([0,0,0, 0,axisLen,0]);
    const axisZ = makeLineBuf([0,0,0, 0,0,-axisLen]); // BF1942 +Z is WebGL -Z

    // Unit 3-ring wireframe sphere (for EntryPoint radius spheres)
    const sphereVerts = [];
    const segs = 32;
    for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2, a1 = ((i + 1) / segs) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        sphereVerts.push(c0,0,s0, c1,0,s1,  c0,s0,0, c1,s1,0,  0,c0,s0, 0,c1,s1);
    }
    const sphereGeo = makeLineBuf(sphereVerts);

    // Unit diamond wireframe (center marker for EntryPoint/Camera/Seat/Weapon/Engine helpers)
    const dVerts = [
        0,1,0, 1,0,0,  0,1,0, -1,0,0,  0,1,0, 0,0,1,  0,1,0, 0,0,-1,
        0,-1,0, 1,0,0, 0,-1,0, -1,0,0, 0,-1,0, 0,0,1, 0,-1,0, 0,0,-1,
        1,0,0, 0,0,1,  0,0,1, -1,0,0,  -1,0,0, 0,0,-1, 0,0,-1, 1,0,0
    ];
    const diamondGeo = makeLineBuf(dVerts);

    // Directional orientation gizmos in local WebGL space (BF1942 +Z forward = WebGL -Z, +Y = up)
    // 1. Camera frustum pyramid + top-up chevron (shows look direction & roll)
    const camFrustumGeo = makeLineBuf([
        // Pyramid rays from origin to far plane (z = -2.6)
        0,0,0, -1.15, 0.78,-2.6,   0,0,0,  1.15, 0.78,-2.6,
        0,0,0,  1.15,-0.78,-2.6,   0,0,0, -1.15,-0.78,-2.6,
        // Far plane rectangle
        -1.15, 0.78,-2.6,  1.15, 0.78,-2.6,   1.15, 0.78,-2.6,  1.15,-0.78,-2.6,
         1.15,-0.78,-2.6, -1.15,-0.78,-2.6,  -1.15,-0.78,-2.6, -1.15, 0.78,-2.6,
        // Top "up" triangle crest so roll is unmistakable
        -0.45, 0.78,-2.6,  0, 1.35,-2.6,   0.45, 0.78,-2.6,  0, 1.35,-2.6,
        // Center forward sightline
        0,0,0,  0,0,-3.2
    ]);

    // 2. Forward arrow + up-fin (for Seat, Weapon, Engine orientation)
    const dirArrowGeo = makeLineBuf([
        // Forward shaft (BF1942 +Z -> WebGL -Z)
        0,0,0,  0,0,-2.85,
        // Arrowhead chevron tips
        0,0,-2.85,  0.48, 0,-2.0,   0,0,-2.85, -0.48, 0,-2.0,
        0,0,-2.85,  0, 0.48,-2.0,   0,0,-2.85,  0,-0.48,-2.0,
        // Upward (+Y) roll/head-up fin with forward slant
        0,0,0,  0,1.55,0,   0,1.55,0,  0,1.15,-0.48
    ]);

    // Dynamic bounding box line helper
    function makeBBoxVerts(b) {
        const x0=b[0], y0=b[1], z0=-b[2], x1=b[3], y1=b[4], z1=-b[5];
        return [
            x0,y0,z0, x1,y0,z0,  x1,y0,z0, x1,y0,z1,  x1,y0,z1, x0,y0,z1,  x0,y0,z1, x0,y0,z0,
            x0,y1,z0, x1,y1,z0,  x1,y1,z0, x1,y1,z1,  x1,y1,z1, x0,y1,z1,  x0,y1,z1, x0,y1,z0,
            x0,y0,z0, x0,y1,z0,  x1,y0,z0, x1,y1,z0,  x1,y0,z1, x1,y1,z1,  x0,y0,z1, x0,y1,z1
        ];
    }
    const sceneBBoxGeo = makeLineBuf(makeBBoxVerts(SCENE.boundingBox));

    // --- Camera State ---
    const defTarget = [SCENE.center[0], SCENE.center[1], -SCENE.center[2]];
    const defDist = Math.max(1.8, SCENE.radius * 2.65);
    const savedCam = (sameScene && savedState.cam && typeof savedState.cam === "object") ? savedState.cam : null;
    const cam = {
        yaw: (savedCam && Number.isFinite(savedCam.yaw)) ? savedCam.yaw : 0.72,
        pitch: (savedCam && Number.isFinite(savedCam.pitch)) ? savedCam.pitch : 0.38,
        dist: (savedCam && Number.isFinite(savedCam.dist) && savedCam.dist > 0.1) ? savedCam.dist : defDist,
        target: (savedCam && Array.isArray(savedCam.target) && savedCam.target.length === 3 && savedCam.target.every(Number.isFinite))
            ? savedCam.target.slice()
            : defTarget.slice()
    };
    let lastVpMat = m4Identity();

    function getCamEye() {
        const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
        const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
        return [
            cam.target[0] + cam.dist * cp * sy,
            cam.target[1] + cam.dist * sp,
            cam.target[2] + cam.dist * cp * cy
        ];
    }
    function getPartPovFrame(p) {
        const eye = transformPt(p.worldMatrixGl, [0, 0, 0]);
        const fwdRaw = transformDir(p.worldMatrixGl, [0, 0, -1]); // BF1942 +Z forward = WebGL -Z
        const fl = Math.hypot(fwdRaw[0], fwdRaw[1], fwdRaw[2]) || 1;
        const fwd = [fwdRaw[0] / fl, fwdRaw[1] / fl, fwdRaw[2] / fl];
        const upRaw = transformDir(p.worldMatrixGl, [0, 1, 0]);
        const ul = Math.hypot(upRaw[0], upRaw[1], upRaw[2]) || 1;
        const up = [upRaw[0] / ul, upRaw[1] / ul, upRaw[2] / ul];
        return { eye, fwd, up };
    }
    function syncOrbitFromPov(p) {
        if (!p || !p.worldMatrixGl) return;
        const { eye, fwd } = getPartPovFrame(p);
        const lookDist = Math.max(1.5, SCENE.radius * 0.85);
        cam.dist = lookDist;
        cam.target = [eye[0] + fwd[0] * lookDist, eye[1] + fwd[1] * lookDist, eye[2] + fwd[2] * lookDist];
        cam.pitch = Math.asin(Math.max(-0.99, Math.min(0.99, -fwd[1])));
        cam.yaw = Math.atan2(-fwd[0], -fwd[2]);
    }
    function enterCameraPov(idx) {
        const p = idx >= 0 ? PARTS[idx] : null;
        if (!p) return;
        povPartIdx = idx;
        syncOrbitFromPov(p);
        renderInspector();
        requestRender();
    }
    function exitCameraPov(syncFirst) {
        if (povPartIdx < 0) return;
        if (syncFirst && PARTS[povPartIdx]) syncOrbitFromPov(PARTS[povPartIdx]);
        povPartIdx = -1;
        renderInspector();
        requestRender();
    }
    function setCamPreset(preset) {
        povPartIdx = -1;
        if (preset === "front") { cam.yaw = Math.PI; cam.pitch = 0.08; }
        else if (preset === "right") { cam.yaw = Math.PI * 0.5; cam.pitch = 0.08; }
        else if (preset === "top") { cam.yaw = 0; cam.pitch = 1.48; }
        else { cam.yaw = 0.72; cam.pitch = 0.38; }
        renderInspector();
        requestRender();
    }
    function resetCamera() {
        povPartIdx = -1;
        cam.yaw = 0.72; cam.pitch = 0.38; cam.dist = defDist; cam.target = defTarget.slice();
        renderInspector();
        requestRender();
    }
    function focusSelectedPart() {
        const p = selectedIdx >= 0 ? PARTS[selectedIdx] : null;
        if (!p || !p.worldCenterGl) { resetCamera(); return; }
        if (p.helperKind === "camera" || /^(?:free)?camera$/i.test(String(p.type || ""))) {
            enterCameraPov(p._idx);
            return;
        }
        povPartIdx = -1;
        cam.target = p.worldCenterGl.slice();
        cam.dist = Math.max(1.2, (p.partRadius || 1) * 2.8);
        renderInspector();
        requestRender();
    }

    // --- Raycasting (Click-to-Select Parts/Helpers + Click-to-Paint COL!) ---
    function screenToWorldRay(clientX, clientY) {
        const rect = canvas.getBoundingClientRect();
        const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
        const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
        const invVp = m4Invert(lastVpMat);
        const unproj = (z) => {
            const x = invVp[0]*nx + invVp[4]*ny + invVp[8]*z + invVp[12];
            const y = invVp[1]*nx + invVp[5]*ny + invVp[9]*z + invVp[13];
            const w = invVp[3]*nx + invVp[7]*ny + invVp[11]*z + invVp[15];
            const zz = invVp[2]*nx + invVp[6]*ny + invVp[10]*z + invVp[14];
            return [x/w, y/w, zz/w];
        };
        const p0 = unproj(-1);
        const p1 = unproj(1);
        let dx = p1[0]-p0[0], dy = p1[1]-p0[1], dz = p1[2]-p0[2];
        const l = Math.hypot(dx, dy, dz) || 1;
        return { orig: p0, dir: [dx/l, dy/l, dz/l] };
    }

    function rayTriIntersect(orig, dir, v0, v1, v2) {
        const e1x = v1[0]-v0[0], e1y = v1[1]-v0[1], e1z = v1[2]-v0[2];
        const e2x = v2[0]-v0[0], e2y = v2[1]-v0[1], e2z = v2[2]-v0[2];
        const hx = dir[1]*e2z - dir[2]*e2y, hy = dir[2]*e2x - dir[0]*e2z, hz = dir[0]*e2y - dir[1]*e2x;
        const a = e1x*hx + e1y*hy + e1z*hz;
        if (Math.abs(a) < 1e-7) return -1;
        const f = 1 / a;
        const sx = orig[0]-v0[0], sy = orig[1]-v0[1], sz = orig[2]-v0[2];
        const u = f * (sx*hx + sy*hy + sz*hz);
        if (u < 0 || u > 1) return -1;
        const qx = sy*e1z - sz*e1y, qy = sz*e1x - sx*e1z, qz = sx*e1y - sy*e1x;
        const v = f * (dir[0]*qx + dir[1]*qy + dir[2]*qz);
        if (v < 0 || u + v > 1) return -1;
        const t = f * (e2x*qx + e2y*qy + e2z*qz);
        return t > 1e-5 ? t : -1;
    }

    function raySphereIntersect(orig, dir, center, radius) {
        const ocx = orig[0]-center[0], ocy = orig[1]-center[1], ocz = orig[2]-center[2];
        const b = ocx*dir[0] + ocy*dir[1] + ocz*dir[2];
        const c = ocx*ocx + ocy*ocy + ocz*ocz - radius*radius;
        const disc = b*b - c;
        if (disc < 0) return -1;
        const t = -b - Math.sqrt(disc);
        return t > 0 ? t : (-b + Math.sqrt(disc) > 0 ? -b + Math.sqrt(disc) : -1);
    }

    function isPartRendered(p) {
        if (!p._visible) return false;
        if (!showExtras && p.isExtra) return false;
        return true;
    }

    function pick3dAt(clientX, clientY) {
        const ray = screenToWorldRay(clientX, clientY);
        const selSubtree = selectedIdx >= 0 ? getSubtreeSet(selectedIdx) : new Set();
        let bestHelperT = Infinity;
        let bestHelperIdx = -1;
        let bestMeshT = Infinity;
        let bestMeshIdx = -1;

        for (let i = 0; i < PARTS.length; i++) {
            const p = PARTS[i];
            if (!isPartRendered(p)) continue;
            if (soloSelected && selectedIdx >= 0 && !selSubtree.has(i)) continue;

            // 1. Check helper gizmo center sphere (drawn X-ray on top of meshes, so give direct hits priority!)
            if (showHelpers && p.helperKind && !p.meshId && i !== povPartIdx) {
                const hitR = p.helperKind === "entrypoint" ? Math.max(0.24, Math.min(0.45, p.entryRadius * 0.25)) : 0.28;
                const t = raySphereIntersect(ray.orig, ray.dir, p.worldCenterGl, hitR);
                if (t > 0 && t < bestHelperT) { bestHelperT = t; bestHelperIdx = i; }
                continue;
            }

            // 2. Check mesh triangles in part's local WebGL space
            const m = p.meshId ? SCENE.meshes[p.meshId] : null;
            if (!m) continue;
            // Quick bounding-sphere reject
            if (raySphereIntersect(ray.orig, ray.dir, p.worldCenterGl, (p.partRadius || 1) * 1.35) < 0) continue;

            const lOrig = transformPt(p._invWorldGl, ray.orig);
            const lDir = transformDir(p._invWorldGl, ray.dir);

            const lod = activeLod >= 0 ? (m.lods[Math.min(activeLod, m.lods.length - 1)] || null) : null;
            if (lod) {
                for (const mat of (lod.materials || [])) {
                    const gp = mat._glPos, idx = mat._idx;
                    for (let k = 0; k + 2 < idx.length; k += 3) {
                        const i0 = idx[k]*3, i1 = idx[k+1]*3, i2 = idx[k+2]*3;
                        const t = rayTriIntersect(lOrig, lDir, [gp[i0],gp[i0+1],gp[i0+2]], [gp[i1],gp[i1+1],gp[i1+2]], [gp[i2],gp[i2+1],gp[i2+2]]);
                        if (t > 0 && t < bestMeshT) { bestMeshT = t; bestMeshIdx = i; }
                    }
                }
            }
            if (activeCol !== -1) {
                const colIndices = activeCol === "all" ? m.cols.map((_, ci) => ci) : [Number(activeCol)];
                for (const ci of colIndices) {
                    const c = m.cols[ci];
                    if (!c) continue;
                    const cp = c._pos, idx = c._idx;
                    for (let k = 0; k + 2 < idx.length; k += 3) {
                        const i0 = idx[k]*3, i1 = idx[k+1]*3, i2 = idx[k+2]*3;
                        const t = rayTriIntersect(lOrig, lDir, [cp[i0],cp[i0+1],-cp[i0+2]], [cp[i1],cp[i1+1],-cp[i1+2]], [cp[i2],cp[i2+1],-cp[i2+2]]);
                        if (t > 0 && t < bestMeshT) { bestMeshT = t; bestMeshIdx = i; }
                    }
                }
            }
        }
        return bestHelperIdx >= 0 ? bestHelperIdx : bestMeshIdx;
    }

    function applyMaterialToFaces(meshId, m, faceKeys, targetMatId) {
        if (!m || !m.isUnpackedSm || !faceKeys || faceKeys.length === 0) return 0;
        const st = getColEditState(meshId);
        const batch = [];
        const touchedCols = new Set();
        for (const k of faceKeys) {
            const sep = k.indexOf(":");
            const ci = Number(k.slice(0, sep));
            const f = Number(k.slice(sep + 1));
            const c = m.cols[ci];
            if (!c || !c._matIds || f < 0 || f >= c._matIds.length) continue;
            const prevMat = c._matIds[f];
            if (prevMat === targetMatId) continue;
            batch.push({ colIdx: ci, faceIdx: f, prevMat });
            c._matIds[f] = targetMatId;
            if (targetMatId === st.orig[ci][f]) st.edits.delete(k);
            else st.edits.set(k, { colIdx: ci, faceIdx: f, matId: targetMatId });
            touchedCols.add(ci);
        }
        if (batch.length > 0) {
            st.undo.push(batch);
            for (const ci of touchedCols) buildColGroupsForMeshCol(m.cols[ci]);
        }
        return batch.length;
    }

    function handleColFaceClick(clientX, clientY) {
        const p = selectedIdx >= 0 ? PARTS[selectedIdx] : null;
        const m = (p && p.meshId) ? SCENE.meshes[p.meshId] : null;
        if (!p || !m || !m.isUnpackedSm || activeCol === -1) return false;
        const ray = screenToWorldRay(clientX, clientY);
        const lOrig = transformPt(p._invWorldGl, ray.orig);
        const lDir = transformDir(p._invWorldGl, ray.dir);

        const colIndices = activeCol === "all" ? m.cols.map((_, ci) => ci) : [Number(activeCol)];
        let bestT = Infinity, hitCol = -1, hitFace = -1;
        for (const ci of colIndices) {
            const c = m.cols[ci];
            if (!c) continue;
            const cp = c._pos, idx = c._idx, mids = c._matIds;
            const triCount = Math.floor(idx.length / 3);
            for (let f = 0; f < triCount; f++) {
                const mid = mids && f < mids.length ? mids[f] : 0;
                if (hiddenColMatIds.has(mid)) continue;
                const i0 = idx[f*3]*3, i1 = idx[f*3+1]*3, i2 = idx[f*3+2]*3;
                const t = rayTriIntersect(lOrig, lDir, [cp[i0],cp[i0+1],-cp[i0+2]], [cp[i1],cp[i1+1],-cp[i1+2]], [cp[i2],cp[i2+1],-cp[i2+2]]);
                if (t > 0 && t < bestT) { bestT = t; hitCol = ci; hitFace = f; }
            }
        }
        if (hitCol < 0 || hitFace < 0) return false;

        const key = hitCol + ":" + hitFace;
        if (!instantPaint) {
            const selSet = getSelectedFacesSet(p.meshId);
            if (selSet.has(key)) selSet.delete(key);
            else selSet.add(key);
            invalidateSelColBuf();
            requestRender();
            renderInspector();
            return true;
        }

        // Instant Paint mode: clicking paints with brush material (clicking again reverts to original)
        const c = m.cols[hitCol];
        const st = getColEditState(p.meshId);
        const curMat = c._matIds[hitFace];
        const origMat = st.orig[hitCol][hitFace];
        const nextMat = (curMat === paintTargetMatId && origMat !== paintTargetMatId) ? origMat : paintTargetMatId;
        applyMaterialToFaces(p.meshId, m, [key], nextMat);
        requestRender();
        renderInspector();
        return true;
    }

    // --- Render Loop ---
    let rafId = 0;
    function requestRender() {
        if (!rafId) rafId = requestAnimationFrame(render);
    }

    function drawLines(geo, mvp, colorRgba) {
        gl.useProgram(flatProg);
        const aPos = gl.getAttribLocation(flatProg, "aPos");
        gl.bindBuffer(gl.ARRAY_BUFFER, geo.buf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
        gl.uniformMatrix4fv(gl.getUniformLocation(flatProg, "uMvp"), false, mvp);
        gl.uniform4fv(gl.getUniformLocation(flatProg, "uColor"), colorRgba);
        gl.drawArrays(gl.LINES, 0, geo.count);
    }

    function drawFlatArray(buf, count, mode, mvp, colorRgba) {
        if (!buf || !count) return;
        gl.useProgram(flatProg);
        const aPos = gl.getAttribLocation(flatProg, "aPos");
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
        gl.uniformMatrix4fv(gl.getUniformLocation(flatProg, "uMvp"), false, mvp);
        gl.uniform4fv(gl.getUniformLocation(flatProg, "uColor"), colorRgba);
        gl.drawArrays(mode, 0, count);
    }

    function render() {
        rafId = 0;
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
        const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        gl.clearColor(0.11, 0.13, 0.16, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

        const povP = (povPartIdx >= 0 && PARTS[povPartIdx]) ? PARTS[povPartIdx] : null;
        const nearClip = povP ? 0.03 : Math.max(0.05, SCENE.radius * 0.01);
        const proj = m4Perspective(45 * Math.PI / 180, w / h, nearClip, Math.max(250, SCENE.radius * 40));
        let view;
        let eyePos;
        if (povP) {
            const fr = getPartPovFrame(povP);
            eyePos = fr.eye;
            view = m4LookAt(fr.eye, [fr.eye[0] + fr.fwd[0], fr.eye[1] + fr.fwd[1], fr.eye[2] + fr.fwd[2]], fr.up);
        } else {
            eyePos = getCamEye();
            view = m4LookAt(eyePos, cam.target, [0, 1, 0]);
        }
        const vp = m4Mul(proj, view);
        lastVpMat = vp;

        // 1. Grid & World Axes
        if (showGrid) drawLines(gridGeo, vp, [0.45, 0.5, 0.58, 0.25]);
        if (showAxes) {
            drawLines(axisX, vp, [0.95, 0.3, 0.3, 0.9]);
            drawLines(axisY, vp, [0.3, 0.9, 0.4, 0.9]);
            drawLines(axisZ, vp, [0.3, 0.6, 0.98, 0.9]);
        }
        if (showBBox) drawLines(sceneBBoxGeo, vp, [0.95, 0.78, 0.25, 0.7]);

        const selSubtree = selectedIdx >= 0 ? getSubtreeSet(selectedIdx) : new Set();
        const hasSubsetSel = !IS_SINGLE && selectedIdx >= 0 && selSubtree.size < PARTS.length;

        // 2. Visual LOD Meshes (2-pass: opaque & opaque-alpha pixels with depthWrite first, translucent glass/decals/dimmed second)
        if (activeLod >= 0) {
            // BF1942 left-handed -> WebGL right-handed negated Z, which flips triangle winding to CW!
            gl.frontFace(gl.CW);
            gl.cullFace(gl.BACK);
            gl.useProgram(meshProg);
            const aPos = gl.getAttribLocation(meshProg, "aPos");
            const aNorm = gl.getAttribLocation(meshProg, "aNorm");
            const aUv = gl.getAttribLocation(meshProg, "aUv");
            const uMvp = gl.getUniformLocation(meshProg, "uMvp");
            const uModel = gl.getUniformLocation(meshProg, "uModel");
            const uTexLoc = gl.getUniformLocation(meshProg, "uTex");
            const uEnvMapLoc = gl.getUniformLocation(meshProg, "uEnvMap");
            const uCamPos = gl.getUniformLocation(meshProg, "uCamPos");
            const uUseTex = gl.getUniformLocation(meshProg, "uUseTex");
            const uUseTexAlpha = gl.getUniformLocation(meshProg, "uUseTexAlpha");
            const uAlphaTest = gl.getUniformLocation(meshProg, "uAlphaTest");
            const uAlphaPass = gl.getUniformLocation(meshProg, "uAlphaPass");
            const uUseEnvmap = gl.getUniformLocation(meshProg, "uUseEnvmap");
            const uIsTransparent = gl.getUniformLocation(meshProg, "uIsTransparent");
            const uUseSpec = gl.getUniformLocation(meshProg, "uUseSpec");
            const uSpecColor = gl.getUniformLocation(meshProg, "uSpecColor");
            const uSpecPower = gl.getUniformLocation(meshProg, "uSpecPower");
            const uColor = gl.getUniformLocation(meshProg, "uColor");
            const uAlpha = gl.getUniformLocation(meshProg, "uAlpha");
            const uTint = gl.getUniformLocation(meshProg, "uTint");
            const uTintAmt = gl.getUniformLocation(meshProg, "uTintAmt");
            const uLighting = gl.getUniformLocation(meshProg, "uLighting");
            gl.uniform1i(uTexLoc, 0);
            gl.uniform1i(uEnvMapLoc, 1);
            gl.uniform3fv(uCamPos, eyePos);
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_CUBE_MAP, envCubeTex);
            gl.activeTexture(gl.TEXTURE0);
            gl.enableVertexAttribArray(aPos);
            gl.enableVertexAttribArray(aNorm);
            gl.enableVertexAttribArray(aUv);

            const drawOrder = [];
            for (let i = 0; i < PARTS.length; i++) drawOrder.push(i);
            if (hasSubsetSel && dimOthers) {
                drawOrder.sort((a, b) => {
                    const sa = selSubtree.has(a) ? 0 : 1;
                    const sb = selSubtree.has(b) ? 0 : 1;
                    return sa !== sb ? sa - sb : a - b;
                });
            }

            const opaqueDraws = [];
            const translucentDraws = [];

            for (const i of drawOrder) {
                const p = PARTS[i];
                if (!isPartRendered(p) || !p.meshId) continue;
                const m = SCENE.meshes[p.meshId];
                if (!m || !m.lods || m.lods.length === 0) continue;
                const isSel = (i === selectedIdx);
                const inSel = selSubtree.has(i);
                const isHov = (i === hoveredIdx);
                if (soloSelected && selectedIdx >= 0 && !inSel) continue;
                const isDimmed = Boolean(hasSubsetSel && dimOthers && !inSel && !isHov);

                const lod = m.lods[Math.min(activeLod, m.lods.length - 1)];
                const mvp = m4Mul(vp, p.worldMatrixGl);

                for (const mat of (lod.materials || [])) {
                    const mk = String(mat.name || "").toLowerCase();
                    const rs = (m.rsMaterials && m.rsMaterials[mk]) || {};
                    const alphaTest = Number(rs.alphaTestRef) || 0;
                    // BF1942 invisible material convention ('alphaTestRef 1;')
                    if (alphaTest >= 0.999) continue;

                    const diff = Array.isArray(rs.diffuse) && rs.diffuse.length >= 3 ? rs.diffuse : [0.78, 0.8, 0.84];
                    const texKey = rs.textureKey || "";
                    const hasTex = Boolean(showTextures && texKey && glTextures[texKey]);
                    const isMatHov = (isSel && hoveredMatKey && hoveredMatKey === mk);
                    const isTransparent = Boolean(rs.transparent);
                    const wantsDepthWrite = (rs.depthWrite !== false);
                    const srcFactor = isTransparent ? glBlendFactor(rs.blendSrc, gl.SRC_ALPHA) : gl.SRC_ALPHA;
                    const dstFactor = isTransparent ? glBlendFactor(rs.blendDest, gl.ONE_MINUS_SRC_ALPHA) : gl.ONE_MINUS_SRC_ALPHA;
                    const isCustomBlend = isTransparent && (srcFactor !== gl.SRC_ALPHA || dstFactor !== gl.ONE_MINUS_SRC_ALPHA);

                    let alpha = (isTransparent && !hasTex) ? 0.65 : 1.0;
                    if (isDimmed) alpha *= 0.34;
                    if (activeCol !== -1 && !colXray) alpha *= 0.35;

                    let tint = [0, 0, 0], tintAmt = 0.0;
                    if (isMatHov) { tint = [1.0, 0.72, 0.15]; tintAmt = 0.45; }
                    else if (isHov) { tint = [1.0, 0.68, 0.12]; tintAmt = 0.38; }
                    else if (!IS_SINGLE && isSel && selectedIdx > 0) { tint = [0.22, 0.72, 1.0]; tintAmt = 0.18; }

                    const item = {
                        p, mat, rs, mvp, diff, texKey, hasTex, alphaTest, alpha,
                        tint, tintAmt, srcFactor, dstFactor,
                        useTexAlpha: isTransparent && hasTex
                    };

                    const globallyTranslucent = isDimmed || alpha < 0.99;
                    if (!isTransparent && !globallyTranslucent) {
                        // Pure opaque or alpha-cutout material (texture alpha is NOT opacity unless alphaTestRef > 0!)
                        opaqueDraws.push(Object.assign({ alphaPass: 0.0, depthWrite: wantsDepthWrite }, item));
                    } else if (isTransparent && hasTex && wantsDepthWrite && !isCustomBlend && !globallyTranslucent) {
                        // Mixed opaque+glass texture (e.g. BactaTank): render opaque pixels (a>=0.95) with depthWrite first,
                        // then translucent glass pixels (a<0.95) with depthWrite=false so opaque metal never turns see-through!
                        opaqueDraws.push(Object.assign({ alphaPass: 1.0, depthWrite: true }, item));
                        translucentDraws.push(Object.assign({ alphaPass: 2.0, depthWrite: false }, item));
                    } else {
                        // Pure translucent, additive glow, depthWrite false, or dimmed part
                        translucentDraws.push(Object.assign({ alphaPass: 0.0, depthWrite: false }, item));
                    }
                }
            }

            const execMeshDraw = (d) => {
                gl.uniformMatrix4fv(uMvp, false, d.mvp);
                gl.uniformMatrix4fv(uModel, false, d.p.worldMatrixGl);
                gl.uniform1f(uUseTex, d.hasTex ? 1.0 : 0.0);
                gl.uniform1f(uUseTexAlpha, d.useTexAlpha ? 1.0 : 0.0);
                gl.uniform1f(uAlphaTest, d.alphaTest);
                gl.uniform1f(uAlphaPass, d.alphaPass);
                const useEnv = Boolean(activeEnvmapId !== "off" && d.rs.envmap);
                gl.uniform1f(uUseEnvmap, useEnv ? 1.0 : 0.0);
                gl.uniform1f(uIsTransparent, d.rs.transparent ? 1.0 : 0.0);
                const specArr = Array.isArray(d.rs.specular) && d.rs.specular.length >= 3 ? d.rs.specular : [0.2, 0.2, 0.2];
                const useSpec = Boolean(d.rs.lightingSpecular && d.rs.lighting !== false);
                gl.uniform1f(uUseSpec, useSpec ? 1.0 : 0.0);
                gl.uniform3fv(uSpecColor, specArr);
                gl.uniform1f(uSpecPower, Number(d.rs.specularPower) || 12.5);
                if (d.hasTex) {
                    gl.activeTexture(gl.TEXTURE0);
                    gl.bindTexture(gl.TEXTURE_2D, glTextures[d.texKey]);
                }
                gl.uniform3fv(uColor, d.diff);
                gl.uniform1f(uLighting, d.rs.lighting === false ? 0.0 : 1.0);
                gl.uniform1f(uAlpha, d.alpha);
                gl.uniform3fv(uTint, d.tint);
                gl.uniform1f(uTintAmt, d.tintAmt);

                if (d.rs.twosided) gl.disable(gl.CULL_FACE);
                else gl.enable(gl.CULL_FACE);
                gl.depthMask(d.depthWrite);
                gl.blendFunc(d.srcFactor, d.dstFactor);

                gl.bindBuffer(gl.ARRAY_BUFFER, d.mat._posBuf);
                gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
                gl.bindBuffer(gl.ARRAY_BUFFER, d.mat._normBuf);
                gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, 0, 0);
                gl.bindBuffer(gl.ARRAY_BUFFER, d.mat._uvBuf);
                gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

                if (showWireframe) {
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, d.mat._wireBuf);
                    gl.drawElements(gl.LINES, d.mat._wireCount, d.mat._idxType, 0);
                } else {
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, d.mat._idxBuf);
                    gl.drawElements(gl.TRIANGLES, d.mat._idxCount, d.mat._idxType, 0);
                }
            };

            for (const d of opaqueDraws) execMeshDraw(d);
            for (const d of translucentDraws) execMeshDraw(d);

            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            gl.depthMask(true);
            gl.disable(gl.CULL_FACE);
        }

        // 3. Collision Meshes (opaque or transparent + crisp wireframe edges + selected-face highlight!)
        if (activeCol !== -1) {
            const aPos = gl.getAttribLocation(colProg, "aPos");
            const aNorm = gl.getAttribLocation(colProg, "aNorm");
            const uMvp = gl.getUniformLocation(colProg, "uMvp");
            const uModel = gl.getUniformLocation(colProg, "uModel");
            const uColor = gl.getUniformLocation(colProg, "uColor");

            if (colXray) gl.disable(gl.DEPTH_TEST);
            gl.disable(gl.CULL_FACE);

            const colDrawOrder = [];
            for (let i = 0; i < PARTS.length; i++) colDrawOrder.push(i);
            if (hasSubsetSel && dimOthers) {
                colDrawOrder.sort((a, b) => {
                    const sa = selSubtree.has(a) ? 0 : 1;
                    const sb = selSubtree.has(b) ? 0 : 1;
                    return sa !== sb ? sa - sb : a - b;
                });
            }

            const isColTranslucent = Boolean(colTransparent || colXray);
            for (const i of colDrawOrder) {
                const p = PARTS[i];
                if (!isPartRendered(p) || !p.meshId) continue;
                const inSel = selSubtree.has(i);
                if (soloSelected && selectedIdx >= 0 && !inSel) continue;
                const m = SCENE.meshes[p.meshId];
                if (!m || !m.cols || m.cols.length === 0) continue;
                const isDimmed = Boolean(hasSubsetSel && dimOthers && !inSel && i !== hoveredIdx);

                const colIndices = activeCol === "all" ? m.cols.map((_, ci) => ci) : [Number(activeCol)];
                const mvp = m4Mul(vp, p.worldMatrixGl);

                // 3a. Solid / Transparent COL faces (with polygon offset when wireframe is enabled to avoid z-fighting)
                gl.useProgram(colProg);
                gl.enableVertexAttribArray(aPos);
                gl.enableVertexAttribArray(aNorm);
                gl.uniformMatrix4fv(uMvp, false, mvp);
                gl.uniformMatrix4fv(uModel, false, p.worldMatrixGl);
                if (colWireframe) {
                    gl.enable(gl.POLYGON_OFFSET_FILL);
                    gl.polygonOffset(1.0, 1.0);
                }
                gl.depthMask(!isColTranslucent && !isDimmed);

                for (const ci of colIndices) {
                    const c = m.cols[ci];
                    if (!c || !c._groups) continue;
                    for (const g of c._groups) {
                        if (hiddenColMatIds.has(g.matId)) continue;
                        let alpha = isColTranslucent ? 0.52 : 1.0;
                        if (isDimmed) alpha *= 0.28;
                        gl.uniform4f(uColor, g.color[0], g.color[1], g.color[2], alpha);
                        gl.bindBuffer(gl.ARRAY_BUFFER, g.posBuf);
                        gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 0, 0);
                        gl.bindBuffer(gl.ARRAY_BUFFER, g.normBuf);
                        gl.vertexAttribPointer(aNorm, 3, gl.FLOAT, false, 0, 0);
                        gl.drawArrays(gl.TRIANGLES, 0, g.vertCount);
                    }
                }
                if (colWireframe) gl.disable(gl.POLYGON_OFFSET_FILL);

                // 3b. Collision wireframe edges overlay (default ON)
                if (colWireframe) {
                    gl.depthMask(false);
                    const wireAlpha = isDimmed ? 0.18 : (isColTranslucent ? 0.62 : 0.78);
                    for (const ci of colIndices) {
                        const c = m.cols[ci];
                        if (!c || !c._groups) continue;
                        for (const g of c._groups) {
                            if (hiddenColMatIds.has(g.matId) || !g.wireBuf) continue;
                            drawFlatArray(g.wireBuf, g.wireVertCount, gl.LINES, mvp, [0.05, 0.07, 0.1, wireAlpha]);
                        }
                    }
                }

                // 3c. Selected COL face highlight overlay (for selected part)
                if (i === selectedIdx) {
                    ensureSelColBuffers(p.meshId, m, colIndices);
                    if (selColTriCount > 0) {
                        gl.depthMask(false);
                        gl.enable(gl.POLYGON_OFFSET_FILL);
                        gl.polygonOffset(-1.0, -1.0);
                        drawFlatArray(selColTriBuf, selColTriCount, gl.TRIANGLES, mvp, [1.0, 0.88, 0.18, 0.58]);
                        gl.disable(gl.POLYGON_OFFSET_FILL);
                        drawFlatArray(selColLineBuf, selColLineCount, gl.LINES, mvp, [1.0, 0.98, 0.65, 1.0]);
                    }
                }
            }
            gl.depthMask(true);
            gl.enable(gl.DEPTH_TEST);
        }

        // 4. Helpers (EntryPoint spheres, Cameras, Seats, Weapons, Engines — semi-transparent by default, 1.0 opacity when selected!)
        if (showHelpers && !IS_SINGLE) {
            gl.disable(gl.DEPTH_TEST);
            const helperColors = {
                entrypoint: [0.22, 0.85, 0.98],
                camera: [0.98, 0.82, 0.22],
                seat: [0.34, 0.92, 0.48],
                weapon: [0.98, 0.35, 0.35],
                engine: [0.8, 0.48, 0.98]
            };
            // Draw unselected helpers first, hovered/selected helpers last on top!
            const helperOrder = [];
            for (let i = 0; i < PARTS.length; i++) {
                const p = PARTS[i];
                if (isPartRendered(p) && p.helperKind) helperOrder.push(i);
            }
            helperOrder.sort((a, b) => {
                const sa = a === selectedIdx ? 2 : (a === hoveredIdx ? 1 : 0);
                const sb = b === selectedIdx ? 2 : (b === hoveredIdx ? 1 : 0);
                return sa - sb;
            });
            for (const i of helperOrder) {
                if (i === povPartIdx) continue; // Hide the active Camera helper's own frustum while looking through it
                const p = PARTS[i];
                const inSel = selSubtree.has(i);
                if (soloSelected && selectedIdx >= 0 && !inSel) continue;
                const isSel = (i === selectedIdx);
                const isHov = (i === hoveredIdx);
                const kindCol = helperColors[p.helperKind] || [0.8, 0.8, 0.8];
                const baseCol = isHov ? [1.0, 0.74, 0.14] : (isSel ? [1.0, 1.0, 1.0] : kindCol);

                if (p.helperKind === "entrypoint") {
                    // Outer EntryPoint radius sphere (softly translucent when unselected, crisp when selected)
                    const s = Math.max(0.2, p.entryRadius || 1.5);
                    const sphereAlpha = isSel ? 0.95 : (isHov ? 0.85 : (hasSubsetSel && inSel ? 0.42 : 0.24));
                    const scaleM = new Float32Array([s,0,0,0, 0,s,0,0, 0,0,s,0, 0,0,0,1]);
                    drawLines(sphereGeo, m4Mul(vp, m4Mul(p.worldMatrixGl, scaleM)), [baseCol[0], baseCol[1], baseCol[2], sphereAlpha]);

                    // Always render the center origin diamond so EntryPoint position is visible even when unselected
                    const cs = isSel ? 0.25 : 0.19;
                    const diamondAlpha = isSel ? 1.0 : (isHov ? 0.95 : (hasSubsetSel && inSel ? 0.78 : 0.58));
                    const cScale = new Float32Array([cs,0,0,0, 0,cs,0,0, 0,0,cs,0, 0,0,0,1]);
                    const dCol = isSel ? [0.22, 0.9, 1.0] : baseCol;
                    drawLines(diamondGeo, m4Mul(vp, m4Mul(p.worldMatrixGl, cScale)), [dCol[0], dCol[1], dCol[2], diamondAlpha]);
                } else {
                    // Camera (frustum) & Seat/Weapon/Engine (forward arrow + up-fin) + center diamond
                    const s = isSel ? 0.26 : 0.2;
                    const alpha = isSel ? 1.0 : (isHov ? 0.95 : (hasSubsetSel && inSel ? 0.72 : 0.42));
                    const scaleM = new Float32Array([s,0,0,0, 0,s,0,0, 0,0,s,0, 0,0,0,1]);
                    const mvp = m4Mul(vp, m4Mul(p.worldMatrixGl, scaleM));
                    drawLines(diamondGeo, mvp, [baseCol[0], baseCol[1], baseCol[2], alpha]);
                    const orientGeo = p.helperKind === "camera" ? camFrustumGeo : dirArrowGeo;
                    const oCol = isSel ? kindCol : baseCol;
                    const oAlpha = isSel ? 1.0 : Math.min(1.0, alpha + 0.12);
                    drawLines(orientGeo, mvp, [oCol[0], oCol[1], oCol[2], oAlpha]);
                }
            }
            gl.enable(gl.DEPTH_TEST);
        }

        // Update HUD info
        const selP = selectedIdx >= 0 ? PARTS[selectedIdx] : null;
        const d = SCENE.dimensions || [0,0,0];
        let hudTxt = "Size: " + d[0].toFixed(2) + " × " + d[1].toFixed(2) + " × " + d[2].toFixed(2) + " m";
        if (povP) hudTxt += "  |  📷 POV: " + povP.name + " (Drag/Wheel/Esc to exit)";
        else if (selP && !IS_SINGLE) hudTxt += "  |  Selected: " + selP.name + " (" + selP.type + ")";
        if (paintMode) {
            const selCnt = (selP && selP.meshId && selectedColFaces.get(selP.meshId)) ? selectedColFaces.get(selP.meshId).size : 0;
            hudTxt += instantPaint
                ? ("  |  🖌 INSTANT PAINT (Mat #" + paintTargetMatId + ")")
                : ("  |  🖌 FACE SELECT (" + selCnt + " selected · click faces to toggle)");
        }
        document.getElementById("hud-info").textContent = hudTxt;
    }

    // --- Left Unified Hierarchy Tree (Parts AND Helpers in true parent-child hierarchy!) ---
    function renderTree() {
        if (IS_SINGLE) return;
        const container = document.getElementById("tree-scroll");
        if (!container) return;
        const filterQ = (document.getElementById("tree-filter").value || "").trim().toLowerCase();

        document.querySelectorAll("[data-tree-kind]").forEach((b) => {
            b.classList.toggle("active", b.dataset.treeKind === treeKindFilter);
        });

        let meshCount = 0;
        let helperCount = 0;
        const eligible = [];
        for (let i = 0; i < PARTS.length; i++) {
            const p = PARTS[i];
            if (!showExtras && p.isExtra) continue;
            if (p.meshId) meshCount++;
            if (p.helperKind) helperCount++;
            eligible.push(p);
        }
        document.getElementById("tree-counts").textContent = meshCount + " meshes · " + helperCount + " helpers";

        // Determine which nodes match filter / kind chip (preserving ancestors so hierarchy stays intact!)
        const directMatch = new Set();
        for (const p of eligible) {
            const isHelperOnly = Boolean(p.helperKind && !p.meshId);
            if (treeKindFilter === "meshes" && isHelperOnly) continue;
            if (treeKindFilter === "helpers" && !p.helperKind) continue;
            if (filterQ && !p.name.toLowerCase().includes(filterQ) && !p.type.toLowerCase().includes(filterQ)) continue;
            directMatch.add(p._idx);
        }
        const shownSet = new Set(directMatch);
        if (filterQ || treeKindFilter !== "all") {
            for (const idx of directMatch) {
                let par = parentIdxOf[idx];
                while (par >= 0) {
                    if (showExtras || !PARTS[par].isExtra) shownSet.add(par);
                    par = parentIdxOf[par];
                }
            }
        }

        const isHiddenByCollapse = (idx) => {
            if (filterQ) return false;
            let cur = parentIdxOf[idx];
            while (cur >= 0) {
                if (collapsedNodes.has(PARTS[cur].key + ":" + cur)) return true;
                cur = parentIdxOf[cur];
            }
            return false;
        };

        const visibleSet = new Set();
        for (const p of eligible) {
            if (shownSet.has(p._idx) && !isHiddenByCollapse(p._idx)) {
                visibleSet.add(p._idx);
            }
        }

        container.innerHTML = "";
        const secHdr = document.createElement("div");
        secHdr.className = "sec-hdr";
        secHdr.textContent = (treeSectionCollapsed ? "▸ " : "▾ ") + "Vehicle / Entity Tree (" + visibleSet.size + ")";
        secHdr.addEventListener("click", () => {
            treeSectionCollapsed = !treeSectionCollapsed;
            persistUiState();
            renderTree();
        });
        container.appendChild(secHdr);

        const secBody = document.createElement("div");
        secBody.className = "sec-body" + (treeSectionCollapsed ? " collapsed" : "");
        container.appendChild(secBody);

        const hColors = { entrypoint: "#38bdf8", camera: "#facc15", seat: "#4ade80", weapon: "#f87171", engine: "#c084fc" };

        for (const p of eligible) {
            if (!visibleSet.has(p._idx)) continue;
            const row = document.createElement("div");
            row.className = "tree-row" + (p._idx === selectedIdx ? " selected" : "") + (!p._visible ? " hidden-part" : "");
            row.dataset.idx = String(p._idx);

            // Real tree connector lines for BOTH mesh parts AND helpers!
            if (p.depth > 0) {
                const guides = document.createElement("span");
                guides.className = "tree-guides";
                const ancChain = [];
                let a = p._idx;
                while (parentIdxOf[a] >= 0) { ancChain.unshift(a); a = parentIdxOf[a]; }
                for (let g = 0; g < ancChain.length; g++) {
                    const nodeIdx = ancChain[g];
                    const par = parentIdxOf[nodeIdx];
                    const sibs = childrenOf[par].filter((ci) => visibleSet.has(ci));
                    const isLast = sibs[sibs.length - 1] === nodeIdx;
                    const cell = document.createElement("span");
                    if (g === ancChain.length - 1) {
                        cell.className = "tg-cell " + (isLast ? "tg-last" : "tg-branch");
                    } else {
                        cell.className = "tg-cell" + (isLast ? "" : " tg-line");
                    }
                    guides.appendChild(cell);
                }
                row.appendChild(guides);
            }

            const hasKids = childrenOf[p._idx].some((ci) => shownSet.has(ci));
            const twisty = document.createElement("span");
            twisty.className = "twisty";
            const nodeKey = p.key + ":" + p._idx;
            if (hasKids && !filterQ) {
                twisty.textContent = collapsedNodes.has(nodeKey) ? "▸" : "▾";
                twisty.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    if (collapsedNodes.has(nodeKey)) collapsedNodes.delete(nodeKey);
                    else collapsedNodes.add(nodeKey);
                    persistUiState();
                    renderTree();
                });
            }
            row.appendChild(twisty);

            const dot = document.createElement("span");
            dot.className = "part-dot";
            dot.style.background = p.helperKind ? (hColors[p.helperKind] || "#cbd5e1") : (p.meshId ? "#38bdf8" : "#94a3b8");
            row.appendChild(dot);

            const nm = document.createElement("span");
            nm.className = "part-name";
            nm.textContent = p.name;
            nm.title = p.name + " (" + p.type + ")" + (p.meshName ? " · " + p.meshName : "");
            row.appendChild(nm);

            if (p.helperKind) {
                const tag = document.createElement("span");
                tag.className = "part-tag";
                tag.textContent = p.helperKind === "entrypoint" ? ("r=" + p.entryRadius.toFixed(1) + "m") : p.helperKind;
                row.appendChild(tag);
            } else if (p.meshId) {
                const tag = document.createElement("span");
                tag.className = "part-tag";
                tag.textContent = ".sm";
                row.appendChild(tag);
            }

            const eye = document.createElement("button");
            eye.className = "eye-btn";
            eye.textContent = p._visible ? "👁" : "⊘";
            eye.title = p._visible ? "Hide node" : "Show node";
            eye.addEventListener("click", (ev) => {
                ev.stopPropagation();
                p._visible = !p._visible;
                renderTree();
                requestRender();
            });
            row.appendChild(eye);

            row.addEventListener("mouseenter", () => { hoveredIdx = p._idx; requestRender(); });
            row.addEventListener("mouseleave", () => { if (hoveredIdx === p._idx) { hoveredIdx = -1; requestRender(); } });
            row.addEventListener("click", () => selectPart(p._idx));
            row.addEventListener("dblclick", (ev) => { ev.stopPropagation(); selectPart(p._idx); focusSelectedPart(); });
            secBody.appendChild(row);
        }
    }

    function selectPart(idx) {
        selectedIdx = idx;
        hoveredMatKey = "";
        // Update selection highlight in-place (never destroy/rebuild tree DOM on click #1, which breaks dblclick!)
        document.querySelectorAll(".tree-row.selected").forEach((el) => el.classList.remove("selected"));
        const selRow = document.querySelector('.tree-row[data-idx="' + idx + '"]');
        if (selRow) {
            selRow.classList.add("selected");
            selRow.scrollIntoView({ block: "nearest" });
        }
        persistUiState(true);
        renderInspector();
        requestRender();
    }

    // --- Drag-Scrubber Helper (Blender/Unity-style horizontal drag on axis labels!) ---
    function attachScrubber(labelEl, inputEl, step, onChange) {
        labelEl.addEventListener("mousedown", (e) => {
            e.preventDefault();
            const startX = e.clientX;
            const startVal = parseFloat(inputEl.value) || 0;
            const onMove = (ev) => {
                const fine = ev.shiftKey ? 0.1 : 1.0;
                const next = startVal + (ev.clientX - startX) * step * fine;
                inputEl.value = Number(next.toFixed(3)).toString();
                onChange(parseFloat(inputEl.value) || 0);
            };
            const onUp = () => {
                window.removeEventListener("mousemove", onMove);
                window.removeEventListener("mouseup", onUp);
            };
            window.addEventListener("mousemove", onMove);
            window.addEventListener("mouseup", onUp);
        });
    }

    // --- Unified Right Inspector (Transform / Materials / Collision) ---
    function renderInspector() {
        const host = document.getElementById("insp-scroll");
        if (!host) return;
        host.innerHTML = "";
        const p = selectedIdx >= 0 ? PARTS[selectedIdx] : null;
        const m = (p && p.meshId) ? SCENE.meshes[p.meshId] : null;

        // Tab buttons active sync
        document.querySelectorAll(".tab-btn").forEach((b) => {
            b.classList.toggle("active", b.dataset.tab === activeTab);
        });

        if (activeTab === "transform" && !IS_SINGLE) {
            if (!p) { host.innerHTML = '<div class="hint">Select a part or helper in the tree or 3D viewport.</div>'; return; }
            const card = document.createElement("div");
            card.className = "card";
            card.innerHTML =
                '<div class="card-hdr"><span>' + escapeHtmlLocal(p.name) + '</span><span class="part-tag">' + escapeHtmlLocal(p.type) + '</span></div>' +
                (p.parentName ? '<div class="kv-row"><span class="kv-lbl">Parent</span><span>' + escapeHtmlLocal(p.parentName) + '</span></div>' : '') +
                (p.meshName ? '<div class="kv-row"><span class="kv-lbl">Mesh</span><span>' + escapeHtmlLocal(p.meshName) + '</span></div>' : '') +
                '<div class="kv-row"><span class="kv-lbl">World (BF)</span><span id="world-readout" style="font-family:monospace">' +
                fmt3(p._worldBf[12]) + ' / ' + fmt3(p._worldBf[13]) + ' / ' + fmt3(p._worldBf[14]) + '</span></div>';

            const cardActions = document.createElement("div");
            cardActions.className = "btn-row";
            if (p.helperKind === "camera") {
                const inPov = (povPartIdx === p._idx);
                const povBtn = document.createElement("button");
                povBtn.className = "btn btn-sm " + (inPov ? "btn-warn active" : "btn-accent");
                povBtn.textContent = inPov ? "Exit Camera POV" : "📷 View from Camera POV";
                povBtn.title = "Snap viewport to this Camera's exact position and orientation (or double-click camera)";
                povBtn.addEventListener("click", () => {
                    if (inPov) exitCameraPov(true);
                    else enterCameraPov(p._idx);
                });
                cardActions.appendChild(povBtn);
            }
            if (p.loc) {
                const openBtn = document.createElement("button");
                openBtn.className = "btn btn-sm";
                openBtn.textContent = "Open .con Definition";
                openBtn.addEventListener("click", () => vscode.postMessage(Object.assign({ type: "openSymbol" }, p.loc)));
                cardActions.appendChild(openBtn);
            }
            if (cardActions.children.length > 0) card.appendChild(cardActions);
            host.appendChild(card);

            // Transform scrubbers (Position & Rotation)
            const tCard = document.createElement("div");
            tCard.className = "card";
            tCard.innerHTML = '<div class="card-hdr"><span>Local Transform</span><span class="hint">Drag X/Y/Z labels</span></div>';
            const disabled = !p.canEditTransform && !p.canEditEntryRadius;
            const makeVec3 = (title, arr, step, isRot) => {
                const lbl = document.createElement("div");
                lbl.className = "kv-lbl";
                lbl.textContent = title;
                tCard.appendChild(lbl);
                const grid = document.createElement("div");
                grid.className = "vec3-grid";
                const axNames = isRot ? ["Y", "P", "R"] : ["X", "Y", "Z"];
                const axCls = ["ax-x", "ax-y", "ax-z"];
                const inps = [];
                for (let k = 0; k < 3; k++) {
                    const wrap = document.createElement("div");
                    wrap.className = "scrub-wrap";
                    const sl = document.createElement("span");
                    sl.className = "scrub-lbl " + axCls[k];
                    sl.textContent = axNames[k];
                    sl.title = "Click & drag left/right (Shift for fine)";
                    const inp = document.createElement("input");
                    inp.className = "scrub-inp";
                    inp.type = "number";
                    inp.step = String(step);
                    inp.value = Number((arr[k] || 0).toFixed(3)).toString();
                    const onVal = (v) => {
                        arr[k] = v;
                        recomputeWorldMatrices();
                        const wr = document.getElementById("world-readout");
                        if (wr) wr.textContent = fmt3(p._worldBf[12]) + " / " + fmt3(p._worldBf[13]) + " / " + fmt3(p._worldBf[14]);
                        requestRender();
                    };
                    inp.addEventListener("input", () => onVal(parseFloat(inp.value) || 0));
                    attachScrubber(sl, inp, step, onVal);
                    wrap.appendChild(sl);
                    wrap.appendChild(inp);
                    grid.appendChild(wrap);
                    inps.push(inp);
                }
                tCard.appendChild(grid);
                return inps;
            };
            const posInps = makeVec3("Position (m)", p.pos, 0.02, false);
            const rotInps = makeVec3("Rotation (Yaw/Pitch/Roll °)", p.rot, 0.5, true);

            let radInp = null;
            if (p.helperKind === "entrypoint") {
                const rLbl = document.createElement("div");
                rLbl.className = "kv-lbl";
                rLbl.textContent = "EntryRadius (m)";
                tCard.appendChild(rLbl);
                const wrap = document.createElement("div");
                wrap.className = "scrub-wrap";
                const sl = document.createElement("span");
                sl.className = "scrub-lbl ax-z";
                sl.textContent = "R";
                radInp = document.createElement("input");
                radInp.className = "scrub-inp";
                radInp.type = "number";
                radInp.step = "0.1";
                radInp.value = Number((p.entryRadius || 1.5).toFixed(2)).toString();
                const onRad = (v) => { p.entryRadius = Math.max(0.1, v); requestRender(); };
                radInp.addEventListener("input", () => onRad(parseFloat(radInp.value) || 1.5));
                attachScrubber(sl, radInp, 0.05, onRad);
                wrap.appendChild(sl);
                wrap.appendChild(radInp);
                tCard.appendChild(wrap);
            }

            const btnRow = document.createElement("div");
            btnRow.className = "btn-row";
            const resetBtn = document.createElement("button");
            resetBtn.className = "btn btn-sm";
            resetBtn.textContent = "Reset";
            resetBtn.addEventListener("click", () => {
                p.pos = p._origPos.slice();
                p.rot = p._origRot.slice();
                p.entryRadius = p._origEntryRadius;
                for (let k = 0; k < 3; k++) { posInps[k].value = p.pos[k]; rotInps[k].value = p.rot[k]; }
                if (radInp) radInp.value = p.entryRadius;
                recomputeWorldMatrices();
                requestRender();
            });
            btnRow.appendChild(resetBtn);

            if (!disabled) {
                const saveBtn = document.createElement("button");
                saveBtn.className = "btn btn-sm btn-accent";
                saveBtn.textContent = "Save to .con";
                saveBtn.addEventListener("click", () => {
                    vscode.postMessage({
                        type: "applyConTransform",
                        partIdx: p._idx,
                        canEditTransform: p.canEditTransform,
                        canEditEntryRadius: p.canEditEntryRadius,
                        parentName: p.parentName,
                        childName: p.name,
                        parentAbsPaths: p.parentAbsPaths,
                        occurrenceIdx: p.occurrenceIdx,
                        selfAbsPath: p.selfAbsPath,
                        pos: p.pos,
                        rot: p.rot,
                        entryRadius: p.entryRadius
                    });
                });
                btnRow.appendChild(saveBtn);
            } else {
                const note = document.createElement("span");
                note.className = "hint";
                note.textContent = p.depth === 0 ? "Root part (live preview only)" : "Packed .rfa (live preview only)";
                btnRow.appendChild(note);
            }
            tCard.appendChild(btnRow);
            const stDiv = document.createElement("div");
            stDiv.className = "status-msg";
            stDiv.id = "con-status";
            tCard.appendChild(stDiv);
            host.appendChild(tCard);
            return;
        }

        if (activeTab === "materials") {
            if (!m) {
                host.innerHTML = '<div class="hint">Selected node has no <code>.sm</code> mesh. Click any <code>.sm</code> part in the tree or 3D viewport to inspect & edit its <code>.rs</code> materials.</div>';
                return;
            }
            const hdrCard = document.createElement("div");
            hdrCard.className = "card";
            hdrCard.innerHTML = '<div class="card-hdr"><span>' + escapeHtmlLocal(m.name) + '</span><span class="part-tag">' + (m.isUnpackedRs ? "Editable .rs" : "Read-only") + '</span></div>';
            if (m.rsPayload) {
                const openRsBtn = document.createElement("button");
                openRsBtn.className = "btn btn-sm";
                openRsBtn.textContent = "Open .rs Shader";
                openRsBtn.addEventListener("click", () => vscode.postMessage({ type: "openRs", rsPayload: m.rsPayload }));
                hdrCard.appendChild(openRsBtn);
            }
            host.appendChild(hdrCard);

            const lod = m.lods[Math.min(Math.max(0, activeLod), Math.max(0, m.lods.length - 1))];
            const mats = (lod && lod.materials) || [];
            if (mats.length === 0) {
                host.innerHTML += '<div class="hint">No surface materials on this LOD.</div>';
                return;
            }
            for (const sub of mats) {
                const mk = String(sub.name || "").toLowerCase();
                if (!m.rsMaterials[mk]) m.rsMaterials[mk] = { name: sub.name, lighting: true, diffuse: [1,1,1] };
                const rs = m.rsMaterials[mk];
                const origRs = (origRsByMesh[p.meshId] && origRsByMesh[p.meshId][mk]) || { name: sub.name, lighting: true, diffuse: [1,1,1] };

                const card = document.createElement("div");
                card.className = "card mat-card";
                card.addEventListener("mouseenter", () => { hoveredMatKey = mk; requestRender(); });
                card.addEventListener("mouseleave", () => { if (hoveredMatKey === mk) { hoveredMatKey = ""; requestRender(); } });

                const top = document.createElement("div");
                top.className = "card-hdr";
                const leftBox = document.createElement("div");
                leftBox.style.cssText = "display:flex;align-items:center;gap:6px;min-width:0;";
                const texUrl = rs.textureKey && SCENE.textures[rs.textureKey];
                if (texUrl) {
                    const img = document.createElement("img");
                    img.className = "tex-thumb";
                    img.src = texUrl;
                    leftBox.appendChild(img);
                }
                const titleBox = document.createElement("div");
                titleBox.style.minWidth = "0";
                titleBox.innerHTML = '<div style="overflow:hidden;text-overflow:ellipsis">' + escapeHtmlLocal(sub.name) + '</div><div class="hint">' + sub.numTriangles + ' tris · ' + sub.numVertices + ' verts</div>';
                leftBox.appendChild(titleBox);
                top.appendChild(leftBox);
                card.appendChild(top);

                // Texture path input
                const texInp = document.createElement("input");
                texInp.className = "rs-inp";
                texInp.value = rs.texture || "";
                texInp.placeholder = "texture/...";
                texInp.addEventListener("input", () => { rs.texture = texInp.value; });
                card.appendChild(texInp);

                // Diffuse color picker
                const diff = Array.isArray(rs.diffuse) && rs.diffuse.length >= 3 ? rs.diffuse : [1,1,1];
                const colorRow = document.createElement("div");
                colorRow.className = "kv-row";
                colorRow.style.marginTop = "5px";
                colorRow.innerHTML = '<span class="kv-lbl">materialDiffuse</span>';
                const colInp = document.createElement("input");
                colInp.type = "color";
                colInp.value = "#" + diff.slice(0,3).map((v) => Math.max(0, Math.min(255, Math.round(v*255))).toString(16).padStart(2, "0")).join("");
                colInp.addEventListener("input", () => {
                    const hex = colInp.value;
                    rs.diffuse = [parseInt(hex.slice(1,3),16)/255, parseInt(hex.slice(3,5),16)/255, parseInt(hex.slice(5,7),16)/255];
                    requestRender();
                });
                colorRow.appendChild(colInp);
                card.appendChild(colorRow);

                // Boolean flags
                const flags = document.createElement("div");
                flags.className = "mat-flags";
                for (const [fkey, flbl] of [["lighting","lighting"],["transparent","transparent"],["twosided","twosided"],["envmap","envmap"],["depthWrite","depthWrite"]]) {
                    const l = document.createElement("label");
                    const cb = document.createElement("input");
                    cb.type = "checkbox";
                    cb.checked = fkey === "lighting" || fkey === "depthWrite" ? (rs[fkey] !== false) : Boolean(rs[fkey]);
                    cb.addEventListener("change", () => { rs[fkey] = cb.checked; requestRender(); });
                    l.appendChild(cb);
                    l.appendChild(document.createTextNode(flbl));
                    flags.appendChild(l);
                }
                card.appendChild(flags);

                const bRow = document.createElement("div");
                bRow.className = "btn-row";
                const rstBtn = document.createElement("button");
                rstBtn.className = "btn btn-sm";
                rstBtn.textContent = "Reset";
                rstBtn.title = "Revert this material's .rs properties to loaded values";
                rstBtn.addEventListener("click", () => {
                    m.rsMaterials[mk] = JSON.parse(JSON.stringify(origRs));
                    requestRender();
                    renderInspector();
                });
                bRow.appendChild(rstBtn);

                if (m.isUnpackedRs) {
                    const svBtn = document.createElement("button");
                    svBtn.className = "btn btn-sm btn-accent";
                    svBtn.textContent = "Save to .rs";
                    svBtn.addEventListener("click", () => {
                        vscode.postMessage({
                            type: "saveRsMaterial",
                            rsPayload: m.rsPayload,
                            subshaderName: rs.name || sub.name,
                            updates: {
                                texture: rs.texture,
                                diffuse: rs.diffuse,
                                lighting: rs.lighting !== false,
                                transparent: Boolean(rs.transparent),
                                twosided: Boolean(rs.twosided),
                                envmap: Boolean(rs.envmap),
                                depthWrite: rs.depthWrite !== false
                            }
                        });
                    });
                    bRow.appendChild(svBtn);
                }
                card.appendChild(bRow);
                const st = document.createElement("div");
                st.className = "status-msg";
                st.dataset.rsStatus = (rs.name || sub.name).toLowerCase();
                card.appendChild(st);
                host.appendChild(card);
            }
            return;
        }

        // --- Tab 3: Collision (COL) — Strict Subtree Aggregation + Multi-Select Filter! ---
        const colCard = document.createElement("div");
        colCard.className = "card";

        // Strictly gather COL meshes belonging to the selected node AND its visible descendants.
        // Leaf helpers or empty ObjectTemplates with no mesh descendants cleanly report 0 COL meshes!
        const selSubtree = selectedIdx >= 0 ? getSubtreeSet(selectedIdx) : new Set();
        const hasDescendants = selSubtree.size > 1;
        const targetMeshes = [];
        const seenMid = new Set();
        for (const idx of selSubtree) {
            const part = PARTS[idx];
            if (!part || (!showExtras && part.isExtra) || (idx !== selectedIdx && !part._visible)) continue;
            if (!part.meshId || seenMid.has(part.meshId)) continue;
            const mm = SCENE.meshes[part.meshId];
            if (mm && mm.cols && mm.cols.length > 0) {
                seenMid.add(part.meshId);
                targetMeshes.push({ partIdx: idx, meshId: part.meshId, mesh: mm, label: part.name });
            }
        }

        const effectiveColLabel = activeCol === "all" ? "All COLs" : (activeCol >= 0 ? ("COL " + activeCol) : "COL 0");
        const agg = new Map(); // matId -> faceCount
        for (const tm of targetMeshes) {
            const cIndices = activeCol === "all"
                ? tm.mesh.cols.map((_, ci) => ci)
                : [activeCol >= 0 ? Number(activeCol) : 0];
            for (const ci of cIndices) {
                const c = tm.mesh.cols[ci];
                if (!c || !c._groups) continue;
                for (const g of c._groups) {
                    agg.set(g.matId, (agg.get(g.matId) || 0) + g.faces);
                }
            }
        }

        const isSingleSelfMesh = Boolean(m && targetMeshes.length === 1 && targetMeshes[0].meshId === p.meshId);
        const hdrTitle = isSingleSelfMesh
            ? ('Collision (' + escapeHtmlLocal(m.name) + ' · ' + effectiveColLabel + ')')
            : ('Collision (' + escapeHtmlLocal(p ? p.name : "Node") + (hasDescendants ? " subtree" : "") + ' · ' + effectiveColLabel + ')');
        const srcBadge = targetMeshes.length === 0
            ? "0 COLs"
            : (isSingleSelfMesh
                ? (m.isUnpackedSm ? "Unpacked · Editable" : "RFA · Read-only")
                : (targetMeshes.length + " .sm mesh" + (targetMeshes.length === 1 ? "" : "es")));
        colCard.innerHTML = '<div class="card-hdr"><span>' + hdrTitle + '</span><span class="part-tag">' + srcBadge + '</span></div>';

        if (targetMeshes.length === 0) {
            if (m) {
                colCard.innerHTML += '<div class="hint"><code>' + escapeHtmlLocal(m.name) + '</code>' +
                    (hasDescendants ? ' and its child parts contain' : ' contains') +
                    ' <b>0 collision meshes</b> (visual geometry only).</div>';
            } else {
                colCard.innerHTML += '<div class="hint">No collision meshes on <code>' + escapeHtmlLocal(p ? p.name : "this node") + '</code>' +
                    (hasDescendants ? ' or any of its visible children.' : ' (no <code>.sm</code> geometry attached).') + '</div>';
            }
            host.appendChild(colCard);
            return;
        }
        if (agg.size === 0) {
            colCard.innerHTML += '<div class="hint">No collision faces in <b>' + effectiveColLabel + '</b> for this ' +
                (hasDescendants ? 'subtree' : 'mesh') + '. Try switching the COL layer above.</div>';
            host.appendChild(colCard);
            return;
        }
        if (!isSingleSelfMesh && hasDescendants) {
            const subHint = document.createElement("div");
            subHint.className = "hint";
            subHint.style.marginBottom = "4px";
            subHint.textContent = m
                ? ("Aggregated from " + m.name + " + " + (targetMeshes.length - 1) + " child .sm mesh(es) underneath.")
                : ("Aggregated from " + targetMeshes.length + " child .sm mesh(es) in this subtree. Select a child .sm part to edit/paint its faces.");
            colCard.appendChild(subHint);
        }

        const quickRow = document.createElement("div");
        quickRow.className = "btn-row";
        quickRow.style.marginTop = "2px";
        if (activeCol === -1) {
            const showColBtn = document.createElement("button");
            showColBtn.className = "btn btn-sm btn-accent";
            showColBtn.textContent = "Show COL 0 in Viewport";
            showColBtn.addEventListener("click", () => setColMode(0));
            quickRow.appendChild(showColBtn);
        }
        const sortedIds = Array.from(agg.keys()).sort((a, b) => a - b);
        if (sortedIds.length > 1) {
            const allBtn = document.createElement("button");
            allBtn.className = "btn btn-sm";
            allBtn.textContent = "Show All";
            allBtn.addEventListener("click", () => { hiddenColMatIds.clear(); renderInspector(); requestRender(); });
            const noneBtn = document.createElement("button");
            noneBtn.className = "btn btn-sm";
            noneBtn.textContent = "Hide All";
            noneBtn.addEventListener("click", () => { for (const id of sortedIds) hiddenColMatIds.add(id); renderInspector(); requestRender(); });
            quickRow.appendChild(allBtn);
            quickRow.appendChild(noneBtn);
        }
        if (quickRow.children.length > 0) colCard.appendChild(quickRow);

        const hintPills = document.createElement("div");
        hintPills.className = "hint";
        hintPills.style.marginTop = "4px";
        hintPills.textContent = "Click pill: toggle visibility (multi-select) · Double-click: solo only";
        colCard.appendChild(hintPills);

        const pillsDiv = document.createElement("div");
        pillsDiv.className = "col-pills";
        const cmDefs = SCENE.collisionMaterials || {};
        for (const mid of sortedIds) {
            const cnt = agg.get(mid);
            const def = cmDefs[String(mid)];
            const isUndef = Object.keys(cmDefs).length > 0 && !def;
            const isHidden = hiddenColMatIds.has(mid);
            const pill = document.createElement("span");
            pill.className = "col-pill" + (isHidden ? " hidden-pill" : " active-pill") + (isUndef ? " undef-pill" : "");
            pill.title = (def ? def.name : "Undefined in Game.rfa") + " — click to toggle, double-click to solo (" + cnt + " face(s))";
            const sw = document.createElement("span");
            sw.className = "col-swatch";
            sw.style.background = rgbCss(getColColor(mid));
            pill.appendChild(sw);
            pill.appendChild(document.createTextNode("#" + mid + (def ? " " + def.name : "") + " (" + cnt + ")"));
            if (isUndef) {
                const u = document.createElement("span");
                u.className = "undef-tag";
                u.textContent = "⚠ undef";
                pill.appendChild(u);
            }
            const mb = document.createElement("button");
            mb.className = "mtx-btn";
            mb.textContent = "⊞";
            mb.title = "Open Material #" + mid + " in Material & Damage Matrix";
            mb.addEventListener("click", (ev) => {
                ev.stopPropagation();
                vscode.postMessage({ type: "openMaterialMatrix", matId: mid });
            });
            pill.appendChild(mb);
            pill.addEventListener("click", () => {
                if (activeCol === -1) setColMode(0);
                if (hiddenColMatIds.has(mid)) hiddenColMatIds.delete(mid);
                else hiddenColMatIds.add(mid);
                renderInspector();
                requestRender();
            });
            pill.addEventListener("dblclick", (ev) => {
                ev.stopPropagation();
                if (activeCol === -1) setColMode(0);
                hiddenColMatIds.clear();
                for (const other of sortedIds) { if (other !== mid) hiddenColMatIds.add(other); }
                renderInspector();
                requestRender();
            });
            pillsDiv.appendChild(pill);
        }
        colCard.appendChild(pillsDiv);
        host.appendChild(colCard);

        // COL Editor Card (Face Select/Deselect + Instant Brush + Bulk Remap — works in BOTH Single & Assembly!)
        if (m && m.isUnpackedSm && m.cols && m.cols.length > 0) {
            const st = getColEditState(p.meshId);
            const selSet = getSelectedFacesSet(p.meshId);
            const edCard = document.createElement("div");
            edCard.className = "card";
            edCard.innerHTML =
                '<div class="card-hdr"><span>Edit ' + escapeHtmlLocal(m.name) + ' COL</span><span class="part-tag">' + st.edits.size + ' edited · ' + selSet.size + ' sel</span></div>' +
                '<div class="hint" style="margin-bottom:6px">Enable <b>Select / Paint Faces</b> to click collision triangles in 3D to select/deselect them, then apply a Game.rfa Material ID (or enable Instant Paint).</div>';

            // Target material dropdown
            const matOpts = Object.entries(cmDefs)
                .map(([id, info]) => ({ id: Number(id), label: "#" + id + " " + (info.name || "") }))
                .sort((a, b) => a.id - b.id);

            const makeMatSelect = (defaultVal) => {
                const sel = document.createElement("select");
                sel.className = "pco-select";
                sel.style.width = "100%";
                for (const opt of matOpts) {
                    const o = document.createElement("option");
                    o.value = String(opt.id);
                    o.textContent = opt.label;
                    if (opt.id === defaultVal) o.selected = true;
                    sel.appendChild(o);
                }
                if (matOpts.length === 0) {
                    const o = document.createElement("option");
                    o.value = String(defaultVal);
                    o.textContent = "#" + defaultVal;
                    sel.appendChild(o);
                }
                return sel;
            };

            // 1. Toggle Face Select / Paint Mode + Instant Paint checkbox
            const bRow1 = document.createElement("div");
            bRow1.className = "btn-row";
            bRow1.style.marginTop = "2px";
            const paintBtn = document.createElement("button");
            paintBtn.className = "btn btn-sm btn-warn" + (paintMode ? " active" : "");
            paintBtn.textContent = paintMode ? "🖌 Face Mode ON (Click Faces)" : "🖌 Select / Paint Faces";
            paintBtn.addEventListener("click", () => {
                paintMode = !paintMode;
                if (paintMode && activeCol === -1) setColMode(0);
                canvas.classList.toggle("paint-cursor", paintMode);
                renderInspector();
                requestRender();
            });
            bRow1.appendChild(paintBtn);
            edCard.appendChild(bRow1);

            const instRow = document.createElement("label");
            instRow.className = "hint";
            instRow.style.cssText = "display:flex;align-items:center;gap:5px;margin-top:5px;cursor:pointer;";
            const instChk = document.createElement("input");
            instChk.type = "checkbox";
            instChk.checked = instantPaint;
            instChk.addEventListener("change", () => {
                instantPaint = instChk.checked;
                renderInspector();
                requestRender();
            });
            instRow.appendChild(instChk);
            instRow.appendChild(document.createTextNode("Instant paint on click (off = select/deselect faces first)"));
            edCard.appendChild(instRow);

            // 2. Quick Face Selection Controls (Select by Material / All / Clear)
            const selRow = document.createElement("div");
            selRow.style.cssText = "display:flex;gap:4px;align-items:center;margin-top:7px;";
            const selByMat = document.createElement("select");
            selByMat.className = "pco-select";
            selByMat.style.flex = "1";
            for (const mid of sortedIds) {
                const o = document.createElement("option");
                o.value = String(mid);
                o.textContent = "Mat #" + mid;
                selByMat.appendChild(o);
            }
            const addSelBtn = document.createElement("button");
            addSelBtn.className = "btn btn-sm";
            addSelBtn.textContent = "+Sel";
            addSelBtn.title = "Add all faces of this material to selection";
            addSelBtn.addEventListener("click", () => {
                if (activeCol === -1) setColMode(0);
                const wantId = Number(selByMat.value);
                const cIndices = activeCol === "all" || activeCol === -1 ? m.cols.map((_, ci) => ci) : [Number(activeCol)];
                for (const ci of cIndices) {
                    const c = m.cols[ci];
                    if (!c || !c._matIds) continue;
                    for (let f = 0; f < c._matIds.length; f++) {
                        if (c._matIds[f] === wantId) selSet.add(ci + ":" + f);
                    }
                }
                invalidateSelColBuf();
                renderInspector();
                requestRender();
            });
            const selAllBtn = document.createElement("button");
            selAllBtn.className = "btn btn-sm";
            selAllBtn.textContent = "All";
            selAllBtn.title = "Select all visible collision faces";
            selAllBtn.addEventListener("click", () => {
                if (activeCol === -1) setColMode(0);
                const cIndices = activeCol === "all" || activeCol === -1 ? m.cols.map((_, ci) => ci) : [Number(activeCol)];
                for (const ci of cIndices) {
                    const c = m.cols[ci];
                    if (!c || !c._matIds) continue;
                    for (let f = 0; f < c._matIds.length; f++) {
                        if (!hiddenColMatIds.has(c._matIds[f])) selSet.add(ci + ":" + f);
                    }
                }
                invalidateSelColBuf();
                renderInspector();
                requestRender();
            });
            const clrSelBtn = document.createElement("button");
            clrSelBtn.className = "btn btn-sm";
            clrSelBtn.textContent = "Clear";
            clrSelBtn.disabled = selSet.size === 0;
            clrSelBtn.addEventListener("click", () => {
                selSet.clear();
                invalidateSelColBuf();
                renderInspector();
                requestRender();
            });
            selRow.appendChild(selByMat);
            selRow.appendChild(addSelBtn);
            selRow.appendChild(selAllBtn);
            selRow.appendChild(clrSelBtn);
            edCard.appendChild(selRow);

            // 3. Target Material + Apply to Selected Faces
            const pRow = document.createElement("div");
            pRow.className = "kv-row";
            pRow.style.marginTop = "7px";
            pRow.innerHTML = '<span class="kv-lbl">Target Material</span>';
            const brushSel = makeMatSelect(paintTargetMatId);
            brushSel.style.width = "155px";
            brushSel.addEventListener("change", () => { paintTargetMatId = Number(brushSel.value) || 0; renderInspector(); requestRender(); });
            pRow.appendChild(brushSel);
            edCard.appendChild(pRow);

            const applyRow = document.createElement("div");
            applyRow.className = "btn-row";
            const applySelBtn = document.createElement("button");
            applySelBtn.className = "btn btn-sm btn-accent";
            applySelBtn.textContent = "Apply #" + paintTargetMatId + " to Selected (" + selSet.size + ")";
            applySelBtn.disabled = selSet.size === 0;
            applySelBtn.addEventListener("click", () => {
                applyMaterialToFaces(p.meshId, m, Array.from(selSet), paintTargetMatId);
                renderInspector();
                requestRender();
            });
            applyRow.appendChild(applySelBtn);
            edCard.appendChild(applyRow);

            // 4. Bulk Remap From -> To
            const rRow = document.createElement("div");
            rRow.style.cssText = "display:flex;gap:4px;align-items:center;margin-top:8px;";
            const fromSel = document.createElement("select");
            fromSel.className = "pco-select";
            fromSel.style.flex = "1";
            for (const mid of sortedIds) {
                const o = document.createElement("option");
                o.value = String(mid);
                o.textContent = "From #" + mid;
                fromSel.appendChild(o);
            }
            const toSel = makeMatSelect(paintTargetMatId);
            toSel.style.flex = "1.4";
            const remapBtn = document.createElement("button");
            remapBtn.className = "btn btn-sm";
            remapBtn.textContent = "Remap";
            remapBtn.addEventListener("click", () => {
                const fromId = Number(fromSel.value);
                const toId = Number(toSel.value);
                if (Number.isNaN(fromId) || Number.isNaN(toId) || fromId === toId) return;
                const cIndices = activeCol === "all" || activeCol === -1 ? m.cols.map((_, ci) => ci) : [Number(activeCol)];
                const keys = [];
                for (const ci of cIndices) {
                    const c = m.cols[ci];
                    if (!c || !c._matIds) continue;
                    for (let f = 0; f < c._matIds.length; f++) {
                        if (c._matIds[f] === fromId) keys.push(ci + ":" + f);
                    }
                }
                applyMaterialToFaces(p.meshId, m, keys, toId);
                requestRender();
                renderInspector();
            });
            rRow.appendChild(fromSel);
            rRow.appendChild(toSel);
            rRow.appendChild(remapBtn);
            edCard.appendChild(rRow);

            // 5. Undo (batch) / Reset / Save to .sm
            const bRow2 = document.createElement("div");
            bRow2.className = "btn-row";
            const undoBtn = document.createElement("button");
            undoBtn.className = "btn btn-sm";
            undoBtn.textContent = "Undo";
            undoBtn.disabled = st.undo.length === 0;
            undoBtn.addEventListener("click", () => {
                const batch = st.undo.pop();
                if (!batch || batch.length === 0) return;
                const touched = new Set();
                for (const item of batch) {
                    const c = m.cols[item.colIdx];
                    if (!c || !c._matIds) continue;
                    c._matIds[item.faceIdx] = item.prevMat;
                    const k = item.colIdx + ":" + item.faceIdx;
                    if (item.prevMat === st.orig[item.colIdx][item.faceIdx]) st.edits.delete(k);
                    else st.edits.set(k, { colIdx: item.colIdx, faceIdx: item.faceIdx, matId: item.prevMat });
                    touched.add(item.colIdx);
                }
                for (const ci of touched) buildColGroupsForMeshCol(m.cols[ci]);
                requestRender();
                renderInspector();
            });
            const rstColBtn = document.createElement("button");
            rstColBtn.className = "btn btn-sm";
            rstColBtn.textContent = "Reset";
            rstColBtn.disabled = st.edits.size === 0;
            rstColBtn.addEventListener("click", () => {
                for (let ci = 0; ci < m.cols.length; ci++) {
                    m.cols[ci]._matIds = new Uint16Array(st.orig[ci]);
                    buildColGroupsForMeshCol(m.cols[ci]);
                }
                st.edits.clear();
                st.undo.length = 0;
                requestRender();
                renderInspector();
            });
            const svColBtn = document.createElement("button");
            svColBtn.className = "btn btn-sm btn-accent";
            svColBtn.textContent = "Save to .sm";
            svColBtn.disabled = st.edits.size === 0;
            svColBtn.addEventListener("click", () => {
                vscode.postMessage({
                    type: "saveSmColMatIds",
                    smAbsPath: m.smAbsPath,
                    meshId: p.meshId,
                    edits: Array.from(st.edits.values())
                });
            });
            bRow2.appendChild(undoBtn);
            bRow2.appendChild(rstColBtn);
            bRow2.appendChild(svColBtn);
            edCard.appendChild(bRow2);

            const stMsg = document.createElement("div");
            stMsg.className = "status-msg";
            stMsg.id = "sm-col-status";
            edCard.appendChild(stMsg);
            host.appendChild(edCard);
        } else if (m) {
            const note = document.createElement("div");
            note.className = "hint";
            note.textContent = "Collision mesh is inside a packed .rfa (read-only). Unpack .sm to edit COL material IDs.";
            host.appendChild(note);
        }
    }

    function escapeHtmlLocal(s) {
        return String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }
    function fmt3(v) { return Number((Number(v)||0).toFixed(3)).toString(); }

    function setColMode(mode) {
        activeCol = mode;
        document.querySelectorAll("[data-col]").forEach((b) => {
            b.classList.toggle("active", String(b.dataset.col) === String(mode));
        });
        if (mode === -1 && paintMode) {
            paintMode = false;
            canvas.classList.remove("paint-cursor");
        }
        renderInspector();
        requestRender();
    }

    // --- Toolbar & Input Event Wiring ---
    document.querySelectorAll("[data-lod]").forEach((b) => {
        b.addEventListener("click", () => {
            activeLod = Number(b.dataset.lod);
            document.querySelectorAll("[data-lod]").forEach((x) => x.classList.toggle("active", x === b));
            persistUiState(true);
            renderInspector();
            requestRender();
        });
    });
    document.querySelectorAll("[data-col]").forEach((b) => {
        b.addEventListener("click", () => {
            const v = b.dataset.col;
            setColMode(v === "all" ? "all" : Number(v));
            persistUiState(true);
        });
    });
    document.querySelectorAll("[data-cam]").forEach((b) => {
        b.addEventListener("click", () => { setCamPreset(b.dataset.cam); persistUiState(true); });
    });
    document.querySelectorAll(".tab-btn").forEach((b) => {
        b.addEventListener("click", () => {
            activeTab = b.dataset.tab;
            persistUiState(true);
            renderInspector();
        });
    });

    const wireToggle = (id, getter, setter) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle("active", getter());
        el.addEventListener("click", () => {
            setter(!getter());
            el.classList.toggle("active", getter());
            persistUiState(true);
            renderTree();
            requestRender();
        });
    };
    wireToggle("btn-col-trans", () => colTransparent, (v) => { colTransparent = v; });
    wireToggle("btn-col-wire", () => colWireframe, (v) => { colWireframe = v; });
    wireToggle("btn-col-xray", () => colXray, (v) => { colXray = v; });
    wireToggle("btn-tex", () => showTextures, (v) => { showTextures = v; });
    wireToggle("btn-wire", () => showWireframe, (v) => { showWireframe = v; });
    wireToggle("btn-grid", () => showGrid, (v) => { showGrid = v; });
    wireToggle("btn-axes", () => showAxes, (v) => { showAxes = v; });
    wireToggle("btn-bbox", () => showBBox, (v) => { showBBox = v; });
    wireToggle("btn-helpers", () => showHelpers, (v) => { showHelpers = v; });
    wireToggle("btn-extras", () => showExtras, (v) => { showExtras = v; renderInspector(); });
    wireToggle("btn-dim-others", () => dimOthers, (v) => { dimOthers = v; });
    wireToggle("btn-solo", () => soloSelected, (v) => { soloSelected = v; });

    document.querySelectorAll("[data-tree-kind]").forEach((b) => {
        b.addEventListener("click", () => {
            treeKindFilter = b.dataset.treeKind;
            persistUiState();
            renderTree();
        });
    });
    const btnTreeExp = document.getElementById("btn-tree-expand");
    if (btnTreeExp) btnTreeExp.addEventListener("click", () => { collapsedNodes.clear(); treeSectionCollapsed = false; persistUiState(); renderTree(); });
    const btnTreeCol = document.getElementById("btn-tree-collapse");
    if (btnTreeCol) btnTreeCol.addEventListener("click", () => {
        for (let i = 0; i < PARTS.length; i++) {
            if (childrenOf[i].length > 0 && PARTS[i].depth > 0) collapsedNodes.add(PARTS[i].key + ":" + i);
        }
        persistUiState();
        renderTree();
    });

    const btnFocus = document.getElementById("btn-focus");
    if (btnFocus) btnFocus.addEventListener("click", focusSelectedPart);
    const btnResetCam = document.getElementById("btn-reset-cam");
    if (btnResetCam) btnResetCam.addEventListener("click", resetCamera);

    const btnLeft = document.getElementById("btn-toggle-left");
    if (btnLeft) btnLeft.addEventListener("click", () => {
        const lp = document.getElementById("left-pane");
        lp.classList.toggle("collapsed");
        btnLeft.classList.toggle("active", !lp.classList.contains("collapsed"));
        requestRender();
    });
    const btnRight = document.getElementById("btn-toggle-right");
    if (btnRight) btnRight.addEventListener("click", () => {
        const rp = document.getElementById("right-pane");
        rp.classList.toggle("collapsed");
        btnRight.classList.toggle("active", !rp.classList.contains("collapsed"));
        requestRender();
    });

    const treeFilter = document.getElementById("tree-filter");
    if (treeFilter) treeFilter.addEventListener("input", renderTree);

    const pcoBtn = document.getElementById("btn-assemble-pco");
    if (pcoBtn) pcoBtn.addEventListener("click", () => vscode.postMessage({ type: "assembleEntity", key: pcoBtn.dataset.pcoKey }));
    const pcoSel = document.getElementById("sel-parent-pco");
    if (pcoSel) pcoSel.addEventListener("change", () => {
        if (pcoSel.value) { vscode.postMessage({ type: "assembleEntity", key: pcoSel.value }); pcoSel.value = ""; }
    });

    const selEnvmap = document.getElementById("sel-envmap");
    if (selEnvmap) {
        if (Array.from(selEnvmap.options).some((o) => o.value === activeEnvmapId)) {
            selEnvmap.value = activeEnvmapId;
        }
        selEnvmap.addEventListener("change", () => {
            activeEnvmapId = selEnvmap.value || "studio";
            persistUiState(true);
            if (activeEnvmapId === "off") {
                requestRender();
            } else if (activeEnvmapId === "studio") {
                uploadProceduralStudioCubemap();
                requestRender();
            } else {
                vscode.postMessage({ type: "loadEnvmap", envId: activeEnvmapId });
            }
        });
    }

    const btnLocate = document.getElementById("btn-locate");
    if (btnLocate) btnLocate.addEventListener("click", () => vscode.postMessage({ type: "locate" }));
    const btnReveal = document.getElementById("btn-reveal");
    if (btnReveal) btnReveal.addEventListener("click", () => vscode.postMessage({ type: "reveal" }));
    const btnRefresh = document.getElementById("btn-refresh");
    if (btnRefresh) btnRefresh.addEventListener("click", () => vscode.postMessage({ type: "refresh" }));

    // --- Pointer Orbit / Pan / Zoom + Click-to-Select & Click-to-Paint ---
    let dragMode = "";
    let lastX = 0, lastY = 0, downX = 0, downY = 0, moved = 0;

    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("mousedown", (e) => {
        downX = lastX = e.clientX;
        downY = lastY = e.clientY;
        moved = 0;
        dragMode = (e.button === 2 || e.button === 1 || e.shiftKey) ? "pan" : "orbit";
    });
    window.addEventListener("mousemove", (e) => {
        if (!dragMode) return;
        const dx = e.clientX - lastX, dy = e.clientY - lastY;
        moved += Math.abs(dx) + Math.abs(dy);
        lastX = e.clientX; lastY = e.clientY;
        if (moved >= 5 && povPartIdx >= 0) {
            exitCameraPov(true);
        }
        if (dragMode === "orbit") {
            cam.yaw -= dx * 0.008;
            cam.pitch = Math.max(-1.52, Math.min(1.52, cam.pitch + dy * 0.008));
        } else if (dragMode === "pan") {
            const s = cam.dist * 0.0018;
            const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
            cam.target[0] -= (dx * cy) * s;
            cam.target[2] += (dx * sy) * s;
            cam.target[1] += dy * s;
        }
        requestRender();
        persistUiState(false);
    });
    window.addEventListener("mouseup", (e) => {
        if (!dragMode) return;
        const wasLeft = dragMode === "orbit";
        dragMode = "";
        if (wasLeft && moved < 5) {
            if (paintMode) {
                handleColFaceClick(e.clientX, e.clientY);
            } else if (!IS_SINGLE) {
                const hitIdx = pick3dAt(e.clientX, e.clientY);
                if (hitIdx >= 0) { selectPart(hitIdx); persistUiState(true); }
                else if (PARTS.length > 0 && selectedIdx !== 0) { selectPart(0); persistUiState(true); }
            }
        }
    });
    canvas.addEventListener("dblclick", (e) => {
        if (paintMode) return;
        if (!IS_SINGLE) {
            const hitIdx = pick3dAt(e.clientX, e.clientY);
            if (hitIdx >= 0) { selectPart(hitIdx); persistUiState(true); }
        }
        focusSelectedPart();
        persistUiState(false);
    });
    canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        if (povPartIdx >= 0) exitCameraPov(true);
        cam.dist = Math.max(0.25, Math.min(SCENE.radius * 25, cam.dist * (e.deltaY > 0 ? 1.12 : 0.89)));
        requestRender();
        persistUiState(false);
    }, { passive: false });

    window.addEventListener("resize", requestRender);
    window.addEventListener("keydown", (e) => {
        if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || e.target.tagName === "TEXTAREA")) return;
        const k = e.key.toLowerCase();
        if (k === "f") focusSelectedPart();
        else if (k === "r") resetCamera();
        else if (k === "w") { const b = document.getElementById("btn-wire"); if (b) b.click(); }
        else if (k === "g") { const b = document.getElementById("btn-grid"); if (b) b.click(); }
        else if (k === "h") { const b = document.getElementById("btn-helpers"); if (b) b.click(); }
        else if (k === "s") { const b = document.getElementById("btn-solo"); if (b) b.click(); }
        else if (k === "escape") {
            const curMeshId = (selectedIdx >= 0 && PARTS[selectedIdx]) ? PARTS[selectedIdx].meshId : "";
            const curSel = curMeshId ? selectedColFaces.get(curMeshId) : null;
            if (povPartIdx >= 0) { exitCameraPov(true); }
            else if (curSel && curSel.size > 0) { curSel.clear(); invalidateSelColBuf(); renderInspector(); requestRender(); }
            else if (paintMode) { paintMode = false; canvas.classList.remove("paint-cursor"); renderInspector(); requestRender(); }
            else if (hiddenColMatIds.size > 0) { hiddenColMatIds.clear(); renderInspector(); requestRender(); }
            else if (!IS_SINGLE && selectedIdx !== 0 && PARTS.length > 0) { selectPart(0); }
        }
    });

    // --- Extension Host Result Messages ---
    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === "applyConResult") {
            const el = document.getElementById("con-status");
            if (msg.ok && PARTS[msg.partIdx]) {
                PARTS[msg.partIdx]._origPos = PARTS[msg.partIdx].pos.slice();
                PARTS[msg.partIdx]._origRot = PARTS[msg.partIdx].rot.slice();
                PARTS[msg.partIdx]._origEntryRadius = PARTS[msg.partIdx].entryRadius;
            }
            if (el) { el.textContent = msg.ok ? msg.message : (msg.error || "Save failed"); el.className = "status-msg " + (msg.ok ? "ok" : "err"); }
        } else if (msg.type === "saveRsResult") {
            const key = String(msg.subshaderName || "").toLowerCase();
            const el = document.querySelector('[data-rs-status="' + CSS.escape(key) + '"]');
            if (msg.ok && selectedIdx >= 0 && PARTS[selectedIdx].meshId) {
                const mid = PARTS[selectedIdx].meshId;
                if (SCENE.meshes[mid] && SCENE.meshes[mid].rsMaterials[key]) {
                    origRsByMesh[mid][key] = JSON.parse(JSON.stringify(SCENE.meshes[mid].rsMaterials[key]));
                }
            }
            if (el) { el.textContent = msg.ok ? "Saved to .rs!" : (msg.error || "Save failed"); el.className = "status-msg " + (msg.ok ? "ok" : "err"); }
        } else if (msg.type === "envmapLoaded") {
            if (msg.id && msg.id !== activeEnvmapId) return;
            if (msg.ok && msg.faces) {
                uploadEnvmapFaces(msg.faces);
            } else {
                uploadProceduralStudioCubemap();
                requestRender();
            }
        } else if (msg.type === "saveSmResult") {
            const el = document.getElementById("sm-col-status");
            if (msg.ok && selectedIdx >= 0 && PARTS[selectedIdx].meshId) {
                const mid = PARTS[selectedIdx].meshId;
                const st = getColEditState(mid);
                st.orig = (SCENE.meshes[mid].cols || []).map((c) => new Uint16Array(c._matIds));
                st.edits.clear();
                st.undo.length = 0;
                renderInspector();
            }
            const el2 = document.getElementById("sm-col-status");
            if (el2) { el2.textContent = msg.ok ? ("Saved " + msg.patchedFaces + " COL face(s) to .sm!") : (msg.error || "Save failed"); el2.className = "status-msg " + (msg.ok ? "ok" : "err"); }
        }
    });

    // Sync initial LOD/COL button active states if restored from savedState
    document.querySelectorAll("[data-lod]").forEach((x) => x.classList.toggle("active", Number(x.dataset.lod) === activeLod));
    document.querySelectorAll("[data-col]").forEach((x) => {
        const v = x.dataset.col === "all" ? "all" : Number(x.dataset.col);
        x.classList.toggle("active", v === activeCol);
    });

    // Initial render
    renderTree();
    renderInspector();
    requestRender();
})();
</script>
</body>
</html>`;
}

module.exports = {
    escapeHtml,
    formatBytes,
    packFloat32B64,
    packIndicesB64,
    compactMeshForWebview,
    findParentPcosForAsset,
    buildUnified3dHtml
};
