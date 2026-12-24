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

function normalizeVfsKey(p) {
    return String(p || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

/**
 * Parse a merged VFS file map of Bf1942/Game/*.con scripts (following `run` statements
 * starting from `bf1942/game/materialmanagersettings.con`, falling back to `materialmanagerdefine.con`)
 * into a structured Material Catalog + Attacker x Defender Damage Matrix.
 *
 * Each entry in `fileMap` (Map<lowerVfsPath, { relPath, text, absPath, rfaPath, rfaMember, layer }>)
 * represents the winning file across the active mod cascade (unpacked overrides > active mod > base).
 */
function parseMaterialManagerVfs(fileMap) {
    const materials = new Map(); // id -> material record
    const rules = new Map();     // `${att}::${def}` -> rule record
    const executedFiles = [];
    const visited = new Set();

    let curMat = null;
    let curAtt = null;
    let curDef = null;

    function resolveRunKey(currentRelPath, rawArg) {
        let arg = String(rawArg || "").trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/");
        if (!arg) return null;
        if (!/\.[a-z0-9]+$/i.test(arg)) arg += ".con";
        const curDir = path.posix.dirname(normalizeVfsKey(currentRelPath));
        const candidates = [];
        if (arg.startsWith("/")) {
            candidates.push(normalizeVfsKey(arg));
        } else {
            candidates.push(normalizeVfsKey(path.posix.normalize(path.posix.join(curDir, arg))));
            candidates.push(normalizeVfsKey(path.posix.normalize(path.posix.join("bf1942/game", arg))));
            candidates.push(normalizeVfsKey(arg));
        }
        for (const c of candidates) {
            if (fileMap.has(c)) return c;
        }
        return null;
    }

    function getOrCreateRule(att, def, fileRec, lineNo, sectionLabel) {
        const key = `${att}::${def}`;
        let r = rules.get(key);
        if (!r) {
            r = {
                attGroup: att,
                defGroup: def,
                damageMod: null,
                effectTemplate: "",
                soundTemplate: "",
                section: sectionLabel || "",
                sourceFile: fileRec.relPath,
                sourceLine: lineNo,
                absPath: fileRec.absPath || "",
                rfaPath: fileRec.rfaPath || "",
                rfaMember: fileRec.rfaMember || "",
                layer: fileRec.layer || "",
                overrides: 0
            };
            rules.set(key, r);
        }
        return r;
    }

    function execScript(vfsKey, depth = 0) {
        if (!vfsKey || depth > 12 || visited.has(vfsKey)) return;
        const fileRec = fileMap.get(vfsKey);
        if (!fileRec || typeof fileRec.text !== "string") return;
        visited.add(vfsKey);
        executedFiles.push({
            relPath: fileRec.relPath,
            layer: fileRec.layer || "",
            absPath: fileRec.absPath || "",
            rfaPath: fileRec.rfaPath || "",
            rfaMember: fileRec.rfaMember || ""
        });

        const lines = fileRec.text.split(/\r?\n/);
        let inBlockRem = false;
        let pendingLabel = "";
        let sectionLabel = "";

        for (let idx = 0; idx < lines.length; idx++) {
            const lineNo = idx + 1;
            const raw = lines[idx].trim();
            if (!raw) {
                pendingLabel = "";
                continue;
            }
            const low = raw.toLowerCase();
            if (low === "beginrem" || low.startsWith("beginrem ")) {
                inBlockRem = true;
                continue;
            }
            if (low === "endrem" || low.startsWith("endrem ")) {
                inBlockRem = false;
                continue;
            }
            if (inBlockRem) continue;

            const mRem = /^rem\s+(.+)$/i.exec(raw);
            if (mRem) {
                const body = mRem[1].trim();
                const cleaned = body.replace(/^[\*\-=\s]+|[\*\-=\s]+$/g, "").trim();
                if (cleaned && !/^endoffile$/i.test(cleaned)) {
                    if (/^\*{2,}/.test(body) || /\*{2,}$/.test(body)) {
                        sectionLabel = cleaned;
                        pendingLabel = cleaned;
                    } else {
                        pendingLabel = cleaned;
                    }
                }
                continue;
            }

            const mRun = /^(?:run|include)\s+(.+)$/i.exec(raw);
            if (mRun) {
                const targetArg = mRun[1].trim().split(/\s+/)[0];
                const childKey = resolveRunKey(fileRec.relPath, targetArg);
                if (childKey) execScript(childKey, depth + 1);
                continue;
            }

            let m;
            if ((m = /^MaterialManager\.material\s+(\d+)/i.exec(raw))) {
                const id = parseInt(m[1], 10);
                if (!Number.isFinite(id)) continue;
                let mat = materials.get(id);
                if (!mat) {
                    mat = {
                        id,
                        name: pendingLabel || (sectionLabel ? `${sectionLabel} #${id}` : `Material #${id}`),
                        category: sectionLabel || "General",
                        attGroup: id,
                        defGroup: id,
                        damage: 0,
                        friction: null,
                        elasticity: null,
                        resistance: null,
                        sourceFile: fileRec.relPath,
                        sourceLine: lineNo,
                        absPath: fileRec.absPath || "",
                        rfaPath: fileRec.rfaPath || "",
                        rfaMember: fileRec.rfaMember || "",
                        layer: fileRec.layer || ""
                    };
                    materials.set(id, mat);
                } else {
                    if (pendingLabel) mat.name = pendingLabel;
                    if (sectionLabel) mat.category = sectionLabel;
                    mat.sourceFile = fileRec.relPath;
                    mat.sourceLine = lineNo;
                    mat.absPath = fileRec.absPath || "";
                    mat.rfaPath = fileRec.rfaPath || "";
                    mat.rfaMember = fileRec.rfaMember || "";
                    mat.layer = fileRec.layer || "";
                }
                curMat = mat;
                pendingLabel = "";
                continue;
            }

            if (curMat) {
                if ((m = /^MaterialManager\.materialAttGroup\s+(\d+)/i.exec(raw))) {
                    curMat.attGroup = parseInt(m[1], 10);
                    continue;
                }
                if ((m = /^MaterialManager\.materialDefGroup\s+(\d+)/i.exec(raw))) {
                    curMat.defGroup = parseInt(m[1], 10);
                    continue;
                }
                if ((m = /^MaterialManager\.materialDamage\s+([+-]?\d*\.?\d+)/i.exec(raw))) {
                    curMat.damage = parseFloat(m[1]) || 0;
                    continue;
                }
                if ((m = /^MaterialManager\.materialFriction\s+([+-]?\d*\.?\d+)/i.exec(raw))) {
                    curMat.friction = parseFloat(m[1]);
                    continue;
                }
                if ((m = /^MaterialManager\.materialElasticity\s+([+-]?\d*\.?\d+)/i.exec(raw))) {
                    curMat.elasticity = parseFloat(m[1]);
                    continue;
                }
                if ((m = /^MaterialManager\.materialResistance\s+([+-]?\d*\.?\d+)/i.exec(raw))) {
                    curMat.resistance = parseFloat(m[1]);
                    continue;
                }
            }

            if ((m = /^MaterialManager\.attGroup\s+(\d+)/i.exec(raw))) {
                curAtt = parseInt(m[1], 10);
                continue;
            }
            if ((m = /^MaterialManager\.defGroup\s+(\d+)/i.exec(raw))) {
                curDef = parseInt(m[1], 10);
                continue;
            }
            if (curAtt !== null && (m = /^MaterialManager\.setCell\s+(\d+)\s+([+-]?\d*\.?\d+)(?:\s+(\S+))?/i.exec(raw))) {
                const cellDef = parseInt(m[1], 10);
                curDef = cellDef;
                const r = getOrCreateRule(curAtt, cellDef, fileRec, lineNo, sectionLabel);
                if (r.damageMod !== null) r.overrides++;
                r.damageMod = parseFloat(m[2]);
                if (m[3]) r.effectTemplate = m[3];
                r.sourceFile = fileRec.relPath;
                r.sourceLine = lineNo;
                r.absPath = fileRec.absPath || "";
                r.rfaPath = fileRec.rfaPath || "";
                r.rfaMember = fileRec.rfaMember || "";
                r.layer = fileRec.layer || "";
                if (sectionLabel) r.section = sectionLabel;
                continue;
            }
            if (curAtt !== null && curDef !== null) {
                if ((m = /^MaterialManager\.damageMod\s+([+-]?\d*\.?\d+)/i.exec(raw))) {
                    const r = getOrCreateRule(curAtt, curDef, fileRec, lineNo, sectionLabel);
                    if (r.damageMod !== null) r.overrides++;
                    r.damageMod = parseFloat(m[1]);
                    r.sourceFile = fileRec.relPath;
                    r.sourceLine = lineNo;
                    r.absPath = fileRec.absPath || "";
                    r.rfaPath = fileRec.rfaPath || "";
                    r.rfaMember = fileRec.rfaMember || "";
                    r.layer = fileRec.layer || "";
                    if (sectionLabel) r.section = sectionLabel;
                    continue;
                }
                if ((m = /^MaterialManager\.setEffectTemplate\s+(\S+)/i.exec(raw))) {
                    const r = getOrCreateRule(curAtt, curDef, fileRec, lineNo, sectionLabel);
                    r.effectTemplate = m[1];
                    if (r.damageMod === null) {
                        r.sourceFile = fileRec.relPath;
                        r.sourceLine = lineNo;
                        r.absPath = fileRec.absPath || "";
                        r.rfaPath = fileRec.rfaPath || "";
                        r.rfaMember = fileRec.rfaMember || "";
                        r.layer = fileRec.layer || "";
                    }
                    continue;
                }
            }
        }
    }

    const settingsKey = "bf1942/game/materialmanagersettings.con";
    const defineKey = "bf1942/game/materialmanagerdefine.con";
    if (fileMap.has(settingsKey)) {
        execScript(settingsKey, 0);
        if (!visited.has(defineKey) && fileMap.has(defineKey)) {
            execScript(defineKey, 0);
        }
    } else if (fileMap.has(defineKey)) {
        execScript(defineKey, 0);
    }

    // Build human-readable group label indices (AttGroup -> materials, DefGroup -> materials)
    const attGroupInfo = {};
    const defGroupInfo = {};
    const sortedMaterials = Array.from(materials.values()).sort((a, b) => a.id - b.id);
    for (const mat of sortedMaterials) {
        const ak = String(mat.attGroup);
        if (!attGroupInfo[ak]) attGroupInfo[ak] = { group: mat.attGroup, names: [], ids: [], maxDamage: mat.damage };
        attGroupInfo[ak].names.push(mat.name);
        attGroupInfo[ak].ids.push(mat.id);
        if (mat.damage > attGroupInfo[ak].maxDamage) attGroupInfo[ak].maxDamage = mat.damage;

        const dk = String(mat.defGroup);
        if (!defGroupInfo[dk]) defGroupInfo[dk] = { group: mat.defGroup, names: [], ids: [] };
        defGroupInfo[dk].names.push(mat.name);
        defGroupInfo[dk].ids.push(mat.id);
    }

    // Also infer friendly group labels from source filenames for AttGroups that have no materialManagerdefine entry
    const sortedRules = Array.from(rules.values()).sort((a, b) => (a.attGroup - b.attGroup) || (a.defGroup - b.defGroup));
    for (const r of sortedRules) {
        const ak = String(r.attGroup);
        if (!attGroupInfo[ak]) {
            const base = path.posix.basename(String(r.sourceFile || ""), ".con");
            attGroupInfo[ak] = {
                group: r.attGroup,
                names: [base && base.toLowerCase() !== "materialmanagersettings" ? base : `AttGroup ${r.attGroup}`],
                ids: [],
                maxDamage: 0
            };
        }
        const dk = String(r.defGroup);
        if (!defGroupInfo[dk]) {
            defGroupInfo[dk] = {
                group: r.defGroup,
                names: [r.section || `DefGroup ${r.defGroup}`],
                ids: []
            };
        }
    }

    const categories = Array.from(new Set(sortedMaterials.map((m) => m.category).filter(Boolean))).sort();
    const sourceFiles = Array.from(new Set(sortedRules.map((r) => r.sourceFile).filter(Boolean))).sort();

    return {
        materials: sortedMaterials,
        rules: sortedRules,
        attGroups: attGroupInfo,
        defGroups: defGroupInfo,
        categories,
        sourceFiles,
        executedFiles
    };
}

/**
 * Build the self-contained interactive BF1942 Material & Damage Matrix Explorer webview HTML.
 */
function buildMaterialMatrixHtml(matrixData, opts = {}) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const modName = String(opts.modName || "bf1942");
    const initialMatId = (opts.initialMatId !== undefined && opts.initialMatId !== null && Number.isFinite(Number(opts.initialMatId)))
        ? Number(opts.initialMatId)
        : null;

    const payload = {
        modName,
        initialMatId,
        materials: matrixData.materials || [],
        rules: matrixData.rules || [],
        attGroups: matrixData.attGroups || {},
        defGroups: matrixData.defGroups || {},
        categories: matrixData.categories || [],
        sourceFiles: matrixData.sourceFiles || [],
        executedFiles: matrixData.executedFiles || []
    };
    const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<title>BF1942 Material &amp; Damage Matrix (${escapeHtml(modName)})</title>
<style nonce="${nonce}">
    html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; }
    body {
        font-family: var(--vscode-font-family, system-ui, sans-serif);
        font-size: 12px;
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        display: flex;
        flex-direction: column;
    }
    .hdr {
        padding: 9px 14px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex: 0 0 auto;
    }
    .hdr-title { font-weight: 600; font-size: 13.5px; }
    .hdr-sub { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
    .tabs { display: flex; gap: 6px; align-items: center; }
    .btn {
        background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
        color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.32));
        border-radius: 3px;
        padding: 4px 10px;
        cursor: pointer;
        font-size: 11.5px;
    }
    .btn:hover { background: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.34)); }
    .btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
    }
    .filter-bar {
        padding: 7px 14px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22));
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        flex: 0 0 auto;
    }
    input[type="text"], select {
        background: var(--vscode-input-background, rgba(0,0,0,0.2));
        color: var(--vscode-input-foreground, var(--vscode-foreground));
        border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
        border-radius: 3px;
        padding: 4px 8px;
        font-size: 11.5px;
        outline: none;
    }
    input[type="text"] { min-width: 220px; }
    .body-split {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        overflow: hidden;
    }
    .main-pane {
        flex: 1 1 auto;
        min-width: 0;
        overflow: auto;
        padding: 8px 14px 16px 14px;
    }
    .main-pane.hm-mode {
        display: flex;
        flex-direction: column;
        overflow: hidden;
        padding: 8px 14px 10px 14px;
    }
    .detail-pane {
        flex: 0 0 380px;
        border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        overflow-y: auto;
        padding: 12px 14px;
    }
    .detail-pane.hidden { display: none; }
    table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11.5px;
    }
    th {
        position: sticky;
        top: 0;
        background: var(--vscode-sideBar-background, #22252b);
        text-align: left;
        padding: 6px 8px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.38));
        font-weight: 600;
        z-index: 2;
        white-space: nowrap;
    }
    td {
        padding: 5px 8px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.14));
        vertical-align: middle;
    }
    tr.click-row { cursor: pointer; }
    tr.click-row:hover { background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14)); }
    tr.click-row.selected { background: var(--vscode-list-activeSelectionBackground, rgba(55,148,255,0.24)); }
    .mono { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
    .muted { color: var(--vscode-descriptionForeground); }
    .link-btn {
        background: transparent;
        border: none;
        color: var(--vscode-textLink-foreground, #4daafc);
        cursor: pointer;
        padding: 0;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        text-decoration: underline;
    }
    .link-btn:hover { opacity: 0.85; }
    .mod-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 3px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        font-weight: 600;
        min-width: 44px;
        text-align: center;
    }
    .mod-zero { background: rgba(128,128,128,0.2); color: var(--vscode-descriptionForeground); }
    .mod-low  { background: rgba(55,148,255,0.22); color: #7cc4ff; }
    .mod-norm { background: rgba(46,160,67,0.24); color: #6ee787; }
    .mod-high { background: rgba(240,165,30,0.28); color: #ffc857; }
    .mod-crit { background: rgba(241,76,76,0.3); color: #ff8585; }
    .stat-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 6px;
        margin: 10px 0 14px 0;
    }
    .stat-card {
        padding: 6px 8px;
        border-radius: 4px;
        background: rgba(128,128,128,0.1);
        border: 1px solid rgba(128,128,128,0.2);
    }
    .stat-k { font-size: 10px; color: var(--vscode-descriptionForeground); }
    .stat-v { font-size: 12.5px; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); margin-top: 1px; }
    .sec-h { font-weight: 600; font-size: 12px; margin: 12px 0 6px 0; display: flex; justify-content: space-between; align-items: center; }
    .mini-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 6px;
        padding: 4px 6px;
        border-radius: 3px;
        border-bottom: 1px solid rgba(128,128,128,0.14);
        font-size: 11px;
    }
    .mini-row:hover { background: rgba(128,128,128,0.12); }
    .heatmap-wrap {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        border-radius: 4px;
    }
    table.hm {
        width: max-content;
        border-collapse: separate;
        border-spacing: 0;
    }
    table.hm thead th {
        position: sticky;
        top: 0;
        z-index: 3;
        background: var(--vscode-sideBar-background, #22252b);
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.48));
        border-right: 1px solid rgba(128,128,128,0.18);
    }
    table.hm thead th:first-child {
        left: 0;
        z-index: 5;
        vertical-align: bottom;
        border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.45));
    }
    table.hm th.hm-col {
        writing-mode: vertical-rl;
        text-orientation: mixed;
        max-height: 155px;
        padding: 7px 4px;
        font-size: 11px;
        font-weight: 500;
        line-height: 1.25;
        text-align: left;
        vertical-align: bottom;
        white-space: nowrap;
    }
    table.hm td.hm-cell {
        text-align: center;
        padding: 3px 5px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
        cursor: pointer;
        border-right: 1px solid rgba(128,128,128,0.15);
        border-bottom: 1px solid rgba(128,128,128,0.15);
        min-width: 30px;
    }
    table.hm td.hm-cell:hover { outline: 1px solid #fff; outline-offset: -1px; }
    table.hm td.hm-rowhdr {
        position: sticky;
        left: 0;
        background: var(--vscode-sideBar-background, #22252b);
        z-index: 2;
        white-space: nowrap;
        font-size: 11px;
        border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.45));
        border-bottom: 1px solid rgba(128,128,128,0.15);
    }
    .chk-lbl { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; cursor: pointer; }
