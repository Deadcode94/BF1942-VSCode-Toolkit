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

function deriveCleanRelPath(absPath, rfaMember, modRoot, levelDir) {
    if (rfaMember) {
        return String(rfaMember).replace(/\\/g, "/").replace(/^\/+/, "");
    }
    if (!absPath) return "(unknown)";
    const normAbs = path.resolve(absPath).replace(/\\/g, "/");
    const normLow = normAbs.toLowerCase();

    if (levelDir) {
        const lvlPrefix = path.resolve(levelDir).replace(/\\/g, "/").toLowerCase() + "/";
        if (normLow.startsWith(lvlPrefix)) {
            return `level/${normAbs.slice(lvlPrefix.length)}`;
        }
    }
    if (modRoot) {
        const modPrefix = path.resolve(modRoot).replace(/\\/g, "/").toLowerCase() + "/";
        if (normLow.startsWith(modPrefix)) {
            return normAbs.slice(modPrefix.length);
        }
    }
    const marker = /(?:^|\/)((?:bf1942\/levels\/|objects\/|menu\/|standardmesh\/|treemesh\/|animations\/|sound\/|settings\/|game\/|ai\/).+)$/i.exec(normAbs);
    if (marker) return marker[1];
    return path.basename(absPath);
}

function classifyLayerGroup(layer) {
    const up = String(layer || "").toUpperCase();
    if (up === "LEVEL" || up === "FILE") return "level";
    if (up.startsWith("MOD") || up.startsWith("BASE")) return "mod";
    return "bf1942";
}

const VEHICLE_TYPES = new Set([
    "playercontrolobject", "engine", "wing", "landinggear", "spring",
    "floatingbundle", "hovercraft", "airbrake"
]);
const WEAPON_TYPES = new Set([
    "handfirearms", "firearms", "kit", "projectile", "clusterprojectile",
    "remotecontrolledobject", "supplydepot", "hook", "grapplinghook", "targetobject"
]);
const SOLDIER_TYPES = new Set([
    "soldier", "animatedbundle", "animatedmesh", "skinnedmesh", "skeleton", "kitpart"
]);
const EFFECT_TYPES = new Set([
    "effectbundle", "emitter", "particle", "spriteparticle", "lightsource", "particlesystem"
]);
const GAMEPLAY_TYPES = new Set([
    "objectspawner", "controlpoint", "spawnpoint", "entrypoint", "camera",
    "seatobject", "flag", "areaobject", "triggerabletarget", "overheadcamera",
    "freecamera", "flagbase"
]);

function classifySymbolCategory(kind, typeName) {
    if (kind === "ai" || kind === "aip" || kind === "net" || kind === "lod") return "ai";
    const t = String(typeName || "").toLowerCase();
    if (t.includes("lodselector")) return "ai";
    if (VEHICLE_TYPES.has(t)) return "vehicles";
    if (WEAPON_TYPES.has(t)) return "weapons";
    if (SOLDIER_TYPES.has(t)) return "soldiers";
    if (EFFECT_TYPES.has(t)) return "effects";
    if (GAMEPLAY_TYPES.has(t)) return "gameplay";
    return "statics";
}

/**
 * Flatten indexed bf42_tool.py symbols into a compact array for the Symbols Browser webview.
 */
function prepareSymbolsViewData(symbols, meta = {}) {
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];
    const modRoot = meta.modRoot || "";
    const levelDir = meta.levelDir || "";

    const registries = [
        { reg: "object_templates", kind: "obj", kindLabel: "ObjectTemplate" },
        { reg: "geometry_templates", kind: "geom", kindLabel: "GeometryTemplate" },
        { reg: "networkable_infos", kind: "net", kindLabel: "NetworkableInfo" },
        { reg: "lod_selectors", kind: "lod", kindLabel: "LodSelectorTemplate" },
        { reg: "ai_templates", kind: "ai", kindLabel: "aiTemplate" },
        { reg: "ai_plugins", kind: "aip", kindLabel: "aiTemplatePlugIn" }
    ];

    const items = [];
    let overrideCount = 0;

    for (const r of registries) {
        const map = symbols && symbols[r.reg];
        if (!map || typeof map !== "object") continue;
        for (const key of Object.keys(map)) {
            const rec = map[key];
            const locs = Array.isArray(rec && rec.l) ? rec.l : [];
            if (locs.length === 0) continue;

            // Keep one primary definition per distinct layer (preserving priority order: LEVEL -> MOD -> BF1942),
            // preferring a 'create' block over an 'active' block within the same layer so both overridden and
            // base/mod definitions appear in search results without duplicating multi-file same-layer blocks.
            const perLayer = [];
            const byLayerIdx = new Map();
            for (const tup of locs) {
                if (!Array.isArray(tup) || tup.length < 6) continue;
                const lyKey = String(tup[0] || "BASE").toUpperCase();
                const action = String(tup[2] || "").toLowerCase();
                if (!byLayerIdx.has(lyKey)) {
                    byLayerIdx.set(lyKey, perLayer.length);
                    perLayer.push(tup);
                } else {
                    const idx = byLayerIdx.get(lyKey);
                    const prevAction = String(perLayer[idx][2] || "").toLowerCase();
                    if (prevAction !== "create" && action === "create") {
                        perLayer[idx] = tup;
                    }
                }
            }
            if (perLayer.length === 0) continue;

            const isOverride = perLayer.length > 1;
            if (isOverride) overrideCount++;

            const winningLayer = String(perLayer[0][0] || "BASE");
            const refCount = Array.isArray(rec.r) ? rec.r.length : 0;
            const childCount = Array.isArray(rec.c) ? rec.c.length : 0;
            const typeStr = String(rec.t || r.kindLabel);

            for (let li = 0; li < perLayer.length; li++) {
                const tup = perLayer[li];
                const layer = String(tup[0] || "BASE");
                const line = Number(tup[1]) || 1;
                const action = String(tup[2] || "create");
                const absPath = String(tup[3] || "");
                const rfaIdx = (typeof tup[4] === "number") ? tup[4] : -1;
                const rfaPath = (rfaIdx >= 0 && rfaIdx < rfaTable.length) ? String(rfaTable[rfaIdx] || "") : "";
                const rfaMember = String(tup[5] || "");
                const relPath = deriveCleanRelPath(absPath, rfaMember, modRoot, levelDir);

                items.push({
                    id: key,
                    n: String(rec.n || key),
                    k: r.kind,
                    kl: r.kindLabel,
                    cat: classifySymbolCategory(r.kind, typeStr),
                    t: typeStr,
                    ly: layer,
                    lg: classifyLayerGroup(layer),
                    ov: isOverride ? 1 : 0,
                    sh: li > 0 ? 1 : 0,
                    by: li > 0 ? winningLayer : "",
                    act: action,
                    rc: refCount,
                    cc: childCount,
                    p: relPath,
                    ln: line,
                    abs: absPath,
                    rfa: rfaPath,
                    mem: rfaMember
                });
            }
        }
    }

    return {
        mod: String(meta.mod || "bf1942"),
        modRoot: String(modRoot || ""),
        levelName: String(meta.levelName || ""),
        totalCount: items.length,
        overrideCount,
        items
    };
}

