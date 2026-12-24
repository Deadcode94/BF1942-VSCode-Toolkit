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

            // Detect multi-layer overrides (e.g. LEVEL overriding MOD/BF1942, or MOD overriding BF1942)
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

            items.push({
                n: String(rec.n || key),
                k: r.kind,
                kl: r.kindLabel,
                t: String(rec.t || r.kindLabel),
                ly: layer,
                lg: classifyLayerGroup(layer),
                ov: isOverride ? 1 : 0,
                rc: refCount,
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

function buildSymbolsBrowserHtml(viewData) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const safeJson = JSON.stringify(viewData).replace(/</g, "\\u003c");
    const envDesc = viewData.modRoot
        ? `Unpacked Mod · ${viewData.modRoot}`
        : `Installed Mod: ${viewData.mod}`;
    const lvlTag = viewData.levelName ? ` · Active Level: ${viewData.levelName}` : "";

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>BF1942 Symbols Browser — ${escapeHtml(viewData.mod)}</title>
<style nonce="${nonce}">
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
    body {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        display: flex;
        flex-direction: column;
    }
    .top {
        padding: 12px 18px 8px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
        flex: 0 0 auto;
    }
    .hdr {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 10px;
    }
    h1 { font-size: 16px; margin: 0 0 3px; font-weight: 600; }
    .meta { font-size: 11.5px; color: var(--vscode-descriptionForeground); }
    .hdr-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    button {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 3px;
        padding: 4px 9px;
        cursor: pointer;
        font-size: 12px;
    }
    button:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.34)); }
    .controls {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-bottom: 7px;
    }
    input[type="search"] {
        flex: 1 1 250px;
        padding: 5px 9px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        font-size: 13px;
        outline: none;
    }
    input[type="search"]:focus { border-color: var(--vscode-focusBorder); }
    .view-toggle {
        display: inline-flex;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        border-radius: 4px;
        overflow: hidden;
    }
    .view-btn {
        border: none;
        border-radius: 0;
        padding: 4px 10px;
        font-size: 11.5px;
        background: transparent;
        color: var(--vscode-descriptionForeground);
    }
    .view-btn + .view-btn { border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35)); }
    .view-btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-weight: 600;
    }
    .chip-row {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        align-items: center;
        margin-bottom: 4px;
    }
    .chip {
        padding: 2px 8px;
        border-radius: 11px;
        font-size: 11.5px;
        background: var(--vscode-editorWidget-background, rgba(128,128,128,0.1));
        color: var(--vscode-foreground);
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.32));
        opacity: 0.78;
    }
    .chip:hover { opacity: 1; }
    .chip.active {
        opacity: 1;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
    }
    .chip-ov.active {
        background: rgba(210, 153, 34, 0.22);
        border-color: rgba(210, 153, 34, 0.65);
        color: var(--vscode-editorWarning-foreground, #d29922);
    }
    .chip-sep {
        width: 1px;
        height: 16px;
        background: var(--vscode-panel-border, rgba(128,128,128,0.35));
        margin: 0 3px;
    }
    .count-bar {
        padding: 5px 18px;
        font-size: 11.5px;
        color: var(--vscode-descriptionForeground);
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.15));
        flex: 0 0 auto;
    }
    #tree-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding: 4px 10px 28px;
    }
    table {
        width: 100%;
        border-collapse: collapse;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 12px;
    }
    td {
        padding: 4px 8px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.12));
        vertical-align: middle;
    }
    tr.node-row {
        cursor: pointer;
        user-select: none;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.05));
    }
    tr.node-row:hover { background: var(--vscode-list-hoverBackground); }
    tr.sym-row { cursor: pointer; }
    tr.sym-row:hover { background: var(--vscode-list-hoverBackground); }
    .node-cell { display: flex; align-items: center; gap: 6px; }
    .chev { display: inline-block; width: 12px; font-size: 10px; opacity: 0.78; text-align: center; flex: 0 0 auto; }
    .node-title { font-weight: 600; }
    .node-cnt { font-family: var(--vscode-font-family, sans-serif); font-size: 11px; color: var(--vscode-descriptionForeground); margin-left: 4px; }
    .sym-name { font-weight: 600; color: var(--vscode-textLink-foreground, #3794ff); }
    .type-pill {
        display: inline-block;
        padding: 0 6px;
        border-radius: 3px;
        font-size: 10.5px;
        background: var(--vscode-badge-background, rgba(128,128,128,0.22));
        color: var(--vscode-badge-foreground, var(--vscode-foreground));
        margin-left: 7px;
        opacity: 0.9;
    }
    .ov-pill {
        display: inline-block;
        padding: 0 5px;
        border-radius: 3px;
        font-size: 10px;
        margin-left: 6px;
        background: rgba(210, 153, 34, 0.18);
        border: 1px solid rgba(210, 153, 34, 0.45);
        color: var(--vscode-editorWarning-foreground, #d29922);
        font-weight: 600;
    }
    .col-meta {
        white-space: nowrap;
        width: 1%;
        text-align: right;
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
    }
    .col-layer {
        white-space: nowrap;
        width: 1%;
        text-align: right;
        font-size: 11px;
    }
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
    .more-row td { text-align: center; padding: 6px; }
    .empty { padding: 28px; text-align: center; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
<div class="top">
    <div class="hdr">
        <div>
            <h1>BF1942 Symbols Browser &mdash; <code>${escapeHtml(viewData.mod)}</code></h1>
            <div class="meta">${escapeHtml(envDesc)}${escapeHtml(lvlTag)} &middot; ${viewData.totalCount.toLocaleString()} indexed symbol(s)${viewData.overrideCount > 0 ? ` &middot; ${viewData.overrideCount.toLocaleString()} multi-layer override(s)` : ""}</div>
        </div>
        <div class="hdr-actions">
            <button id="btn-refresh" title="Re-index symbols for the active mod/level">Refresh</button>
            <button id="btn-expand">Expand All</button>
            <button id="btn-collapse">Collapse All</button>
        </div>
    </div>
    <div class="controls">
        <input id="search" type="search" placeholder="Search symbol name, type (e.g. PlayerControlObject, FireArms, StandardMesh), folder, or file..." />
        <div class="view-toggle" id="group-toggle" role="group" aria-label="Group symbols by">
            <button class="view-btn active" data-group="type" title="Group by ObjectTemplate / GeometryTemplate / subtype">By Type</button>
            <button class="view-btn" data-group="layer" title="Group by VFS layer (LEVEL -> MOD -> BF1942)">By Layer</button>
            <button class="view-btn" data-group="folder" title="Group into collapsible VFS folder & file tree">By Folder</button>
        </div>
    </div>
    <div class="chip-row" id="kind-chips">
        <button class="chip active" data-kind="all">All <span id="kcnt-all"></span></button>
        <button class="chip" data-kind="obj">ObjectTemplate <span id="kcnt-obj"></span></button>
        <button class="chip" data-kind="geom">GeometryTemplate <span id="kcnt-geom"></span></button>
        <button class="chip" data-kind="net">Networkable <span id="kcnt-net"></span></button>
        <button class="chip" data-kind="lod">LodSelector <span id="kcnt-lod"></span></button>
        <button class="chip" data-kind="ai">AI <span id="kcnt-ai"></span></button>
        <span class="chip-sep" aria-hidden="true"></span>
        <button class="chip active" data-layer="all">All Layers</button>
        <button class="chip" data-layer="level">Level</button>
        <button class="chip" data-layer="mod">Mod</button>
        <button class="chip" data-layer="bf1942">BF1942</button>
        <button class="chip chip-ov" id="chip-ov" title="Show only symbols that override a lower layer (e.g. Level/Mod overriding vanilla BF1942)">Overrides (${viewData.overrideCount})</button>
    </div>
</div>
<div class="count-bar" id="count-bar"></div>
<div id="tree-scroll">
    <table><tbody id="rows"></tbody></table>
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

    let groupBy = "type"; // "type" | "layer" | "folder"
    let activeKind = "all";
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

    function saveUiState() {
        try {
            const prev = vscode.getState() || {};
            vscode.setState(Object.assign({}, prev, {
                groupBy, activeKind, activeLayer, onlyOverrides,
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
            if (typeof prev.activeKind === "string") activeKind = prev.activeKind;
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

    // Count symbols by kind
    const kCounts = { all: ALL.length, obj: 0, geom: 0, net: 0, lod: 0, ai: 0 };
    for (const s of ALL) {
        if (s.k === "obj") kCounts.obj++;
        else if (s.k === "geom") kCounts.geom++;
        else if (s.k === "net") kCounts.net++;
        else if (s.k === "lod") kCounts.lod++;
        else kCounts.ai++;
    }
    for (const k of Object.keys(kCounts)) {
        const el = document.getElementById("kcnt-" + k);
        if (el) el.textContent = "(" + kCounts[k].toLocaleString() + ")";
    }

    function syncControls() {
        for (const b of document.querySelectorAll(".view-btn[data-group]")) {
            b.classList.toggle("active", b.getAttribute("data-group") === groupBy);
        }
        for (const c of document.querySelectorAll(".chip[data-kind]")) {
            c.classList.toggle("active", c.getAttribute("data-kind") === activeKind);
        }
        for (const c of document.querySelectorAll(".chip[data-layer]")) {
            c.classList.toggle("active", c.getAttribute("data-layer") === activeLayer);
        }
        const ovEl = document.getElementById("chip-ov");
        if (ovEl) ovEl.classList.toggle("active", onlyOverrides);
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
        }
    });

    function getFiltered() {
        const q = (searchEl.value || "").trim().toLowerCase();
        const terms = q ? q.split(/\\s+/) : [];
        const out = [];
        for (let i = 0; i < ALL.length; i++) {
            const s = ALL[i];
            if (activeKind !== "all") {
                if (activeKind === "ai") {
                    if (s.k !== "ai" && s.k !== "aip") continue;
                } else if (s.k !== activeKind) continue;
            }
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
        const byKind = new Map();
        for (const s of items) {
            let kNode = byKind.get(s.kl);
            if (!kNode) {
                kNode = { key: "type:" + s.kl.toLowerCase(), name: s.kl, icon: "🧩", subMap: new Map(), items: [], count: 0 };
                byKind.set(s.kl, kNode);
            }
            kNode.count++;
            const subName = s.t || s.kl;
            if (subName.toLowerCase() === s.kl.toLowerCase()) {
                kNode.items.push(s);
            } else {
                let tNode = kNode.subMap.get(subName.toLowerCase());
                if (!tNode) {
                    tNode = { key: kNode.key + ":" + subName.toLowerCase(), name: subName, icon: "🏷️", children: [], items: [], count: 0 };
                    kNode.subMap.set(subName.toLowerCase(), tNode);
                }
                tNode.count++;
                tNode.items.push(s);
            }
        }
        const kindOrder = ["ObjectTemplate", "GeometryTemplate", "NetworkableInfo", "LodSelectorTemplate", "aiTemplate", "aiTemplatePlugIn"];
        for (const kl of kindOrder) {
            const kNode = byKind.get(kl);
            if (!kNode) continue;
            const subs = Array.from(kNode.subMap.values()).sort((a, b) => (b.count - a.count) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
            for (const sub of subs) sub.items.sort((a, b) => a.n.toLowerCase().localeCompare(b.n.toLowerCase()));
            kNode.items.sort((a, b) => a.n.toLowerCase().localeCompare(b.n.toLowerCase()));
            kNode.children = subs;
            root.children.push(kNode);
        }
        return root;
    }

    function buildLayerTree(items) {
        const root = { key: "layer", name: "", children: [], items: [], count: items.length };
        const buckets = new Map();
        const rankOf = (ly) => {
            const up = String(ly || "").toUpperCase();
            if (up === "LEVEL" || up === "FILE") return 0;
            if (up.startsWith("MOD") || up.startsWith("BASE")) return 1;
            return 2;
        };
        for (const s of items) {
            let b = buckets.get(s.ly);
            if (!b) {
                b = { layer: s.ly, rank: rankOf(s.ly), items: [] };
                buckets.set(s.ly, b);
            }
            b.items.push(s);
        }
        const sorted = Array.from(buckets.values()).sort((a, b) => (a.rank - b.rank) || a.layer.localeCompare(b.layer));
        for (const b of sorted) {
            const subTree = buildFolderTree(b.items, "layer:" + b.layer.toLowerCase());
            root.children.push({
                key: "layer:" + b.layer.toLowerCase(),
                name: b.layer,
                icon: b.rank === 0 ? "🗺️" : (b.rank === 1 ? "📦" : "🏛️"),
                children: subTree.children,
                items: subTree.items,
                count: b.items.length
            });
        }
        return root;
    }

    function makeSymRow(s, indentPx, showPath) {
        const tr = document.createElement("tr");
        tr.className = "sym-row";
        tr.title = s.n + " (" + s.t + ") — " + s.p + ":" + s.ln;
        tr.addEventListener("click", () => {
            savedScrollY = scrollWrap.scrollTop || savedScrollY;
            scrollLockUntil = Date.now() + 700;
            saveUiState();
            vscode.postMessage({
                type: "openSymbol",
                absPath: s.abs,
                rfaPath: s.rfa,
                rfaMember: s.mem,
                layer: s.ly,
                line: s.ln
            });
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
        if (s.rc > 0) parts.push(s.rc + (s.rc === 1 ? " ref" : " refs"));
        tdMeta.textContent = parts.join(" · ");
        tr.appendChild(tdMeta);

        const tdLy = document.createElement("td");
        tdLy.className = "col-layer";
        const lb = document.createElement("span");
        lb.className = "ly-badge" + (s.lg === "level" ? " ly-level" : (s.lg === "mod" ? " ly-mod" : ""));
        lb.textContent = s.ly;
        tdLy.appendChild(lb);
        tr.appendChild(tdLy);

        return tr;
    }

    function render() {
        syncControls();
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

    document.getElementById("kind-chips").addEventListener("click", (ev) => {
        const kb = ev.target.closest(".chip[data-kind]");
        if (kb) {
            activeKind = kb.getAttribute("data-kind") || "all";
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

    render();
    restoreScroll();
})();
</script>
</body>
</html>`;
}

function createSymbolsBrowserController(vscode, callbacks) {
    let panel = null;

    function populate(symbols, meta) {
        if (!panel) return;
        const viewData = prepareSymbolsViewData(symbols, meta);
        panel.title = `BF1942 Symbols: ${viewData.mod}`;
        panel.webview.html = buildSymbolsBrowserHtml(viewData);
    }

    function open(symbols, meta) {
        if (panel) {
            panel.reveal(vscode.ViewColumn.Active);
            populate(symbols, meta);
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
            } else if (msg.type === "refresh" && callbacks && typeof callbacks.refresh === "function") {
                await callbacks.refresh();
            }
        });
        populate(symbols, meta);
        return panel;
    }

    return { open, populate, isOpen: () => Boolean(panel) };
}

module.exports = {
    prepareSymbolsViewData,
    buildSymbolsBrowserHtml,
    createSymbolsBrowserController
};
