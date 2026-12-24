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
            const first = locs[0];
            if (!Array.isArray(first) || first.length < 6) continue;

            const layer = String(first[0] || "BASE");
            const line = Number(first[1]) || 1;
            const absPath = String(first[3] || "");
            const rfaIdx = (typeof first[4] === "number") ? first[4] : -1;
            const rfaPath = (rfaIdx >= 0 && rfaIdx < rfaTable.length) ? String(rfaTable[rfaIdx] || "") : "";
            const rfaMember = String(first[5] || "");

            const distinctLayerGroups = new Set();
            for (const tup of locs) {
                if (Array.isArray(tup) && tup[0]) {
                    distinctLayerGroups.add(String(tup[0]).toUpperCase());
                }
            }
            const isOverride = distinctLayerGroups.size > 1;
            if (isOverride) overrideCount++;

            const relPath = deriveCleanRelPath(absPath, rfaMember, modRoot, levelDir);
            const refCount = Array.isArray(rec.r) ? rec.r.length : 0;
            const childCount = Array.isArray(rec.c) ? rec.c.length : 0;
            const typeStr = String(rec.t || r.kindLabel);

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
    .col-meta {
        width: 32%;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        font-family: var(--vscode-editor-font-family, monospace);
        text-align: right;
    }
    .col-layer { width: 108px; text-align: right; }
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
    }
    .hier-node {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 3px 6px;
        border-radius: 3px;
        font-size: 11.5px;
        cursor: pointer;
    }
    .hier-node:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    .hier-rel {
        font-size: 10px;
        color: var(--vscode-descriptionForeground);
        margin-right: 4px;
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
                scrollY: savedScrollY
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

    function requestInspect(kind, key, pushHistory = true) {
        if (!key) return;
        if (pushHistory && selectedKey && (selectedKey !== key || selectedKind !== kind)) {
            inspHistory.push({ kind: selectedKind, key: selectedKey });
            if (inspHistory.length > 25) inspHistory.shift();
        }
        selectedKind = kind || "obj";
        selectedKey = String(key).toLowerCase();
        inspBackBtn.style.display = inspHistory.length > 0 ? "" : "none";
        inspJumpBtn.style.display = "none";
        currentInspLoc = null;
        inspEl.classList.add("open");
        inspTitleEl.textContent = key;
        inspSubEl.textContent = "Resolving entity hierarchy & assets...";
        inspBodyEl.innerHTML = '<div class="insp-loading">Scanning scripts, meshes, shaders, textures, and sounds...</div>';
        const reqId = ++inspReqId;
        vscode.postMessage({ type: "inspectEntity", reqId, kind: selectedKind, key: selectedKey });
        highlightSelectedRow();
    }

    function highlightSelectedRow() {
        for (const tr of rowsEl.querySelectorAll("tr.sym-row.selected")) {
            tr.classList.remove("selected");
        }
        if (!selectedKey) return;
        const hit = rowsEl.querySelector('tr.sym-row[data-key="' + CSS.escape(selectedKind + ":" + selectedKey) + '"]');
        if (hit) hit.classList.add("selected");
    }

    function makeSection(title, count, openByDefault, bodyEl) {
        const det = document.createElement("details");
        det.className = "insp-sec";
        if (openByDefault) det.open = true;
        const sum = document.createElement("summary");
        sum.textContent = title + " (" + count + ")";
        det.appendChild(sum);
        det.appendChild(bodyEl);
        return det;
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
        currentInspLoc = ent.loc || null;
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
        if ((res.scripts || []).length) parts.push(res.scripts.length + " scripts");
        if ((res.meshes || []).length) parts.push(res.meshes.length + " meshes");
        if ((res.textures || []).length) parts.push(res.textures.length + " textures");
        if ((res.sounds || []).length) parts.push(res.sounds.length + " sounds");
        if ((res.animations || []).length) parts.push(res.animations.length + " anims");
        sumTxt.textContent = parts.join(" · ");
        inspSubEl.appendChild(sumTxt);

        // 1. Component Hierarchy
        if (res.hierarchy && (res.hierarchy.children || []).length > 0) {
            const hWrap = document.createElement("div");
            hWrap.className = "insp-list";
            let totalNodes = 0;
            function walkH(node, depth) {
                totalNodes++;
                const row = document.createElement("div");
                row.className = "hier-node" + (node.missing ? " missing" : "");
                row.style.paddingLeft = (6 + depth * 14) + "px";
                const left = document.createElement("span");
                left.className = "insp-item-main";
                if (depth > 0 && node.relation) {
                    const rel = document.createElement("span");
                    rel.className = "hier-rel";
                    rel.textContent = node.relation + " → ";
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
                hWrap.appendChild(row);
                for (const ch of (node.children || [])) walkH(ch, depth + 1);
            }
            walkH(res.hierarchy, 0);
            inspBodyEl.appendChild(makeSection("Component Hierarchy", totalNodes, true, hWrap));
        }

        // 2. Scripts (.con / .inc)
        if ((res.scripts || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const s of res.scripts) {
                const row = document.createElement("div");
                row.className = "insp-item";
                row.title = s.label + ":" + s.line + " (" + s.templateName + ")";
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "📄 " + s.label + ":" + s.line;
                const right = document.createElement("span");
                right.className = "insp-item-meta";
                right.textContent = s.templateName + " (" + s.action + ")";
                row.appendChild(left);
                row.appendChild(right);
                row.addEventListener("click", () => openSymbolDef(s));
                list.appendChild(row);
            }
            inspBodyEl.appendChild(makeSection("Scripts (.con / .inc)", res.scripts.length, true, list));
        }

        // 3. 3D Meshes & .rs Shaders
        const meshShaderCount = (res.meshes || []).length + (res.shaders || []).length;
        if (meshShaderCount > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const m of (res.meshes || [])) {
                const row = document.createElement("div");
                row.className = "insp-item" + (m.missing ? " missing" : "");
                row.title = (m.rfaMember || m.absPath || m.rawPath) + " (" + m.geomName + ")";
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "🧊 " + m.name;
                const right = document.createElement("span");
                right.className = "insp-item-meta";
                if (m.missing) {
                    const ms = document.createElement("span");
                    ms.className = "tag-miss";
                    ms.textContent = "MISSING";
                    right.appendChild(ms);
                } else if (m.isSm) {
                    const act = document.createElement("span");
                    act.className = "tag-act";
                    act.textContent = "3D Preview";
                    right.appendChild(act);
                    row.addEventListener("click", () => vscode.postMessage({ type: "previewAsset", kind: "mesh", ...m }));
                }
                row.appendChild(left);
                row.appendChild(right);
                list.appendChild(row);
            }
            for (const sh of (res.shaders || [])) {
                const row = document.createElement("div");
                row.className = "insp-item";
                row.title = sh.rfaMember || sh.absPath || sh.name;
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "🎨 " + sh.name;
                const right = document.createElement("span");
                right.className = "insp-item-meta";
                right.textContent = "shader";
                row.appendChild(left);
                row.appendChild(right);
                row.addEventListener("click", () => openSymbolDef(sh));
                list.appendChild(row);
            }
            inspBodyEl.appendChild(makeSection("Meshes & Shaders (.sm / .tm / .rs)", meshShaderCount, true, list));
        }

        // 4. Textures (.dds / .tga)
        if ((res.textures || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const t of res.textures) {
                const row = document.createElement("div");
                row.className = "insp-item" + (t.missing ? " missing" : "");
                row.title = t.rfaMember || t.absPath || t.rawPath;
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "🖼️ " + t.name;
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
                    row.addEventListener("click", () => vscode.postMessage({ type: "previewAsset", kind: "image", ...t }));
                }
                row.appendChild(left);
                row.appendChild(right);
                list.appendChild(row);
            }
            inspBodyEl.appendChild(makeSection("Textures (.dds / .tga)", res.textures.length, true, list));
        }

        // 5. Sounds (.ssc & .wav)
        const sndCount = (res.soundScripts || []).length + (res.sounds || []).length;
        if (sndCount > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const sc of (res.soundScripts || [])) {
                const row = document.createElement("div");
                row.className = "insp-item" + (sc.missing ? " missing" : "");
                row.title = sc.rfaMember || sc.absPath || sc.rawPath;
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "📜 " + sc.name;
                const right = document.createElement("span");
                right.className = "insp-item-meta";
                right.textContent = sc.missing ? "MISSING" : ".ssc";
                if (!sc.missing) row.addEventListener("click", () => openSymbolDef(sc));
                row.appendChild(left);
                row.appendChild(right);
                list.appendChild(row);
            }
            for (const w of (res.sounds || [])) {
                const row = document.createElement("div");
                row.className = "insp-item" + (w.missing ? " missing" : "");
                row.title = w.rfaMember || w.absPath || w.rawPath;
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "🔊 " + w.name;
                const right = document.createElement("span");
                right.className = "insp-item-meta";
                if (w.missing) {
                    const ms = document.createElement("span");
                    ms.className = "tag-miss";
                    ms.textContent = "MISSING";
                    right.appendChild(ms);
                } else {
                    const act = document.createElement("span");
                    act.className = "tag-act";
                    act.textContent = "Play";
                    right.appendChild(act);
                    row.addEventListener("click", () => vscode.postMessage({ type: "previewAsset", kind: "audio", ...w }));
                }
                row.appendChild(left);
                row.appendChild(right);
                list.appendChild(row);
            }
            inspBodyEl.appendChild(makeSection("Sounds (.ssc / .wav)", sndCount, false, list));
        }

        // 6. Animations & Skeletons (.ske / .skn / .baf)
        if ((res.animations || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const a of res.animations) {
                const row = document.createElement("div");
                row.className = "insp-item" + (a.missing ? " missing" : "");
                row.title = a.rfaMember || a.absPath || a.rawPath;
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "🦴 " + a.name;
                const right = document.createElement("span");
                right.className = "insp-item-meta";
                right.textContent = a.missing ? "MISSING" : (a.layer || a.geomType || "");
                row.appendChild(left);
                row.appendChild(right);
                list.appendChild(row);
            }
            inspBodyEl.appendChild(makeSection("Animations & Skeletons (.ske / .skn / .baf)", res.animations.length, false, list));
        }

        // 7. Used By (Reverse references)
        if ((res.usedBy || []).length > 0) {
            const list = document.createElement("div");
            list.className = "insp-list";
            for (const u of res.usedBy) {
                const row = document.createElement("div");
                row.className = "insp-item";
                row.title = u.label + ":" + u.line;
                const left = document.createElement("span");
                left.className = "insp-item-main";
                left.textContent = "↳ " + u.label + ":" + u.line;
                row.appendChild(left);
                row.addEventListener("click", () => openSymbolDef(u));
                list.appendChild(row);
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
            tNode.items.sort((a, b) => a.n.toLowerCase().localeCompare(b.n.toLowerCase()));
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
        tr.className = "sym-row" + (selectedKind === s.k && selectedKey === s.id ? " selected" : "");
        tr.setAttribute("data-key", s.k + ":" + s.id);
        tr.title = s.n + " (" + s.t + ") — " + s.p + ":" + s.ln + " · Click to inspect, double-click to open";
        tr.addEventListener("click", () => {
            requestInspect(s.k, s.id, true);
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
        if (s.ov) {
            const ov = document.createElement("span");
            ov.className = "ov-pill";
            ov.textContent = "OVERRIDE";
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
    inspJumpBtn.addEventListener("click", () => {
        if (currentInspLoc) openSymbolDef(currentInspLoc);
    });
    document.getElementById("insp-close").addEventListener("click", () => {
        inspEl.classList.remove("open");
        selectedKey = "";
        selectedKind = "";
        highlightSelectedRow();
    });

    render();
    restoreScroll();
    if (DATA.initialInspect && DATA.initialInspect.key) {
        requestInspect(DATA.initialInspect.kind || "obj", DATA.initialInspect.key, false);
    }
})();
</script>
</body>
</html>`;
}

function createSymbolsBrowserController(vscode, callbacks) {
    let panel = null;

    function populate(symbols, meta, initialInspect = null) {
        if (!panel) return;
        const viewData = prepareSymbolsViewData(symbols, meta);
        panel.title = `BF1942 Symbols: ${viewData.mod}`;
        panel.webview.html = buildSymbolsBrowserHtml(viewData, initialInspect);
    }

    function open(symbols, meta, initialInspect = null) {
        if (panel) {
            panel.reveal(vscode.ViewColumn.Active);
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
        panel.onDidDispose(() => { panel = null; });
        panel.onDidChangeViewState((e) => {
            if (!panel) return;
            if (!e.webviewPanel.visible) panel.webview.postMessage({ type: "panelHidden" });
            else panel.webview.postMessage({ type: "restoreScroll" });
        });
        panel.webview.onDidReceiveMessage(async (msg) => {
            if (!msg || typeof msg !== "object") return;
            if (msg.type === "openSymbol" && callbacks && typeof callbacks.openSymbol === "function") {
                await callbacks.openSymbol(msg);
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
