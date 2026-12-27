"use strict";

const crypto = require("crypto");

function escapeHtml(str) {
    return String(str == null ? "" : str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Normalize raw `bf42_tool.py find-usages --json` payload into clean view data.
 */
function prepareUsagesViewData(report) {
    const r = (report && typeof report === "object") ? report : {};
    const normalizeHit = (h) => ({
        file: String((h && h.file) || ""),
        line: Number(h && h.line) || 1,
        role: String((h && h.role) || "ref").toLowerCase(),
        snippet: String((h && h.snippet) || ""),
        absPath: String((h && (h.abs_path || h.absPath)) || ""),
        rfaPath: String((h && (h.rfa_path || h.rfaPath)) || ""),
        rfaMember: String((h && (h.rfa_member || h.rfaMember)) || ""),
        layer: String((h && h.layer) || "MOD")
    });

    const modHits = (Array.isArray(r.mod_hits) ? r.mod_hits : []).map(normalizeHit);
    const levelHits = (Array.isArray(r.level_hits) ? r.level_hits : []).map((lv) => ({
        level: String((lv && lv.level) || ""),
        hits: (Array.isArray(lv && lv.hits) ? lv.hits : []).map(normalizeHit)
    })).filter((lv) => lv.hits.length > 0);

    const totalHits = modHits.length + levelHits.reduce((acc, lv) => acc + lv.hits.length, 0);
    return {
        template: String(r.template || ""),
        mod: String(r.mod || "bf1942"),
        totalHits: Number(r.total_hits) || totalHits,
        levelsScanned: Number(r.levels_scanned) || 0,
        levelsMatched: Number(r.levels_matched) || levelHits.length,
        modHits,
        levelHits
    };
}

/**
 * Format filtered Find Usages results as a clickable Markdown report.
 */
function formatUsagesMarkdownReport(viewData) {
    const d = prepareUsagesViewData(viewData);
    const lines = [];
    lines.push(`# BF1942 Template Usages — \`${d.template}\``);
    lines.push("");
    lines.push(`- **Mod:** \`${d.mod}\``);
    lines.push(`- **Total hits:** ${d.totalHits} (${d.modHits.length} in mod archives, ${d.levelsMatched}/${d.levelsScanned} level(s) matched)`);
    lines.push("");

    if (d.modHits.length > 0) {
        lines.push(`## Mod: ${d.mod} (${d.modHits.length})`);
        lines.push("");
        for (const h of d.modHits) {
            lines.push(`- **[${h.role}]** \`${h.file}:${h.line}\` — \`${h.snippet}\``);
        }
        lines.push("");
    }
    for (const lv of d.levelHits) {
        lines.push(`## Level: ${lv.level} (${lv.hits.length})`);
        lines.push("");
        for (const h of lv.hits) {
            lines.push(`- **[${h.role}]** \`${h.file}:${h.line}\` — \`${h.snippet}\``);
        }
        lines.push("");
    }
    if (d.totalHits === 0) {
        lines.push("_No usages found._");
    }
    return lines.join("\n");
}

/**
 * Build interactive HTML for the BF1942 Find Template Usages webview panel.
 */
function buildUsagesWebviewHtml(report) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const viewData = prepareUsagesViewData(report);
    const safeJson = JSON.stringify(viewData).replace(/</g, "\\u003c");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>BF1942 Usages — ${escapeHtml(viewData.template)}</title>
<style nonce="${nonce}">
    :root { color-scheme: light dark; }
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
    body {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        line-height: 1.45;
        display: flex;
        flex-direction: column;
    }
    #scroll-root {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 16px 20px 32px;
        box-sizing: border-box;
    }
    .header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
        padding-bottom: 12px;
        margin-bottom: 14px;
    }
    h1 { font-size: 18px; margin: 0 0 6px; font-weight: 600; }
    h1 code {
        font-family: var(--vscode-editor-font-family, monospace);
        color: var(--vscode-textLink-foreground, #3794ff);
    }
    .meta {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        display: flex;
        flex-wrap: wrap;
        gap: 12px;
    }
    .meta code { font-family: var(--vscode-editor-font-family, monospace); color: var(--vscode-foreground); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .tpl-lookup { display: inline-flex; gap: 4px; align-items: center; }
    input[type="search"], input[type="text"] {
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 4px 8px;
        font-size: 12px;
    }
    button {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 3px;
        padding: 4px 10px;
        cursor: pointer;
        font-size: 12px;
    }
    button:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.32)); }
    .btn-primary {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground, var(--vscode-button-background)); }
    .summary-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        margin-bottom: 14px;
    }
    .stat-card {
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.08));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        border-radius: 4px;
        padding: 8px 12px;
        min-width: 112px;
    }
    .stat-label { font-size: 11px; color: var(--vscode-descriptionForeground); text-transform: uppercase; letter-spacing: 0.4px; }
    .stat-val { font-size: 18px; font-weight: 600; margin-top: 2px; }
    .stat-sub { font-size: 12px; font-weight: 400; color: var(--vscode-descriptionForeground); margin-left: 3px; }
    .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-bottom: 10px;
    }
    #filter-search { flex: 1 1 240px; min-width: 180px; }
    .chip-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-bottom: 12px;
    }
    .chip-lbl {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        text-transform: uppercase;
        letter-spacing: 0.3px;
        margin-right: 2px;
    }
    .chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 9px;
        border-radius: 12px;
        font-size: 11.5px;
        background: transparent;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        color: var(--vscode-descriptionForeground);
    }
    .chip.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
    }
    .chip.dimmed { opacity: 0.55; }
    .chip-cnt { font-size: 10.5px; opacity: 0.85; }
    .sep { width: 1px; height: 18px; background: var(--vscode-panel-border, rgba(128,128,128,0.3)); margin: 0 4px; }
    details.grp-card {
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        border-radius: 4px;
        margin-bottom: 8px;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        overflow: hidden;
    }
    details.grp-card > summary {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 7px 11px;
        cursor: pointer;
        user-select: none;
        list-style: none;
        font-weight: 600;
    }
    details.grp-card > summary::-webkit-details-marker { display: none; }
    details.grp-card > summary:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12)); }
    .arrow { font-size: 10px; opacity: 0.75; transition: transform 0.12s ease; display: inline-block; }
    details.grp-card[open] > summary .arrow { transform: rotate(90deg); }
    .grp-title { font-size: 13px; }
    .grp-tag {
        font-size: 10px;
        font-weight: 500;
        padding: 1px 6px;
        border-radius: 8px;
        background: rgba(128,128,128,0.2);
        color: var(--vscode-descriptionForeground);
    }
    .grp-right { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; font-weight: 500; font-size: 11.5px; }
    .hit-list {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.16));
        background: var(--vscode-editor-background);
    }
    .hit-row {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 8px;
        padding: 5px 12px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.1));
    }
    .hit-row:last-child { border-bottom: none; }
    .hit-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08)); }
    .role-pill {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.3px;
        padding: 1px 6px;
        border-radius: 3px;
        flex: 0 0 auto;
    }
    .role-create { color: #4ec9b0; background: rgba(78, 201, 176, 0.16); }
    .role-active { color: #dcdcaa; background: rgba(220, 220, 170, 0.16); }
    .role-spawn  { color: #ce9178; background: rgba(206, 145, 120, 0.18); }
    .role-child  { color: #c586c0; background: rgba(197, 134, 192, 0.16); }
    .role-ref    { color: #9cdcfe; background: rgba(156, 220, 254, 0.14); }
    .loc-link {
        color: var(--vscode-textLink-foreground, #3794ff);
        text-decoration: none;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 12px;
        cursor: pointer;
        flex: 0 1 auto;
        overflow-wrap: anywhere;
    }
    .loc-link:hover { text-decoration: underline; }
    .snippet {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11.5px;
        color: var(--vscode-descriptionForeground);
        flex: 1 1 260px;
        overflow-wrap: anywhere;
    }
    .snippet mark {
        background: rgba(234, 179, 8, 0.25);
        color: var(--vscode-foreground);
        border-radius: 2px;
        padding: 0 2px;
    }
    .empty-state {
        padding: 24px;
        text-align: center;
        color: var(--vscode-descriptionForeground);
        border: 1px dashed var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 4px;
    }
</style>
</head>
<body>
<div id="scroll-root">
    <div class="header">
        <div>
            <h1>Template Usages &mdash; <code>${escapeHtml(viewData.template)}</code></h1>
            <div class="meta">
                <span>Mod: <code>${escapeHtml(viewData.mod)}</code></span>
                <span>Scanned: <strong>${viewData.levelsScanned}</strong> level(s)</span>
                <span>Click any file:line to open beside this panel</span>
            </div>
        </div>
        <div class="actions">
            <form class="tpl-lookup" id="tpl-lookup-form">
                <input type="text" id="tpl-lookup-input" value="${escapeHtml(viewData.template)}" placeholder="Search another template..." aria-label="Template name" />
                <button type="submit" class="btn-primary" title="Find usages of this template across mod and all levels">Find</button>
            </form>
            <button type="button" id="btn-expand">Expand All</button>
            <button type="button" id="btn-collapse">Collapse All</button>
            <button type="button" id="btn-md" title="Open filtered usages as a Markdown document">Open as Markdown</button>
        </div>
    </div>

    <div class="summary-bar">
        <div class="stat-card"><div class="stat-label">Total Usages</div><div id="stat-total" class="stat-val">${viewData.totalHits}</div></div>
        <div class="stat-card"><div class="stat-label">Mod Archives</div><div id="stat-mod" class="stat-val">${viewData.modHits.length}</div></div>
        <div class="stat-card"><div class="stat-label">Levels Matched</div><div id="stat-levels" class="stat-val">${viewData.levelsMatched}<span class="stat-sub">/ ${viewData.levelsScanned}</span></div></div>
        <div class="stat-card"><div class="stat-label">Definitions</div><div id="stat-create" class="stat-val">0</div></div>
        <div class="stat-card"><div class="stat-label">Spawns</div><div id="stat-spawn" class="stat-val">0</div></div>
    </div>

    <div class="toolbar">
        <input type="search" id="filter-search" placeholder="Filter by level, file path, role, or code snippet..." />
    </div>

    <div class="chip-row" id="role-bar"></div>
    <div class="chip-row" id="scope-bar"></div>

    <div id="results-root"></div>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const DATA = ${safeJson};

    const VANILLA_BF1942_LEVELS = new Set([
        "aberdeen", "battle_of_britain", "battle_of_the_bulge", "battleaxe",
        "berlin", "bocage", "coral_sea", "el_alamein", "gazala", "guadalcanal",
        "invasion_of_the_philippines", "iwo_jima", "kharkov", "kursk",
        "liberation_of_caen", "market_garden", "midway", "omaha_beach",
        "stalingrad", "tobruk", "wake"
    ]);
    const isBf1942 = String(DATA.mod || "").toLowerCase() === "bf1942";
    const ROLE_ORDER = ["create", "active", "child", "spawn", "ref"];

    const groups = [];
    if (DATA.modHits.length > 0) {
        groups.push({
            id: "mod",
            title: "Mod Archives (" + DATA.mod + ")",
            kind: "mod",
            isVanilla: false,
            hits: DATA.modHits
        });
    }
    for (const lv of DATA.levelHits) {
        groups.push({
            id: "lvl:" + lv.level,
            title: "Level: " + lv.level,
            levelName: lv.level,
            kind: "level",
            isVanilla: isBf1942 && VANILLA_BF1942_LEVELS.has(String(lv.level || "").toLowerCase()),
            hits: lv.hits
        });
    }

    const totalAll = groups.reduce((acc, g) => acc + g.hits.length, 0);
    const totalMod = DATA.modHits.length;
    const totalCreate = groups.reduce((acc, g) => acc + g.hits.filter((h) => h.role === "create").length, 0);
    const totalSpawn = groups.reduce((acc, g) => acc + g.hits.filter((h) => h.role === "spawn").length, 0);

    let searchTerm = "";
    let selectedRoles = new Set(); // empty = all roles
    let scopeFilter = "all"; // "all" | "mod" | "levels" | "vanilla" | "custom"

    function esc(s) {
        return String(s == null ? "" : s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function highlightToken(snippet, tok) {
        const safe = esc(snippet);
        if (!tok) return safe;
        const re = new RegExp("\\\\b(" + tok.replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&") + ")\\\\b", "gi");
        return safe.replace(re, "<mark>$1</mark>");
    }

    function groupMatchesScope(g) {
        if (scopeFilter === "all") return true;
        if (scopeFilter === "mod") return g.kind === "mod";
        if (scopeFilter === "levels") return g.kind === "level";
        if (scopeFilter === "vanilla") return g.kind === "level" && g.isVanilla;
        if (scopeFilter === "custom") return g.kind === "level" && !g.isVanilla;
        return true;
    }

    function hitMatchesText(g, h) {
        if (!searchTerm) return true;
        const hay = (g.title + " " + h.role + " " + h.file + " " + h.snippet).toLowerCase();
        return hay.includes(searchTerm);
    }

    function hitMatchesAll(g, h) {
        if (!groupMatchesScope(g)) return false;
        if (selectedRoles.size > 0 && !selectedRoles.has(h.role)) return false;
        return hitMatchesText(g, h);
    }

    function renderRoleBar() {
        const host = document.getElementById("role-bar");
        if (!host) return;
        const counts = Object.create(null);
        for (const r of ROLE_ORDER) counts[r] = 0;
        for (const g of groups) {
            if (!groupMatchesScope(g)) continue;
            for (const h of g.hits) {
                if (!hitMatchesText(g, h)) continue;
                counts[h.role] = (counts[h.role] || 0) + 1;
            }
        }
        const present = ROLE_ORDER.filter((r) => counts[r] > 0 || selectedRoles.has(r));
        if (present.length === 0) {
            host.innerHTML = "";
            return;
        }
        const hasSel = selectedRoles.size > 0;
        let html = '<span class="chip-lbl">Role:</span>';
        html += '<button type="button" class="chip' + (!hasSel ? ' active' : '') + '" data-role="">All</button>';
        for (const r of present) {
            const on = selectedRoles.has(r);
            const cls = "chip" + (on ? " active" : (hasSel ? " dimmed" : ""));
            html += '<button type="button" class="' + cls + '" data-role="' + esc(r) + '" title="Click to toggle, double-click to solo">' +
                '<span class="role-pill role-' + esc(r) + '">' + esc(r) + '</span>' +
                '<span class="chip-cnt">(' + (counts[r] || 0) + ')</span>' +
            '</button>';
        }
        host.innerHTML = html;
        for (const btn of host.querySelectorAll(".chip[data-role]")) {
            btn.addEventListener("click", () => {
                const r = btn.getAttribute("data-role") || "";
                if (!r) selectedRoles.clear();
                else if (selectedRoles.has(r)) selectedRoles.delete(r);
                else selectedRoles.add(r);
                renderAll();
            });
            btn.addEventListener("dblclick", () => {
                const r = btn.getAttribute("data-role") || "";
                if (!r) return;
                if (selectedRoles.size === 1 && selectedRoles.has(r)) selectedRoles.clear();
                else selectedRoles = new Set([r]);
                renderAll();
            });
        }
    }

    function renderScopeBar() {
        const host = document.getElementById("scope-bar");
        if (!host) return;
        const levelGroups = groups.filter((g) => g.kind === "level");
        const hasMod = DATA.modHits.length > 0;
        const hasLevels = levelGroups.length > 0;
        if (!hasMod && !isBf1942) {
            host.innerHTML = "";
            return;
        }
        const vanillaCnt = levelGroups.filter((g) => g.isVanilla).length;
        const customCnt = levelGroups.filter((g) => !g.isVanilla).length;
        const btns = [{ id: "all", label: "All (" + groups.length + ")" }];
        if (hasMod && hasLevels) {
            btns.push({ id: "mod", label: "Mod Archives (" + DATA.modHits.length + ")" });
            btns.push({ id: "levels", label: "Levels (" + levelGroups.length + ")" });
        }
        if (isBf1942 && hasLevels) {
            if (vanillaCnt > 0) btns.push({ id: "vanilla", label: "Vanilla Levels (" + vanillaCnt + ")" });
            if (customCnt > 0) btns.push({ id: "custom", label: "Non-Vanilla Levels (" + customCnt + ")" });
        }
        let html = '<span class="chip-lbl">Scope:</span>';
        for (const b of btns) {
            html += '<button type="button" class="chip' + (scopeFilter === b.id ? ' active' : '') + '" data-scope="' + esc(b.id) + '">' + esc(b.label) + '</button>';
        }
        host.innerHTML = html;
        for (const btn of host.querySelectorAll(".chip[data-scope]")) {
            btn.addEventListener("click", () => {
                scopeFilter = btn.getAttribute("data-scope") || "all";
                renderAll();
            });
        }
    }

    function renderResults() {
        const root = document.getElementById("results-root");
        if (!root) return;

        let fTotal = 0;
        let fMod = 0;
        let fLevels = 0;
        let fCreate = 0;
        let fSpawn = 0;
        const matchedGroups = [];

        for (let gi = 0; gi < groups.length; gi++) {
            const g = groups[gi];
            const hits = [];
            for (let hi = 0; hi < g.hits.length; hi++) {
                const h = g.hits[hi];
                if (!hitMatchesAll(g, h)) continue;
                hits.push({ h, hi });
                fTotal++;
                if (g.kind === "mod") fMod++;
                if (h.role === "create") fCreate++;
                if (h.role === "spawn") fSpawn++;
            }
            if (hits.length > 0) {
                if (g.kind === "level") fLevels++;
                matchedGroups.push({ g, gi, hits });
            }
        }

        const setStat = (id, cur, tot) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.innerHTML = (cur === tot)
                ? esc(String(cur))
                : (esc(String(cur)) + '<span class="stat-sub">/ ' + esc(String(tot)) + '</span>');
        };
        setStat("stat-total", fTotal, totalAll);
        setStat("stat-mod", fMod, totalMod);
        const lvEl = document.getElementById("stat-levels");
        if (lvEl) {
            lvEl.innerHTML = esc(String(fLevels)) + '<span class="stat-sub">/ ' + esc(String(DATA.levelsScanned)) + '</span>';
        }
        setStat("stat-create", fCreate, totalCreate);
        setStat("stat-spawn", fSpawn, totalSpawn);

        if (matchedGroups.length === 0) {
            root.innerHTML = '<div class="empty-state">' + (totalAll === 0
                ? ('No active usages of <code>' + esc(DATA.template) + '</code> found in <code>' + esc(DATA.mod) + '</code> or its ' + DATA.levelsScanned + ' level(s).')
                : 'No usages match the current filter.') + '</div>';
            return;
        }

        const defaultOpen = matchedGroups.length <= 3;
        const blocks = [];
        for (const mg of matchedGroups) {
            const openAttr = defaultOpen ? " open" : "";
            const tag = (isBf1942 && mg.g.kind === "level")
                ? ('<span class="grp-tag">' + (mg.g.isVanilla ? "vanilla" : "custom") + '</span>')
                : '';
            let rowsHtml = "";
            for (const item of mg.hits) {
                const h = item.h;
                const roleCls = "role-" + (ROLE_ORDER.includes(h.role) ? h.role : "ref");
                const locText = h.file + ":" + h.line;
                const canOpen = Boolean((h.rfaPath && h.rfaMember) || h.absPath);
                const locHtml = canOpen
                    ? '<a href="#" class="loc-link" data-gi="' + mg.gi + '" data-hi="' + item.hi + '" title="Open at line ' + esc(h.line) + ' (beside)">' + esc(locText) + '</a>'
                    : '<span class="loc-link">' + esc(locText) + '</span>';
                rowsHtml +=
                    '<div class="hit-row">' +
                        '<span class="role-pill ' + roleCls + '">' + esc(h.role) + '</span>' +
                        locHtml +
                        '<span class="snippet">' + highlightToken(h.snippet, DATA.template) + '</span>' +
                    '</div>';
            }
            blocks.push(
                '<details class="grp-card"' + openAttr + '>' +
                    '<summary>' +
                        '<span class="arrow">&#9654;</span>' +
                        '<span class="grp-title">' + esc(mg.g.title) + '</span>' +
                        tag +
                        '<span class="grp-right">' + mg.hits.length + (mg.hits.length === 1 ? ' hit' : ' hits') + '</span>' +
                    '</summary>' +
                    '<div class="hit-list">' + rowsHtml + '</div>' +
                '</details>'
            );
        }
        root.innerHTML = blocks.join("");
    }

    function renderAll() {
        renderRoleBar();
        renderScopeBar();
        renderResults();
    }

    document.getElementById("results-root").addEventListener("click", (ev) => {
        const link = ev.target.closest(".loc-link[data-gi]");
        if (!link) return;
        ev.preventDefault();
        const gi = Number(link.getAttribute("data-gi"));
        const hi = Number(link.getAttribute("data-hi"));
        const h = groups[gi] && groups[gi].hits[hi];
        if (!h) return;
        vscode.postMessage({
            type: "openLocation",
            absPath: h.absPath,
            rfaPath: h.rfaPath,
            rfaMember: h.rfaMember,
            layer: h.layer,
            line: h.line
        });
    });

    document.getElementById("filter-search").addEventListener("input", (ev) => {
        searchTerm = String(ev.target.value || "").trim().toLowerCase();
        renderAll();
    });

    document.getElementById("tpl-lookup-form").addEventListener("submit", (ev) => {
        ev.preventDefault();
        const inp = document.getElementById("tpl-lookup-input");
        const nextName = String((inp && inp.value) || "").trim();
        if (nextName) {
            vscode.postMessage({ type: "searchTemplate", template: nextName });
        }
    });

    document.getElementById("btn-expand").addEventListener("click", () => {
        for (const el of document.querySelectorAll("#results-root details")) el.open = true;
    });
    document.getElementById("btn-collapse").addEventListener("click", () => {
        for (const el of document.querySelectorAll("#results-root details")) el.open = false;
    });
    document.getElementById("btn-md").addEventListener("click", () => {
        const modHits = [];
        const levelHits = [];
        for (const g of groups) {
            const matched = g.hits.filter((h) => hitMatchesAll(g, h));
            if (matched.length === 0) continue;
            if (g.kind === "mod") modHits.push(...matched);
            else levelHits.push({ level: g.levelName, hits: matched });
        }
        vscode.postMessage({
            type: "exportMarkdown",
            filtered: {
                template: DATA.template,
                mod: DATA.mod,
                total_hits: modHits.length + levelHits.reduce((a, lv) => a + lv.hits.length, 0),
                levels_scanned: DATA.levelsScanned,
                levels_matched: levelHits.length,
                mod_hits: modHits,
                level_hits: levelHits
            }
        });
    });

    renderAll();
})();
</script>
</body>
</html>`;
}

module.exports = {
    prepareUsagesViewData,
    formatUsagesMarkdownReport,
    buildUsagesWebviewHtml
};