function buildSymbolsBrowserHtml(viewData, initialInspect = null) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const safeJson = JSON.stringify({
        mod: viewData.mod,
        levelName: viewData.levelName,
        totalCount: viewData.totalCount,
        overrideCount: viewData.overrideCount,
        items: viewData.items,
        initialInspect: initialInspect || null
    }).replace(/</g, "\\u003c");

    const envDesc = viewData.modRoot ? `Unpacked (${viewData.modRoot})` : "Installed Mod";
    const lvlTag = viewData.levelName ? ` · Level: ${viewData.levelName}` : "";

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<title>BF1942 Symbols Browser — ${escapeHtml(viewData.mod)}</title>
<style nonce="${nonce}">
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
    body {
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        display: flex;
        flex-direction: column;
    }
    .top {
        flex: 0 0 auto;
        padding: 10px 14px 8px 14px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.05));
    }
    .hdr {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
    }
    h1 { font-size: 15px; margin: 0; font-weight: 600; }
    .meta { font-size: 11.5px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
    .hdr-actions { display: flex; flex-wrap: wrap; gap: 6px; }
    button, select {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 3px;
        padding: 4px 9px;
        cursor: pointer;
        font-size: 11.5px;
        font-family: inherit;
    }
    select {
        background: var(--vscode-dropdown-background, var(--vscode-input-background));
        color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
        border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, rgba(128,128,128,0.4)));
        padding: 4px 8px;
        max-width: 240px;
    }
    button:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.35)); }
    .controls {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
        margin-bottom: 7px;
    }
    input[type="search"] {
        flex: 1 1 220px;
        padding: 5px 9px;
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.4));
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border-radius: 3px;
        font-size: 12px;
    }
    .view-toggle {
        display: inline-flex;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        overflow: hidden;
    }
    .view-btn { border: none; border-radius: 0; padding: 4px 9px; font-size: 11.5px; }
    .view-btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
    }
    .chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        align-items: center;
    }
    .chip {
        padding: 2px 8px;
        border-radius: 11px;
        font-size: 11px;
        background: rgba(128,128,128,0.14);
        border: 1px solid transparent;
    }
    .chip.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
    }
    .chip-ov.active {
        background: rgba(204, 167, 0, 0.25);
        color: var(--vscode-editorWarning-foreground, #cca700);
        border-color: rgba(204, 167, 0, 0.55);
    }
    .chip-sep {
        width: 1px;
        height: 14px;
        background: var(--vscode-panel-border, rgba(128,128,128,0.35));
        margin: 0 2px;
    }
    .count-bar {
        flex: 0 0 auto;
        padding: 4px 14px;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.18));
        display: flex;
        justify-content: space-between;
        gap: 8px;
    }
    .main-split {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        overflow: hidden;
    }
    #tree-scroll {
        flex: 1 1 auto;
        min-width: 260px;
        overflow-y: auto;
        padding: 4px 10px 18px 10px;
    }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    td {
        padding: 4px 6px;
        border-bottom: 1px solid rgba(128,128,128,0.10);
        vertical-align: middle;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    tr.node-row {
        cursor: pointer;
        user-select: none;
        background: rgba(128,128,128,0.06);
    }
    tr.node-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.15)); }
    .node-cell { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; font-size: 12px; }
    .chev { display: inline-block; width: 12px; text-align: center; font-size: 10px; color: var(--vscode-descriptionForeground); }
    .node-title { font-family: var(--vscode-editor-font-family, monospace); }
    .node-cnt { font-size: 11px; font-weight: normal; color: var(--vscode-descriptionForeground); }
    tr.sym-row { cursor: pointer; }
    tr.sym-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    tr.sym-row.selected { background: var(--vscode-list-activeSelectionBackground, rgba(55, 148, 255, 0.22)); }
    .sym-name {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 12px;
        color: var(--vscode-textLink-foreground, #3794ff);
    }
    .type-pill {
        display: inline-block;
        margin-left: 6px;
        padding: 0 5px;
        border-radius: 3px;
        font-size: 10.5px;
        background: rgba(128,128,128,0.16);
        color: var(--vscode-descriptionForeground);
    }
    .ov-pill {
        display: inline-block;
        margin-left: 5px;
        padding: 0 5px;
        border-radius: 3px;
        font-size: 10px;
        font-weight: 600;
        background: rgba(204, 167, 0, 0.22);
        color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .sh-pill {
        display: inline-block;
        margin-left: 5px;
        padding: 0 5px;
        border-radius: 3px;
        font-size: 10px;
        font-weight: 600;
        background: rgba(128, 128, 128, 0.2);
        color: var(--vscode-descriptionForeground);
    }
    .col-meta {
        width: 32%;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        font-family: var(--vscode-editor-font-family, monospace);
        text-align: right;
    }
    .col-layer { width: 136px; text-align: right; }
    .ly-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 3px;
        font-size: 10px;
        background: rgba(128,128,128,0.16);
        color: var(--vscode-descriptionForeground);
    }
    .ly-level { background: rgba(63, 185, 80, 0.16); color: var(--vscode-testing-iconPassed, #3fb950); }
    .ly-mod { background: rgba(55, 148, 255, 0.16); color: var(--vscode-textLink-foreground, #3794ff); }
    .jump-mini {
        margin-left: 5px;
        padding: 0 5px;
        font-size: 10.5px;
        opacity: 0.72;
    }
    .jump-mini:hover { opacity: 1; }
    .more-row td { text-align: center; padding: 6px; }
    .empty { padding: 28px; text-align: center; color: var(--vscode-descriptionForeground); }

    /* Right-hand Entity & Asset Inspector Drawer */
    #inspector {
        flex: 0 0 43%;
        min-width: 340px;
        max-width: 640px;
        border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        display: none;
        flex-direction: column;
        overflow: hidden;
    }
    #inspector.open { display: flex; }
    .insp-hdr {
        flex: 0 0 auto;
        padding: 10px 12px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: rgba(128,128,128,0.06);
    }
    .insp-title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
    }
    .insp-title {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 14px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .insp-btns { display: flex; gap: 5px; flex: 0 0 auto; }
    .insp-sub {
        margin-top: 4px;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        align-items: center;
    }
    .insp-body {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 8px 12px 20px 12px;
    }
    .insp-loading {
        padding: 28px 12px;
        text-align: center;
        color: var(--vscode-descriptionForeground);
    }
    details.insp-sec {
        margin-bottom: 10px;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        border-radius: 4px;
        background: var(--vscode-editor-background);
    }
    details.insp-sec > summary {
        cursor: pointer;
        user-select: none;
        padding: 6px 9px;
        font-weight: 600;
        font-size: 12px;
        background: rgba(128,128,128,0.07);
        border-bottom: 1px solid transparent;
    }
    details.insp-sec[open] > summary {
        border-bottom-color: var(--vscode-panel-border, rgba(128,128,128,0.18));
    }
    .insp-list { padding: 4px 6px; }
    .insp-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 4px 6px;
        border-radius: 3px;
        font-size: 11.5px;
        cursor: pointer;
    }
    .insp-item:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    .insp-item.missing { opacity: 0.68; cursor: default; }
    .insp-item-main {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--vscode-editor-font-family, monospace);
    }
    .insp-item-meta {
        flex: 0 0 auto;
        font-size: 10.5px;
        color: var(--vscode-descriptionForeground);
        display: inline-flex;
        align-items: center;
        gap: 5px;
    }
    .tag-miss {
        padding: 0 4px;
        border-radius: 3px;
        font-size: 9.5px;
        font-weight: 600;
        background: rgba(241, 76, 76, 0.2);
        color: var(--vscode-errorForeground, #f14c4c);
    }
    .tag-act {
        padding: 1px 5px;
        border-radius: 3px;
        font-size: 10px;
        background: rgba(55, 148, 255, 0.16);
        color: var(--vscode-textLink-foreground, #3794ff);
        cursor: pointer;
    }
    .tag-act:hover { background: rgba(55, 148, 255, 0.28); }
    .tag-sec {
        padding: 1px 5px;
        border-radius: 3px;
        font-size: 10px;
        background: rgba(128,128,128,0.16);
        color: var(--vscode-foreground);
        cursor: pointer;
    }
    .tag-sec:hover { background: rgba(128,128,128,0.28); }
    .insp-folder {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        font-weight: 600;
        color: var(--vscode-descriptionForeground);
        padding: 5px 6px 2px 6px;
        margin-top: 3px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        border-bottom: 1px dashed rgba(128,128,128,0.18);
    }
    .insp-folder:first-child { margin-top: 0; }
    .insp-sub-line {
        font-size: 10.5px;
        color: var(--vscode-descriptionForeground);
        font-family: var(--vscode-editor-font-family, monospace);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        padding-left: 20px;
        margin-top: 1px;
    }
    .insp-row-wrap {
        padding: 4px 6px;
        border-radius: 3px;
    }
    .insp-row-wrap:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12)); }
    .insp-row-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 11.5px;
    }
    .insp-row-wrap.clickable { cursor: pointer; }
    .insp-row-wrap.missing { opacity: 0.68; }
    .insp-sub-blocks {
        margin: 2px 0 3px 18px;
        padding-left: 8px;
        border-left: 1px solid rgba(128,128,128,0.28);
    }
    .insp-blk {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 2px 5px;
        border-radius: 2px;
        font-size: 11px;
        font-family: var(--vscode-editor-font-family, monospace);
        cursor: pointer;
    }
    .insp-blk:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.16)); }
    .line-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        padding-left: 20px;
        margin-top: 3px;
    }
    .line-chip {
        padding: 0 5px;
        border-radius: 3px;
        font-size: 10.5px;
        font-family: var(--vscode-editor-font-family, monospace);
        background: rgba(55, 148, 255, 0.14);
        color: var(--vscode-textLink-foreground, #3794ff);
        cursor: pointer;
    }
    .line-chip:hover { background: rgba(55, 148, 255, 0.28); }
    .sec-hdr-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
    }
    .sec-mini-btns { display: inline-flex; gap: 4px; }
    .sec-mini-btns button { padding: 1px 6px; font-size: 10px; }
    .hier-tree {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11.5px;
        padding: 4px 6px;
    }
    .hier-node {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 2px 4px;
        border-radius: 3px;
        cursor: pointer;
        line-height: 1.45;
    }
    .hier-node:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    .hier-left {
        min-width: 0;
        display: inline-flex;
        align-items: center;
        white-space: pre;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .hier-guides {
        color: var(--vscode-descriptionForeground);
        opacity: 0.55;
        user-select: none;
    }
    .hier-tog {
        display: inline-block;
        width: 14px;
        text-align: center;
        font-size: 9.5px;
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
        user-select: none;
        flex: 0 0 auto;
    }
    .hier-tog:hover { color: var(--vscode-foreground); }
    .hier-rel {
        font-size: 9.5px;
        padding: 0 4px;
        margin-right: 5px;
        border-radius: 2px;
        background: rgba(128,128,128,0.16);
        color: var(--vscode-descriptionForeground);
    }
</style>
</head>
<body>
<div class="top">
    <div class="hdr">
        <div>
            <h1>BF1942 Symbols &amp; Entity Browser &mdash; <code>${escapeHtml(viewData.mod)}</code></h1>
            <div class="meta">${escapeHtml(envDesc)}${escapeHtml(lvlTag)} &middot; ${viewData.totalCount.toLocaleString()} indexed symbol(s)${viewData.overrideCount > 0 ? ` &middot; ${viewData.overrideCount.toLocaleString()} multi-layer override(s)` : ""}</div>
        </div>
        <div class="hdr-actions">
            <button id="btn-refresh" title="Re-index symbols for the active mod/level">Refresh</button>
            <button id="btn-expand">Expand All</button>
            <button id="btn-collapse">Collapse All</button>
        </div>
    </div>
    <div class="controls">
        <input id="search" type="search" placeholder="Search symbol name, type (e.g. PlayerControlObject, Bundle, FireArms), folder, or file..." />
        <select id="type-filter" title="Filter by exact template subtype (e.g. Bundle, PlayerControlObject, FireArms)">
            <option value="all">All Types</option>
        </select>
        <div class="view-toggle" id="group-toggle" role="group" aria-label="Group symbols by">
            <button class="view-btn active" data-group="type" title="Group by ObjectTemplate / GeometryTemplate / subtype">By Type</button>
            <button class="view-btn" data-group="layer" title="Group by VFS layer (LEVEL -> MOD -> BF1942)">By Layer</button>
            <button class="view-btn" data-group="folder" title="Group into collapsible VFS folder & file tree">By Folder</button>
        </div>
    </div>
    <div class="chip-row" id="kind-chips">
        <button class="chip active" data-cat="all">All <span id="ccnt-all"></span></button>
        <button class="chip" data-cat="vehicles" title="PlayerControlObject, Engine, Wing, Spring, LandingGear, FloatingBundle">Vehicles <span id="ccnt-vehicles"></span></button>
        <button class="chip" data-cat="weapons" title="HandFireArms, FireArms, Kit, Projectile, SupplyDepot">Weapons &amp; Kits <span id="ccnt-weapons"></span></button>
        <button class="chip" data-cat="soldiers" title="Soldier, AnimatedBundle, AnimatedMesh, SkinnedMesh">Soldiers <span id="ccnt-soldiers"></span></button>
        <button class="chip" data-cat="statics" title="SimpleObject, Bundle, RotationalBundle, DestroyableObject, StandardMesh, TreeMesh">Statics &amp; Parts <span id="ccnt-statics"></span></button>
        <button class="chip" data-cat="effects" title="EffectBundle, Emitter, Particle, LightSource">Effects <span id="ccnt-effects"></span></button>
        <button class="chip" data-cat="gameplay" title="ObjectSpawner, ControlPoint, SpawnPoint, EntryPoint, Camera, SeatObject, Flag">Gameplay <span id="ccnt-gameplay"></span></button>
        <button class="chip" data-cat="ai" title="aiTemplate, aiTemplatePlugIn, NetworkableInfo, LodSelectorTemplate">AI &amp; Network <span id="ccnt-ai"></span></button>
        <span class="chip-sep" aria-hidden="true"></span>
        <button class="chip active" data-layer="all">All Layers</button>
        <button class="chip" data-layer="level">Level</button>
        <button class="chip" data-layer="mod">Mod</button>
        <button class="chip" data-layer="bf1942">BF1942</button>
        <button class="chip chip-ov" id="chip-ov" title="Show only symbols that override a lower layer (e.g. Level/Mod overriding vanilla BF1942)">Overrides (${viewData.overrideCount})</button>
    </div>
</div>
<div class="count-bar">
    <span id="count-bar"></span>
    <span>Click row: Inspect entity &amp; assets &middot; Double-click / ↗: Open definition</span>
</div>
<div class="main-split">
    <div id="tree-scroll">
        <table><tbody id="rows"></tbody></table>
    </div>
    <aside id="inspector" aria-label="Entity and Asset Inspector">
        <div class="insp-hdr">
            <div class="insp-title-row">
                <div class="insp-title" id="insp-title">Entity Inspector</div>
                <div class="insp-btns">
                    <button id="insp-back" style="display:none" title="Back to previous entity">&larr; Back</button>
                    <button id="insp-assemble" style="display:none" title="Assemble full 3D entity with all child parts, wheels, turrets, and EntryPoint helpers">🧊 3D Assemble</button>
                    <button id="insp-jump" style="display:none" title="Open definition in editor">Open Def &nearr;</button>
                    <button id="insp-close" title="Close Entity Inspector">&times;</button>
                </div>
            </div>
            <div class="insp-sub" id="insp-sub"></div>
        </div>
        <div class="insp-body" id="insp-body"></div>
    </aside>
</div>
<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const DATA = ${safeJson};
    const ALL = DATA.items || [];
    const scrollWrap = document.getElementById("tree-scroll");
    const rowsEl = document.getElementById("rows");
    const countEl = document.getElementById("count-bar");
    const searchEl = document.getElementById("search");
    const typeFilterEl = document.getElementById("type-filter");
    const inspEl = document.getElementById("inspector");
    const inspTitleEl = document.getElementById("insp-title");
    const inspSubEl = document.getElementById("insp-sub");
    const inspBodyEl = document.getElementById("insp-body");
    const inspBackBtn = document.getElementById("insp-back");
    const inspAssembleBtn = document.getElementById("insp-assemble");
    const inspJumpBtn = document.getElementById("insp-jump");

    let groupBy = "type"; // "type" | "layer" | "folder"
    let activeCat = "all";
    let activeType = "all";
    let activeLayer = "all";
    let onlyOverrides = false;
    let expandedNodes = new Set();
    let collapsedNodes = new Set();
    let hasCustomExpand = false;
    const expandedLimits = Object.create(null);
    const PER_GROUP_LIMIT = 150;
    let lastAllGroupKeys = [];
    let savedScrollY = 0;
    let scrollSaveTimer = null;
    let isPanelHidden = false;
    let scrollLockUntil = 0;
    let lastUserScrollAt = 0;

    let selectedKey = "";
    let selectedKind = "";
    let selectedLayer = "";
    let selectedRowLoc = null;
    let restoredInspect = null;
    let currentInspLoc = null;
    let inspReqId = 0;
    const inspHistory = [];

    function saveUiState() {
        try {
            const prev = vscode.getState() || {};
            vscode.setState(Object.assign({}, prev, {
                groupBy, activeCat, activeType, activeLayer, onlyOverrides,
                search: searchEl.value || "",
                hasCustomExpand,
                expandedNodes: Array.from(expandedNodes),
                collapsedNodes: Array.from(collapsedNodes),
                scrollY: savedScrollY,
                inspectorOpen: inspEl.classList.contains("open"),
                selectedKind,
                selectedKey
            }));
        } catch (_e) {}
    }

    function restoreScroll() {
        if (savedScrollY > 0 && scrollWrap) {
            scrollLockUntil = Date.now() + 260;
            scrollWrap.scrollTop = savedScrollY;
            requestAnimationFrame(() => {
                scrollWrap.scrollTop = savedScrollY;
                setTimeout(() => { scrollWrap.scrollTop = savedScrollY; }, 50);
                setTimeout(() => { scrollWrap.scrollTop = savedScrollY; }, 140);
            });
        }
    }

    try {
        const prev = vscode.getState();
        if (prev && typeof prev === "object") {
            if (prev.groupBy === "folder" || prev.groupBy === "type" || prev.groupBy === "layer") groupBy = prev.groupBy;
            if (typeof prev.activeCat === "string") activeCat = prev.activeCat;
            if (typeof prev.activeType === "string") activeType = prev.activeType;
            if (typeof prev.activeLayer === "string") activeLayer = prev.activeLayer;
            if (typeof prev.onlyOverrides === "boolean") onlyOverrides = prev.onlyOverrides;
            if (typeof prev.search === "string") searchEl.value = prev.search;
            if (prev.hasCustomExpand) {
                hasCustomExpand = true;
                if (Array.isArray(prev.expandedNodes)) expandedNodes = new Set(prev.expandedNodes.map(String));
                if (Array.isArray(prev.collapsedNodes)) collapsedNodes = new Set(prev.collapsedNodes.map(String));
            }
            if (typeof prev.scrollY === "number" && prev.scrollY > 0) savedScrollY = prev.scrollY;
            if (prev.inspectorOpen && typeof prev.selectedKey === "string" && prev.selectedKey) {
                restoredInspect = { kind: prev.selectedKind || "obj", key: prev.selectedKey };
            }
        }
    } catch (_e) {}

    // Category counts
    const cCounts = { all: ALL.length, vehicles: 0, weapons: 0, soldiers: 0, statics: 0, effects: 0, gameplay: 0, ai: 0 };
    for (const s of ALL) {
        if (cCounts[s.cat] !== undefined) cCounts[s.cat]++;
    }
    for (const c of Object.keys(cCounts)) {
        const el = document.getElementById("ccnt-" + c);
        if (el) el.textContent = "(" + cCounts[c].toLocaleString() + ")";
    }

    function rebuildTypeDropdown() {
        const counts = new Map();
        for (const s of ALL) {
            if (activeCat !== "all" && s.cat !== activeCat) continue;
            if (activeLayer !== "all" && s.lg !== activeLayer) continue;
            if (onlyOverrides && !s.ov) continue;
            counts.set(s.t, (counts.get(s.t) || 0) + 1);
        }
        const sorted = Array.from(counts.entries()).sort((a, b) => (b[1] - a[1]) || a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
        if (activeType !== "all" && !counts.has(activeType)) {
            activeType = "all";
        }
        typeFilterEl.innerHTML = "";
        const optAll = document.createElement("option");
        optAll.value = "all";
        optAll.textContent = "All Types (" + sorted.length + ")";
        typeFilterEl.appendChild(optAll);
        for (const [tName, cnt] of sorted) {
            const o = document.createElement("option");
            o.value = tName;
            o.textContent = tName + " (" + cnt.toLocaleString() + ")";
            typeFilterEl.appendChild(o);
        }
        typeFilterEl.value = activeType;
    }

    function syncControls() {
        for (const b of document.querySelectorAll(".view-btn[data-group]")) {
            b.classList.toggle("active", b.getAttribute("data-group") === groupBy);
        }
        for (const c of document.querySelectorAll(".chip[data-cat]")) {
            c.classList.toggle("active", c.getAttribute("data-cat") === activeCat);
        }
        for (const c of document.querySelectorAll(".chip[data-layer]")) {
            c.classList.toggle("active", c.getAttribute("data-layer") === activeLayer);
        }
        const ovEl = document.getElementById("chip-ov");
        if (ovEl) ovEl.classList.toggle("active", onlyOverrides);
    }

    function openSymbolDef(loc) {
        if (!loc) return;
        savedScrollY = scrollWrap.scrollTop || savedScrollY;
        scrollLockUntil = Date.now() + 700;
        saveUiState();
        vscode.postMessage({
            type: "openSymbol",
            absPath: loc.absPath || loc.abs || "",
            rfaPath: loc.rfaPath || loc.rfa || "",
            rfaMember: loc.rfaMember || loc.mem || "",
            layer: loc.layer || loc.ly || "",
            line: loc.line || loc.ln || 1
        });
    }

    function requestInspect(kind, key, pushHistory = true, rowLoc = null) {
        if (!key) return;
        if (pushHistory && selectedKey && (selectedKey !== key || selectedKind !== kind)) {
            inspHistory.push({ kind: selectedKind, key: selectedKey, layer: selectedLayer });
            if (inspHistory.length > 25) inspHistory.shift();
        }
        selectedKind = kind || "obj";
        selectedKey = String(key).toLowerCase();
        selectedLayer = rowLoc && rowLoc.ly ? String(rowLoc.ly) : "";
        selectedRowLoc = rowLoc || null;
        inspBackBtn.style.display = inspHistory.length > 0 ? "" : "none";
        inspAssembleBtn.style.display = "none";
        inspJumpBtn.style.display = "none";
        currentInspLoc = null;
        inspEl.classList.add("open");
        inspTitleEl.textContent = key;
        inspSubEl.textContent = "Resolving entity hierarchy & assets...";
        inspBodyEl.innerHTML = '<div class="insp-loading">Scanning scripts, meshes, shaders, textures, and sounds...</div>';
        const reqId = ++inspReqId;
        saveUiState();
        vscode.postMessage({ type: "inspectEntity", reqId, kind: selectedKind, key: selectedKey });
        highlightSelectedRow();
    }

    function highlightSelectedRow() {
        for (const tr of rowsEl.querySelectorAll("tr.sym-row.selected")) {
            tr.classList.remove("selected");
        }
        if (!selectedKey) return;
        let hit = null;
        if (selectedLayer) {
            hit = rowsEl.querySelector('tr.sym-row[data-row-key="' + CSS.escape(selectedKind + ":" + selectedKey + ":" + selectedLayer) + '"]');
        }
        if (!hit) {
            hit = rowsEl.querySelector('tr.sym-row[data-key="' + CSS.escape(selectedKind + ":" + selectedKey) + '"]');
        }
        if (hit) hit.classList.add("selected");
    }

    function makeSection(title, count, openByDefault, bodyEl, extraHeaderEl = null) {
        const det = document.createElement("details");
        det.className = "insp-sec";
        if (openByDefault) det.open = true;
        const sum = document.createElement("summary");
        if (extraHeaderEl) {
            const row = document.createElement("span");
            row.className = "sec-hdr-row";
            const lbl = document.createElement("span");
            lbl.textContent = title + " (" + count + ")";
            row.appendChild(lbl);
            row.appendChild(extraHeaderEl);
            sum.appendChild(row);
        } else {
            sum.textContent = title + " (" + count + ")";
        }
        det.appendChild(sum);
        det.appendChild(bodyEl);
        return det;
    }

    function shortRelation(rel) {
        const r = String(rel || "");
        if (!r || r === "root" || r === "addTemplate") return "";
        if (r.startsWith("projectile")) return "proj";
        if (r.startsWith("addArmorEffect")) return r.replace("addArmorEffect", "armor");
        if (r.startsWith("setObjectTemplate")) return r.replace("setObjectTemplate", "spawn");
        if (r.startsWith("template(")) return "emit";
        return r;
    }

    function groupByFolder(items) {
        const map = new Map();
        for (const it of items) {
            const key = (it.source ? (it.source + " :: ") : "") + (it.folder || "(root)");
            let grp = map.get(key);
            if (!grp) {
                grp = { folder: it.folder || "(root)", source: it.source || "", layer: it.layer || "", items: [] };
                map.set(key, grp);
            }
            grp.items.push(it);
        }
        return Array.from(map.values());
    }

    function makeFolderHeader(grp) {
        const hdr = document.createElement("div");
        hdr.className = "insp-folder";
        const left = document.createElement("span");
        left.style.overflow = "hidden";
        left.style.textOverflow = "ellipsis";
        left.style.whiteSpace = "nowrap";
        left.textContent = "📁 " + grp.folder;
        hdr.appendChild(left);
        if (grp.source || grp.layer) {
            const right = document.createElement("span");
            right.className = "ly-badge" + (grp.layer === "LEVEL" ? " ly-level" : (String(grp.layer || "").startsWith("MOD") ? " ly-mod" : ""));
            right.textContent = grp.source || grp.layer;
            hdr.appendChild(right);
        }
        return hdr;
    }

    function renderInspectorData(res) {
        inspBodyEl.innerHTML = "";
        if (!res || !res.ok) {
            inspSubEl.textContent = "";
            inspBodyEl.innerHTML = '<div class="insp-loading">' + String((res && res.error) || "Could not inspect symbol.").replace(/</g, "&lt;") + '</div>';
            return;
        }
        const ent = res.entity || {};
        inspTitleEl.textContent = ent.name || selectedKey;
        currentInspLoc = selectedRowLoc || ent.loc || null;
        inspAssembleBtn.style.display = (ent.kind === "obj") ? "" : "none";
        inspJumpBtn.style.display = currentInspLoc ? "" : "none";

        inspSubEl.innerHTML = "";
        const tp = document.createElement("span");
        tp.className = "type-pill";
        tp.style.marginLeft = "0";
        tp.textContent = ent.type || ent.kind || "";
        inspSubEl.appendChild(tp);
        if (ent.layer) {
            const lb = document.createElement("span");
            lb.className = "ly-badge" + (ent.layer === "LEVEL" ? " ly-level" : (ent.layer.startsWith("MOD") ? " ly-mod" : ""));
            lb.textContent = ent.layer;
            inspSubEl.appendChild(lb);
        }
        const sumTxt = document.createElement("span");
        const parts = [];
        if ((res.scripts || []).length) parts.push(res.scripts.length + (res.scripts.length === 1 ? " script" : " scripts"));
        if ((res.meshes || []).length) parts.push(res.meshes.length + (res.meshes.length === 1 ? " mesh" : " meshes"));
        if ((res.textures || []).length) parts.push(res.textures.length + (res.textures.length === 1 ? " texture" : " textures"));
        if ((res.soundScripts || []).length) parts.push(res.soundScripts.length + " .ssc" + (res.totalWavs ? " (" + res.totalWavs + " .wav)" : ""));
        if ((res.animations || []).length) parts.push(res.animations.length + " anims");
        sumTxt.textContent = parts.join(" · ");
        inspSubEl.appendChild(sumTxt);

        // 1. Component Hierarchy (collapsible tree with ├─ / └─ / │ guides!)
        if (res.hierarchy && (res.hierarchy.children || []).length > 0) {
            const hWrap = document.createElement("div");
            hWrap.className = "hier-tree";
            const collapsedHier = new Set();
            let totalNodes = 0;
            const allBranchIds = [];
            const countAll = (n, pathId) => {
                totalNodes++;
                if ((n.children || []).length > 0) {
                    allBranchIds.push(pathId);
                    n.children.forEach((c, i) => countAll(c, pathId + "/" + i + ":" + c.key));
                }
            };
            countAll(res.hierarchy, "root");

            function renderHierTree() {
                hWrap.innerHTML = "";
                const frag = document.createDocumentFragment();
                function walkH(node, depth, prefixStr, isLast, pathId) {
                    const kids = node.children || [];
                    const hasKids = kids.length > 0;
                    const isOpen = hasKids && !collapsedHier.has(pathId);

                    const row = document.createElement("div");
                    row.className = "hier-node" + (node.missing ? " missing" : "");
                    const left = document.createElement("span");
                    left.className = "hier-left";

                    if (depth > 0) {
                        const g = document.createElement("span");
                        g.className = "hier-guides";
                        g.textContent = prefixStr + (isLast ? "└─ " : "├─ ");
                        left.appendChild(g);
                    }
                    const tog = document.createElement("span");
                    tog.className = "hier-tog";
                    tog.textContent = hasKids ? (isOpen ? "▼" : "▶") : "·";
                    if (hasKids) {
                        tog.title = isOpen ? "Collapse children" : "Expand children";
                        tog.addEventListener("click", (ev) => {
                            ev.stopPropagation();
                            if (collapsedHier.has(pathId)) collapsedHier.delete(pathId);
                            else collapsedHier.add(pathId);
                            renderHierTree();
                        });
                    }
                    left.appendChild(tog);

                    const relTag = shortRelation(node.relation);
                    if (depth > 0 && relTag) {
                        const rel = document.createElement("span");
                        rel.className = "hier-rel";
                        rel.textContent = relTag;
                        left.appendChild(rel);
                    }
                    const nm = document.createElement("span");
                    nm.className = node.missing ? "" : "sym-name";
                    nm.textContent = node.name;
                    left.appendChild(nm);
                    if (node.type) {
                        const t = document.createElement("span");
                        t.className = "type-pill";
                        t.textContent = node.type;
                        left.appendChild(t);
                    }
                    if (hasKids && !isOpen) {
                        const cnt = document.createElement("span");
                        cnt.className = "node-cnt";
                        cnt.style.marginLeft = "5px";
                        cnt.textContent = "(+" + kids.length + ")";
                        left.appendChild(cnt);
                    }
                    row.appendChild(left);

                    const right = document.createElement("span");
                    right.className = "insp-item-meta";
                    if (node.missing) {
                        const ms = document.createElement("span");
                        ms.className = "tag-miss";
                        ms.textContent = "MISSING";
                        right.appendChild(ms);
                    } else {
                        if (node.cycle) right.textContent = "(cycle)";
                        if (node.loc) {
                            const jb = document.createElement("button");
                            jb.className = "jump-mini";
                            jb.textContent = "↗";
                            jb.title = "Open definition in editor";
                            jb.addEventListener("click", (ev) => { ev.stopPropagation(); openSymbolDef(node.loc); });
                            right.appendChild(jb);
                        }
                        row.addEventListener("click", () => {
                            if (node.key !== selectedKey) requestInspect("obj", node.key, true);
                            else if (node.loc) openSymbolDef(node.loc);
                        });
                    }
                    row.appendChild(right);
                    frag.appendChild(row);

                    if (isOpen) {
                        const nextPrefix = depth === 0 ? "" : (prefixStr + (isLast ? "   " : "│  "));
                        for (let i = 0; i < kids.length; i++) {
                            walkH(kids[i], depth + 1, nextPrefix, i === kids.length - 1, pathId + "/" + i + ":" + kids[i].key);
                        }
                    }
                }
                walkH(res.hierarchy, 0, "", true, "root");
                hWrap.appendChild(frag);
            }
            renderHierTree();

            const hBtns = document.createElement("span");
            hBtns.className = "sec-mini-btns";
            const bExp = document.createElement("button");
            bExp.textContent = "Expand";
            bExp.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); collapsedHier.clear(); renderHierTree(); });
            const bCol = document.createElement("button");
            bCol.textContent = "Collapse";
            bCol.addEventListener("click", (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                for (const id of allBranchIds) { if (id !== "root") collapsedHier.add(id); }
                renderHierTree();
            });
            hBtns.appendChild(bExp);
            hBtns.appendChild(bCol);
            inspBodyEl.appendChild(makeSection("Component Hierarchy", totalNodes, true, hWrap, hBtns));
        }

        // 2. Scripts (.con / .inc) — grouped by Folder -> Unique File (with collapsible template blocks!)
        if ((res.scripts || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            const groups = groupByFolder(res.scripts);
            for (const grp of groups) {
                list.appendChild(makeFolderHeader(grp));
                for (const f of grp.items) {
                    const blocks = f.blocks || [];
                    const firstLine = blocks.length > 0 ? blocks[0].line : 1;
                    const wrap = document.createElement("div");
                    wrap.className = "insp-row-wrap clickable";
                    wrap.title = (f.source ? f.source + " :: " : "") + f.relPath;

                    const top = document.createElement("div");
                    top.className = "insp-row-top";
                    const left = document.createElement("span");
                    left.className = "insp-item-main";
                    const tog = document.createElement("span");
                    tog.className = "hier-tog";
                    tog.textContent = blocks.length > 1 ? "▶" : " ";
                    left.appendChild(tog);
                    const fn = document.createElement("span");
                    fn.textContent = "📄 " + f.fileName + (blocks.length === 1 ? ":" + firstLine : "");
                    left.appendChild(fn);
                    top.appendChild(left);

                    const right = document.createElement("span");
                    right.className = "insp-item-meta";
                    if (blocks.length > 1) {
                        const bc = document.createElement("span");
                        bc.textContent = blocks.length + " templates";
                        right.appendChild(bc);
                    } else if (blocks.length === 1) {
                        const bc = document.createElement("span");
                        bc.textContent = blocks[0].templateName + " (" + blocks[0].action + ")";
                        right.appendChild(bc);
                    }
                    const jb = document.createElement("button");
                    jb.className = "jump-mini";
                    jb.textContent = "↗";
                    jb.title = "Open " + f.fileName + " at line " + firstLine;
                    jb.addEventListener("click", (ev) => {
                        ev.stopPropagation();
                        openSymbolDef({ absPath: f.absPath, rfaPath: f.rfaPath, rfaMember: f.rfaMember, layer: f.layer, line: firstLine });
                    });
                    right.appendChild(jb);
                    top.appendChild(right);
                    wrap.appendChild(top);

                    if (blocks.length > 1) {
                        const sub = document.createElement("div");
                        sub.className = "insp-sub-blocks";
                        sub.style.display = "none";
                        for (const b of blocks) {
                            const br = document.createElement("div");
                            br.className = "insp-blk";
                            const bl = document.createElement("span");
                            bl.textContent = ":" + b.line + "  " + b.templateName;
                            const ba = document.createElement("span");
                            ba.className = "insp-item-meta";
                            ba.textContent = b.action;
                            br.appendChild(bl);
                            br.appendChild(ba);
                            br.addEventListener("click", (ev) => {
                                ev.stopPropagation();
                                openSymbolDef({ absPath: f.absPath, rfaPath: f.rfaPath, rfaMember: f.rfaMember, layer: f.layer, line: b.line });
                            });
                            sub.appendChild(br);
                        }
                        wrap.appendChild(sub);
                        wrap.addEventListener("click", () => {
                            const open = sub.style.display !== "none";
                            sub.style.display = open ? "none" : "block";
                            tog.textContent = open ? "▶" : "▼";
                        });
                    } else {
                        wrap.addEventListener("click", () => {
                            openSymbolDef({ absPath: f.absPath, rfaPath: f.rfaPath, rfaMember: f.rfaMember, layer: f.layer, line: firstLine });
                        });
                    }
                    list.appendChild(wrap);
                }
            }
            inspBodyEl.appendChild(makeSection("Scripts (.con / .inc)", res.scripts.length, true, list));
        }

        // 3. 3D Meshes & Companion .rs Shaders — grouped by Archive/Folder, paired with owner & .rs button!
        if ((res.meshes || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            const groups = groupByFolder(res.meshes);
            for (const grp of groups) {
                list.appendChild(makeFolderHeader(grp));
                for (const m of grp.items) {
                    const wrap = document.createElement("div");
                    wrap.className = "insp-row-wrap" + (m.missing ? " missing" : (m.isSm ? " clickable" : ""));
                    wrap.title = (m.source ? m.source + " :: " : "") + m.relPath;

                    const top = document.createElement("div");
                    top.className = "insp-row-top";
                    const left = document.createElement("span");
                    left.className = "insp-item-main";
                    left.textContent = "🧊 " + m.name;
                    top.appendChild(left);

                    const right = document.createElement("span");
                    right.className = "insp-item-meta";
                    if (m.missing) {
                        const ms = document.createElement("span");
                        ms.className = "tag-miss";
                        ms.textContent = "MISSING";
                        right.appendChild(ms);
                    } else {
                        if (m.isSm) {
                            const act = document.createElement("span");
                            act.className = "tag-act";
                            act.textContent = "3D Preview";
                            act.addEventListener("click", (ev) => {
                                ev.stopPropagation();
                                vscode.postMessage({ type: "previewAsset", kind: "mesh", ...m });
                            });
                            right.appendChild(act);
                        }
                        if (m.rs) {
                            const rsb = document.createElement("span");
                            rsb.className = "tag-sec";
                            rsb.textContent = ".rs Shader";
                            rsb.title = "Open " + m.rs.relPath;
                            rsb.addEventListener("click", (ev) => {
                                ev.stopPropagation();
                                openSymbolDef(m.rs);
                            });
                            right.appendChild(rsb);
                        }
                    }
                    top.appendChild(right);
                    wrap.appendChild(top);

                    const sub = document.createElement("div");
                    sub.className = "insp-sub-line";
                    const ownersTxt = (m.owners || []).length > 0 ? "← " + m.owners.slice(0, 3).join(", ") : "";
                    sub.textContent = [ownersTxt, m.geomName && m.geomName !== m.name ? "(" + m.geomName + ")" : ""].filter(Boolean).join(" · ");
                    if (sub.textContent) wrap.appendChild(sub);

                    if (!m.missing && m.isSm) {
                        wrap.addEventListener("click", () => vscode.postMessage({ type: "previewAsset", kind: "mesh", ...m }));
                    }
                    list.appendChild(wrap);
                }
            }
            inspBodyEl.appendChild(makeSection("Meshes & Shaders (.sm / .tm / .rs)", res.meshes.length, true, list));
        }

        // 4. Textures (.dds / .tga) — grouped by Archive/Folder with shader/script provenance!
        if ((res.textures || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            const groups = groupByFolder(res.textures);
            for (const grp of groups) {
                list.appendChild(makeFolderHeader(grp));
                for (const t of grp.items) {
                    const wrap = document.createElement("div");
                    wrap.className = "insp-row-wrap" + (t.missing ? " missing" : " clickable");
                    wrap.title = (t.source ? t.source + " :: " : "") + t.relPath;

                    const top = document.createElement("div");
                    top.className = "insp-row-top";
                    const left = document.createElement("span");
                    left.className = "insp-item-main";
                    left.textContent = "🖼️ " + t.name;
                    top.appendChild(left);

                    const right = document.createElement("span");
                    right.className = "insp-item-meta";
                    if (t.missing) {
                        const ms = document.createElement("span");
                        ms.className = "tag-miss";
                        ms.textContent = "MISSING";
                        right.appendChild(ms);
                    } else {
                        const act = document.createElement("span");
                        act.className = "tag-act";
                        act.textContent = "Preview";
                        right.appendChild(act);
                        wrap.addEventListener("click", () => vscode.postMessage({ type: "previewAsset", kind: "image", ...t }));
                    }
                    top.appendChild(right);
                    wrap.appendChild(top);

                    if ((t.usedBy || []).length > 0) {
                        const sub = document.createElement("div");
                        sub.className = "insp-sub-line";
                        sub.textContent = "← " + t.usedBy.slice(0, 3).join(", ") + (t.usedBy.length > 3 ? " (+" + (t.usedBy.length - 3) + ")" : "");
                        wrap.appendChild(sub);
                    }
                    list.appendChild(wrap);
                }
            }
            inspBodyEl.appendChild(makeSection("Textures (.dds / .tga)", res.textures.length, true, list));
        }

        // 5. Sounds — true nested .ssc -> .wav tree!
        if ((res.soundScripts || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const sc of res.soundScripts) {
                const wavs = sc.wavs || [];
                const wrap = document.createElement("div");
                wrap.className = "insp-row-wrap" + (sc.missing ? " missing" : " clickable");
                wrap.title = (sc.source ? sc.source + " :: " : "") + sc.relPath;

                const top = document.createElement("div");
                top.className = "insp-row-top";
                const left = document.createElement("span");
                left.className = "insp-item-main";
                const tog = document.createElement("span");
                tog.className = "hier-tog";
                tog.textContent = wavs.length > 0 ? "▼" : " ";
                left.appendChild(tog);
                const sn = document.createElement("span");
                sn.textContent = "📜 " + sc.name;
                left.appendChild(sn);
                top.appendChild(left);

                const right = document.createElement("span");
                right.className = "insp-item-meta";
                if (sc.missing) {
                    const ms = document.createElement("span");
                    ms.className = "tag-miss";
                    ms.textContent = "MISSING";
                    right.appendChild(ms);
                } else {
                    if (wavs.length > 0) {
                        const wc = document.createElement("span");
                        wc.textContent = wavs.length + " .wav";
                        right.appendChild(wc);
                    }
                    const jb = document.createElement("button");
                    jb.className = "jump-mini";
                    jb.textContent = "↗";
                    jb.title = "Open " + sc.relPath;
                    jb.addEventListener("click", (ev) => { ev.stopPropagation(); openSymbolDef(sc); });
                    right.appendChild(jb);
                }
                top.appendChild(right);
                wrap.appendChild(top);

                const subPath = document.createElement("div");
                subPath.className = "insp-sub-line";
                subPath.textContent = (sc.source ? "[" + sc.source + "] " : "") + sc.relPath + ((sc.owners || []).length ? " · ← " + sc.owners.slice(0, 2).join(", ") : "");
                wrap.appendChild(subPath);

                if (wavs.length > 0) {
                    const sub = document.createElement("div");
                    sub.className = "insp-sub-blocks";
                    for (const w of wavs) {
                        const wr = document.createElement("div");
                        wr.className = "insp-blk" + (w.missing ? " missing" : "");
                        wr.title = (w.source ? w.source + " :: " : "") + w.relPath;
                        const wl = document.createElement("span");
                        wl.className = "insp-item-main";
                        wl.textContent = "🔊 " + w.name + (w.folder && w.folder !== "(root)" ? "  (" + w.folder + ")" : "");
                        const wrMeta = document.createElement("span");
                        wrMeta.className = "insp-item-meta";
                        if (w.missing) {
                            const ms = document.createElement("span");
                            ms.className = "tag-miss";
                            ms.textContent = "MISSING";
                            wrMeta.appendChild(ms);
                        } else {
                            const act = document.createElement("span");
                            act.className = "tag-act";
                            act.textContent = "Play";
                            wrMeta.appendChild(act);
                            wr.addEventListener("click", (ev) => {
                                ev.stopPropagation();
                                vscode.postMessage({ type: "previewAsset", kind: "audio", ...w });
                            });
                        }
                        wr.appendChild(wl);
                        wr.appendChild(wrMeta);
                        sub.appendChild(wr);
                    }
                    wrap.appendChild(sub);
                    wrap.addEventListener("click", () => {
                        const open = sub.style.display !== "none";
                        sub.style.display = open ? "none" : "block";
                        tog.textContent = open ? "▶" : "▼";
                    });
                } else if (!sc.missing) {
                    wrap.addEventListener("click", () => openSymbolDef(sc));
                }
                list.appendChild(wrap);
            }
            const sndTitle = res.totalWavs ? "Sounds (" + res.soundScripts.length + " .ssc, " + res.totalWavs + " .wav)" : "Sounds (.ssc / .wav)";
            inspBodyEl.appendChild(makeSection(sndTitle, res.soundScripts.length, false, list));
        }

        // 6. Animations & Skeletons (.ske / .skn / .baf) — grouped by Archive/Folder!
        if ((res.animations || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            const groups = groupByFolder(res.animations);
            for (const grp of groups) {
                list.appendChild(makeFolderHeader(grp));
                for (const a of grp.items) {
                    const wrap = document.createElement("div");
                    wrap.className = "insp-row-wrap" + (a.missing ? " missing" : "");
                    wrap.title = (a.source ? a.source + " :: " : "") + a.relPath;
                    const top = document.createElement("div");
                    top.className = "insp-row-top";
                    const left = document.createElement("span");
                    left.className = "insp-item-main";
                    left.textContent = "🦴 " + a.name;
                    const right = document.createElement("span");
                    right.className = "insp-item-meta";
                    right.textContent = a.missing ? "MISSING" : (a.geomType || a.layer || "");
                    top.appendChild(left);
                    top.appendChild(right);
                    wrap.appendChild(top);
                    if ((a.owners || []).length > 0) {
                        const sub = document.createElement("div");
                        sub.className = "insp-sub-line";
                        sub.textContent = "← " + a.owners.slice(0, 3).join(", ");
                        wrap.appendChild(sub);
                    }
                    list.appendChild(wrap);
                }
            }
            inspBodyEl.appendChild(makeSection("Animations & Skeletons (.ske / .skn / .baf)", res.animations.length, false, list));
        }

        // 7. Used By (Reverse references — grouped by Folder -> File with clickable :line chips!)
        if ((res.usedBy || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            const groups = groupByFolder(res.usedBy);
            for (const grp of groups) {
                list.appendChild(makeFolderHeader(grp));
                for (const u of grp.items) {
                    const wrap = document.createElement("div");
                    wrap.className = "insp-row-wrap clickable";
                    wrap.title = (u.source ? u.source + " :: " : "") + u.relPath;
                    const top = document.createElement("div");
                    top.className = "insp-row-top";
                    const left = document.createElement("span");
                    left.className = "insp-item-main";
                    left.textContent = "↳ " + u.fileName;
                    top.appendChild(left);
                    wrap.appendChild(top);
                    wrap.addEventListener("click", () => {
                        openSymbolDef({ absPath: u.absPath, rfaPath: u.rfaPath, rfaMember: u.rfaMember, layer: u.layer, line: (u.lines && u.lines[0]) || 1 });
                    });
                    if ((u.lines || []).length > 0) {
                        const chips = document.createElement("div");
                        chips.className = "line-chips";
                        for (const ln of u.lines.slice(0, 12)) {
                            const ch = document.createElement("span");
                            ch.className = "line-chip";
                            ch.textContent = ":" + ln;
                            ch.addEventListener("click", (ev) => {
                                ev.stopPropagation();
                                openSymbolDef({ absPath: u.absPath, rfaPath: u.rfaPath, rfaMember: u.rfaMember, layer: u.layer, line: ln });
                            });
                            chips.appendChild(ch);
                        }
                        if (u.lines.length > 12) {
                            const more = document.createElement("span");
                            more.className = "insp-item-meta";
                            more.textContent = "+" + (u.lines.length - 12) + " more";
                            chips.appendChild(more);
                        }
                        wrap.appendChild(chips);
                    }
                    list.appendChild(wrap);
                }
            }
            inspBodyEl.appendChild(makeSection("Used By (References)", res.usedBy.length, false, list));
        }

        if (inspBodyEl.childNodes.length === 0) {
            inspBodyEl.innerHTML = '<div class="insp-loading">No linked scripts or external assets found for this symbol.</div>';
        }
    }

    const markUserScroll = () => { lastUserScrollAt = Date.now(); };
    scrollWrap.addEventListener("wheel", markUserScroll, { passive: true });
    scrollWrap.addEventListener("pointerdown", markUserScroll, { passive: true });
    scrollWrap.addEventListener("scroll", () => {
        if (isPanelHidden || document.visibilityState === "hidden" || scrollWrap.clientHeight === 0) return;
        const cur = scrollWrap.scrollTop || 0;
        if (Date.now() < scrollLockUntil) {
            if (cur === 0 && savedScrollY > 0) scrollWrap.scrollTop = savedScrollY;
            return;
        }
        if (cur === 0 && savedScrollY > 0 && (Date.now() - lastUserScrollAt) > 350) {
            scrollWrap.scrollTop = savedScrollY;
            return;
        }
        savedScrollY = cur;
        if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(saveUiState, 120);
    }, { passive: true });

    window.addEventListener("message", (ev) => {
        const m = ev.data;
        if (!m || typeof m !== "object") return;
        if (m.type === "panelHidden") {
            isPanelHidden = true;
            if (scrollWrap.scrollTop > 0) { savedScrollY = scrollWrap.scrollTop; saveUiState(); }
        } else if (m.type === "restoreScroll") {
            isPanelHidden = false;
            restoreScroll();
        } else if (m.type === "inspectResult") {
            if (m.reqId === inspReqId) {
                renderInspectorData(m.result);
            }
        } else if (m.type === "inspectTarget" && m.key) {
            requestInspect(m.kind || "obj", m.key, true);
        }
    });

    function getFiltered() {
        const q = (searchEl.value || "").trim().toLowerCase();
        const terms = q ? q.split(/\\s+/) : [];
        const out = [];
        for (let i = 0; i < ALL.length; i++) {
            const s = ALL[i];
            if (activeCat !== "all" && s.cat !== activeCat) continue;
            if (activeType !== "all" && s.t !== activeType) continue;
            if (activeLayer !== "all" && s.lg !== activeLayer) continue;
            if (onlyOverrides && !s.ov) continue;
            if (terms.length > 0) {
                const hay = (s.n + " " + s.t + " " + s.p + " " + s.ly).toLowerCase();
                let ok = true;
                for (let j = 0; j < terms.length; j++) {
                    if (hay.indexOf(terms[j]) === -1) { ok = false; break; }
                }
                if (!ok) continue;
            }
            out.push(s);
        }
        return out;
    }

    function buildFolderTree(items, keyPrefix) {
        const root = { key: keyPrefix, name: "", icon: "📁", dirs: new Map(), items: [], count: 0 };
        for (const s of items) {
            const clean = String(s.p || "(unknown)").replace(/\\\\/g, "/").replace(/^\\/+|\\/+$/g, "");
            const parts = clean.split("/").filter(Boolean);
            let cur = root;
            cur.count++;
            for (let i = 0; i < parts.length; i++) {
                const seg = parts[i];
                const isFile = i === parts.length - 1;
                const mapKey = (isFile ? "f:" : "d:") + seg.toLowerCase();
                let child = cur.dirs.get(mapKey);
                if (!child) {
                    const nextKey = cur.key + "/" + seg.toLowerCase();
                    child = { key: nextKey, name: seg, icon: isFile ? "📄" : "📁", isFile, dirs: new Map(), items: [], count: 0 };
                    cur.dirs.set(mapKey, child);
                }
                cur = child;
                cur.count++;
            }
            cur.items.push(s);
        }

        function compact(node) {
            const list = [];
            for (const ch of node.dirs.values()) {
                let c = ch;
                while (!c.isFile && c.items.length === 0 && c.dirs.size === 1) {
                    const only = c.dirs.values().next().value;
                    if (only.isFile) break;
                    c = {
                        key: only.key,
                        name: c.name + "/" + only.name,
                        icon: "📁",
                        isFile: false,
                        dirs: only.dirs,
                        items: only.items,
                        count: only.count
                    };
                }
                compact(c);
                list.push(c);
            }
            list.sort((a, b) => {
                if (Boolean(a.isFile) !== Boolean(b.isFile)) return a.isFile ? 1 : -1;
                return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
            });
            node.children = list;
            node.items.sort((a, b) => (a.ln - b.ln) || a.n.toLowerCase().localeCompare(b.n.toLowerCase()));
        }
        compact(root);
        return root;
    }

    function buildTypeTree(items) {
        const root = { key: "type", name: "", children: [], items: [], count: items.length };
        const byType = new Map();
        for (const s of items) {
            const tName = s.t || s.kl;
            let tNode = byType.get(tName.toLowerCase());
            if (!tNode) {
                tNode = { key: "type:" + tName.toLowerCase(), name: tName, icon: "🏷️", children: [], items: [], count: 0 };
                byType.set(tName.toLowerCase(), tNode);
            }
            tNode.count++;
            tNode.items.push(s);
        }
        root.children = Array.from(byType.values()).sort((a, b) => (b.count - a.count) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        for (const tNode of root.children) {
            tNode.items.sort((a, b) =>
                a.n.toLowerCase().localeCompare(b.n.toLowerCase()) ||
                ((a.sh || 0) - (b.sh || 0)) ||
                a.ly.localeCompare(b.ly)
            );
        }
        return root;
    }

    function buildLayerTree(items) {
        const root = { key: "layer", name: "", children: [], items: [], count: items.length };
        const layerRank = (ly) => {
            const u = String(ly || "").toUpperCase();
            if (u === "LEVEL" || u === "FILE") return 0;
            if (u.startsWith("MOD") || u.startsWith("BASE")) return 1;
            return 2;
        };
        const byLayer = new Map();
        for (const s of items) {
            let arr = byLayer.get(s.ly);
            if (!arr) { arr = []; byLayer.set(s.ly, arr); }
            arr.push(s);
        }
        const layerNames = Array.from(byLayer.keys()).sort((a, b) => (layerRank(a) - layerRank(b)) || a.localeCompare(b));
        for (const ly of layerNames) {
            const subItems = byLayer.get(ly);
            const subTree = buildFolderTree(subItems, "layer:" + ly.toLowerCase());
            root.children.push({
                key: "layer:" + ly.toLowerCase(),
                name: ly,
                icon: layerRank(ly) === 0 ? "🗺️" : (layerRank(ly) === 1 ? "📦" : "🎮"),
                children: subTree.children,
                items: subTree.items,
                count: subItems.length
            });
        }
        return root;
    }

    function makeSymRow(s, indentPx, showPath) {
        const tr = document.createElement("tr");
        const isRowSelected = selectedKind === s.k && selectedKey === s.id && (!selectedLayer || selectedLayer === s.ly);
        tr.className = "sym-row" + (isRowSelected ? " selected" : "");
        tr.setAttribute("data-key", s.k + ":" + s.id);
        tr.setAttribute("data-row-key", s.k + ":" + s.id + ":" + s.ly);
        tr.title = s.n + " (" + s.t + ") [" + s.ly + (s.sh && s.by ? ", overridden by " + s.by : "") + "] — " + s.p + ":" + s.ln + " · Click to inspect, double-click to open";
        tr.addEventListener("click", () => {
            requestInspect(s.k, s.id, true, s);
        });
        tr.addEventListener("dblclick", () => {
            openSymbolDef(s);
        });

        const td1 = document.createElement("td");
        td1.style.paddingLeft = indentPx + "px";
        const nameSp = document.createElement("span");
        nameSp.className = "sym-name";
        nameSp.textContent = s.n;
        td1.appendChild(nameSp);

        if (groupBy !== "type") {
            const tp = document.createElement("span");
            tp.className = "type-pill";
            tp.textContent = s.t;
            td1.appendChild(tp);
        }
        if (s.sh) {
            const sh = document.createElement("span");
            sh.className = "sh-pill";
            sh.textContent = "SHADOWED";
            sh.title = s.by ? ("Overridden by higher layer (" + s.by + ")") : "Overridden by a higher layer";
            td1.appendChild(sh);
        } else if (s.ov) {
            const ov = document.createElement("span");
            ov.className = "ov-pill";
            ov.textContent = "OVERRIDE";
            ov.title = "Overrides a lower layer definition";
            td1.appendChild(ov);
        }
        tr.appendChild(td1);

        const tdMeta = document.createElement("td");
        tdMeta.className = "col-meta";
        const parts = [];
        if (showPath) parts.push(s.p + ":" + s.ln);
        else parts.push(":" + s.ln);
        if (s.cc > 0) parts.push(s.cc + (s.cc === 1 ? " child" : " children"));
        if (s.rc > 0) parts.push(s.rc + (s.rc === 1 ? " ref" : " refs"));
        tdMeta.textContent = parts.join(" · ");
        tr.appendChild(tdMeta);

        const tdLy = document.createElement("td");
        tdLy.className = "col-layer";
        const lb = document.createElement("span");
        lb.className = "ly-badge" + (s.lg === "level" ? " ly-level" : (s.lg === "mod" ? " ly-mod" : ""));
        lb.textContent = s.ly;
        tdLy.appendChild(lb);
        if (s.k === "obj" && (s.t === "PlayerControlObject" || s.cc > 0)) {
            const ab = document.createElement("button");
            ab.className = "jump-mini";
            ab.textContent = "🧊";
            ab.title = "3D Assemble " + s.n;
            ab.addEventListener("click", (ev) => {
                ev.stopPropagation();
                vscode.postMessage({ type: "assembleEntity", key: s.id });
            });
            tdLy.appendChild(ab);
        }
        const jb = document.createElement("button");
        jb.className = "jump-mini";
        jb.textContent = "↗";
        jb.title = "Open definition in editor";
        jb.addEventListener("click", (ev) => {
            ev.stopPropagation();
            openSymbolDef(s);
        });
        tdLy.appendChild(jb);
        tr.appendChild(tdLy);

        return tr;
    }

    function render() {
        syncControls();
        rebuildTypeDropdown();
        const filtered = getFiltered();
        const q = (searchEl.value || "").trim();
        countEl.textContent = "Showing " + filtered.length.toLocaleString() + " of " + ALL.length.toLocaleString() + " indexed symbols (" + (groupBy === "folder" ? "Folder Tree" : (groupBy === "type" ? "By Type" : "By Layer")) + ").";

        rowsEl.innerHTML = "";
        if (filtered.length === 0) {
            rowsEl.innerHTML = '<tr><td colspan="3" class="empty">No symbols match the current filter.</td></tr>';
            lastAllGroupKeys = [];
            return;
        }

        const root = groupBy === "type"
            ? buildTypeTree(filtered)
            : (groupBy === "layer" ? buildLayerTree(filtered) : buildFolderTree(filtered, "folder"));

        const allKeys = [];
        const walkKeys = (n) => {
            for (const c of (n.children || [])) {
                allKeys.push(c.key);
                walkKeys(c);
            }
        };
        walkKeys(root);
        lastAllGroupKeys = allKeys;

        const autoExpandAll = Boolean(q);
        const singleRootKey = (!hasCustomExpand && !autoExpandAll && (root.children || []).length === 1)
            ? root.children[0].key
            : "";

        const frag = document.createDocumentFragment();
        const showPathOnSym = (groupBy === "type");

        function renderNode(node, depth) {
            for (const ch of (node.children || [])) {
                const defaultOpen = autoExpandAll || (singleRootKey && ch.key === singleRootKey);
                const isOpen = defaultOpen ? !collapsedNodes.has(ch.key) : expandedNodes.has(ch.key);
                const tr = document.createElement("tr");
                tr.className = "node-row";
                const td = document.createElement("td");
                td.colSpan = 3;
                td.style.paddingLeft = (8 + depth * 18) + "px";
                const box = document.createElement("span");
                box.className = "node-cell";
                const chev = document.createElement("span");
                chev.className = "chev";
                chev.textContent = isOpen ? "▼" : "▶";
                const ico = document.createElement("span");
                ico.textContent = ch.icon === "📁" ? (isOpen ? "📂" : "📁") : (ch.icon || "📁");
                const nm = document.createElement("span");
                nm.className = "node-title";
                nm.textContent = ch.name;
                const cnt = document.createElement("span");
                cnt.className = "node-cnt";
                cnt.textContent = "(" + ch.count.toLocaleString() + ")";
                box.appendChild(chev);
                box.appendChild(ico);
                box.appendChild(nm);
                box.appendChild(cnt);
                td.appendChild(box);
                tr.appendChild(td);
                tr.addEventListener("click", () => {
                    hasCustomExpand = true;
                    if (isOpen) {
                        expandedNodes.delete(ch.key);
                        collapsedNodes.add(ch.key);
                    } else {
                        collapsedNodes.delete(ch.key);
                        expandedNodes.add(ch.key);
                    }
                    savedScrollY = scrollWrap.scrollTop || savedScrollY;
                    render();
                    scrollWrap.scrollTop = savedScrollY;
                    saveUiState();
                });
                frag.appendChild(tr);

                if (isOpen) {
                    renderNode(ch, depth + 1);
                }
            }

            const syms = node.items || [];
            if (syms.length > 0) {
                const lim = expandedLimits[node.key] ? syms.length : PER_GROUP_LIMIT;
                const shown = syms.slice(0, lim);
                const symIndent = 24 + depth * 18;
                for (const s of shown) {
                    frag.appendChild(makeSymRow(s, symIndent, showPathOnSym));
                }
                if (syms.length > lim) {
                    const mtr = document.createElement("tr");
                    mtr.className = "more-row";
                    const mtd = document.createElement("td");
                    mtd.colSpan = 3;
                    const mbtn = document.createElement("button");
                    mbtn.textContent = "Show all " + syms.length.toLocaleString() + " symbols (+" + (syms.length - lim).toLocaleString() + " more)";
                    mbtn.addEventListener("click", () => {
                        expandedLimits[node.key] = true;
                        savedScrollY = scrollWrap.scrollTop || savedScrollY;
                        render();
                        scrollWrap.scrollTop = savedScrollY;
                    });
                    mtd.appendChild(mbtn);
                    mtr.appendChild(mtd);
                    frag.appendChild(mtr);
                }
            }
        }

        renderNode(root, 0);
        rowsEl.appendChild(frag);
    }

    document.getElementById("group-toggle").addEventListener("click", (ev) => {
        const b = ev.target.closest(".view-btn[data-group]");
        if (!b) return;
        groupBy = b.getAttribute("data-group") || "type";
        hasCustomExpand = false;
        expandedNodes.clear();
        collapsedNodes.clear();
        savedScrollY = 0;
        render();
        scrollWrap.scrollTop = 0;
        saveUiState();
    });

    typeFilterEl.addEventListener("change", () => {
        activeType = typeFilterEl.value || "all";
        hasCustomExpand = false;
        expandedNodes.clear();
        collapsedNodes.clear();
        savedScrollY = 0;
        render();
        scrollWrap.scrollTop = 0;
        saveUiState();
    });

    document.getElementById("kind-chips").addEventListener("click", (ev) => {
        const cb = ev.target.closest(".chip[data-cat]");
        if (cb) {
            activeCat = cb.getAttribute("data-cat") || "all";
            activeType = "all";
            hasCustomExpand = false;
            expandedNodes.clear();
            collapsedNodes.clear();
            savedScrollY = 0;
            render();
            scrollWrap.scrollTop = 0;
            saveUiState();
            return;
        }
        const lb = ev.target.closest(".chip[data-layer]");
        if (lb) {
            activeLayer = lb.getAttribute("data-layer") || "all";
            savedScrollY = 0;
            render();
            scrollWrap.scrollTop = 0;
            saveUiState();
            return;
        }
        if (ev.target.closest("#chip-ov")) {
            onlyOverrides = !onlyOverrides;
            savedScrollY = 0;
            render();
            scrollWrap.scrollTop = 0;
            saveUiState();
        }
    });

    searchEl.addEventListener("input", () => {
        collapsedNodes.clear();
        savedScrollY = 0;
        render();
        scrollWrap.scrollTop = 0;
        saveUiState();
    });

    document.getElementById("btn-expand").addEventListener("click", () => {
        hasCustomExpand = true;
        collapsedNodes.clear();
        expandedNodes = new Set(lastAllGroupKeys);
        render();
        saveUiState();
    });
    document.getElementById("btn-collapse").addEventListener("click", () => {
        hasCustomExpand = true;
        expandedNodes.clear();
        collapsedNodes = new Set(lastAllGroupKeys);
        savedScrollY = 0;
        render();
        scrollWrap.scrollTop = 0;
        saveUiState();
    });
    document.getElementById("btn-refresh").addEventListener("click", () => {
        vscode.postMessage({ type: "refresh" });
    });

    inspBackBtn.addEventListener("click", () => {
        const prev = inspHistory.pop();
        if (prev) requestInspect(prev.kind, prev.key, false);
    });
    inspAssembleBtn.addEventListener("click", () => {
        if (selectedKey && selectedKind === "obj") {
            vscode.postMessage({ type: "assembleEntity", key: selectedKey });
        }
    });
    inspJumpBtn.addEventListener("click", () => {
        if (currentInspLoc) openSymbolDef(currentInspLoc);
    });
    document.getElementById("insp-close").addEventListener("click", () => {
        inspEl.classList.remove("open");
        selectedKey = "";
        selectedKind = "";
        saveUiState();
        highlightSelectedRow();
    });

    render();
    restoreScroll();
    if (DATA.initialInspect && DATA.initialInspect.key) {
        requestInspect(DATA.initialInspect.kind || "obj", DATA.initialInspect.key, false);
    } else if (restoredInspect && restoredInspect.key) {
        requestInspect(restoredInspect.kind || "obj", restoredInspect.key, false);
    }
})();
</script>
</body>
</html>`;
}

function createSymbolsBrowserController(vscode, callbacks) {
    let panel = null;
    let lastSymbolsRef = null;

    function populate(symbols, meta, initialInspect = null) {
        if (!panel) return;
        lastSymbolsRef = symbols;
        const viewData = prepareSymbolsViewData(symbols, meta);
        panel.title = `BF1942 Symbols: ${viewData.mod}`;
        panel.webview.html = buildSymbolsBrowserHtml(viewData, initialInspect);
    }

    function open(symbols, meta, initialInspect = null) {
        if (panel) {
            panel.reveal(vscode.ViewColumn.Active);
            if (symbols === lastSymbolsRef) {
                if (initialInspect && initialInspect.key) {
                    panel.webview.postMessage({ type: "inspectTarget", kind: initialInspect.kind || "obj", key: initialInspect.key });
                }
                return panel;
            }
            populate(symbols, meta, initialInspect);
            return panel;
        }
        panel = vscode.window.createWebviewPanel(
            "bf1942.symbolsBrowser",
            `BF1942 Symbols: ${(meta && meta.mod) || "bf1942"}`,
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        panel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-symbols.svg"));
        panel.onDidDispose(() => { panel = null; lastSymbolsRef = null; });
        panel.onDidChangeViewState((e) => {
            if (!panel) return;
            if (!e.webviewPanel.visible) panel.webview.postMessage({ type: "panelHidden" });
            else panel.webview.postMessage({ type: "restoreScroll" });
        });
        panel.webview.onDidReceiveMessage(async (msg) => {
            if (!msg || typeof msg !== "object") return;
            if (msg.type === "openSymbol" && callbacks && typeof callbacks.openSymbol === "function") {
                await callbacks.openSymbol(msg);
            } else if (msg.type === "assembleEntity" && callbacks && typeof callbacks.assembleEntity === "function") {
                await callbacks.assembleEntity(msg);
            } else if (msg.type === "previewAsset" && callbacks && typeof callbacks.previewAsset === "function") {
                await callbacks.previewAsset(msg);
            } else if (msg.type === "inspectEntity" && callbacks && typeof callbacks.inspectEntity === "function") {
                try {
                    const result = await callbacks.inspectEntity(msg);
                    if (panel) panel.webview.postMessage({ type: "inspectResult", reqId: msg.reqId, result });
                } catch (err) {
                    if (panel) {
                        panel.webview.postMessage({
                            type: "inspectResult",
                            reqId: msg.reqId,
                            result: { ok: false, error: err && err.message ? err.message : String(err) }
                        });
                    }
                }
            } else if (msg.type === "refresh" && callbacks && typeof callbacks.refresh === "function") {
                await callbacks.refresh();
            }
        });
        populate(symbols, meta, initialInspect);
        return panel;
    }

    return { open, populate, isOpen: () => Boolean(panel) };
}

module.exports = {
    classifySymbolCategory,
    prepareSymbolsViewData,
    buildSymbolsBrowserHtml,
    createSymbolsBrowserController
};
