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

function shortenDiagnosticFile(rawFile) {
    return String(rawFile || "").replace(/^\[[^\]]+\]\//i, "");
}

/**
 * Flatten audit report diagnostics into a clean, serializable structure for the Webview UI.
 */
function prepareAuditViewData(report) {
    const rawKind = report && report.audit_kind;
    const auditKind = (rawKind === "mod" || rawKind === "full-mod") ? rawKind : "levels";
    const modeLabels = {
        deps: "Cross-Level Dependencies Only",
        errors: auditKind === "mod" ? "Errors Only" : "Errors & Cross-Level Dependencies",
        all: "Full Check (Errors & Warnings)"
    };
    const results = Array.isArray(report && report.results) ? report.results : [];
    const levels = results.map((lvl) => {
        const diags = Array.isArray(lvl.diagnostics) ? lvl.diagnostics : [];
        return {
            level: String(lvl.level || ""),
            archives: Array.isArray(lvl.archives) ? lvl.archives : [],
            errors: Number(lvl.errors) || 0,
            warnings: Number(lvl.warnings) || 0,
            diagnostics: diags.map((d) => ({
                code: String(d.code || "BF42"),
                severity: String(d.severity || "WARN").toUpperCase(),
                shortFile: shortenDiagnosticFile(d.file),
                line: Math.max(1, Number(d.line) || 1),
                message: String(d.message || ""),
                rfaPath: d.rfa_path ? String(d.rfa_path) : "",
                rfaMember: d.rfa_member ? String(d.rfa_member) : "",
                absPath: d.abs_path ? String(d.abs_path) : ""
            }))
        };
    });

    const depGraph = Array.isArray(report && report.dependency_graph) ? report.dependency_graph : [];
    return {
        auditKind,
        mod: String((report && report.mod) || "bf1942"),
        source: String((report && report.source) || ""),
        mode: String((report && report.mode) || "deps"),
        modeLabel: modeLabels[report && report.mode] || String((report && report.mode) || "deps"),
        scriptsScanned: Number(report && report.scripts_scanned) || 0,
        overridesCount: Number(report && report.overrides_count) || 0,
        totalLevels: Number(report && report.total_levels) || 0,
        levelsWithIssues: Number(report && report.levels_with_issues) || 0,
        levelsWithCrossDeps: Number(report && report.levels_with_cross_deps) || 0,
        totalErrors: Number(report && report.total_errors) || 0,
        totalWarnings: Number(report && report.total_warnings) || 0,
        depGraph,
        levels
    };
}

