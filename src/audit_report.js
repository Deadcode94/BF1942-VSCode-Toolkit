"use strict";

const crypto = require("crypto");
const path = require("path");

// WeakMap avoids mutating VS Code's frozen WebviewPanel objects when re-attaching HTML/listeners in-place.
const panelDisposables = new WeakMap();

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
    const rawOverrides = Array.isArray(report && report.vanilla_overrides) ? report.vanilla_overrides : [];
    const vanillaOverrides = rawOverrides.map((o) => ({
        name: String((o && o.name) || ""),
        type: String((o && o.type) || ""),
        action: String((o && o.action) || "create"),
        modFile: shortenDiagnosticFile(o && o.mod_file),
        modLine: Math.max(1, Number(o && o.mod_line) || 1),
        modAbsPath: (o && o.mod_abs_path) ? String(o.mod_abs_path) : "",
        modRfaPath: (o && o.mod_rfa_path) ? String(o.mod_rfa_path) : "",
        modRfaMember: (o && o.mod_rfa_member) ? String(o.mod_rfa_member) : "",
        baseLayer: String((o && o.base_layer) || "VANILLA"),
        baseFile: shortenDiagnosticFile(o && o.base_file),
        baseLine: Math.max(1, Number(o && o.base_line) || 1),
        baseAbsPath: (o && o.base_abs_path) ? String(o.base_abs_path) : "",
        baseRfaPath: (o && o.base_rfa_path) ? String(o.base_rfa_path) : "",
        baseRfaMember: (o && o.base_rfa_member) ? String(o.base_rfa_member) : ""
    })).filter((o) => o.name);
    let totalInfos = 0;
    for (const lvl of levels) {
        for (const d of lvl.diagnostics) {
            if (d.severity !== "ERROR" && d.severity !== "WARN") totalInfos++;
        }
    }
    const rawScope = report && report.scope && typeof report.scope === "object" ? report.scope : null;
    const scope = rawScope && rawScope.label
        ? {
            kind: String(rawScope.kind || "scope"),
            label: String(rawScope.label || ""),
            detail: String(rawScope.detail || ""),
            fullTotalErrors: Number(rawScope.fullTotalErrors) || 0,
            fullTotalWarnings: Number(rawScope.fullTotalWarnings) || 0,
            breadcrumbs: Array.isArray(rawScope.breadcrumbs)
                ? rawScope.breadcrumbs
                    .filter((b) => b && typeof b === "object" && b.label)
                    .map((b) => ({
                        label: String(b.label),
                        scope: b.scope && typeof b.scope === "object" ? b.scope : null
                    }))
                : []
        }
        : null;
    const rawFresh = report && report.freshness && typeof report.freshness === "object" ? report.freshness : null;
    const freshness = rawFresh
        ? {
            isStale: Boolean(rawFresh.isStale),
            changedCount: Number(rawFresh.changedCount) || 0,
            samplePaths: Array.isArray(rawFresh.samplePaths) ? rawFresh.samplePaths.map((s) => String(s || "")).filter(Boolean) : [],
            savedAt: Number(rawFresh.savedAt) || 0
        }
        : null;
    return {
        auditKind,
        mod: String((report && report.mod) || "bf1942"),
        source: String((report && report.source) || ""),
        mode: String((report && report.mode) || "deps"),
        modeLabel: modeLabels[report && report.mode] || String((report && report.mode) || "deps"),
        scriptsScanned: Number(report && report.scripts_scanned) || 0,
        overridesCount: Number(report && report.overrides_count) || vanillaOverrides.length,
        vanillaOverrides,
        totalLevels: Number(report && report.total_levels) || 0,
        levelsWithIssues: Number(report && report.levels_with_issues) || 0,
        levelsWithCrossDeps: Number(report && report.levels_with_cross_deps) || 0,
        totalErrors: Number(report && report.total_errors) || 0,
        totalWarnings: Number(report && report.total_warnings) || 0,
        totalInfos,
        scope,
        freshness,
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
    const ovClickableCls = viewData.overridesCount > 0 ? " stat-card-clickable" : "";
    const ovTip = viewData.overridesCount > 0 ? ' title="Click to inspect the Vanilla / Parent Template Overrides list"' : "";
    const ovCardHtml = `<div class="stat-card${ovClickableCls}" id="stat-card-overrides"${ovTip}><div class="stat-label">Vanilla Overrides</div><div class="stat-val">${viewData.overridesCount}</div></div>`;
    const statCardsHtml = isFullMod
        ? `<div class="stat-card"><div class="stat-label">Mod Scripts</div><div class="stat-val">${viewData.scriptsScanned}</div></div>
        <div class="stat-card"><div class="stat-label">Levels Scanned</div><div class="stat-val">${viewData.totalLevels}</div></div>
        <div class="stat-card"><div class="stat-label">Errors</div><div id="stat-val-err" class="stat-val stat-err">${viewData.totalErrors}</div></div>
        <div class="stat-card"><div class="stat-label">Warnings</div><div id="stat-val-warn" class="stat-val stat-warn">${viewData.totalWarnings}</div></div>
        <div class="stat-card"><div class="stat-label">Info</div><div id="stat-val-info" class="stat-val stat-info">${viewData.totalInfos}</div></div>
        ${ovCardHtml}`
        : (isModOnly
            ? `<div class="stat-card"><div class="stat-label">Scripts Scanned</div><div class="stat-val">${viewData.scriptsScanned}</div></div>
        <div class="stat-card"><div class="stat-label">Categories w/ Issues</div><div id="stat-val-groups" class="stat-val">${viewData.levelsWithIssues}</div></div>
        <div class="stat-card"><div class="stat-label">Errors</div><div id="stat-val-err" class="stat-val stat-err">${viewData.totalErrors}</div></div>
        <div class="stat-card"><div class="stat-label">Warnings</div><div id="stat-val-warn" class="stat-val stat-warn">${viewData.totalWarnings}</div></div>
        <div class="stat-card"><div class="stat-label">Info</div><div id="stat-val-info" class="stat-val stat-info">${viewData.totalInfos}</div></div>
        ${ovCardHtml}`
            : `<div class="stat-card"><div class="stat-label">Levels Scanned</div><div class="stat-val">${viewData.totalLevels}</div></div>
        <div class="stat-card"><div class="stat-label">Levels w/ Findings</div><div id="stat-val-groups" class="stat-val">${viewData.levelsWithIssues}</div></div>
        <div class="stat-card"><div class="stat-label">Errors</div><div id="stat-val-err" class="stat-val stat-err">${viewData.totalErrors}</div></div>
        <div class="stat-card"><div class="stat-label">Warnings</div><div id="stat-val-warn" class="stat-val stat-warn">${viewData.totalWarnings}</div></div>
        <div class="stat-card"><div class="stat-label">Info</div><div id="stat-val-info" class="stat-val stat-info">${viewData.totalInfos}</div></div>
        <div class="stat-card"><div class="stat-label">Cross-Level Deps</div><div class="stat-val">${viewData.levelsWithCrossDeps}</div></div>`);
    const viewGroupLabel = isModOnly ? "By Category" : (isFullMod ? "By Area / Level" : "By Level");
    const scopeKindLabel = viewData.scope
        ? (viewData.scope.kind === "file" ? "File"
            : (viewData.scope.kind === "folder" ? "Folder / Archive"
                : (viewData.scope.kind === "level" ? "Level" : "Area")))
        : "";
    let scopeBannerHtml = "";
    if (viewData.scope) {
        if (!Array.isArray(viewData.scope.breadcrumbs) || viewData.scope.breadcrumbs.length === 0) {
            viewData.scope.breadcrumbs = [
                { label: `${viewData.mod} (Full Mod)`, scope: null },
                { label: viewData.scope.label, scope: null }
            ];
        }
        const crumbs = viewData.scope.breadcrumbs;
        const crumbsHtml = crumbs.map((c, idx) => {
            const isLast = idx === crumbs.length - 1;
            if (isLast) {
                return `<span class="crumb-current">${escapeHtml(c.label)}</span>`;
            }
            const tip = idx === 0
                ? "Zoom out to the full mod audit report (0ms)"
                : `Zoom out to '${c.label}' (0ms)`;
            return `<button type="button" class="crumb-btn" data-ci="${idx}" title="${escapeHtml(tip)}">${escapeHtml(c.label)}</button><span class="crumb-sep" aria-hidden="true">&#8250;</span>`;
        }).join("");
        scopeBannerHtml = `<div class="scope-banner" id="scope-banner">
            <div class="scope-banner-left">
                <span class="scope-pill">${escapeHtml(scopeKindLabel)}</span>
                <nav class="scope-breadcrumbs" aria-label="Audit scope hierarchy">${crumbsHtml}</nav>
                ${viewData.scope.detail ? `<span class="scope-detail">${escapeHtml(viewData.scope.detail)}</span>` : ""}
            </div>
            <button type="button" id="btn-clear-scope" class="btn-scope-reset" title="Zoom all the way out to the full mod audit report (0ms)">Full Mod</button>
        </div>`;
    }
    const finalSafeJson = JSON.stringify(viewData).replace(/</g, "\\u003c");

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
    .stat-sub { font-size: 12px; font-weight: 400; color: var(--vscode-descriptionForeground); margin-left: 3px; }
    .stat-err { color: var(--vscode-errorForeground, #f14c4c); }
    .stat-warn { color: var(--vscode-editorWarning-foreground, #cca700); }
    .stat-info { color: var(--vscode-editorInfo-foreground, #3794ff); }
    .stat-card-clickable { cursor: pointer; transition: border-color 0.1s ease, background 0.1s ease; }
    .stat-card-clickable:hover {
        border-color: var(--vscode-focusBorder, #007fd4);
        background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.16));
    }
    .ov-search-bar {
        padding: 8px 10px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.18));
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .ov-search-bar input {
        flex: 1 1 220px;
        max-width: 380px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 4px 8px;
        font-size: 12px;
    }
    .fresh-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 1px 8px;
        border-radius: 10px;
        font-size: 11px;
        font-weight: 600;
    }
    .fresh-pill-ok {
        background: rgba(63, 185, 80, 0.16);
        color: var(--vscode-testing-iconPassed, #3fb950);
        border: 1px solid rgba(63, 185, 80, 0.45);
    }
    .fresh-pill-stale {
        background: rgba(204, 167, 0, 0.18);
        color: var(--vscode-editorWarning-foreground, #cca700);
        border: 1px solid rgba(204, 167, 0, 0.55);
    }
    .stale-banner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 12px;
        margin-bottom: 12px;
        border-radius: 4px;
        background: rgba(204, 167, 0, 0.14);
        border: 1px solid var(--vscode-editorWarning-foreground, #cca700);
        font-size: 12px;
    }
    .stale-banner-left {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        min-width: 0;
    }
    .stale-title {
        font-weight: 600;
        color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .stale-files {
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
    }
    .btn-revalidate {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
        flex: 0 0 auto;
    }
    .btn-revalidate:hover {
        background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
    }
    .scope-banner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 12px;
        margin-bottom: 14px;
        border-radius: 4px;
        background: rgba(55, 148, 255, 0.12);
        border: 1px solid var(--vscode-focusBorder, #007fd4);
    }
    .scope-banner-left {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        min-width: 0;
    }
    .scope-pill {
        display: inline-block;
        padding: 2px 7px;
        border-radius: 10px;
        font-size: 11px;
        font-weight: 600;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        flex: 0 0 auto;
    }
    .scope-breadcrumbs {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 3px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 12px;
    }
    .crumb-btn {
        background: transparent;
        border: 1px solid transparent;
        color: var(--vscode-textLink-foreground, #3794ff);
        padding: 1px 5px;
        border-radius: 3px;
        font-family: inherit;
        font-size: 12px;
        cursor: pointer;
    }
    .crumb-btn:hover {
        background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.2));
        border-color: var(--vscode-panel-border, rgba(128,128,128,0.35));
        text-decoration: underline;
    }
    .crumb-sep {
        color: var(--vscode-descriptionForeground);
        opacity: 0.7;
        user-select: none;
        padding: 0 1px;
    }
    .crumb-current {
        font-weight: 700;
        color: var(--vscode-foreground);
        padding: 1px 4px;
    }
    .scope-detail {
        color: var(--vscode-descriptionForeground);
        font-size: 11px;
    }
    .btn-scope-reset {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
        flex: 0 0 auto;
    }
    .btn-scope-reset:hover {
        background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
    }
    .ext-filter-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-bottom: 12px;
    }
    .ext-filter-label {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
        margin-right: 2px;
        text-transform: uppercase;
        letter-spacing: 0.3px;
    }
    .ext-chip {
        padding: 3px 9px;
        border-radius: 11px;
        font-size: 11px;
        font-family: var(--vscode-editor-font-family, monospace);
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        background: transparent;
        color: var(--vscode-descriptionForeground);
        cursor: pointer;
    }
    .ext-chip:hover {
        color: var(--vscode-foreground);
        background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14));
    }
    .ext-chip.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
    }
    .ext-chip-cnt {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: 10px;
        opacity: 0.85;
        margin-left: 3px;
    }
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
    .view-toggle {
        display: inline-flex;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
        border-radius: 4px;
        overflow: hidden;
    }
    .view-btn {
        border: none;
        border-radius: 0;
        padding: 4px 9px;
        font-size: 11px;
        background: transparent;
        color: var(--vscode-descriptionForeground);
    }
    .view-btn + .view-btn {
        border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.35));
    }
    .view-btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-weight: 600;
    }
    .code-bar-card {
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        border-radius: 4px;
        margin-bottom: 14px;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
    }
    .code-bar-card > summary {
        cursor: pointer;
        padding: 6px 10px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        list-style: none;
        user-select: none;
        font-size: 12px;
    }
    .code-bar-card > summary::-webkit-details-marker { display: none; }
    .code-bar-title { font-weight: 600; }
    .code-bar-meta { font-size: 11px; color: var(--vscode-descriptionForeground); }
    .code-bar-clear {
        margin-left: auto;
        padding: 2px 8px;
        font-size: 11px;
        border-radius: 3px;
    }
    .code-chips-wrap {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.16));
        padding: 8px 10px;
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        background: var(--vscode-editor-background);
    }
    .code-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 8px;
        border-radius: 11px;
        font-size: 11px;
        font-family: var(--vscode-editor-font-family, monospace);
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.32));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        color: var(--vscode-foreground);
        cursor: pointer;
    }
    .code-chip:hover {
        background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.16));
    }
    .code-chip.dimmed { opacity: 0.48; }
    .code-chip.dimmed:hover { opacity: 0.9; }
    .code-chip.active {
        opacity: 1;
        border-color: var(--vscode-focusBorder, #007fd4);
        background: rgba(55, 148, 255, 0.16);
        font-weight: 600;
    }
    .sev-dots {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        flex: 0 0 auto;
    }
    .sev-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex: 0 0 auto;
    }
    .sev-dot-ERROR { background: var(--vscode-errorForeground, #f14c4c); }
    .sev-dot-WARN { background: var(--vscode-editorWarning-foreground, #cca700); }
    .sev-dot-INFO { background: var(--vscode-editorInfo-foreground, #3794ff); }
    .code-chip-cnt {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: 10px;
        opacity: 0.8;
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
    .lvl-arrow { font-size: 10px; width: 12px; display: inline-block; color: var(--vscode-descriptionForeground); transition: transform 0.08s ease; }
    details[open] > summary > .lvl-arrow { transform: rotate(90deg); }
    .lvl-name { font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); font-size: 13px; }
    .lvl-arch { font-size: 11px; color: var(--vscode-descriptionForeground); }
    .lvl-counts { margin-left: auto; display: flex; align-items: center; gap: 8px; font-size: 12px; }
    .btn-scope-target,
    .btn-scope-file,
    .btn-open-file,
    .btn-issue-action,
    .btn-open-target {
        padding: 2px 7px;
        font-size: 11px;
        border-radius: 3px;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.38));
        background: var(--vscode-editorWidget-background, rgba(128,128,128,0.12));
        cursor: pointer;
        font-weight: 500;
        flex: 0 0 auto;
        white-space: nowrap;
    }
    .btn-scope-target,
    .btn-scope-file,
    .btn-issue-action {
        color: var(--vscode-textLink-foreground, #3794ff);
    }
    .btn-open-target,
    .btn-open-file {
        color: var(--vscode-foreground);
    }
    .btn-scope-target:hover,
    .btn-scope-file:hover,
    .btn-open-file:hover,
    .btn-issue-action:hover,
    .btn-open-target:hover {
        background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.25));
        border-color: var(--vscode-focusBorder, #007fd4);
    }
    .badge-err { color: var(--vscode-errorForeground, #f14c4c); font-weight: 600; }
    .badge-warn { color: var(--vscode-editorWarning-foreground, #cca700); font-weight: 600; }
    .badge-info { color: var(--vscode-editorInfo-foreground, #3794ff); font-weight: 600; }
    .diag-list {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2));
        background: var(--vscode-editor-background);
    }
    details.code-subgroup {
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.16));
    }
    details.code-subgroup:last-child { border-bottom: none; }
    details.code-subgroup > summary {
        cursor: pointer;
        padding: 5px 12px 5px 18px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        list-style: none;
        user-select: none;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.05));
        font-size: 12px;
    }
    details.code-subgroup > summary::-webkit-details-marker { display: none; }
    details.code-subgroup > summary:hover {
        background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.1));
    }
    .sub-name {
        font-family: var(--vscode-editor-font-family, monospace);
        font-weight: 600;
        font-size: 12px;
    }
    .sub-cnt {
        font-size: 11px;
        color: var(--vscode-descriptionForeground);
    }
    .sub-rows {
        border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.12));
        padding-left: 14px;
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
    .level-bar-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 7px 10px 4px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.16));
    }
    .level-bar-controls input {
        flex: 0 1 200px;
        min-width: 140px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 3px 7px;
        font-size: 11.5px;
    }
    .lvl-preset-btn {
        font-size: 11px;
        padding: 2px 8px;
        border-radius: 10px;
    }
    .lvl-preset-btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
        font-weight: 600;
    }
    .lvl-tag {
        font-size: 9.5px;
        opacity: 0.72;
        padding: 0 4px;
        border-radius: 3px;
        background: rgba(128,128,128,0.18);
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
                <span id="freshness-pill"></span>
            </div>
        </div>
        <div class="actions">
            <button id="btn-revalidate" title="Re-validate entire mod and refresh this Audit Report in-place">Re-validate</button>
            <button id="btn-problems" title="Pin currently filtered findings into VS Code's Problems panel">Send Filtered to Problems</button>
            <button id="btn-clear-problems" title="Clear pinned BF1942 Audit findings from the Problems panel">Clear Audit Problems</button>
            <button id="btn-expand">Expand All</button>
            <button id="btn-collapse">Collapse All</button>
            <button id="btn-md" title="Open this report as a Markdown document">Open as Markdown</button>
        </div>
    </div>

    <div id="stale-banner-host"></div>

    ${scopeBannerHtml}

    <div class="summary-bar">
        ${statCardsHtml}
    </div>

    <div id="dep-section"></div>
    <div id="overrides-section"></div>

    <div class="toolbar">
        <input id="search" type="search" placeholder="${escapeHtml(searchPlaceholder)}" />
        <button class="chip" id="chip-err" data-sev="ERROR" title="Click to toggle Errors, double-click to solo">Errors <span class="chip-cnt" id="cnt-err">0</span></button>
        <button class="chip" id="chip-warn" data-sev="WARN" title="Click to toggle Warnings, double-click to solo">Warnings <span class="chip-cnt" id="cnt-warn">0</span></button>
        <button class="chip" id="chip-info" data-sev="INFO" title="Click to toggle Info, double-click to solo">Info <span class="chip-cnt" id="cnt-info">0</span></button>
        <span class="chip-sep" aria-hidden="true"></span>
        <div class="view-toggle" role="group" aria-label="Group results by">
            <button class="view-btn" id="view-level" data-view="level" title="Group findings by level / archive with collapsible issue-type subgroups">${escapeHtml(viewGroupLabel)}</button>
            <button class="view-btn" id="view-code" data-view="code" title="Group findings across the whole report by diagnostic issue type">By Issue Type</button>
            <button class="view-btn" id="view-file" data-view="file" title="Group findings by individual file with per-file counts and quick Filter">By File</button>
        </div>
    </div>

    <div id="ext-filter-row"></div>

    <div id="level-filter-section"></div>

    <div id="code-filter-section"></div>

    <div id="results-root"></div>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const DATA = ${finalSafeJson};
    const scrollWrap = document.getElementById("report-scroll");
    let savedScrollY = 0;
    let scrollSaveTimer = null;
    let isPanelHidden = false;
    let scrollLockUntil = 0;
    let lastUserScrollAt = 0;
    let depsOpenState = null;
    let overridesOpenState = false;
    let overridesFilter = "";
    let levelBarOpenState = false;
    let levelFilterQuery = "";
    let codeBarOpenState = true;
    let viewMode = "level"; // "level" | "code" | "file"

    // Official 21 shipping BF1942 v1.61b vanilla maps (for bf1942 Vanilla / Non-Vanilla quick presets)
    const VANILLA_BF1942_LEVELS = new Set([
        "aberdeen", "battle_of_britain", "battle_of_the_bulge", "battleaxe",
        "berlin", "bocage", "coral_sea", "el_alamein", "gazala", "guadalcanal",
        "invasion_of_the_philippines", "iwo_jima", "kharkov", "kursk",
        "liberation_of_caen", "market_garden", "midway", "omaha_beach",
        "stalingrad", "tobruk", "wake"
    ]);
    const isVanillaBf1942Mod = String(DATA.mod || "").trim().toLowerCase() === "bf1942";

    function classifyGroupEntry(lvl) {
        const raw = String((lvl && lvl.level) || "");
        if (/^Level:\s*/i.test(raw)) {
            const name = raw.replace(/^Level:\s*/i, "").trim();
            return { isLevel: true, levelName: name, isVanilla: isVanillaBf1942Mod && VANILLA_BF1942_LEVELS.has(name.toLowerCase()) };
        }
        if (DATA.auditKind === "levels") {
            const name = raw.trim();
            return { isLevel: true, levelName: name, isVanilla: isVanillaBf1942Mod && VANILLA_BF1942_LEVELS.has(name.toLowerCase()) };
        }
        return { isLevel: false, levelName: "", isVanilla: false };
    }

    const allLevelNamesSet = new Set((DATA.levels || []).map((l) => String(l.level || "")).filter(Boolean));
    let selectedLevels = new Set(); // empty = all levels/areas included

    // Count totals per severity to power chip badges + smart defaults
    const totalCounts = { ERROR: 0, WARN: 0, INFO: 0 };
    for (const lvl of DATA.levels || []) {
        for (const d of lvl.diagnostics || []) {
            if (d.severity === "ERROR") totalCounts.ERROR++;
            else if (d.severity === "WARN") totalCounts.WARN++;
            else totalCounts.INFO++;
        }
    }
    const defaultShowInfo = (totalCounts.ERROR === 0 && totalCounts.WARN === 0 && totalCounts.INFO > 0);
    let enabledSevs = { ERROR: true, WARN: true, INFO: defaultShowInfo };
    let selectedCodes = new Set();
    let selectedExt = "";

    function fileExtOf(d) {
        const sf = String((d && d.shortFile) || "");
        const slash = Math.max(sf.lastIndexOf("/"), sf.lastIndexOf("\\\\"));
        const base = slash >= 0 ? sf.slice(slash + 1) : sf;
        const dot = base.lastIndexOf(".");
        if (dot > 0 && dot < base.length - 1) {
            return base.slice(dot).toLowerCase();
        }
        return "(other)";
    }

    const allExtsSet = new Set();
    for (const lvl of DATA.levels || []) {
        for (const d of lvl.diagnostics || []) {
            allExtsSet.add(fileExtOf(d));
        }
    }

    const currentScopeKey = DATA.scope
        ? (DATA.scope.kind + ":" + DATA.scope.label)
        : ("FULL:" + DATA.mod);

    function saveUiState() {
        try {
            const prev = vscode.getState() || {};
            vscode.setState(Object.assign({}, prev, {
                scopeKey: currentScopeKey,
                scrollY: savedScrollY,
                depsOpen: depsOpenState,
                levelBarOpen: levelBarOpenState,
                codeBarOpen: codeBarOpenState,
                viewMode: viewMode,
                enabledSevs: enabledSevs,
                selectedLevels: Array.from(selectedLevels),
                selectedCodes: Array.from(selectedCodes),
                selectedExt: selectedExt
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
            const sameScope = !prev.scopeKey || prev.scopeKey === currentScopeKey;
            if (sameScope && typeof prev.scrollY === "number" && prev.scrollY > 0) {
                savedScrollY = prev.scrollY;
            }
            if (typeof prev.depsOpen === "boolean") {
                depsOpenState = prev.depsOpen;
            }
            if (typeof prev.levelBarOpen === "boolean") {
                levelBarOpenState = prev.levelBarOpen;
            }
            if (typeof prev.codeBarOpen === "boolean") {
                codeBarOpenState = prev.codeBarOpen;
            }
            if (prev.viewMode === "level" || prev.viewMode === "code" || prev.viewMode === "file") {
                viewMode = prev.viewMode;
            }
            if (prev.enabledSevs && typeof prev.enabledSevs === "object") {
                enabledSevs = {
                    ERROR: Boolean(prev.enabledSevs.ERROR),
                    WARN: Boolean(prev.enabledSevs.WARN),
                    INFO: Boolean(prev.enabledSevs.INFO)
                };
            }
            if (sameScope && Array.isArray(prev.selectedLevels)) {
                selectedLevels = new Set(prev.selectedLevels.map((c) => String(c || "")).filter((c) => allLevelNamesSet.has(c)));
            }
            if (sameScope && Array.isArray(prev.selectedCodes)) {
                selectedCodes = new Set(prev.selectedCodes.map((c) => String(c || "")).filter(Boolean));
            }
            if (sameScope && typeof prev.selectedExt === "string" && allExtsSet.has(prev.selectedExt)) {
                selectedExt = prev.selectedExt;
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
                    scopeKey: currentScopeKey,
                    scrollY: savedScrollY,
                    depsOpen: depsOpenState,
                    levelBarOpen: levelBarOpenState,
                    codeBarOpen: codeBarOpenState,
                    viewMode: viewMode,
                    enabledSevs: enabledSevs,
                    selectedLevels: Array.from(selectedLevels),
                    selectedCodes: Array.from(selectedCodes),
                    selectedExt: selectedExt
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
        } else if (m.type === "freshnessUpdate") {
            renderFreshnessUi(m.freshness || null);
        }
    });
    vscode.postMessage({ type: "ready" });
    let searchTerm = "";
    const expandedLimits = Object.create(null);
    const INITIAL_PER_GROUP = 60;

    function sevRank(sev) {
        if (sev === "ERROR") return 0;
        if (sev === "WARN") return 1;
        return 2;
    }

    function sevKeyOf(d) {
        return (d.severity === "ERROR" || d.severity === "WARN") ? d.severity : "INFO";
    }

    function matchesNonSevFilter(lvl, d) {
        if (selectedLevels.size > 0 && !selectedLevels.has(lvl.level)) return false;
        if (selectedExt && fileExtOf(d) !== selectedExt) return false;
        if (selectedCodes.size > 0 && !selectedCodes.has(d.code)) return false;
        if (!searchTerm) return true;
        const hay = (lvl.level + " " + d.code + " " + d.shortFile + " " + d.message).toLowerCase();
        return hay.includes(searchTerm);
    }

    function syncFilterChips() {
        const curCounts = { ERROR: 0, WARN: 0, INFO: 0 };
        for (const lvl of DATA.levels || []) {
            for (const d of lvl.diagnostics || []) {
                if (!matchesNonSevFilter(lvl, d)) continue;
                const sk = sevKeyOf(d);
                curCounts[sk]++;
            }
        }
        const elErr = document.getElementById("cnt-err");
        const elWarn = document.getElementById("cnt-warn");
        const elInfo = document.getElementById("cnt-info");
        if (elErr) elErr.textContent = "(" + curCounts.ERROR + ")";
        if (elWarn) elWarn.textContent = "(" + curCounts.WARN + ")";
        if (elInfo) elInfo.textContent = "(" + curCounts.INFO + ")";
        for (const c of document.querySelectorAll(".chip[data-sev]")) {
            const sev = c.getAttribute("data-sev");
            const on = Boolean(enabledSevs[sev]);
            c.classList.toggle("active", on);
            c.setAttribute("aria-pressed", on ? "true" : "false");
        }
        for (const vb of document.querySelectorAll(".view-btn[data-view]")) {
            const active = vb.getAttribute("data-view") === viewMode;
            vb.classList.toggle("active", active);
            vb.setAttribute("aria-pressed", active ? "true" : "false");
        }
    }

    function esc(s) {
        return String(s || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function renderFreshnessUi(fresh) {
        const pillHost = document.getElementById("freshness-pill");
        const bannerHost = document.getElementById("stale-banner-host");
        if (!fresh) {
            if (pillHost) pillHost.innerHTML = "";
            if (bannerHost) bannerHost.innerHTML = "";
            return;
        }
        if (fresh.isStale) {
            const cnt = Number(fresh.changedCount) || 0;
            const samples = Array.isArray(fresh.samplePaths) ? fresh.samplePaths : [];
            const preview = samples.slice(0, 3).join(", ") + (samples.length > 3 ? (" +" + (samples.length - 3) + " more") : "");
            const fullTip = samples.length > 0 ? ("Changed files:\\n" + samples.join("\\n")) : "Mod files changed since this audit";
            if (pillHost) {
                pillHost.innerHTML = '<span class="fresh-pill fresh-pill-stale" title="' + esc(fullTip) + '">&#9679; Out of date' + (cnt > 0 ? (' (' + cnt + ')') : '') + '</span>';
            }
            if (bannerHost) {
                const countLabel = cnt > 0 ? (cnt + (cnt === 1 ? " file changed" : " files changed")) : "Mod files changed";
                bannerHost.innerHTML =
                    '<div class="stale-banner" title="' + esc(fullTip) + '">' +
                        '<div class="stale-banner-left">' +
                            '<span class="stale-title">Out of date &mdash; ' + esc(countLabel) + ' since this audit</span>' +
                            (preview ? ('<span class="stale-files">' + esc(preview) + '</span>') : '') +
                        '</div>' +
                        '<button type="button" id="btn-stale-revalidate" class="btn-revalidate">Re-validate Mod</button>' +
                    '</div>';
                const revalBtn = document.getElementById("btn-stale-revalidate");
                if (revalBtn) {
                    revalBtn.addEventListener("click", () => {
                        vscode.postMessage({ type: "revalidateMod" });
                    });
                }
            }
        } else {
            const timeText = fresh.savedAt ? (" (saved " + new Date(fresh.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ")") : "";
            if (pillHost) {
                pillHost.innerHTML = '<span class="fresh-pill fresh-pill-ok" title="Matches all files currently on disk' + esc(timeText) + '">&#9679; Up to date</span>';
            }
            if (bannerHost) bannerHost.innerHTML = "";
        }
    }

    function renderExtFilterBar() {
        const host = document.getElementById("ext-filter-row");
        if (!host) return;
        if (allExtsSet.size <= 1) {
            host.innerHTML = "";
            host.className = "";
            return;
        }
        const counts = new Map();
        for (const ext of allExtsSet) counts.set(ext, 0);
        let total = 0;
        for (const lvl of DATA.levels || []) {
            if (selectedLevels.size > 0 && !selectedLevels.has(lvl.level)) continue;
            for (const d of lvl.diagnostics || []) {
                const sk = sevKeyOf(d);
                if (!enabledSevs[sk]) continue;
                const ext = fileExtOf(d);
                counts.set(ext, (counts.get(ext) || 0) + 1);
                total++;
            }
        }
        const sorted = Array.from(counts.entries()).sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
        let html = '<span class="ext-filter-label">File Type:</span>';
        html += '<button class="ext-chip' + (!selectedExt ? ' active' : '') + '" data-ext="">All<span class="ext-chip-cnt">(' + total + ')</span></button>';
        for (const [ext, cnt] of sorted) {
            const active = selectedExt === ext;
            html += '<button class="ext-chip' + (active ? ' active' : '') + '" data-ext="' + esc(ext) + '">' + esc(ext) + '<span class="ext-chip-cnt">(' + cnt + ')</span></button>';
        }
        host.className = "ext-filter-row";
        host.innerHTML = html;
        for (const btn of host.querySelectorAll(".ext-chip[data-ext]")) {
            btn.addEventListener("click", () => {
                const next = btn.getAttribute("data-ext") || "";
                selectedExt = (selectedExt === next) ? "" : next;
                saveUiState();
                renderExtFilterBar();
                renderLevelFilterBar();
                renderCodeFilterBar();
                renderResults();
            });
        }
    }

    function renderLevelFilterBar() {
        const host = document.getElementById("level-filter-section");
        if (!host) return;
        const allLvls = DATA.levels || [];
        if (allLvls.length <= 1) {
            host.innerHTML = "";
            return;
        }

        const modKeys = [];
        const levelKeys = [];
        const vanillaKeys = [];
        const customKeys = [];
        const entries = [];

        for (const lvl of allLvls) {
            const meta = classifyGroupEntry(lvl);
            let cnt = 0;
            let errs = 0;
            let warns = 0;
            let infos = 0;
            for (const d of lvl.diagnostics || []) {
                const sk = sevKeyOf(d);
                if (!enabledSevs[sk]) continue;
                if (selectedExt && fileExtOf(d) !== selectedExt) continue;
                cnt++;
                if (sk === "ERROR") errs++;
                else if (sk === "WARN") warns++;
                else infos++;
            }
            if (meta.isLevel) {
                levelKeys.push(lvl.level);
                if (isVanillaBf1942Mod) {
                    if (meta.isVanilla) vanillaKeys.push(lvl.level);
                    else customKeys.push(lvl.level);
                }
            } else {
                modKeys.push(lvl.level);
            }
            entries.push({ key: lvl.level, label: meta.isLevel ? meta.levelName : lvl.level, meta, cnt, errs, warns, infos });
        }

        const eqSet = (arr) => arr.length > 0 && selectedLevels.size === arr.length && arr.every((k) => selectedLevels.has(k));
        const hasSel = selectedLevels.size > 0;
        const q = levelFilterQuery.trim().toLowerCase();
        const shownEntries = q
            ? entries.filter((e) => (e.key + " " + e.label).toLowerCase().includes(q))
            : entries;

        let presetsHtml = '<button type="button" class="lvl-preset-btn' + (!hasSel ? ' active' : '') + '" data-preset="all">All (' + allLvls.length + ')</button>';
        if (modKeys.length > 0 && levelKeys.length > 0) {
            presetsHtml += '<button type="button" class="lvl-preset-btn' + (eqSet(modKeys) ? ' active' : '') + '" data-preset="mod">Mod Archives (' + modKeys.length + ')</button>';
            presetsHtml += '<button type="button" class="lvl-preset-btn' + (eqSet(levelKeys) ? ' active' : '') + '" data-preset="levels">All Levels (' + levelKeys.length + ')</button>';
        }
        if (isVanillaBf1942Mod && levelKeys.length > 0) {
            if (vanillaKeys.length > 0) {
                presetsHtml += '<button type="button" class="lvl-preset-btn' + (eqSet(vanillaKeys) ? ' active' : '') + '" data-preset="vanilla" title="Select all official DICE BF1942 vanilla levels">Vanilla (' + vanillaKeys.length + ')</button>';
            }
            if (customKeys.length > 0) {
                presetsHtml += '<button type="button" class="lvl-preset-btn' + (eqSet(customKeys) ? ' active' : '') + '" data-preset="custom" title="Select all non-vanilla / custom levels">Non-Vanilla (' + customKeys.length + ')</button>';
            }
        }
        const withIssuesKeys = entries.filter((e) => e.cnt > 0).map((e) => e.key);
        if (withIssuesKeys.length > 0 && withIssuesKeys.length < allLvls.length) {
            presetsHtml += '<button type="button" class="lvl-preset-btn' + (eqSet(withIssuesKeys) ? ' active' : '') + '" data-preset="withIssues" title="Select only levels/areas that have findings under current severity/extension filters">With Findings (' + withIssuesKeys.length + ')</button>';
        }

        const searchHtml = allLvls.length >= 10
            ? '<input id="level-filter-search" type="search" placeholder="Filter levels..." value="' + esc(levelFilterQuery) + '" />'
            : '';

        let chipsHtml = "";
        for (const e of shownEntries) {
            const isActive = selectedLevels.has(e.key);
            const cls = "code-chip" + (isActive ? " active" : (hasSel ? " dimmed" : ""));
            const dots = [];
            if (e.errs) dots.push('<span class="sev-dot sev-dot-ERROR"></span>');
            if (e.warns) dots.push('<span class="sev-dot sev-dot-WARN"></span>');
            if (e.infos) dots.push('<span class="sev-dot sev-dot-INFO"></span>');
            const tag = isVanillaBf1942Mod && e.meta.isLevel
                ? ('<span class="lvl-tag">' + (e.meta.isVanilla ? 'vanilla' : 'custom') + '</span>')
                : '';
            chipsHtml +=
                '<button type="button" class="' + cls + '" data-lvl="' + esc(e.key) + '" title="' + esc(e.key + ": " + e.cnt + " finding(s) — click to toggle, double-click to solo") + '">' +
                    (dots.length ? '<span class="sev-dots">' + dots.join("") + '</span>' : '') +
                    '<span>' + esc(e.label) + '</span>' +
                    tag +
                    '<span class="code-chip-cnt">(' + e.cnt + ')</span>' +
                '</button>';
        }

        const metaText = hasSel
            ? ("Showing " + selectedLevels.size + " of " + allLvls.length + " level(s)/area(s)")
            : (allLvls.length + " level(s)/area(s) — click to multi-select, double-click to solo");
        const clearBtnHtml = hasSel
            ? '<button type="button" class="code-bar-clear" id="btn-clear-levels" title="Show all levels and areas">Clear filter</button>'
            : "";
        const openAttr = levelBarOpenState ? " open" : "";

        host.innerHTML =
            '<details class="code-bar-card" id="level-bar-details"' + openAttr + '>' +
                '<summary>' +
                    '<span class="lvl-arrow">&#9654;</span>' +
                    '<span class="code-bar-title">Levels &amp; Areas</span>' +
                    '<span class="code-bar-meta">' + esc(metaText) + '</span>' +
                    clearBtnHtml +
                '</summary>' +
                '<div class="level-bar-controls">' + presetsHtml + searchHtml + '</div>' +
                '<div class="code-chips-wrap">' + (chipsHtml || '<span class="code-bar-meta">No levels match that filter.</span>') + '</div>' +
            '</details>';

        const det = document.getElementById("level-bar-details");
        if (det) {
            det.addEventListener("toggle", () => {
                levelBarOpenState = det.open;
                saveUiState();
            });
        }
        const applyLevelSelection = () => {
            saveUiState();
            syncFilterChips();
            renderExtFilterBar();
            renderLevelFilterBar();
            renderCodeFilterBar();
            renderResults();
        };
        const clearBtn = document.getElementById("btn-clear-levels");
        if (clearBtn) {
            clearBtn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                selectedLevels.clear();
                applyLevelSelection();
            });
        }
        for (const pb of host.querySelectorAll(".lvl-preset-btn[data-preset]")) {
            pb.addEventListener("click", () => {
                const p = pb.getAttribute("data-preset");
                if (p === "all") selectedLevels.clear();
                else if (p === "mod") selectedLevels = new Set(modKeys);
                else if (p === "levels") selectedLevels = new Set(levelKeys);
                else if (p === "vanilla") selectedLevels = new Set(vanillaKeys);
                else if (p === "custom") selectedLevels = new Set(customKeys);
                else if (p === "withIssues") selectedLevels = new Set(withIssuesKeys);
                applyLevelSelection();
            });
        }
        const inp = document.getElementById("level-filter-search");
        if (inp) {
            inp.addEventListener("input", () => {
                levelFilterQuery = inp.value || "";
                const pos = inp.selectionStart;
                renderLevelFilterBar();
                const next = document.getElementById("level-filter-search");
                if (next) {
                    next.focus();
                    if (typeof pos === "number") next.setSelectionRange(pos, pos);
                }
            });
        }
        for (const chip of host.querySelectorAll(".code-chip[data-lvl]")) {
            chip.addEventListener("click", () => {
                const k = chip.getAttribute("data-lvl");
                if (!k) return;
                if (selectedLevels.has(k)) selectedLevels.delete(k);
                else selectedLevels.add(k);
                applyLevelSelection();
            });
            chip.addEventListener("dblclick", () => {
                const k = chip.getAttribute("data-lvl");
                if (!k) return;
                if (selectedLevels.size === 1 && selectedLevels.has(k)) selectedLevels.clear();
                else selectedLevels = new Set([k]);
                applyLevelSelection();
            });
        }
    }

    function renderCodeFilterBar() {
        const host = document.getElementById("code-filter-section");
        if (!host) return;

        // Gather issue codes present under the currently active severity, level & file-type toggles
        const byCode = new Map();
        let totalVisible = 0;
        for (const lvl of DATA.levels || []) {
            if (selectedLevels.size > 0 && !selectedLevels.has(lvl.level)) continue;
            for (const d of lvl.diagnostics || []) {
                const sk = sevKeyOf(d);
                if (!enabledSevs[sk]) continue;
                if (selectedExt && fileExtOf(d) !== selectedExt) continue;
                totalVisible++;
                let rec = byCode.get(d.code);
                if (!rec) {
                    rec = { code: d.code, count: 0, topSev: sk, errors: 0, warnings: 0, infos: 0 };
                    byCode.set(d.code, rec);
                }
                rec.count++;
                if (sk === "ERROR") rec.errors++;
                else if (sk === "WARN") rec.warnings++;
                else rec.infos++;
                if (sevRank(sk) < sevRank(rec.topSev)) rec.topSev = sk;
            }
        }

        // Drop stale selected codes that no longer exist under active severities
        for (const c of Array.from(selectedCodes)) {
            if (!byCode.has(c)) selectedCodes.delete(c);
        }

        if (byCode.size === 0) {
            host.innerHTML = "";
            return;
        }

        const sorted = Array.from(byCode.values()).sort((a, b) => {
            const sr = sevRank(a.topSev) - sevRank(b.topSev);
            if (sr !== 0) return sr;
            if (b.count !== a.count) return b.count - a.count;
            return a.code.localeCompare(b.code);
        });

        const hasSel = selectedCodes.size > 0;
        let chipsHtml = "";
        for (const rec of sorted) {
            const isActive = selectedCodes.has(rec.code);
            const cls = "code-chip" + (isActive ? " active" : (hasSel ? " dimmed" : ""));
            const tipParts = [];
            const dots = [];
            if (rec.errors) {
                tipParts.push(rec.errors + " error(s)");
                dots.push('<span class="sev-dot sev-dot-ERROR"></span>');
            }
            if (rec.warnings) {
                tipParts.push(rec.warnings + " warning(s)");
                dots.push('<span class="sev-dot sev-dot-WARN"></span>');
            }
            if (rec.infos) {
                tipParts.push(rec.infos + " info");
                dots.push('<span class="sev-dot sev-dot-INFO"></span>');
            }
            chipsHtml +=
                '<button class="' + cls + '" data-code="' + esc(rec.code) + '" title="' + esc(rec.code + ": " + tipParts.join(", ") + " — click to toggle, double-click to solo") + '">' +
                    '<span class="sev-dots">' + dots.join("") + '</span>' +
                    '<span>' + esc(rec.code) + '</span>' +
                    '<span class="code-chip-cnt">(' + rec.count + ')</span>' +
                '</button>';
        }

        const metaText = hasSel
            ? ("Filtering " + selectedCodes.size + " of " + sorted.length + " type(s)")
            : (sorted.length + " type(s) · " + totalVisible + " finding(s) — click to filter, double-click to solo");
        const clearBtnHtml = hasSel
            ? '<button class="code-bar-clear" id="btn-clear-codes" title="Show all issue types">Clear filter</button>'
            : "";
        const openAttr = codeBarOpenState ? " open" : "";

        host.innerHTML =
            '<details class="code-bar-card" id="code-bar-details"' + openAttr + '>' +
                '<summary>' +
                    '<span class="lvl-arrow">&#9654;</span>' +
                    '<span class="code-bar-title">Issue Types</span>' +
                    '<span class="code-bar-meta">' + esc(metaText) + '</span>' +
                    clearBtnHtml +
                '</summary>' +
                '<div class="code-chips-wrap">' + chipsHtml + '</div>' +
            '</details>';

        const det = document.getElementById("code-bar-details");
        if (det) {
            det.addEventListener("toggle", () => {
                codeBarOpenState = det.open;
                saveUiState();
            });
        }
        const clearBtn = document.getElementById("btn-clear-codes");
        if (clearBtn) {
            clearBtn.addEventListener("click", (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                selectedCodes.clear();
                saveUiState();
                renderCodeFilterBar();
                renderResults();
            });
        }
        for (const chip of host.querySelectorAll(".code-chip[data-code]")) {
            chip.addEventListener("click", () => {
                const code = chip.getAttribute("data-code");
                if (selectedCodes.has(code)) selectedCodes.delete(code);
                else selectedCodes.add(code);
                saveUiState();
                renderCodeFilterBar();
                renderResults();
            });
            chip.addEventListener("dblclick", () => {
                const code = chip.getAttribute("data-code");
                if (selectedCodes.size === 1 && selectedCodes.has(code)) {
                    selectedCodes.clear();
                } else {
                    selectedCodes = new Set([code]);
                }
                saveUiState();
                renderCodeFilterBar();
                renderResults();
            });
        }
    }

    function renderVanillaOverrides() {
        const host = document.getElementById("overrides-section");
        if (!host) return;
        const list = Array.isArray(DATA.vanillaOverrides) ? DATA.vanillaOverrides : [];
        const totalCnt = Number(DATA.overridesCount) || list.length;
        if (totalCnt <= 0) {
            host.innerHTML = "";
            return;
        }
        const openAttr = overridesOpenState ? " open" : "";
        let bodyHtml = "";
        if (list.length === 0) {
            bodyHtml = '<div class="empty-state" style="margin:10px">This snapshot recorded <strong>' + totalCnt + '</strong> vanilla override(s) before override details were indexed. Click <strong>Re-validate</strong> above to populate the clickable list.</div>';
        } else {
            const q = overridesFilter.trim().toLowerCase();
            const filtered = q
                ? list.filter((o) => (o.name + " " + o.type + " " + o.modFile + " " + o.baseFile).toLowerCase().includes(q))
                : list;
            const MAX_OV = 200;
            const shown = filtered.slice(0, MAX_OV);
            let rows = "";
            for (let i = 0; i < shown.length; i++) {
                const o = shown[i];
                const idx = list.indexOf(o);
                const modCanOpen = Boolean((o.modRfaPath && o.modRfaMember) || o.modAbsPath);
                const baseCanOpen = Boolean((o.baseRfaPath && o.baseRfaMember) || o.baseAbsPath);
                const modLoc = o.modFile ? (esc(o.modFile) + ":" + esc(o.modLine)) : "&mdash;";
                const baseLoc = o.baseFile ? (esc(o.baseFile) + ":" + esc(o.baseLine)) : esc(o.baseLayer);
                const modCell = modCanOpen
                    ? '<a href="#" class="loc-link ov-link" data-oi="' + idx + '" data-side="mod">' + modLoc + '</a>'
                    : '<span class="loc-plain">' + modLoc + '</span>';
                const baseCell = baseCanOpen
                    ? '<a href="#" class="loc-link ov-link" data-oi="' + idx + '" data-side="base">' + baseLoc + '</a>'
                    : '<span class="loc-plain">' + baseLoc + '</span>';
                const actCls = o.action === "active" ? "sev-INFO" : "sev-WARN";
                rows +=
                    '<tr>' +
                        '<td><code>' + esc(o.name) + '</code>' + (o.type ? ' <span class="lvl-arch">(' + esc(o.type) + ')</span>' : '') + '</td>' +
                        '<td><span class="sev-pill ' + actCls + '">' + esc(o.action) + '</span></td>' +
                        '<td>' + modCell + '</td>' +
                        '<td>' + baseCell + '</td>' +
                    '</tr>';
            }
            const moreNote = filtered.length > MAX_OV
                ? '<div class="more-bar">Showing first ' + MAX_OV + ' of ' + filtered.length + ' matching override(s) — use the filter box above to narrow down.</div>'
                : '';
            bodyHtml =
                '<div class="ov-search-bar">' +
                    '<input id="ov-search" type="search" placeholder="Filter overridden templates by name, type, or file..." value="' + esc(overridesFilter) + '" />' +
                    '<span class="lvl-arch">' + filtered.length + ' of ' + list.length + ' template(s)</span>' +
                '</div>' +
                (rows
                    ? ('<table><thead><tr><th>Template</th><th>Method</th><th>Mod Definition</th><th>Overridden Base</th></tr></thead><tbody>' + rows + '</tbody></table>' + moreNote)
                    : '<div class="empty-state" style="margin:10px">No vanilla overrides match that filter.</div>');
        }
        host.innerHTML =
            '<details class="level-card dep-card" id="overrides-details"' + openAttr + '>' +
                '<summary>' +
                    '<span class="lvl-arrow">&#9654;</span>' +
                    '<span class="lvl-name">Vanilla / Parent Template Overrides</span>' +
                    '<span class="lvl-arch">' + totalCnt + ' template(s) defined in this mod that override a lower layer</span>' +
                '</summary>' +
                '<div class="dep-body">' + bodyHtml + '</div>' +
            '</details>';

        const det = document.getElementById("overrides-details");
        if (det) {
            det.addEventListener("toggle", () => {
                overridesOpenState = det.open;
            });
        }
        const ovSearch = document.getElementById("ov-search");
        if (ovSearch) {
            ovSearch.addEventListener("input", () => {
                overridesFilter = ovSearch.value || "";
                const selStart = ovSearch.selectionStart;
                renderVanillaOverrides();
                const nextInp = document.getElementById("ov-search");
                if (nextInp) {
                    nextInp.focus();
                    if (typeof selStart === "number") nextInp.setSelectionRange(selStart, selStart);
                }
            });
        }
        for (const a of host.querySelectorAll(".ov-link")) {
            a.addEventListener("click", (ev) => {
                ev.preventDefault();
                const o = list[Number(a.getAttribute("data-oi"))];
                const side = a.getAttribute("data-side");
                if (!o) return;
                if (side === "mod") {
                    vscode.postMessage({
                        type: "openLocation",
                        rfaPath: o.modRfaPath,
                        rfaMember: o.modRfaMember,
                        absPath: o.modAbsPath,
                        line: o.modLine
                    });
                } else {
                    vscode.postMessage({
                        type: "openLocation",
                        rfaPath: o.baseRfaPath,
                        rfaMember: o.baseRfaMember,
                        absPath: o.baseAbsPath,
                        line: o.baseLine
                    });
                }
            });
        }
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
        if (selectedLevels.size > 0 && !selectedLevels.has(lvl.level)) return false;
        const sevKey = sevKeyOf(d);
        if (!enabledSevs[sevKey]) return false;
        if (selectedExt && fileExtOf(d) !== selectedExt) return false;
        if (selectedCodes.size > 0 && !selectedCodes.has(d.code)) return false;
        if (!searchTerm) return true;
        const hay = (lvl.level + " " + d.code + " " + d.shortFile + " " + d.message).toLowerCase();
        return hay.includes(searchTerm);
    }

    function renderDiagRowsHtml(items, groupKey, showSevPill, showLevelPrefix) {
        const limit = expandedLimits[groupKey] ? items.length : INITIAL_PER_GROUP;
        const visible = items.slice(0, limit);
        let html = "";
        for (const item of visible) {
            const d = item.d;
            const isMesh = fileExtOf(d) === ".sm";
            const locText = (showLevelPrefix ? ("[" + esc(item.levelName) + "] ") : "") + esc(d.shortFile) + (isMesh ? "" : (":" + esc(d.line)));
            const canOpen = Boolean((d.rfaPath && d.rfaMember) || d.absPath);
            const openTip = isMesh ? "Open .sm mesh in 3D Studio" : ("Open at line " + esc(d.line) + " with squigglies");
            const locHtml = canOpen
                ? '<a class="loc-link" href="#" data-li="' + item.li + '" data-di="' + item.di + '" title="' + openTip + '">' + locText + '</a>'
                : '<span class="loc-plain">' + locText + '</span>';
            const sevShort = d.severity === "ERROR" ? "ERR" : (d.severity === "WARN" ? "WARN" : "INFO");
            const pillHtml = showSevPill
                ? '<span class="sev-pill sev-' + esc(d.severity) + '">' + sevShort + '</span>'
                : "";
            html +=
                '<div class="diag-row">' +
                    pillHtml +
                    locHtml +
                    '<span class="diag-msg">&mdash; ' + esc(d.message) + '</span>' +
                '</div>';
        }
        if (items.length > limit) {
            html += '<div class="more-bar"><button class="btn-show-more" data-gk="' + esc(groupKey) + '">Show all ' + items.length + ' findings (+' + (items.length - limit) + ' more)</button></div>';
        }
        return html;
    }

    function renderSevPillsForGroup(grp) {
        const pills = [];
        if (grp.errors > 0) pills.push('<span class="sev-pill sev-ERROR">ERR</span>');
        if (grp.warnings > 0) pills.push('<span class="sev-pill sev-WARN">WARN</span>');
        if (grp.infos > 0) pills.push('<span class="sev-pill sev-INFO">INFO</span>');
        return pills.join("");
    }

    function renderCountsBadges(errCount, warnCount, infoCount) {
        return (errCount > 0 ? '<span class="badge-err">' + errCount + ' error(s)</span>' : '') +
            (warnCount > 0 ? '<span class="badge-warn">' + warnCount + ' warning(s)</span>' : '') +
            (infoCount > 0 ? '<span class="badge-info">' + infoCount + ' info</span>' : '');
    }

    function renderIssueActionBtn(code) {
        if (code === "UNDEFINED_COL_MATERIAL" || code === "UNDEFINED_MATERIAL_GROUP") {
            return '<button type="button" class="btn-issue-action" data-act="materialMatrix" title="Open Game.rfa Material &amp; Damage Explorer">Material Explorer &#8599;</button>';
        }
        if (code === "MISSING_TEMPLATE" || code === "UNKNOWN_CHILD_TEMPLATE") {
            return '<button type="button" class="btn-issue-action" data-act="browseSymbols" title="Search indexed templates in BF1942 Symbols Browser">Symbols Browser &#8599;</button>';
        }
        if (code === "CROSS_LEVEL_DEPENDENCY" && DATA.depGraph && DATA.depGraph.length > 0) {
            return '<button type="button" class="btn-issue-action" data-act="depMatrix" title="Expand and jump to the Cross-Level Dependency Matrix">Dependency Matrix &#8593;</button>';
        }
        return "";
    }

    function renderByLevel(root) {
        const blocks = [];
        let matchedLevels = 0;
        const isSingleFileScope = Boolean(DATA.scope && DATA.scope.kind === "file");

        for (let li = 0; li < DATA.levels.length; li++) {
            const lvl = DATA.levels[li];
            const filtered = [];
            for (let di = 0; di < lvl.diagnostics.length; di++) {
                const d = lvl.diagnostics[di];
                if (matchesFilter(lvl, d)) filtered.push({ d, di, li, levelName: lvl.level });
            }
            if (filtered.length === 0) continue;
            matchedLevels++;

            const errCount = filtered.filter((x) => x.d.severity === "ERROR").length;
            const warnCount = filtered.filter((x) => x.d.severity === "WARN").length;
            const infoCount = filtered.filter((x) => sevKeyOf(x.d) === "INFO").length;
            const openAttr = isSingleFileScope ? " open" : "";

            // Group this level's diagnostics into collapsible issue-type subgroups
            const codeGroupsMap = new Map();
            for (const item of filtered) {
                const code = item.d.code;
                let grp = codeGroupsMap.get(code);
                if (!grp) {
                    grp = { code, items: [], topSev: sevKeyOf(item.d), sevs: new Set(), errors: 0, warnings: 0, infos: 0 };
                    codeGroupsMap.set(code, grp);
                }
                const sk = sevKeyOf(item.d);
                grp.items.push(item);
                grp.sevs.add(sk);
                if (sk === "ERROR") grp.errors++;
                else if (sk === "WARN") grp.warnings++;
                else grp.infos++;
                if (sevRank(sk) < sevRank(grp.topSev)) grp.topSev = sk;
            }
            const codeGroups = Array.from(codeGroupsMap.values()).sort((a, b) => {
                const sr = sevRank(a.topSev) - sevRank(b.topSev);
                if (sr !== 0) return sr;
                if (b.items.length !== a.items.length) return b.items.length - a.items.length;
                return a.code.localeCompare(b.code);
            });

            const autoOpenSub = isSingleFileScope;
            let subHtml = "";
            for (const grp of codeGroups) {
                const gk = "lvl:" + li + ":" + grp.code;
                const mixedSev = grp.sevs.size > 1;
                const subOpenAttr = autoOpenSub ? " open" : "";
                const rowsHtml = renderDiagRowsHtml(grp.items, gk, mixedSev, false);
                const actBtn = renderIssueActionBtn(grp.code);
                subHtml +=
                    '<details class="code-subgroup"' + subOpenAttr + '>' +
                        '<summary>' +
                            '<span class="lvl-arrow">&#9654;</span>' +
                            renderSevPillsForGroup(grp) +
                            '<span class="sub-name">' + esc(grp.code) + '</span>' +
                            '<span class="sub-cnt">(' + grp.items.length + ')</span>' +
                            ((mixedSev || actBtn) ? '<span class="lvl-counts">' + (mixedSev ? renderCountsBadges(grp.errors, grp.warnings, grp.infos) : '') + actBtn + '</span>' : '') +
                        '</summary>' +
                        '<div class="sub-rows">' + rowsHtml + '</div>' +
                    '</details>';
            }

            const typeSummary = codeGroups.length + (codeGroups.length === 1 ? " type" : " types");
            const archText = (lvl.archives || []).join(", ");
            const metaInfo = archText ? (archText + " · " + typeSummary) : typeSummary;
            const showFilterBtn = !DATA.scope || DATA.levels.length > 1;
            const filterBtnHtml = showFilterBtn
                ? '<button type="button" class="btn-scope-target" data-li="' + li + '" title="Filter this Audit Report to only this area (0ms)">Filter Problems</button>'
                : '';
            const filesBtnHtml = '<button type="button" class="btn-open-target" data-li="' + li + '" title="Show this level / folder / archive in the BF1942 Files sidebar">&#8598; Show Files</button>';

            blocks.push(
                '<details class="level-card"' + openAttr + '>' +
                    '<summary>' +
                        '<span class="lvl-arrow">&#9654;</span>' +
                        '<span class="lvl-name">' + esc(lvl.level) + '</span>' +
                        '<span class="lvl-arch">' + esc(metaInfo) + '</span>' +
                        '<span class="lvl-counts">' +
                            renderCountsBadges(errCount, warnCount, infoCount) +
                            filterBtnHtml +
                            filesBtnHtml +
                        '</span>' +
                    '</summary>' +
                    '<div class="diag-list">' + subHtml + '</div>' +
                '</details>'
            );
        }

        if (matchedLevels === 0) {
            const noneSelected = !enabledSevs.ERROR && !enabledSevs.WARN && !enabledSevs.INFO;
            const zeroInScope = DATA.scope && (DATA.totalErrors + DATA.totalWarnings === 0) && (!DATA.levels || DATA.levels.length === 0);
            root.innerHTML = '<div class="empty-state">' + (zeroInScope
                ? ('No findings in <code>' + esc(DATA.scope.label) + '</code> &mdash; this target passed validation cleanly!')
                : (noneSelected
                    ? 'No severities selected &mdash; toggle Errors, Warnings, or Info above.'
                    : 'No findings match the current filter.')) + '</div>';
        } else {
            root.innerHTML = blocks.join("");
        }
    }

    function renderByCode(root) {
        const byCode = new Map();
        for (let li = 0; li < DATA.levels.length; li++) {
            const lvl = DATA.levels[li];
            for (let di = 0; di < lvl.diagnostics.length; di++) {
                const d = lvl.diagnostics[di];
                if (!matchesFilter(lvl, d)) continue;
                const sk = sevKeyOf(d);
                let grp = byCode.get(d.code);
                if (!grp) {
                    grp = { code: d.code, items: [], byLevel: new Map(), topSev: sk, sevs: new Set(), errors: 0, warnings: 0, infos: 0 };
                    byCode.set(d.code, grp);
                }
                const item = { d, di, li, levelName: lvl.level };
                grp.items.push(item);
                grp.sevs.add(sk);
                if (sk === "ERROR") grp.errors++;
                else if (sk === "WARN") grp.warnings++;
                else grp.infos++;
                if (sevRank(sk) < sevRank(grp.topSev)) grp.topSev = sk;

                let lRec = grp.byLevel.get(li);
                if (!lRec) {
                    lRec = { li, levelName: lvl.level, items: [], errors: 0, warnings: 0, infos: 0 };
                    grp.byLevel.set(li, lRec);
                }
                lRec.items.push(item);
                if (sk === "ERROR") lRec.errors++;
                else if (sk === "WARN") lRec.warnings++;
                else lRec.infos++;
            }
        }

        if (byCode.size === 0) {
            const noneSelected = !enabledSevs.ERROR && !enabledSevs.WARN && !enabledSevs.INFO;
            const zeroInScope = DATA.scope && (DATA.totalErrors + DATA.totalWarnings === 0) && (!DATA.levels || DATA.levels.length === 0);
            root.innerHTML = '<div class="empty-state">' + (zeroInScope
                ? ('No findings in <code>' + esc(DATA.scope.label) + '</code> &mdash; this target passed validation cleanly!')
                : (noneSelected
                    ? 'No severities selected &mdash; toggle Errors, Warnings, or Info above.'
                    : 'No findings match the current filter.')) + '</div>';
            return;
        }

        const sortedCodes = Array.from(byCode.values()).sort((a, b) => {
            const sr = sevRank(a.topSev) - sevRank(b.topSev);
            if (sr !== 0) return sr;
            if (b.items.length !== a.items.length) return b.items.length - a.items.length;
            return a.code.localeCompare(b.code);
        });

        const isSingleFileScope = Boolean(DATA.scope && DATA.scope.kind === "file");
        const blocks = [];
        for (const grp of sortedCodes) {
            const mixedSev = grp.sevs.size > 1;
            const levelGroups = Array.from(grp.byLevel.values()).sort((a, b) => b.items.length - a.items.length || a.levelName.localeCompare(b.levelName));
            const outerOpen = isSingleFileScope ? " open" : "";

            let bodyHtml = "";
            if (levelGroups.length === 1) {
                const onlyLvl = levelGroups[0];
                const gk = "code:" + grp.code + ":" + onlyLvl.li;
                bodyHtml = renderDiagRowsHtml(onlyLvl.items, gk, mixedSev, false);
            } else {
                const autoOpenSub = isSingleFileScope;
                for (const lRec of levelGroups) {
                    const gk = "code:" + grp.code + ":" + lRec.li;
                    const subOpenAttr = autoOpenSub ? " open" : "";
                    const showSubFilter = !DATA.scope || DATA.levels.length > 1;
                    const subFilterBtn = showSubFilter
                        ? '<button type="button" class="btn-scope-target" data-li="' + lRec.li + '" title="Filter this Audit Report to only this area (0ms)">Filter Problems</button>'
                        : '';
                    bodyHtml +=
                        '<details class="code-subgroup"' + subOpenAttr + '>' +
                            '<summary>' +
                                '<span class="lvl-arrow">&#9654;</span>' +
                                '<span class="sub-name">' + esc(lRec.levelName) + '</span>' +
                                '<span class="sub-cnt">(' + lRec.items.length + ')</span>' +
                                '<span class="lvl-counts">' +
                                    renderCountsBadges(lRec.errors, lRec.warnings, lRec.infos) +
                                    subFilterBtn +
                                    '<button type="button" class="btn-open-target" data-li="' + lRec.li + '" title="Show this level / folder / archive in the BF1942 Files sidebar">&#8598; Show Files</button>' +
                                '</span>' +
                            '</summary>' +
                            '<div class="sub-rows">' + renderDiagRowsHtml(lRec.items, gk, mixedSev, false) + '</div>' +
                        '</details>';
                }
            }

            const scopeLabel = levelGroups.length === 1
                ? ("in " + levelGroups[0].levelName)
                : ("across " + levelGroups.length + " group(s)");

            blocks.push(
                '<details class="level-card"' + outerOpen + '>' +
                    '<summary>' +
                        '<span class="lvl-arrow">&#9654;</span>' +
                        renderSevPillsForGroup(grp) +
                        '<span class="lvl-name">' + esc(grp.code) + '</span>' +
                        '<span class="lvl-arch">' + esc(scopeLabel) + '</span>' +
                        '<span class="lvl-counts">' + renderCountsBadges(grp.errors, grp.warnings, grp.infos) + renderIssueActionBtn(grp.code) + '</span>' +
                    '</summary>' +
                    '<div class="diag-list">' + bodyHtml + '</div>' +
                '</details>'
            );
        }
        root.innerHTML = blocks.join("");
    }

    function renderByFile(root) {
        const byFile = new Map();
        for (let li = 0; li < DATA.levels.length; li++) {
            const lvl = DATA.levels[li];
            for (let di = 0; di < lvl.diagnostics.length; di++) {
                const d = lvl.diagnostics[di];
                if (!matchesFilter(lvl, d)) continue;
                const sk = sevKeyOf(d);
                const fKey = d.absPath
                    ? ("disk::" + d.absPath.toLowerCase())
                    : (d.rfaPath && d.rfaMember
                        ? ("rfa::" + d.rfaPath.toLowerCase() + "::" + d.rfaMember.toLowerCase())
                        : ("rel::" + lvl.level.toLowerCase() + "::" + d.shortFile.toLowerCase()));
                let grp = byFile.get(fKey);
                if (!grp) {
                    grp = {
                        key: fKey,
                        shortFile: d.shortFile,
                        levelName: lvl.level,
                        firstLi: li,
                        firstDi: di,
                        absPath: d.absPath || "",
                        rfaPath: d.rfaPath || "",
                        rfaMember: d.rfaMember || "",
                        isMesh: fileExtOf(d) === ".sm",
                        items: [],
                        errors: 0,
                        warnings: 0,
                        infos: 0
                    };
                    byFile.set(fKey, grp);
                }
                grp.items.push({ d, di, li, levelName: lvl.level });
                if (sk === "ERROR") grp.errors++;
                else if (sk === "WARN") grp.warnings++;
                else grp.infos++;
            }
        }

        if (byFile.size === 0) {
            const noneSelected = !enabledSevs.ERROR && !enabledSevs.WARN && !enabledSevs.INFO;
            const zeroInScope = DATA.scope && (DATA.totalErrors + DATA.totalWarnings === 0) && (!DATA.levels || DATA.levels.length === 0);
            root.innerHTML = '<div class="empty-state">' + (zeroInScope
                ? ('No findings in <code>' + esc(DATA.scope.label) + '</code> &mdash; this target passed validation cleanly!')
                : (noneSelected
                    ? 'No severities selected &mdash; toggle Errors, Warnings, or Info above.'
                    : 'No findings match the current filter.')) + '</div>';
            return;
        }

        const sortedFiles = Array.from(byFile.values()).sort((a, b) =>
            (b.errors - a.errors) || (b.warnings - a.warnings) || (b.items.length - a.items.length) || a.shortFile.localeCompare(b.shortFile)
        );
        const alreadySingleFile = Boolean(DATA.scope && DATA.scope.kind === "file");
        const blocks = [];
        const fileLimit = expandedLimits["__files__"] ? sortedFiles.length : 120;
        const visibleFiles = sortedFiles.slice(0, fileLimit);

        for (let fi = 0; fi < visibleFiles.length; fi++) {
            const grp = visibleFiles[fi];
            const outerOpen = alreadySingleFile ? " open" : "";
            const canOpen = Boolean((grp.rfaPath && grp.rfaMember) || grp.absPath);
            const showFilter = canOpen && (!alreadySingleFile || sortedFiles.length > 1);
            const filterBtn = showFilter
                ? '<button type="button" class="btn-scope-file" data-li="' + grp.firstLi + '" data-di="' + grp.firstDi + '" title="Filter this Audit Report to only this file (0ms)">Filter Problems</button>'
                : '';
            const openBtn = canOpen
                ? '<button type="button" class="btn-open-file" data-li="' + grp.firstLi + '" data-di="' + grp.firstDi + '" title="' + (grp.isMesh ? 'Open .sm mesh in 3D Studio' : 'Open file in editor') + '">' + (grp.isMesh ? 'Open 3D' : 'Open File') + '</button>'
                : '';
            const gk = "file:" + fi;
            const limit = expandedLimits[gk] ? grp.items.length : INITIAL_PER_GROUP;
            const visibleRows = grp.items.slice(0, limit);
            let rowsHtml = "";
            for (const item of visibleRows) {
                const d = item.d;
                const sevShort = d.severity === "ERROR" ? "ERR" : (d.severity === "WARN" ? "WARN" : "INFO");
                const lineText = grp.isMesh ? esc(d.code) : (esc(d.code) + " :" + esc(d.line));
                const locHtml = canOpen
                    ? '<a class="loc-link" href="#" data-li="' + item.li + '" data-di="' + item.di + '" title="' + (grp.isMesh ? 'Open .sm mesh in 3D Studio' : ('Open at line ' + esc(d.line))) + '">' + lineText + '</a>'
                    : '<span class="loc-plain">' + lineText + '</span>';
                rowsHtml +=
                    '<div class="diag-row">' +
                        '<span class="sev-pill sev-' + esc(d.severity) + '">' + sevShort + '</span>' +
                        locHtml +
                        '<span class="diag-msg">&mdash; ' + esc(d.message) + '</span>' +
                    '</div>';
            }
            if (grp.items.length > limit) {
                rowsHtml += '<div class="more-bar"><button class="btn-show-more" data-gk="' + esc(gk) + '">Show all ' + grp.items.length + ' findings (+' + (grp.items.length - limit) + ' more)</button></div>';
            }
            blocks.push(
                '<details class="level-card"' + outerOpen + '>' +
                    '<summary>' +
                        '<span class="lvl-arrow">&#9654;</span>' +
                        '<span class="lvl-name">' + esc(grp.shortFile) + '</span>' +
                        '<span class="lvl-arch">' + esc(grp.levelName) + ' · ' + grp.items.length + (grp.items.length === 1 ? ' finding' : ' findings') + '</span>' +
                        '<span class="lvl-counts">' +
                            renderCountsBadges(grp.errors, grp.warnings, grp.infos) +
                            filterBtn +
                            openBtn +
                        '</span>' +
                    '</summary>' +
                    '<div class="diag-list">' + rowsHtml + '</div>' +
                '</details>'
            );
        }
        if (sortedFiles.length > fileLimit) {
            blocks.push('<div class="more-bar"><button class="btn-show-more" data-gk="__files__">Show all ' + sortedFiles.length + ' files (+' + (sortedFiles.length - fileLimit) + ' more)</button></div>');
        }
        root.innerHTML = blocks.join("");
    }

    function updateSummaryStats() {
        let fErr = 0;
        let fWarn = 0;
        let fInfo = 0;
        let fGroups = 0;
        for (const lvl of DATA.levels || []) {
            let groupHas = false;
            for (const d of lvl.diagnostics || []) {
                if (!matchesFilter(lvl, d)) continue;
                groupHas = true;
                const sk = sevKeyOf(d);
                if (sk === "ERROR") fErr++;
                else if (sk === "WARN") fWarn++;
                else fInfo++;
            }
            if (groupHas) fGroups++;
        }
        const setCard = (id, cur, total) => {
            const el = document.getElementById(id);
            if (!el) return;
            if (cur === total) {
                el.textContent = String(cur);
            } else {
                el.innerHTML = esc(String(cur)) + '<span class="stat-sub">/ ' + esc(String(total)) + '</span>';
            }
        };
        setCard("stat-val-err", fErr, totalCounts.ERROR);
        setCard("stat-val-warn", fWarn, totalCounts.WARN);
        setCard("stat-val-info", fInfo, totalCounts.INFO);
        setCard("stat-val-groups", fGroups, Number(DATA.levelsWithIssues) || (DATA.levels || []).length);
    }

    function renderResults() {
        const root = document.getElementById("results-root");
        if (!root) return;
        syncFilterChips();
        updateSummaryStats();
        if (viewMode === "code") {
            renderByCode(root);
        } else if (viewMode === "file") {
            renderByFile(root);
        } else {
            renderByLevel(root);
        }
    }

    function buildGroupNavPayload(li) {
        const lvl = DATA.levels[li];
        if (!lvl) return null;
        const sampleRfaDiag = lvl.diagnostics.find((d) => Boolean(d.rfaPath));
        const sampleAbsDiag = lvl.diagnostics.find((d) => Boolean(d.absPath));
        return {
            level: lvl.level,
            mod: DATA.mod,
            source: DATA.source,
            auditKind: DATA.auditKind,
            archives: lvl.archives || [],
            sampleRfaPath: sampleRfaDiag ? sampleRfaDiag.rfaPath : "",
            sampleAbsPath: sampleAbsDiag ? sampleAbsDiag.absPath : ""
        };
    }

    document.getElementById("results-root").addEventListener("click", (ev) => {
        const issueActBtn = ev.target.closest(".btn-issue-action");
        if (issueActBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const act = issueActBtn.getAttribute("data-act");
            if (act === "depMatrix") {
                const depDet = document.getElementById("dep-details");
                if (depDet) {
                    depDet.open = true;
                    depsOpenState = true;
                    saveUiState();
                    depDet.scrollIntoView({ behavior: "smooth", block: "start" });
                }
            } else if (act) {
                vscode.postMessage({ type: "openToolAction", action: act });
            }
            return;
        }
        const scopeFileBtn = ev.target.closest(".btn-scope-file");
        if (scopeFileBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const li = Number(scopeFileBtn.getAttribute("data-li"));
            const di = Number(scopeFileBtn.getAttribute("data-di"));
            const lvl = DATA.levels[li];
            const d = lvl && lvl.diagnostics[di];
            if (d) {
                vscode.postMessage({
                    type: "scopeToFile",
                    shortFile: d.shortFile,
                    absPath: d.absPath,
                    rfaPath: d.rfaPath,
                    rfaMember: d.rfaMember
                });
            }
            return;
        }
        const openFileBtn = ev.target.closest(".btn-open-file");
        if (openFileBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const li = Number(openFileBtn.getAttribute("data-li"));
            const di = Number(openFileBtn.getAttribute("data-di"));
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
        const scopeBtn = ev.target.closest(".btn-scope-target");
        if (scopeBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            const payload = buildGroupNavPayload(Number(scopeBtn.getAttribute("data-li")));
            if (payload) {
                vscode.postMessage(Object.assign({ type: "scopeToGroup" }, payload));
            }
            return;
        }
        const openBtn = ev.target.closest(".btn-open-target");
        if (openBtn) {
            ev.preventDefault();
            ev.stopPropagation();
            if (scrollWrap) {
                savedScrollY = scrollWrap.scrollTop || savedScrollY;
                scrollLockUntil = Date.now() + 700;
                saveUiState();
            }
            const payload = buildGroupNavPayload(Number(openBtn.getAttribute("data-li")));
            if (payload) {
                vscode.postMessage(Object.assign({ type: "openLevelNav" }, payload));
            }
            return;
        }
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
            const gk = moreBtn.getAttribute("data-gk");
            if (gk) expandedLimits[gk] = true;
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
            renderExtFilterBar();
            renderLevelFilterBar();
            renderCodeFilterBar();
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
            renderExtFilterBar();
            renderLevelFilterBar();
            renderCodeFilterBar();
            renderResults();
        });
    }
    const clearScopeBtn = document.getElementById("btn-clear-scope");
    if (clearScopeBtn) {
        clearScopeBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "clearAuditScope" });
        });
    }
    const scopeBanner = document.getElementById("scope-banner");
    if (scopeBanner && DATA.scope && Array.isArray(DATA.scope.breadcrumbs)) {
        scopeBanner.addEventListener("click", (ev) => {
            const crumbBtn = ev.target.closest(".crumb-btn[data-ci]");
            if (!crumbBtn) return;
            const ci = Number(crumbBtn.getAttribute("data-ci"));
            const crumb = DATA.scope.breadcrumbs[ci];
            if (!crumb) return;
            if (!crumb.scope) {
                vscode.postMessage({ type: "clearAuditScope" });
            } else {
                vscode.postMessage({ type: "applyAuditScope", scope: crumb.scope });
            }
        });
    }
    for (const vb of document.querySelectorAll(".view-btn[data-view]")) {
        vb.addEventListener("click", () => {
            const next = vb.getAttribute("data-view");
            if (next === "level" || next === "code" || next === "file") {
                viewMode = next;
                syncFilterChips();
                saveUiState();
                renderResults();
            }
        });
    }

    const revalHeaderBtn = document.getElementById("btn-revalidate");
    if (revalHeaderBtn) {
        revalHeaderBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "revalidateMod" });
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
        for (const el of document.querySelectorAll("#results-root details")) el.open = true;
    });
    document.getElementById("btn-collapse").addEventListener("click", () => {
        for (const el of document.querySelectorAll("#results-root details")) el.open = false;
    });
    document.getElementById("btn-md").addEventListener("click", () => {
        const filteredResults = [];
        let totErr = 0;
        let totWarn = 0;
        for (const lvl of DATA.levels) {
            const matched = [];
            let lErr = 0;
            let lWarn = 0;
            for (const d of lvl.diagnostics) {
                if (!matchesFilter(lvl, d)) continue;
                matched.push({
                    code: d.code,
                    severity: d.severity,
                    file: d.shortFile,
                    line: d.line,
                    message: d.message,
                    abs_path: d.absPath,
                    rfa_path: d.rfaPath,
                    rfa_member: d.rfaMember
                });
                if (d.severity === "ERROR") lErr++;
                else if (d.severity === "WARN") lWarn++;
            }
            if (matched.length > 0) {
                totErr += lErr;
                totWarn += lWarn;
                filteredResults.push({
                    level: lvl.level,
                    archives: lvl.archives || [],
                    errors: lErr,
                    warnings: lWarn,
                    diagnostics: matched
                });
            }
        }
        vscode.postMessage({
            type: "exportMarkdown",
            filtered: {
                results: filteredResults,
                total_errors: totErr,
                total_warnings: totWarn,
                levels_with_issues: filteredResults.length
            }
        });
    });

    const statOvCard = document.getElementById("stat-card-overrides");
    if (statOvCard && (Number(DATA.overridesCount) || 0) > 0) {
        statOvCard.addEventListener("click", () => {
            overridesOpenState = true;
            renderVanillaOverrides();
            const ovDet = document.getElementById("overrides-details");
            if (ovDet) {
                ovDet.open = true;
                ovDet.scrollIntoView({ behavior: "smooth", block: "start" });
            }
        });
    }

    syncFilterChips();
    renderFreshnessUi(DATA.freshness || null);
    renderDeps();
    renderVanillaOverrides();
    renderExtFilterBar();
    renderLevelFilterBar();
    renderCodeFilterBar();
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
    const scopeLabel = report && report.scope && report.scope.label ? String(report.scope.label) : "";
    const panelTitle = scopeLabel
        ? `BF1942 Audit: ${scopeLabel} (${modName})`
        : (kind === "full-mod"
            ? `BF1942 Full Mod Audit: ${modName}`
            : (kind === "mod" ? `BF1942 Mod Audit: ${modName}` : `BF1942 Level Audit: ${modName}`));
    panel.title = panelTitle;
    panel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-audit.svg"));
    panel.webview.options = { enableScripts: true };
    const prevDisps = panelDisposables.get(panel);
    if (prevDisps) {
        if (prevDisps.msgDisp && typeof prevDisps.msgDisp.dispose === "function") prevDisps.msgDisp.dispose();
        if (prevDisps.viewDisp && typeof prevDisps.viewDisp.dispose === "function") prevDisps.viewDisp.dispose();
    }
    panel.webview.html = buildAuditReportHtml(report);
    const msgDisp = panel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "ready") {
            panel.webview.postMessage({ type: "persistState", state: { report } });
        } else if (msg.type === "openLocation" && callbacks && typeof callbacks.openLocation === "function") {
            await callbacks.openLocation(msg);
        } else if (msg.type === "openLevelNav" && callbacks && typeof callbacks.openLevelNav === "function") {
            await callbacks.openLevelNav(msg);
        } else if (msg.type === "sendToProblems" && callbacks && typeof callbacks.sendToProblems === "function") {
            await callbacks.sendToProblems(msg.diagnostics || []);
        } else if (msg.type === "clearAuditProblems" && callbacks && typeof callbacks.clearAuditProblems === "function") {
            await callbacks.clearAuditProblems();
        } else if (msg.type === "clearAuditScope" && callbacks && typeof callbacks.clearAuditScope === "function") {
            await callbacks.clearAuditScope();
        } else if (msg.type === "applyAuditScope" && callbacks && typeof callbacks.applyAuditScope === "function") {
            await callbacks.applyAuditScope(msg.scope || null);
        } else if (msg.type === "scopeToGroup" && callbacks && typeof callbacks.scopeToGroup === "function") {
            await callbacks.scopeToGroup(msg);
        } else if (msg.type === "scopeToFile" && callbacks && typeof callbacks.scopeToFile === "function") {
            await callbacks.scopeToFile(msg);
        } else if (msg.type === "openToolAction" && callbacks && typeof callbacks.openToolAction === "function") {
            await callbacks.openToolAction(msg.action);
        } else if (msg.type === "revalidateMod" && callbacks && typeof callbacks.revalidateMod === "function") {
            await callbacks.revalidateMod();
        } else if (msg.type === "exportMarkdown" && callbacks && typeof callbacks.exportMarkdown === "function") {
            await callbacks.exportMarkdown(msg.filtered || null);
        }
    });
    const viewDisp = panel.onDidChangeViewState((e) => {
        if (!e.webviewPanel.visible) {
            panel.webview.postMessage({ type: "panelHidden" });
        } else {
            panel.webview.postMessage({ type: "restoreScroll" });
        }
    });
    panelDisposables.set(panel, { msgDisp, viewDisp });
    return panel;
}

/**
 * Open an interactive Webview panel for a bf42_tool.py audit-levels report.
 */
function showAuditReportPanel(vscode, report, callbacksOrFactory) {
    const modName = (report && report.mod) || "bf1942";
    const kind = report && report.audit_kind;
    const scopeLabel = report && report.scope && report.scope.label ? String(report.scope.label) : "";
    const panelTitle = scopeLabel
        ? `BF1942 Audit: ${scopeLabel} (${modName})`
        : (kind === "full-mod"
            ? `BF1942 Full Mod Audit: ${modName}`
            : (kind === "mod" ? `BF1942 Mod Audit: ${modName}` : `BF1942 Level Audit: ${modName}`));
    const panel = vscode.window.createWebviewPanel(
        "bf1942.auditReport",
        panelTitle,
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            retainContextWhenHidden: true
        }
    );
    const callbacks = typeof callbacksOrFactory === "function" ? callbacksOrFactory(panel) : callbacksOrFactory;
    return attachAuditReportPanel(vscode, panel, report, callbacks);
}

module.exports = {
    shortenDiagnosticFile,
    prepareAuditViewData,
    buildAuditReportHtml,
    attachAuditReportPanel,
    showAuditReportPanel
};