</style>
</head>
<body>
<div class="hdr">
    <div>
        <div class="hdr-title">BF1942 Material &amp; Damage Matrix — ${escapeHtml(modName)}</div>
        <div class="hdr-sub" id="hdr-sub"></div>
    </div>
    <div class="tabs">
        <button class="btn active" data-tab="catalog">Material Catalog</button>
        <button class="btn" data-tab="rules">Damage Rules</button>
        <button class="btn" data-tab="heatmap">Attacker × Defender Matrix</button>
        <button class="btn" id="btn-refresh" title="Reload Game.rfa / unpacked Bf1942/Game scripts">&#8635; Reload</button>
    </div>
</div>
<div class="filter-bar" id="filter-bar"></div>
<div class="body-split">
    <div class="main-pane" id="main-pane"></div>
    <aside class="detail-pane hidden" id="detail-pane"></aside>
</div>
<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    const DATA = ${safeJson};

    const hdrSub = document.getElementById("hdr-sub");
    const filterBar = document.getElementById("filter-bar");
    const mainPane = document.getElementById("main-pane");
    const detailPane = document.getElementById("detail-pane");

    let activeTab = "catalog"; // catalog | rules | heatmap
    let selectedMatId = DATA.initialMatId;
    let catSearch = "";
    let catFilter = "";
    let ruleSearch = "";
    let ruleAttFilter = "";
    let ruleDefFilter = "";
    let ruleFileFilter = "";
    let ruleNonZero = true;
    let hmSearchAtt = "";
    let hmSearchDef = "";
    let hmNonZero = true;

    const matById = new Map();
    for (const m of DATA.materials) matById.set(m.id, m);

    const rulesByAtt = new Map();
    const rulesByDef = new Map();
    for (const r of DATA.rules) {
        if (!rulesByAtt.has(r.attGroup)) rulesByAtt.set(r.attGroup, []);
        rulesByAtt.get(r.attGroup).push(r);
        if (!rulesByDef.has(r.defGroup)) rulesByDef.set(r.defGroup, []);
        rulesByDef.get(r.defGroup).push(r);
    }

    hdrSub.textContent = DATA.materials.length + " material(s) · " + DATA.rules.length.toLocaleString() +
        " attacker×defender rule(s) · " + DATA.executedFiles.length + " Game/*.con script(s) parsed";

    function groupLabel(map, grp) {
        const info = map[String(grp)];
        if (!info || !info.names || info.names.length === 0) return "#" + grp;
        const uniq = Array.from(new Set(info.names)).slice(0, 3);
        const suf = info.names.length > 3 ? (" +" + (info.names.length - 3)) : "";
        return "#" + grp + " " + uniq.join(" / ") + suf;
    }

    function modBadgeClass(val) {
        if (val === null || val === undefined || val === 0) return "mod-zero";
        if (val < 0.99) return "mod-low";
        if (val <= 1.05) return "mod-norm";
        if (val <= 3.0) return "mod-high";
        return "mod-crit";
    }

    function fmtNum(v) {
        if (v === null || v === undefined || !Number.isFinite(v)) return "—";
        return Number(v).toFixed(3).replace(/\\.?0+$/, "") || "0";
    }

    function openLoc(rec) {
        if (!rec) return;
        vscode.postMessage({
            type: "openFile",
            absPath: rec.absPath || "",
            rfaPath: rec.rfaPath || "",
            rfaMember: rec.rfaMember || "",
            layer: rec.layer || "GAME",
            line: rec.sourceLine || 1
        });
    }

    function renderDetail() {
        if (activeTab !== "catalog" || selectedMatId === null || !matById.has(selectedMatId)) {
            detailPane.classList.add("hidden");
            detailPane.innerHTML = "";
            return;
        }
        const m = matById.get(selectedMatId);
        detailPane.classList.remove("hidden");
        detailPane.innerHTML = "";

        const top = document.createElement("div");
        top.style.cssText = "display:flex;justify-content:space-between;align-items:flex-start;gap:8px";
        const h = document.createElement("div");
        h.innerHTML = '<div style="font-size:14px;font-weight:600">#' + m.id + ' ' + escapeStr(m.name) + '</div>' +
            '<div class="muted" style="font-size:11px;margin-top:2px">Category: ' + escapeStr(m.category) + '</div>';
        const closeBtn = document.createElement("button");
        closeBtn.className = "btn";
        closeBtn.style.cssText = "padding:2px 7px;font-size:11px";
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => { selectedMatId = null; renderCatalog(); renderDetail(); });
        top.appendChild(h);
        top.appendChild(closeBtn);
        detailPane.appendChild(top);

        const srcRow = document.createElement("div");
        srcRow.style.marginTop = "6px";
        const srcBtn = document.createElement("button");
        srcBtn.className = "link-btn";
        srcBtn.textContent = m.sourceFile + ":" + m.sourceLine + " ↗";
        srcBtn.addEventListener("click", () => openLoc(m));
        srcRow.appendChild(srcBtn);
        detailPane.appendChild(srcRow);

        const sg = document.createElement("div");
        sg.className = "stat-grid";
        const stats = [
            ["AttGroup", "#" + m.attGroup],
            ["DefGroup", "#" + m.defGroup],
            ["Base Damage", fmtNum(m.damage)],
            ["Friction", fmtNum(m.friction)],
            ["Elasticity", fmtNum(m.elasticity)],
            ["Resistance", fmtNum(m.resistance)]
        ];
        for (const [k, v] of stats) {
            const c = document.createElement("div");
            c.className = "stat-card";
            c.innerHTML = '<div class="stat-k">' + k + '</div><div class="stat-v">' + v + '</div>';
            sg.appendChild(c);
        }
        detailPane.appendChild(sg);

        // Incoming threats (DefGroup == m.defGroup)
        const incoming = (rulesByDef.get(m.defGroup) || [])
            .filter((r) => r.damageMod !== null && r.damageMod > 0)
            .sort((a, b) => (b.damageMod || 0) - (a.damageMod || 0));
        const inHdr = document.createElement("div");
        inHdr.className = "sec-h";
        inHdr.innerHTML = '<span>Damaged By (DefGroup #' + m.defGroup + ')</span><span class="muted">' + incoming.length + ' active</span>';
        detailPane.appendChild(inHdr);
        if (incoming.length === 0) {
            const em = document.createElement("div");
            em.className = "muted";
            em.textContent = "No non-zero incoming damageMod rules.";
            detailPane.appendChild(em);
        } else {
            for (const r of incoming) {
                const row = document.createElement("div");
                row.className = "mini-row";
                const left = document.createElement("div");
                left.style.minWidth = "0";
                const lbl = document.createElement("div");
                lbl.textContent = groupLabel(DATA.attGroups, r.attGroup);
                const sub = document.createElement("button");
                sub.className = "link-btn";
                sub.textContent = r.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + r.sourceLine + (r.effectTemplate ? (" · " + r.effectTemplate) : "");
                sub.addEventListener("click", () => openLoc(r));
                left.appendChild(lbl);
                left.appendChild(sub);
                const badge = document.createElement("span");
                badge.className = "mod-badge " + modBadgeClass(r.damageMod);
                badge.textContent = "×" + fmtNum(r.damageMod);
                row.appendChild(left);
                row.appendChild(badge);
                detailPane.appendChild(row);
            }
        }

        // Outgoing attacks (AttGroup == m.attGroup)
        const outgoing = (rulesByAtt.get(m.attGroup) || [])
            .filter((r) => r.damageMod !== null && r.damageMod > 0)
            .sort((a, b) => (b.damageMod || 0) - (a.damageMod || 0));
        const outHdr = document.createElement("div");
        outHdr.className = "sec-h";
        outHdr.innerHTML = '<span>Deals Damage To (AttGroup #' + m.attGroup + ')</span><span class="muted">' + outgoing.length + ' active</span>';
        detailPane.appendChild(outHdr);
        if (outgoing.length === 0) {
            const em = document.createElement("div");
            em.className = "muted";
            em.textContent = "No non-zero outgoing damageMod rules.";
            detailPane.appendChild(em);
        } else {
            for (const r of outgoing) {
                const row = document.createElement("div");
                row.className = "mini-row";
                const left = document.createElement("div");
                left.style.minWidth = "0";
                const lbl = document.createElement("div");
                lbl.textContent = groupLabel(DATA.defGroups, r.defGroup);
                const sub = document.createElement("button");
                sub.className = "link-btn";
                const eff = m.damage > 0 ? (" · eff " + fmtNum(m.damage * r.damageMod)) : "";
                sub.textContent = r.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + r.sourceLine + eff;
                sub.addEventListener("click", () => openLoc(r));
                left.appendChild(lbl);
                left.appendChild(sub);
                const badge = document.createElement("span");
                badge.className = "mod-badge " + modBadgeClass(r.damageMod);
                badge.textContent = "×" + fmtNum(r.damageMod);
                row.appendChild(left);
                row.appendChild(badge);
                detailPane.appendChild(row);
            }
        }
    }

    function escapeStr(s) {
        return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function renderFilterBar() {
        filterBar.innerHTML = "";
        if (activeTab === "catalog") {
            const inp = document.createElement("input");
            inp.type = "text";
            inp.placeholder = "Search material ID, name, or group...";
            inp.value = catSearch;
            inp.addEventListener("input", () => { catSearch = inp.value; renderCatalog(); });
            filterBar.appendChild(inp);

            const sel = document.createElement("select");
            sel.innerHTML = '<option value="">All Categories (' + DATA.categories.length + ')</option>' +
                DATA.categories.map((c) => '<option value="' + escapeStr(c) + '"' + (catFilter === c ? " selected" : "") + '>' + escapeStr(c) + '</option>').join("");
            sel.addEventListener("change", () => { catFilter = sel.value; renderCatalog(); });
            filterBar.appendChild(sel);
        } else if (activeTab === "rules") {
            const inp = document.createElement("input");
            inp.type = "text";
            inp.placeholder = "Search attacker, defender, effect, or file...";
            inp.value = ruleSearch;
            inp.addEventListener("input", () => { ruleSearch = inp.value; renderRules(); });
            filterBar.appendChild(inp);

            const selAtt = document.createElement("select");
            const attList = Object.keys(DATA.attGroups).map(Number).sort((a, b) => a - b);
            selAtt.innerHTML = '<option value="">All AttGroups (' + attList.length + ')</option>' +
                attList.map((g) => '<option value="' + g + '"' + (ruleAttFilter === String(g) ? " selected" : "") + '>' + escapeStr(groupLabel(DATA.attGroups, g)) + '</option>').join("");
            selAtt.addEventListener("change", () => { ruleAttFilter = selAtt.value; renderRules(); });
            filterBar.appendChild(selAtt);

            const selDef = document.createElement("select");
            const defList = Object.keys(DATA.defGroups).map(Number).sort((a, b) => a - b);
            selDef.innerHTML = '<option value="">All DefGroups (' + defList.length + ')</option>' +
                defList.map((g) => '<option value="' + g + '"' + (ruleDefFilter === String(g) ? " selected" : "") + '>' + escapeStr(groupLabel(DATA.defGroups, g)) + '</option>').join("");
            selDef.addEventListener("change", () => { ruleDefFilter = selDef.value; renderRules(); });
            filterBar.appendChild(selDef);

            const selFile = document.createElement("select");
            selFile.innerHTML = '<option value="">All Source Files (' + DATA.sourceFiles.length + ')</option>' +
                DATA.sourceFiles.map((f) => '<option value="' + escapeStr(f) + '"' + (ruleFileFilter === f ? " selected" : "") + '>' + escapeStr(f.replace(/^bf1942\\/game\\//i, "")) + '</option>').join("");
            selFile.addEventListener("change", () => { ruleFileFilter = selFile.value; renderRules(); });
            filterBar.appendChild(selFile);

            const lbl = document.createElement("label");
            lbl.className = "chk-lbl";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = ruleNonZero;
            cb.addEventListener("change", () => { ruleNonZero = cb.checked; renderRules(); });
            lbl.appendChild(cb);
            lbl.appendChild(document.createTextNode("Non-zero damageMod only"));
            filterBar.appendChild(lbl);
        } else {
            const inpA = document.createElement("input");
            inpA.type = "text";
            inpA.placeholder = "Filter Attacker rows (e.g. sherman, tiger, k98)...";
            inpA.value = hmSearchAtt;
            inpA.addEventListener("input", () => { hmSearchAtt = inpA.value; renderHeatmap(); });
            filterBar.appendChild(inpA);

            const inpD = document.createElement("input");
            inpD.type = "text";
            inpD.placeholder = "Filter Defender cols (e.g. armor, soldier, plane)...";
            inpD.value = hmSearchDef;
            inpD.addEventListener("input", () => { hmSearchDef = inpD.value; renderHeatmap(); });
            filterBar.appendChild(inpD);

            const lbl = document.createElement("label");
            lbl.className = "chk-lbl";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.checked = hmNonZero;
            cb.addEventListener("change", () => { hmNonZero = cb.checked; renderHeatmap(); });
            lbl.appendChild(cb);
            lbl.appendChild(document.createTextNode("Hide all-zero rows/cols"));
            filterBar.appendChild(lbl);
        }
    }

    function renderCatalog() {
        const q = catSearch.trim().toLowerCase();
        const filtered = DATA.materials.filter((m) => {
            if (catFilter && m.category !== catFilter) return false;
            if (!q) return true;
            return String(m.id).includes(q) || m.name.toLowerCase().includes(q) ||
                m.category.toLowerCase().includes(q) ||
                String(m.attGroup) === q || String(m.defGroup) === q;
        });

        const tbl = document.createElement("table");
        tbl.innerHTML = '<thead><tr><th>ID</th><th>Name</th><th>Category</th><th>AttGrp</th><th>DefGrp</th><th>Damage</th><th>Friction</th><th>Rules (In/Out)</th><th>Source</th></tr></thead>';
        const tb = document.createElement("tbody");
        for (const m of filtered) {
            const tr = document.createElement("tr");
            tr.className = "click-row" + (selectedMatId === m.id ? " selected" : "");
            const inCnt = (rulesByDef.get(m.defGroup) || []).filter((r) => r.damageMod > 0).length;
            const outCnt = (rulesByAtt.get(m.attGroup) || []).filter((r) => r.damageMod > 0).length;
            tr.innerHTML =
                '<td class="mono">#' + m.id + '</td>' +
                '<td><strong>' + escapeStr(m.name) + '</strong></td>' +
                '<td class="muted">' + escapeStr(m.category) + '</td>' +
                '<td class="mono">' + m.attGroup + '</td>' +
                '<td class="mono">' + m.defGroup + '</td>' +
                '<td class="mono">' + fmtNum(m.damage) + '</td>' +
                '<td class="mono">' + fmtNum(m.friction) + '</td>' +
                '<td class="mono">' + inCnt + ' / ' + outCnt + '</td>' +
                '<td></td>';
            const srcBtn = document.createElement("button");
            srcBtn.className = "link-btn";
            srcBtn.textContent = m.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + m.sourceLine;
            srcBtn.addEventListener("click", (ev) => { ev.stopPropagation(); openLoc(m); });
            tr.lastChild.appendChild(srcBtn);
            tr.addEventListener("click", () => {
                selectedMatId = (selectedMatId === m.id) ? null : m.id;
                renderCatalog();
                renderDetail();
            });
            tb.appendChild(tr);
        }
        tbl.appendChild(tb);
        mainPane.innerHTML = "";
        mainPane.appendChild(tbl);

        if (selectedMatId !== null) {
            const selRow = tb.querySelector("tr.selected");
            if (selRow) selRow.scrollIntoView({ block: "nearest" });
        }
    }

    function renderRules() {
        const q = ruleSearch.trim().toLowerCase();
        const filtered = [];
        for (const r of DATA.rules) {
            if (ruleNonZero && (!r.damageMod || r.damageMod <= 0)) continue;
            if (ruleAttFilter && String(r.attGroup) !== ruleAttFilter) continue;
            if (ruleDefFilter && String(r.defGroup) !== ruleDefFilter) continue;
            if (ruleFileFilter && r.sourceFile !== ruleFileFilter) continue;
            if (q) {
                const hay = (groupLabel(DATA.attGroups, r.attGroup) + " " + groupLabel(DATA.defGroups, r.defGroup) +
                    " " + r.effectTemplate + " " + r.sourceFile + " " + r.section).toLowerCase();
                if (!hay.includes(q)) continue;
            }
            filtered.push(r);
        }
        const MAX_SHOW = 800;
        const shown = filtered.slice(0, MAX_SHOW);
        const info = document.createElement("div");
        info.className = "muted";
        info.style.marginBottom = "6px";
        info.textContent = "Showing " + shown.length + " of " + filtered.length + " matching rule(s)" +
            (filtered.length > MAX_SHOW ? " (narrow filters above to see more)" : "");

        const tbl = document.createElement("table");
        tbl.innerHTML = '<thead><tr><th>Attacker Group</th><th>Defender Group</th><th>damageMod</th><th>Eff. Dmg</th><th>Effect / Sound</th><th>Source</th></tr></thead>';
        const tb = document.createElement("tbody");
        for (const r of shown) {
            const tr = document.createElement("tr");
            const attInfo = DATA.attGroups[String(r.attGroup)];
            const baseDmg = attInfo && attInfo.maxDamage > 0 ? attInfo.maxDamage : 0;
            const effStr = (baseDmg > 0 && r.damageMod !== null) ? fmtNum(baseDmg * r.damageMod) : "—";
            const fx = [r.effectTemplate, r.soundTemplate].filter(Boolean).join(" / ") || "—";
            tr.innerHTML =
                '<td>' + escapeStr(groupLabel(DATA.attGroups, r.attGroup)) + '</td>' +
                '<td>' + escapeStr(groupLabel(DATA.defGroups, r.defGroup)) + '</td>' +
                '<td><span class="mod-badge ' + modBadgeClass(r.damageMod) + '">' + (r.damageMod !== null ? ("×" + fmtNum(r.damageMod)) : "—") + '</span></td>' +
                '<td class="mono">' + effStr + '</td>' +
                '<td class="mono muted">' + escapeStr(fx) + '</td>' +
                '<td></td>';
            const btn = document.createElement("button");
            btn.className = "link-btn";
            btn.textContent = r.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + r.sourceLine + (r.overrides > 0 ? (" (" + (r.overrides + 1) + "×)") : "");
            btn.addEventListener("click", () => openLoc(r));
            tr.lastChild.appendChild(btn);
            tb.appendChild(tr);
        }
        tbl.appendChild(tb);
        mainPane.innerHTML = "";
        mainPane.appendChild(info);
        mainPane.appendChild(tbl);
    }

    function renderHeatmap() {
        const qa = hmSearchAtt.trim().toLowerCase();
        const qd = hmSearchDef.trim().toLowerCase();
        const ruleLookup = new Map();
        for (const r of DATA.rules) ruleLookup.set(r.attGroup + "::" + r.defGroup, r);

        let attIds = Object.keys(DATA.attGroups).map(Number).sort((a, b) => a - b);
        let defIds = Object.keys(DATA.defGroups).map(Number).sort((a, b) => a - b);
        if (qa) attIds = attIds.filter((g) => groupLabel(DATA.attGroups, g).toLowerCase().includes(qa));
        if (qd) defIds = defIds.filter((g) => groupLabel(DATA.defGroups, g).toLowerCase().includes(qd));
        if (hmNonZero) {
            attIds = attIds.filter((a) => defIds.some((d) => { const r = ruleLookup.get(a + "::" + d); return r && r.damageMod > 0; }));
            defIds = defIds.filter((d) => attIds.some((a) => { const r = ruleLookup.get(a + "::" + d); return r && r.damageMod > 0; }));
        }
        const MAX_A = 60, MAX_D = 45;
        const capA = attIds.slice(0, MAX_A);
        const capD = defIds.slice(0, MAX_D);

        const note = document.createElement("div");
        note.className = "muted";
        note.style.marginBottom = "6px";
        note.textContent = "Matrix: " + capA.length + "/" + attIds.length + " AttGroups × " + capD.length + "/" + defIds.length +
            " DefGroups — click any cell to open its defining .con line.";

        const wrap = document.createElement("div");
        wrap.className = "heatmap-wrap";
        const tbl = document.createElement("table");
        tbl.className = "hm";
        const thead = document.createElement("thead");
        const htr = document.createElement("tr");
        htr.innerHTML = '<th>Attacker \\ Defender</th>' + capD.map((d) =>
            '<th class="hm-col" title="' + escapeStr(groupLabel(DATA.defGroups, d)) + '">' + escapeStr(groupLabel(DATA.defGroups, d).slice(0, 26)) + '</th>'
        ).join("");
        thead.appendChild(htr);
        tbl.appendChild(thead);

        const tbody = document.createElement("tbody");
        for (const a of capA) {
            const tr = document.createElement("tr");
            const rHdr = document.createElement("td");
            rHdr.className = "hm-rowhdr";
            rHdr.textContent = groupLabel(DATA.attGroups, a).slice(0, 32);
            rHdr.title = groupLabel(DATA.attGroups, a);
            tr.appendChild(rHdr);

            for (const d of capD) {
                const td = document.createElement("td");
                td.className = "hm-cell";
                const r = ruleLookup.get(a + "::" + d);
                if (r && r.damageMod !== null) {
                    td.className += " " + modBadgeClass(r.damageMod);
                    td.textContent = fmtNum(r.damageMod);
                    td.title = groupLabel(DATA.attGroups, a) + " -> " + groupLabel(DATA.defGroups, d) +
                        "\\ndamageMod: " + r.damageMod +
                        (r.effectTemplate ? ("\\nEffect: " + r.effectTemplate) : "") +
                        "\\nSource: " + r.sourceFile + ":" + r.sourceLine;
                    td.addEventListener("click", () => openLoc(r));
                } else {
                    td.className += " muted";
                    td.textContent = "·";
                }
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        wrap.appendChild(tbl);
        mainPane.innerHTML = "";
        mainPane.appendChild(note);
        mainPane.appendChild(wrap);
    }

    function renderActiveTab() {
        for (const b of document.querySelectorAll("button[data-tab]")) {
            b.classList.toggle("active", b.getAttribute("data-tab") === activeTab);
        }
        mainPane.classList.toggle("hm-mode", activeTab === "heatmap");
        renderFilterBar();
        if (activeTab === "catalog") renderCatalog();
        else if (activeTab === "rules") renderRules();
        else renderHeatmap();
        renderDetail();
    }

    for (const b of document.querySelectorAll("button[data-tab]")) {
        b.addEventListener("click", () => {
            activeTab = b.getAttribute("data-tab") || "catalog";
            renderActiveTab();
        });
    }
    document.getElementById("btn-refresh").addEventListener("click", () => {
        vscode.postMessage({ type: "refresh", matId: selectedMatId });
    });

    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (msg && msg.type === "focusMatId" && Number.isFinite(Number(msg.matId))) {
            selectedMatId = Number(msg.matId);
            activeTab = "catalog";
            catSearch = "";
            catFilter = "";
            renderActiveTab();
        }
    });

    renderActiveTab();
})();
</script>
</body>
</html>`;
}

module.exports = {
    parseMaterialManagerVfs,
    buildMaterialMatrixHtml
};