function buildAuditReportHtml(report) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const viewData = prepareAuditViewData(report);
    const isModOnly = viewData.auditKind === "mod";
    const isFullMod = viewData.auditKind === "full-mod";
    const headingTitle = isFullMod
        ? "BF1942 Full Mod Audit (Objects, Scripts & Levels)"
        : (isModOnly ? "BF1942 Mod Audit (Objects & Scripts)" : "BF1942 Level Audit");
    const searchPlaceholder = isFullMod
        ? "Filter by category (Objects/Vehicles), level (Level: GC_Hoth), file, code, or message..."
        : (isModOnly
            ? "Filter by category (e.g. Objects/Vehicles), file, diagnostic code, or message..."
            : "Filter by level, file, diagnostic code (e.g. MISSING_TEMPLATE, BAD_ENVMAP_PREFIX), or message...");
    const safeJson = JSON.stringify(viewData).replace(/</g, "\\u003c");
    const statCardsHtml = isFullMod
        ? `<div class="stat-card"><div class="stat-label">Mod Scripts</div><div class="stat-val">${viewData.scriptsScanned}</div></div>
        <div class="stat-card"><div class="stat-label">Levels Scanned</div><div class="stat-val">${viewData.totalLevels}</div></div>
        <div class="stat-card"><div class="stat-label">Errors</div><div class="stat-val stat-err">${viewData.totalErrors}</div></div>
        <div class="stat-card"><div class="stat-label">Warnings</div><div class="stat-val stat-warn">${viewData.totalWarnings}</div></div>
        <div class="stat-card"><div class="stat-label">Vanilla Overrides</div><div class="stat-val">${viewData.overridesCount}</div></div>`
        : (isModOnly
            ? `<div class="stat-card"><div class="stat-label">Scripts Scanned</div><div class="stat-val">${viewData.scriptsScanned}</div></div>
        <div class="stat-card"><div class="stat-label">Categories w/ Issues</div><div class="stat-val">${viewData.levelsWithIssues}</div></div>
        <div class="stat-card"><div class="stat-label">Errors</div><div class="stat-val stat-err">${viewData.totalErrors}</div></div>
        <div class="stat-card"><div class="stat-label">Warnings</div><div class="stat-val stat-warn">${viewData.totalWarnings}</div></div>
        <div class="stat-card"><div class="stat-label">Vanilla Overrides</div><div class="stat-val">${viewData.overridesCount}</div></div>`
            : `<div class="stat-card"><div class="stat-label">Levels Scanned</div><div class="stat-val">${viewData.totalLevels}</div></div>
        <div class="stat-card"><div class="stat-label">Levels w/ Findings</div><div class="stat-val">${viewData.levelsWithIssues}</div></div>
        <div class="stat-card"><div class="stat-label">Errors</div><div class="stat-val stat-err">${viewData.totalErrors}</div></div>
        <div class="stat-card"><div class="stat-label">Warnings</div><div class="stat-val stat-warn">${viewData.totalWarnings}</div></div>
        <div class="stat-card"><div class="stat-label">Cross-Level Deps</div><div class="stat-val">${viewData.levelsWithCrossDeps}</div></div>`);
    const crossChipHtml = isModOnly
        ? ""
        : `<span class="chip-sep" aria-hidden="true"></span><button class="chip chip-flag" id="chip-cross" data-flag="CROSS" title="Filter to cross-level dependencies only (combines with active severity toggles)">Cross-Deps <span class="chip-cnt" id="cnt-cross">0</span></button>`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>BF1942 Audit Report — ${escapeHtml(viewData.mod)}</title>
<style nonce="${nonce}">
    :root { color-scheme: light dark; }
    html, body {
        height: 100%;
        overflow: hidden;
        margin: 0;
        padding: 0;
    }
    body {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: var(--vscode-font-size, 13px);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        line-height: 1.45;
        display: flex;
        flex-direction: column;
    }
    #report-scroll {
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
    h1 {
        font-size: 18px;
        margin: 0 0 6px;
        font-weight: 600;
    }
    .meta {
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        display: flex;
        flex-wrap: wrap;
        gap: 14px;
    }
    .meta code {
        font-family: var(--vscode-editor-font-family, monospace);
        color: var(--vscode-foreground);
    }
    .actions { display: flex; gap: 8px; align-items: center; }
    button {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 3px;
        padding: 5px 11px;
        cursor: pointer;
        font-size: 12px;
    }
    button:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.32)); }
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
        min-width: 115px;
    }
    .stat-label { font-size: 11px; color: var(--vscode-descriptionForeground); text-transform: uppercase; letter-spacing: 0.4px; }
    .stat-val { font-size: 18px; font-weight: 600; margin-top: 2px; }
    .stat-err { color: var(--vscode-errorForeground, #f14c4c); }
    .stat-warn { color: var(--vscode-editorWarning-foreground, #cca700); }
    .toolbar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-bottom: 14px;
    }
    input[type="search"] {
        flex: 1 1 260px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 5px 9px;
        font-size: 13px;
    }
    .chip {
        padding: 4px 10px;
        border-radius: 12px;
        font-size: 12px;
        cursor: pointer;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        background: transparent;
        color: var(--vscode-descriptionForeground);
        opacity: 0.72;
        transition: opacity 0.1s ease, background 0.1s ease;
    }
    .chip:hover { opacity: 1; }
    .chip.active {
        opacity: 1;
        color: var(--vscode-foreground);
        font-weight: 600;
    }
    .chip[data-sev="ERROR"].active {
        background: rgba(241, 76, 76, 0.18);
        border-color: var(--vscode-errorForeground, #f14c4c);
        color: var(--vscode-errorForeground, #f14c4c);
    }
    .chip[data-sev="WARN"].active {
        background: rgba(204, 167, 0, 0.18);
        border-color: var(--vscode-editorWarning-foreground, #cca700);
        color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .chip[data-sev="INFO"].active {
        background: rgba(55, 148, 255, 0.18);
        border-color: var(--vscode-editorInfo-foreground, #3794ff);
        color: var(--vscode-editorInfo-foreground, #3794ff);
    }
    .chip-flag.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
    }
    .chip-cnt {
        font-size: 11px;
        opacity: 0.85;
        margin-left: 2px;
    }
    .chip-sep {
        width: 1px;
        height: 18px;
        background: var(--vscode-panel-border, rgba(128,128,128,0.35));
        margin: 0 2px;
    }
    h2 {
        font-size: 15px;
        margin: 18px 0 8px;
        font-weight: 600;
    }
    table {
        width: 100%;
        border-collapse: collapse;
        margin-bottom: 14px;
        font-size: 12px;
    }
    th, td {
        text-align: left;
        padding: 6px 10px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
    }
    th {
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.08));
        font-weight: 600;
    }
    .missing-tag { color: var(--vscode-errorForeground, #f14c4c); font-weight: 600; }
    details.dep-card {
        margin-bottom: 14px;
    }
    details.dep-card .dep-body {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
        background: var(--vscode-editor-background);
        overflow-x: auto;
    }
    details.dep-card table {
        margin-bottom: 0;
    }
    details.level-card {
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.24));
        border-radius: 4px;
        margin-bottom: 10px;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
    }
    details.level-card summary {
        cursor: pointer;
        padding: 8px 12px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
        list-style: none;
        user-select: none;
    }
    details.level-card summary::-webkit-details-marker { display: none; }
    .lvl-arrow { font-size: 10px; width: 12px; display: inline-block; color: var(--vscode-descriptionForeground); }
    details[open] .lvl-arrow { transform: rotate(90deg); }
    .lvl-name { font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); font-size: 13px; }
    .lvl-arch { font-size: 11px; color: var(--vscode-descriptionForeground); }
    .lvl-counts { margin-left: auto; display: flex; gap: 8px; font-size: 12px; }
    .badge-err { color: var(--vscode-errorForeground, #f14c4c); font-weight: 600; }
    .badge-warn { color: var(--vscode-editorWarning-foreground, #cca700); font-weight: 600; }
    .badge-info { color: var(--vscode-editorInfo-foreground, #3794ff); font-weight: 600; }
    .diag-list {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
        background: var(--vscode-editor-background);
    }
    .diag-row {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 8px;
        row-gap: 2px;
        padding: 4px 10px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.12));
        font-size: 12px;
        line-height: 1.4;
    }
    .diag-row:last-child { border-bottom: none; }
    .diag-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08)); }
    .sev-pill {
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.3px;
        padding: 0 5px;
        border-radius: 3px;
        flex: 0 0 auto;
    }
    .sev-ERROR {
        color: var(--vscode-errorForeground, #f14c4c);
        background: rgba(241, 76, 76, 0.14);
    }
    .sev-WARN {
        color: var(--vscode-editorWarning-foreground, #cca700);
        background: rgba(204, 167, 0, 0.14);
    }
    .sev-INFO {
        color: var(--vscode-editorInfo-foreground, #3794ff);
        background: rgba(55, 148, 255, 0.14);
    }
    .diag-code {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        flex: 0 0 auto;
    }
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
    .loc-plain {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
        flex: 0 1 auto;
        overflow-wrap: anywhere;
    }
    .diag-msg {
        flex: 1 1 260px;
        overflow-wrap: anywhere;
    }
    .more-bar {
        padding: 6px 12px;
        text-align: center;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.05));
    }
    .empty-state {
        padding: 20px;
        text-align: center;
        color: var(--vscode-descriptionForeground);
        border: 1px dashed var(--vscode-panel-border, rgba(128,128,128,0.3));
        border-radius: 4px;
    }
</style>
</head>
<body>
<div id="report-scroll">
    <div class="header">
        <div>
            <h1>${headingTitle} — <code>${escapeHtml(viewData.mod)}</code></h1>
            <div class="meta">
                <span>Mode: <strong>${escapeHtml(viewData.modeLabel)}</strong></span>
                <span>Source: <code>${escapeHtml(viewData.source)}</code></span>
            </div>
        </div>
        <div class="actions">
            <button id="btn-problems" title="Pin currently filtered findings into VS Code's Problems panel (persists as you click through files and updates live on save)">Send Filtered to Problems</button>
            <button id="btn-clear-problems" title="Clear pinned BF1942 Audit findings from the Problems panel">Clear Audit Problems</button>
            <button id="btn-expand">Expand All</button>
            <button id="btn-collapse">Collapse All</button>
            <button id="btn-md" title="Open this report as a Markdown document">Open as Markdown</button>
        </div>
    </div>

    <div class="summary-bar">
        ${statCardsHtml}
    </div>

    <div id="dep-section"></div>

    <div class="toolbar">
        <input id="search" type="search" placeholder="${escapeHtml(searchPlaceholder)}" />
        <button class="chip" id="chip-err" data-sev="ERROR" title="Click to toggle Errors, double-click to solo">Errors <span class="chip-cnt" id="cnt-err">0</span></button>
        <button class="chip" id="chip-warn" data-sev="WARN" title="Click to toggle Warnings, double-click to solo">Warnings <span class="chip-cnt" id="cnt-warn">0</span></button>
        <button class="chip" id="chip-info" data-sev="INFO" title="Click to toggle Info, double-click to solo">Info <span class="chip-cnt" id="cnt-info">0</span></button>
        ${crossChipHtml}
    </div>

    <div id="results-root"></div>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const DATA = ${safeJson};
    const scrollWrap = document.getElementById("report-scroll");
    let savedScrollY = 0;
    let scrollSaveTimer = null;
    let isPanelHidden = false;
    let scrollLockUntil = 0;
    let lastUserScrollAt = 0;
    let depsOpenState = null;

    // Count totals per severity & cross-deps to power chip badges + smart defaults
    const totalCounts = { ERROR: 0, WARN: 0, INFO: 0, CROSS: 0 };
    for (const lvl of DATA.levels || []) {
        for (const d of lvl.diagnostics || []) {
            if (d.severity === "ERROR") totalCounts.ERROR++;
            else if (d.severity === "WARN") totalCounts.WARN++;
            else totalCounts.INFO++;
            if (d.code === "CROSS_LEVEL_DEPENDENCY") totalCounts.CROSS++;
        }
    }
    const defaultShowInfo = (totalCounts.ERROR === 0 && totalCounts.WARN === 0 && totalCounts.INFO > 0);
    let enabledSevs = { ERROR: true, WARN: true, INFO: defaultShowInfo };
    let onlyCrossDeps = false;

    function saveUiState() {
        try {
            const prev = vscode.getState() || {};
            vscode.setState(Object.assign({}, prev, {
                scrollY: savedScrollY,
                depsOpen: depsOpenState,
                enabledSevs: enabledSevs,
                onlyCrossDeps: onlyCrossDeps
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
        if (prev) {
            if (typeof prev.scrollY === "number" && prev.scrollY > 0) {
                savedScrollY = prev.scrollY;
            }
            if (typeof prev.depsOpen === "boolean") {
                depsOpenState = prev.depsOpen;
            }
            if (prev.enabledSevs && typeof prev.enabledSevs === "object") {
                enabledSevs = {
                    ERROR: Boolean(prev.enabledSevs.ERROR),
                    WARN: Boolean(prev.enabledSevs.WARN),
                    INFO: Boolean(prev.enabledSevs.INFO)
                };
            }
            if (typeof prev.onlyCrossDeps === "boolean") {
                onlyCrossDeps = prev.onlyCrossDeps;
            }
        }
    } catch (_e) {}

    const markUserScroll = () => { lastUserScrollAt = Date.now(); };
    if (scrollWrap) {
        scrollWrap.addEventListener("wheel", markUserScroll, { passive: true });
        scrollWrap.addEventListener("pointerdown", markUserScroll, { passive: true });
        scrollWrap.addEventListener("touchmove", markUserScroll, { passive: true });
        window.addEventListener("keydown", (ev) => {
            if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(ev.key)) {
                markUserScroll();
            }
        }, { passive: true });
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
    }

    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            isPanelHidden = true;
            saveUiState();
        } else if (document.visibilityState === "visible") {
            isPanelHidden = false;
            restoreScroll();
        }
    });

    window.addEventListener("message", (ev) => {
        const m = ev.data;
        if (!m || typeof m !== "object") return;
        if (m.type === "persistState" && m.state) {
            try {
                const prev = vscode.getState() || {};
                vscode.setState(Object.assign({}, prev, m.state, {
                    scrollY: savedScrollY,
                    depsOpen: depsOpenState,
                    enabledSevs: enabledSevs,
                    onlyCrossDeps: onlyCrossDeps
                }));
            } catch (_e) {}
        } else if (m.type === "panelHidden") {
            if (scrollWrap && scrollWrap.scrollTop > 0) {
                savedScrollY = scrollWrap.scrollTop;
            }
            isPanelHidden = true;
            saveUiState();
        } else if (m.type === "restoreScroll") {
            isPanelHidden = false;
            restoreScroll();
        }
    });
    vscode.postMessage({ type: "ready" });
    let searchTerm = "";
    const expandedLimits = Object.create(null);
    const INITIAL_PER_LEVEL = 80;

    function syncFilterChips() {
        const elErr = document.getElementById("cnt-err");
        const elWarn = document.getElementById("cnt-warn");
        const elInfo = document.getElementById("cnt-info");
        const elCross = document.getElementById("cnt-cross");
        if (elErr) elErr.textContent = "(" + totalCounts.ERROR + ")";
        if (elWarn) elWarn.textContent = "(" + totalCounts.WARN + ")";
        if (elInfo) elInfo.textContent = "(" + totalCounts.INFO + ")";
        if (elCross) elCross.textContent = "(" + totalCounts.CROSS + ")";
        for (const c of document.querySelectorAll(".chip[data-sev]")) {
            const sev = c.getAttribute("data-sev");
            const on = Boolean(enabledSevs[sev]);
            c.classList.toggle("active", on);
            c.setAttribute("aria-pressed", on ? "true" : "false");
        }
        const crossChip = document.getElementById("chip-cross");
        if (crossChip) {
            crossChip.classList.toggle("active", onlyCrossDeps);
            crossChip.setAttribute("aria-pressed", onlyCrossDeps ? "true" : "false");
        }
    }

    function esc(s) {
        return String(s || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function renderDeps() {
        const host = document.getElementById("dep-section");
        if (!DATA.depGraph || DATA.depGraph.length === 0) {
            host.innerHTML = "";
            return;
        }
        let rows = "";
        let linkCount = 0;
        let missingCount = 0;
        for (const item of DATA.depGraph) {
            for (const dep of item.depends_on || []) {
                linkCount++;
                if (!dep.installed) missingCount++;
                const st = dep.installed ? "Installed" : '<span class="missing-tag">MISSING</span>';
                rows += "<tr><td><code>" + esc(item.level) + "</code></td><td><code>" + esc(dep.target) + "</code></td><td>" + st + "</td><td>" + esc(dep.count) + "</td></tr>";
            }
        }
        if (depsOpenState === null) {
            depsOpenState = linkCount <= 6;
        }
        const openAttr = depsOpenState ? " open" : "";
        const missingBadge = missingCount > 0
            ? '<span class="badge-err">' + missingCount + ' missing</span>'
            : '';
        host.innerHTML =
            '<details class="level-card dep-card" id="dep-details"' + openAttr + '>' +
                '<summary>' +
                    '<span class="lvl-arrow">&#9654;</span>' +
                    '<span class="lvl-name">Cross-Level Dependency Matrix</span>' +
                    '<span class="lvl-arch">' + linkCount + ' link(s) across ' + DATA.depGraph.length + ' level(s)</span>' +
                    '<span class="lvl-counts">' + missingBadge + '</span>' +
                '</summary>' +
                '<div class="dep-body">' +
                    '<table><thead><tr><th>Level</th><th>Depends On</th><th>Status</th><th>Refs</th></tr></thead><tbody>' + rows + '</tbody></table>' +
                '</div>' +
            '</details>';
        const det = document.getElementById("dep-details");
        if (det) {
            det.addEventListener("toggle", () => {
                depsOpenState = det.open;
                saveUiState();
            });
        }
    }

    function matchesFilter(lvl, d) {
        const sevKey = (d.severity === "ERROR" || d.severity === "WARN") ? d.severity : "INFO";
        if (!enabledSevs[sevKey]) return false;
        if (onlyCrossDeps && d.code !== "CROSS_LEVEL_DEPENDENCY") return false;
        if (!searchTerm) return true;
        const hay = (lvl.level + " " + d.code + " " + d.shortFile + " " + d.message).toLowerCase();
        return hay.includes(searchTerm);
    }

    function renderResults() {
        const root = document.getElementById("results-root");
        const blocks = [];
        let matchedLevels = 0;

        for (let li = 0; li < DATA.levels.length; li++) {
            const lvl = DATA.levels[li];
            const filtered = [];
            for (let di = 0; di < lvl.diagnostics.length; di++) {
                const d = lvl.diagnostics[di];
                if (matchesFilter(lvl, d)) filtered.push({ d, di });
            }
            if (filtered.length === 0) continue;
            matchedLevels++;

            const errCount = filtered.filter((x) => x.d.severity === "ERROR").length;
            const warnCount = filtered.filter((x) => x.d.severity === "WARN").length;
            const infoCount = filtered.filter((x) => x.d.severity === "INFO").length;
            const limit = expandedLimits[li] ? filtered.length : INITIAL_PER_LEVEL;
            const visible = filtered.slice(0, limit);
            const isNarrowFilter = onlyCrossDeps || (!enabledSevs.ERROR || !enabledSevs.WARN);
            const openAttr = (DATA.levels.length <= 5 || Boolean(searchTerm) || isNarrowFilter) ? " open" : "";

            let diagHtml = "";
            for (const { d, di } of visible) {
                const locText = esc(d.shortFile) + ":" + esc(d.line);
                const canOpen = Boolean((d.rfaPath && d.rfaMember) || d.absPath);
                const locHtml = canOpen
                    ? '<a class="loc-link" href="#" data-li="' + li + '" data-di="' + di + '" title="Open at line ' + esc(d.line) + ' with squigglies">' + locText + '</a>'
                    : '<span class="loc-plain">' + locText + '</span>';
                const sevShort = d.severity === "ERROR" ? "ERR" : (d.severity === "WARN" ? "WARN" : "INFO");
                diagHtml +=
                    '<div class="diag-row">' +
                        '<span class="sev-pill sev-' + esc(d.severity) + '">' + sevShort + '</span>' +
                        '<span class="diag-code">' + esc(d.code) + '</span>' +
                        locHtml +
                        '<span class="diag-msg">&mdash; ' + esc(d.message) + '</span>' +
                    '</div>';
            }

            if (filtered.length > limit) {
                diagHtml += '<div class="more-bar"><button class="btn-show-more" data-li="' + li + '">Show all ' + filtered.length + ' findings in ' + esc(lvl.level) + ' (+' + (filtered.length - limit) + ' more)</button></div>';
            }

            blocks.push(
                '<details class="level-card"' + openAttr + '>' +
                    '<summary>' +
                        '<span class="lvl-arrow">&#9654;</span>' +
                        '<span class="lvl-name">' + esc(lvl.level) + '</span>' +
                        '<span class="lvl-arch">' + esc((lvl.archives || []).join(", ")) + '</span>' +
                        '<span class="lvl-counts">' +
                            (errCount > 0 ? '<span class="badge-err">' + errCount + ' error(s)</span>' : '') +
                            (warnCount > 0 ? '<span class="badge-warn">' + warnCount + ' warning(s)</span>' : '') +
                            (infoCount > 0 ? '<span class="badge-info">' + infoCount + ' info</span>' : '') +
                        '</span>' +
                    '</summary>' +
                    '<div class="diag-list">' + diagHtml + '</div>' +
                '</details>'
            );
        }

        if (matchedLevels === 0) {
            const noneSelected = !enabledSevs.ERROR && !enabledSevs.WARN && !enabledSevs.INFO;
            root.innerHTML = '<div class="empty-state">' + (noneSelected
                ? 'No severities selected &mdash; toggle Errors, Warnings, or Info above.'
                : 'No findings match the current filter.') + '</div>';
        } else {
            root.innerHTML = blocks.join("");
        }
    }

    document.getElementById("results-root").addEventListener("click", (ev) => {
        const link = ev.target.closest(".loc-link");
        if (link) {
            ev.preventDefault();
            if (scrollWrap) {
                savedScrollY = scrollWrap.scrollTop || savedScrollY;
                scrollLockUntil = Date.now() + 700;
                saveUiState();
            }
            const li = Number(link.getAttribute("data-li"));
            const di = Number(link.getAttribute("data-di"));
            const lvl = DATA.levels[li];
            const d = lvl && lvl.diagnostics[di];
            if (d) {
                vscode.postMessage({
                    type: "openLocation",
                    rfaPath: d.rfaPath,
                    rfaMember: d.rfaMember,
                    absPath: d.absPath,
                    line: d.line,
                    levelDiagnostics: lvl.diagnostics
                });
            }
            return;
        }
        const moreBtn = ev.target.closest(".btn-show-more");
        if (moreBtn) {
            const li = Number(moreBtn.getAttribute("data-li"));
            expandedLimits[li] = true;
            renderResults();
        }
    });

    document.getElementById("search").addEventListener("input", (ev) => {
        searchTerm = String(ev.target.value || "").trim().toLowerCase();
        renderResults();
    });

    for (const chip of document.querySelectorAll(".chip[data-sev]")) {
        chip.addEventListener("click", () => {
            const sev = chip.getAttribute("data-sev");
            enabledSevs[sev] = !enabledSevs[sev];
            syncFilterChips();
            saveUiState();
            renderResults();
        });
        chip.addEventListener("dblclick", () => {
            const sev = chip.getAttribute("data-sev");
            const alreadySolo = enabledSevs[sev] &&
                Object.keys(enabledSevs).every((k) => k === sev || !enabledSevs[k]);
            if (alreadySolo) {
                enabledSevs = { ERROR: true, WARN: true, INFO: false };
            } else {
                enabledSevs = { ERROR: sev === "ERROR", WARN: sev === "WARN", INFO: sev === "INFO" };
            }
            syncFilterChips();
            saveUiState();
            renderResults();
        });
    }
    const crossChipEl = document.getElementById("chip-cross");
    if (crossChipEl) {
        crossChipEl.addEventListener("click", () => {
            onlyCrossDeps = !onlyCrossDeps;
            syncFilterChips();
            saveUiState();
            renderResults();
        });
    }

    document.getElementById("btn-problems").addEventListener("click", () => {
        const filteredAll = [];
        for (const lvl of DATA.levels) {
            for (const d of lvl.diagnostics) {
                if (matchesFilter(lvl, d)) filteredAll.push(d);
            }
        }
        vscode.postMessage({ type: "sendToProblems", diagnostics: filteredAll });
    });
    document.getElementById("btn-clear-problems").addEventListener("click", () => {
        vscode.postMessage({ type: "clearAuditProblems" });
    });
    document.getElementById("btn-expand").addEventListener("click", () => {
        for (const el of document.querySelectorAll("#results-root details.level-card")) el.open = true;
    });
    document.getElementById("btn-collapse").addEventListener("click", () => {
        for (const el of document.querySelectorAll("#results-root details.level-card")) el.open = false;
    });
    document.getElementById("btn-md").addEventListener("click", () => {
        vscode.postMessage({ type: "exportMarkdown" });
    });

    syncFilterChips();
    renderDeps();
    renderResults();
    restoreScroll();
})();
</script>
</body>
</html>`;
}

/**
 * Attach HTML and message handlers to a new or revived audit WebviewPanel.
 */
function attachAuditReportPanel(vscode, panel, report, callbacks) {
    const modName = (report && report.mod) || "bf1942";
    const kind = report && report.audit_kind;
    const panelTitle = kind === "full-mod"
        ? `BF1942 Full Mod Audit: ${modName}`
        : (kind === "mod" ? `BF1942 Mod Audit: ${modName}` : `BF1942 Level Audit: ${modName}`);
    panel.title = panelTitle;
    panel.webview.options = { enableScripts: true };
    panel.webview.html = buildAuditReportHtml(report);
    panel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "ready") {
            panel.webview.postMessage({ type: "persistState", state: { report } });
        } else if (msg.type === "openLocation" && callbacks && typeof callbacks.openLocation === "function") {
            await callbacks.openLocation(msg);
        } else if (msg.type === "sendToProblems" && callbacks && typeof callbacks.sendToProblems === "function") {
            await callbacks.sendToProblems(msg.diagnostics || []);
        } else if (msg.type === "clearAuditProblems" && callbacks && typeof callbacks.clearAuditProblems === "function") {
            await callbacks.clearAuditProblems();
        } else if (msg.type === "exportMarkdown" && callbacks && typeof callbacks.exportMarkdown === "function") {
            await callbacks.exportMarkdown();
        }
    });
    panel.onDidChangeViewState((e) => {
        if (!e.webviewPanel.visible) {
            panel.webview.postMessage({ type: "panelHidden" });
        } else {
            panel.webview.postMessage({ type: "restoreScroll" });
        }
    });
    return panel;
}

/**
 * Open an interactive Webview panel for a bf42_tool.py audit-levels report.
 */
function showAuditReportPanel(vscode, report, callbacks) {
    const modName = (report && report.mod) || "bf1942";
    const kind = report && report.audit_kind;
    const panelTitle = kind === "full-mod"
        ? `BF1942 Full Mod Audit: ${modName}`
        : (kind === "mod" ? `BF1942 Mod Audit: ${modName}` : `BF1942 Level Audit: ${modName}`);
    const panel = vscode.window.createWebviewPanel(
        "bf1942.auditReport",
        panelTitle,
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            retainContextWhenHidden: true
        }
    );
    return attachAuditReportPanel(vscode, panel, report, callbacks);
}

module.exports = {
    shortenDiagnosticFile,
    prepareAuditViewData,
    buildAuditReportHtml,
    attachAuditReportPanel,
    showAuditReportPanel
};
