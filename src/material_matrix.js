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

    // Infer friendly labels for AttGroups/DefGroups referenced in rules without a define entry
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
 * Build the refactored 2-view BF1942 Material & Damage Matrix webview HTML:
 *  - View 1: Material Explorer (Master-Detail with Role pills, Used By entities, Footsteps,
 *            and Attacker/Defender inspector with exact Final HP + clickable EffectBundles)
 *  - View 2: Matchup Matrix (Focused 2D grid with Weapons x Armor / World Crash presets,
 *            Final HP vs Multiplier toggle, 2-axis sticky headers, and interactive Cell Inspector)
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
        hasSymbols: Boolean(opts.hasSymbols),
        materials: matrixData.materials || [],
        rules: matrixData.rules || [],
        attGroups: matrixData.attGroups || {},
        defGroups: matrixData.defGroups || {},
        executedFiles: matrixData.executedFiles || [],
        materialUsers: opts.materialUsers || {},
        materialSounds: opts.materialSounds || {},
        smColMaterials: opts.smColMaterials || {}
    };
    const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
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
    .btn-sm { padding: 2px 7px; font-size: 11px; }
    .pill-group { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .pill {
        background: rgba(128,128,128,0.14);
        color: var(--vscode-foreground);
        border: 1px solid rgba(128,128,128,0.3);
        border-radius: 12px;
        padding: 2px 9px;
        cursor: pointer;
        font-size: 11px;
        white-space: nowrap;
    }
    .pill:hover { background: rgba(128,128,128,0.28); }
    .pill.active {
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
        flex: 0 0 420px;
        border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3));
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.04));
        display: flex;
        flex-direction: column;
        overflow: hidden;
        padding: 0;
        min-height: 0;
    }
    .detail-pane.hidden { display: none; }
    .detail-hdr {
        flex: 0 0 auto;
        padding: 10px 14px;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        background: var(--vscode-sideBar-background, #22252b);
    }
    .detail-body {
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 10px 14px 16px 14px;
        min-height: 0;
    }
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
        text-align: left;
    }
    .link-btn:hover { opacity: 0.85; }
    .tag {
        display: inline-block;
        padding: 1px 5px;
        border-radius: 3px;
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.2px;
        vertical-align: middle;
    }
    .tag-terrain { background: rgba(78,180,95,0.22); color: #7ee28f; }
    .tag-armor   { background: rgba(55,148,255,0.22); color: #7cc4ff; }
    .tag-world   { background: rgba(168,142,102,0.24); color: #dfc297; }
    .tag-weapon  { background: rgba(241,90,76,0.24); color: #ff9185; }
    .tag-undef   { background: rgba(240,165,30,0.28); color: #ffc857; }
    .tag-mod     { background: rgba(197,134,192,0.25); color: #e2a8df; }
    .tag-alias   { background: rgba(240,165,30,0.22); color: #ffc857; }
    .tag-sound   { background: rgba(78,201,176,0.20); color: #73e2cb; }
    .tag-role    { background: rgba(128,128,128,0.22); color: var(--vscode-foreground); font-weight: 500; }
    .user-chip {
        display: inline-block;
        padding: 1px 6px;
        margin: 1px 3px 1px 0;
        border-radius: 3px;
        background: rgba(128,128,128,0.16);
        border: 1px solid rgba(128,128,128,0.26);
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
        color: var(--vscode-foreground);
        cursor: pointer;
        text-decoration: none;
    }
    .user-chip:hover {
        background: rgba(55,148,255,0.22);
        border-color: rgba(55,148,255,0.5);
    }
    .user-chip.splash { border-color: rgba(240,165,30,0.5); }
    .user-chip.emitter { border-color: rgba(78,201,176,0.5); }
    .user-chip.sm-chip { border-color: rgba(160,130,245,0.55); background: rgba(160,130,245,0.14); }
    .user-chip.sm-chip:hover { background: rgba(160,130,245,0.28); }
    .warn-box {
        margin: 8px 0 10px 0;
        padding: 7px 9px;
        border-radius: 4px;
        background: rgba(240,165,30,0.14);
        border-left: 3px solid #f0a51e;
        font-size: 11.5px;
        line-height: 1.4;
    }
    .mod-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 3px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 11px;
        font-weight: 600;
        min-width: 42px;
        text-align: center;
    }
    .mod-zero { background: rgba(128,128,128,0.2); color: var(--vscode-descriptionForeground); }
    .mod-low  { background: rgba(55,148,255,0.22); color: #7cc4ff; }
    .mod-norm { background: rgba(46,160,67,0.24); color: #6ee787; }
    .mod-high { background: rgba(240,165,30,0.28); color: #ffc857; }
    .mod-crit { background: rgba(241,76,76,0.3); color: #ff8585; }
    .summary-box {
        margin: 8px 0 10px 0;
        padding: 7px 9px;
        border-radius: 4px;
        background: rgba(55,148,255,0.1);
        border-left: 3px solid var(--vscode-textLink-foreground, #4daafc);
        font-size: 11.5px;
        line-height: 1.4;
    }
    .stat-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 6px;
        margin: 8px 0 12px 0;
    }
    .stat-card {
        padding: 6px 8px;
        border-radius: 4px;
        background: rgba(128,128,128,0.1);
        border: 1px solid rgba(128,128,128,0.2);
    }
    .stat-k { font-size: 10px; color: var(--vscode-descriptionForeground); }
    .stat-v { font-size: 12px; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); margin-top: 2px; }
    .sec-h {
        font-weight: 600;
        font-size: 11.5px;
        margin: 12px 0 6px 0;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 6px;
    }
    .sec-h.collapsible {
        cursor: pointer;
        user-select: none;
        padding: 4px 6px;
        margin: 10px -6px 5px -6px;
        border-radius: 3px;
    }
    .sec-h.collapsible:hover { background: rgba(128,128,128,0.14); }
    .sec-body.collapsed { display: none; }
    .user-chip.fx-chip { border-color: rgba(240,165,30,0.55); background: rgba(240,165,30,0.12); }
    .user-chip.fx-chip:hover { background: rgba(240,165,30,0.25); }
    .subtabs { display: flex; gap: 6px; margin: 12px 0 8px 0; border-bottom: 1px solid rgba(128,128,128,0.25); padding-bottom: 6px; }
    .mini-row {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 8px;
        padding: 5px 6px;
        border-radius: 3px;
        border-bottom: 1px solid rgba(128,128,128,0.14);
        font-size: 11px;
    }
    .mini-row:hover { background: rgba(128,128,128,0.12); }
    .banner-hint {
        padding: 6px 10px;
        margin-bottom: 8px;
        border-radius: 4px;
        background: rgba(240,165,30,0.12);
        border: 1px solid rgba(240,165,30,0.35);
        font-size: 11px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .heatmap-wrap {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
        border-radius: 4px;
        padding-right: 110px;
    }
    table.hm {
        width: max-content;
        border-collapse: separate;
        border-spacing: 0;
    }
    table.hm thead {
        position: sticky;
        top: 0;
        z-index: 3;
        background: var(--vscode-sideBar-background, #22252b);
    }
    table.hm thead th {
        background: transparent;
        border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.48));
    }
    table.hm thead th:first-child {
        position: sticky;
        left: 0;
        z-index: 6;
        vertical-align: bottom;
        padding: 6px 8px;
        background: var(--vscode-sideBar-background, #22252b);
        border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.45));
    }
    table.hm th.hm-col {
        position: relative;
        height: 116px;
        width: 34px;
        min-width: 34px;
        max-width: 34px;
        padding: 0;
        vertical-align: bottom;
        text-align: left;
        overflow: visible;
        background: transparent;
        border-right: none;
    }
    table.hm th.hm-col::after {
        content: "";
        position: absolute;
        right: 0;
        bottom: 0;
        width: 1px;
        height: 12px;
        background: rgba(128,128,128,0.28);
        pointer-events: none;
    }
    table.hm th.hm-col:hover .hm-col-tilt > span {
        color: var(--vscode-textLink-foreground, #3794ff);
        font-weight: 600;
    }
    table.hm th.hm-col .hm-col-tilt {
        position: relative;
        width: 34px;
        height: 116px;
        pointer-events: none;
    }
    table.hm th.hm-col .hm-col-tilt > span {
        position: absolute;
        left: 11px;
        bottom: 6px;
        display: block;
        width: 148px;
        transform: rotate(-45deg);
        transform-origin: 0 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 11px;
        font-weight: 500;
        line-height: 1.2;
        color: var(--vscode-foreground);
        -webkit-font-smoothing: antialiased;
        pointer-events: auto;
    }
    table.hm td.hm-cell {
        text-align: center;
        padding: 3px 4px;
        font-family: var(--vscode-editor-font-family, monospace);
        font-size: 10.5px;
        cursor: pointer;
        border-right: 1px solid rgba(128,128,128,0.15);
        border-bottom: 1px solid rgba(128,128,128,0.15);
        min-width: 34px;
    }
    table.hm td.hm-cell.hm-vel-mod { font-style: italic; opacity: 0.85; }
    table.hm td.hm-cell:hover { outline: 1px solid #fff; outline-offset: -1px; }
    table.hm td.hm-cell.cell-selected { outline: 2px solid #4daafc; outline-offset: -2px; }
    table.hm td.hm-rowhdr {
        position: sticky;
        left: 0;
        background: var(--vscode-sideBar-background, #22252b);
        z-index: 2;
        white-space: nowrap;
        font-size: 11px;
        border-right: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.45));
        border-bottom: 1px solid rgba(128,128,128,0.15);
        cursor: pointer;
    }
    table.hm td.hm-rowhdr:hover { background: rgba(55,148,255,0.18); }
    .chk-lbl { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; cursor: pointer; }
</style>
</head>
<body>
<div class="hdr">
    <div>
        <div class="hdr-title">BF1942 Material &amp; Damage Explorer — ${escapeHtml(modName)}</div>
        <div class="hdr-sub" id="hdr-sub"></div>
    </div>
    <div class="tabs">
        <button class="btn active" data-tab="explorer">Material Explorer</button>
        <button class="btn" data-tab="matrix">Matchup Matrix</button>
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

    let activeTab = "explorer"; // explorer | matrix
    let selectedMatId = DATA.initialMatId;
    let inspectorTab = "auto";  // auto | att | def
    let inspectorSearch = "";
    let inspectorHideZero = true;
    const collapsedSections = new Set(); // tracks collapsed collapsible sections in detail pane

    // Explorer filters
    let roleFilter = "all";     // all | terrain | armor | world | weapon
    let layerFilter = "all";    // all | overrides
    let expSearch = "";

    // Matrix filters
    let mxPreset = "combat";    // combat | crash | all
    let mxDisplay = "hp";       // hp | mod
    let mxSearchAtt = "";
    let mxSearchDef = "";
    let mxNonZero = true;
    let selectedCell = null;    // { att, def }

    const matById = new Map();
    const rulesByAtt = new Map();
    const rulesByDef = new Map();
    const ruleLookup = new Map();

    for (const r of DATA.rules) {
        if (!rulesByAtt.has(r.attGroup)) rulesByAtt.set(r.attGroup, []);
        rulesByAtt.get(r.attGroup).push(r);
        if (!rulesByDef.has(r.defGroup)) rulesByDef.set(r.defGroup, []);
        rulesByDef.get(r.defGroup).push(r);
        ruleLookup.set(r.attGroup + "::" + r.defGroup, r);
    }

    function getUsersForId(id) {
        const list = DATA.materialUsers[String(id)];
        return Array.isArray(list) ? list : [];
    }

    function getSmMeshesForId(id) {
        const list = DATA.smColMaterials[String(id)];
        return Array.isArray(list) ? list : [];
    }

    function getUsersForGroup(groupMap, grp) {
        const info = groupMap[String(grp)];
        const ids = (info && Array.isArray(info.ids) && info.ids.length > 0) ? info.ids : [grp];
        const out = [];
        const seen = new Set();
        for (const id of ids) {
            for (const u of getUsersForId(id)) {
                const k = (u.name || "").toLowerCase() + "::" + (u.role || "");
                if (seen.has(k)) continue;
                seen.add(k);
                out.push(u);
            }
        }
        return out;
    }

    function classifyMaterialRole(m) {
        const id = m.id;
        const cat = String(m.category || "").toLowerCase();
        const users = getUsersForId(id);
        const outR = rulesByAtt.get(m.attGroup) || [];
        const hasWeaponUser = users.some((u) => {
            const t = String(u.type || "").toLowerCase();
            return u.role === "splash" || t === "projectile" || t === "handfirearms" || t === "firearms";
        });
        const hasDmgSysOut = outR.some((r) => String(r.sourceFile || "").replace(/\\\\/g, "/").toLowerCase().includes("damage_system/"));
        if (id >= 0 && id <= 15) return "terrain";
        if (hasWeaponUser || hasDmgSysOut || (id >= 199 && id <= 259)) return "weapon";
        if ((id >= 39 && id <= 76) || /armou?r/i.test(cat)) return "armor";
        if (m.friction !== null && m.friction !== undefined && id < 35) return "terrain";
        return "world";
    }

    const ROLE_META = {
        terrain:   { label: "Terrain", cls: "tag-terrain" },
        armor:     { label: "Armor & Target", cls: "tag-armor" },
        world:     { label: "Prop & World", cls: "tag-world" },
        weapon:    { label: "Weapon / Splash", cls: "tag-weapon" },
        undefined: { label: "⚠ Undefined in Game.rfa", cls: "tag-undef" }
    };

    const roleCounts = { all: 0, terrain: 0, armor: 0, world: 0, weapon: 0, undefined: 0 };
    let overrideCount = 0;
    const allMaterials = DATA.materials.slice();
    const definedIdSet = new Set(allMaterials.map((m) => m.id));

    // Synthesize virtual entries for any IDs used on .sm COL meshes (or .con templates) missing from Game.rfa
    const extraIds = new Set();
    for (const k of Object.keys(DATA.smColMaterials || {})) {
        const n = Number(k);
        if (Number.isFinite(n) && !definedIdSet.has(n)) extraIds.add(n);
    }
    for (const k of Object.keys(DATA.materialUsers || {})) {
        const n = Number(k);
        if (Number.isFinite(n) && !definedIdSet.has(n)) extraIds.add(n);
    }
    for (const uid of Array.from(extraIds).sort((a, b) => a - b)) {
        allMaterials.push({
            id: uid,
            name: "Undefined Material #" + uid,
            category: "Undefined",
            attGroup: uid,
            defGroup: uid,
            damage: 0,
            friction: null,
            elasticity: null,
            resistance: null,
            sourceFile: "",
            sourceLine: 1,
            absPath: "",
            rfaPath: "",
            rfaMember: "",
            layer: "",
            _undefined: true
        });
    }
    allMaterials.sort((a, b) => a.id - b.id);

    for (const m of allMaterials) {
        m._undefined = Boolean(m._undefined);
        m._role = m._undefined ? "undefined" : classifyMaterialRole(m);
        m._users = getUsersForId(m.id);
        m._smMeshes = getSmMeshesForId(m.id);
        m._sound = DATA.materialSounds[String(m.id)] || "";
        m._outRules = rulesByAtt.get(m.attGroup) || [];
        m._inRules = rulesByDef.get(m.defGroup) || [];
        m._isOverride = Boolean(!m._undefined && m.layer && m.layer !== "BF1942");
        if (m._isOverride) overrideCount++;
        matById.set(m.id, m);
        roleCounts.all++;
        if (roleCounts[m._role] !== undefined) roleCounts[m._role]++;
    }

    const mappedUsersCount = Object.keys(DATA.materialUsers || {}).length;
    const mappedSmCount = Object.keys(DATA.smColMaterials || {}).length;
    hdrSub.textContent = DATA.materials.length + " defined materials · " + DATA.rules.length.toLocaleString() +
        " rules · " + DATA.executedFiles.length + " Game/*.con scripts" +
        (mappedUsersCount > 0 ? (" · " + mappedUsersCount + " IDs in .con") : "") +
        (mappedSmCount > 0 ? (" · " + mappedSmCount + " IDs in .sm COL") : "") +
        (roleCounts.undefined > 0 ? (" · ⚠ " + roleCounts.undefined + " undefined") : "");

    function escapeStr(s) {
        return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }

    function fmtNum(v) {
        if (v === null || v === undefined || !Number.isFinite(v)) return "—";
        if (v === 0) return "0";
        const av = Math.abs(v);
        if (av < 0.01) return Number(v.toPrecision(3)).toString();
        if (av < 10) return Number(v.toFixed(3)).toString();
        return Number(v.toFixed(2)).toString();
    }

    function formatLayerTag(layer, includeModName) {
        if (layer === "DISK") {
            return includeModName ? (DATA.modName + " · Unpacked") : "Unpacked";
        }
        if (layer && layer.startsWith("MOD:")) {
            const mn = layer.slice(4);
            return includeModName ? (mn + " · Packed") : mn;
        }
        return layer || "BF1942";
    }

    function layerTooltip(layer) {
        if (layer === "DISK") return DATA.modName + " — unpacked local files (highest-priority override over .rfa archives)";
        if (layer && layer !== "BF1942") return "Overridden by packed mod archive (" + layer.replace(/^MOD:/, "") + ")";
        return "Vanilla base BF1942 Game.rfa";
    }

    function appendCollapsibleSection(parentEl, key, titleText, buildBodyFn) {
        const isCol = collapsedSections.has(key);
        const hdr = document.createElement("div");
        hdr.className = "sec-h collapsible";
        hdr.innerHTML = '<span>' + (isCol ? "▸ " : "▾ ") + escapeStr(titleText) + '</span>';
        const body = document.createElement("div");
        body.className = "sec-body" + (isCol ? " collapsed" : "");
        buildBodyFn(body);
        hdr.addEventListener("click", () => {
            if (collapsedSections.has(key)) collapsedSections.delete(key);
            else collapsedSections.add(key);
            const nowCol = collapsedSections.has(key);
            hdr.innerHTML = '<span>' + (nowCol ? "▸ " : "▾ ") + escapeStr(titleText) + '</span>';
            body.classList.toggle("collapsed", nowCol);
        });
        parentEl.appendChild(hdr);
        parentEl.appendChild(body);
    }

    function modBadgeClass(val) {
        if (val === null || val === undefined || val === 0) return "mod-zero";
        if (val < 0.99) return "mod-low";
        if (val <= 1.05) return "mod-norm";
        if (val <= 3.0) return "mod-high";
        return "mod-crit";
    }

    function hpBadgeClass(hp) {
        if (!Number.isFinite(hp) || hp <= 0) return "mod-zero";
        if (hp < 15) return "mod-low";
        if (hp < 40) return "mod-norm";
        if (hp < 100) return "mod-high";
        return "mod-crit";
    }

    function friendlyGroupName(map, grp, includeUsers) {
        const info = map[String(grp)];
        const baseNames = (info && Array.isArray(info.names)) ? Array.from(new Set(info.names)) : [];
        let label = baseNames.slice(0, 2).join(" / ");
        const isGeneric = !label || /^Material #\\d+$/i.test(label) || /#\\d+$/.test(label);
        if (includeUsers && isGeneric) {
            const uList = getUsersForGroup(map, grp);
            if (uList.length > 0) {
                const topU = uList.slice(0, 2).map((u) => u.name).join(", ");
                label = topU + (uList.length > 2 ? (" +" + (uList.length - 2)) : "");
            }
        }
        return "#" + grp + (label ? (" " + label) : "");
    }

    function groupRole(groupMap, grp) {
        const info = groupMap[String(grp)];
        if (info && Array.isArray(info.ids) && info.ids.length > 0) {
            const firstMat = matById.get(info.ids[0]);
            if (firstMat) return firstMat._role;
        }
        if (grp >= 0 && grp <= 15) return "terrain";
        if (grp >= 39 && grp <= 76) return "armor";
        if (grp >= 199 && grp <= 259) return "weapon";
        return "world";
    }

    function openLoc(rec) {
        if (!rec) return;
        vscode.postMessage({
            type: "openFile",
            absPath: rec.absPath || "",
            rfaPath: rec.rfaPath || "",
            rfaMember: rec.rfaMember || "",
            layer: rec.layer || "GAME",
            line: rec.sourceLine || rec.line || 1
        });
    }

    function openSymbol(name, preferInspect) {
        if (!name) return;
        vscode.postMessage({ type: "openSymbol", name: String(name), inspect: Boolean(preferInspect) });
    }

    function openMesh(smRec) {
        if (!smRec) return;
        vscode.postMessage({
            type: "openMesh",
            name: smRec.name || "",
            absPath: smRec.absPath || "",
            rfaPath: smRec.rfaPath || "",
            rfaMember: smRec.rfaMember || "",
            layer: smRec.layer || "BF1942"
        });
    }

    function jumpToMaterial(id) {
        const num = Number(id);
        if (!Number.isFinite(num)) return;
        if (matById.has(num)) {
            selectedMatId = num;
            inspectorTab = "auto";
            inspectorSearch = "";
            if (activeTab !== "explorer") {
                activeTab = "explorer";
                selectedCell = null;
                renderActiveTab();
            } else {
                renderExplorer();
                renderDetail();
            }
        }
    }

    function renderFilterBar() {
        filterBar.innerHTML = "";
        if (activeTab === "explorer") {
            const pills = document.createElement("div");
            pills.className = "pill-group";
            const defs = [
                ["all", "All (" + roleCounts.all + ")"],
                ["weapon", "Weapons & Splash (" + roleCounts.weapon + ")"],
                ["armor", "Armor & Targets (" + roleCounts.armor + ")"],
                ["terrain", "Terrain (" + roleCounts.terrain + ")"],
                ["world", "Props & World (" + roleCounts.world + ")"]
            ];
            if (roleCounts.undefined > 0) {
                defs.push(["undefined", "⚠ Undefined (" + roleCounts.undefined + ")"]);
            }
            for (const [key, lbl] of defs) {
                const p = document.createElement("button");
                p.className = "pill" + (roleFilter === key ? " active" : "");
                p.textContent = lbl;
                p.addEventListener("click", () => { roleFilter = key; renderFilterBar(); renderExplorer(); });
                pills.appendChild(p);
            }
            filterBar.appendChild(pills);

            const inp = document.createElement("input");
            inp.type = "text";
            inp.placeholder = "Search #ID, name, weapon, vehicle, or footstep...";
            inp.value = expSearch;
            inp.addEventListener("input", () => { expSearch = inp.value; renderExplorer(); });
            filterBar.appendChild(inp);

            if (overrideCount > 0) {
                const lSel = document.createElement("select");
                lSel.innerHTML = '<option value="all">All Layers (Vanilla + Mod)</option><option value="overrides">Mod / Unpacked Overrides Only (' + overrideCount + ')</option>';
                lSel.value = layerFilter;
                lSel.addEventListener("change", () => { layerFilter = lSel.value; renderExplorer(); });
                filterBar.appendChild(lSel);
            }
        } else {
            const presetSel = document.createElement("select");
            presetSel.innerHTML =
                '<option value="combat">Preset: Weapons × Armor & Targets</option>' +
                '<option value="crash">Preset: World & Terrain × Vehicles (Crash)</option>' +
                '<option value="all">Preset: All Attacker × Defender Groups</option>';
            presetSel.value = mxPreset;
            presetSel.addEventListener("change", () => { mxPreset = presetSel.value; selectedCell = null; renderMatrix(); renderDetail(); });
            filterBar.appendChild(presetSel);

            const dispGroup = document.createElement("div");
            dispGroup.className = "pill-group";
            const bHp = document.createElement("button");
            bHp.className = "pill" + (mxDisplay === "hp" ? " active" : "");
            bHp.textContent = "Damage Dealt (HP)";
            bHp.title = "HP damage dealt to Defender = Attacker Base Damage × damageMod (velocity-based rules without static base damage show ×mod in italics)";
            bHp.addEventListener("click", () => { mxDisplay = "hp"; renderFilterBar(); renderMatrix(); });
            const bMod = document.createElement("button");
            bMod.className = "pill" + (mxDisplay === "mod" ? " active" : "");
            bMod.textContent = "Damage Multiplier (×)";
            bMod.title = "Raw MaterialManager.damageMod multiplier from Bf1942/Game/*.con";
            bMod.addEventListener("click", () => { mxDisplay = "mod"; renderFilterBar(); renderMatrix(); });
            dispGroup.appendChild(bHp);
            dispGroup.appendChild(bMod);
            filterBar.appendChild(dispGroup);

            const ia = document.createElement("input");
            ia.type = "text";
            ia.style.minWidth = "150px";
            ia.placeholder = "Filter rows (attacker / weapon)...";
            ia.value = mxSearchAtt;
            ia.addEventListener("input", () => { mxSearchAtt = ia.value; renderMatrix(); });
            filterBar.appendChild(ia);

            const id = document.createElement("input");
            id.type = "text";
            id.style.minWidth = "150px";
            id.placeholder = "Filter columns (defender / target)...";
            id.value = mxSearchDef;
            id.addEventListener("input", () => { mxSearchDef = id.value; renderMatrix(); });
            filterBar.appendChild(id);

            const lbl = document.createElement("label");
            lbl.className = "chk-lbl";
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.checked = mxNonZero;
            chk.addEventListener("change", () => { mxNonZero = chk.checked; renderMatrix(); });
            lbl.appendChild(chk);
            lbl.appendChild(document.createTextNode("Non-zero only"));
            filterBar.appendChild(lbl);
        }
    }

    function renderExplorer() {
        const q = expSearch.trim().toLowerCase();
        const rows = allMaterials.filter((m) => {
            if (roleFilter !== "all" && m._role !== roleFilter) return false;
            if (layerFilter === "overrides" && !m._isOverride) return false;
            if (!q) return true;
            const userNames = m._users.map((u) => u.name).join(" ");
            const smNames = m._smMeshes.map((s) => s.name).join(" ");
            const hay = (m.id + " " + m.name + " " + m.category + " " + m._sound + " " + userNames + " " + smNames).toLowerCase();
            return hay.includes(q);
        });

        mainPane.innerHTML = "";
        if (!DATA.hasSymbols) {
            const hint = document.createElement("div");
            hint.className = "banner-hint";
            hint.innerHTML = '<span><strong>Tip:</strong> Mod symbols are not indexed yet — index once to populate <em>Used By</em> templates (weapons, vehicles, props) and footstep sounds.</span>';
            const btnIdx = document.createElement("button");
            btnIdx.className = "btn btn-sm";
            btnIdx.textContent = "Index Mod Symbols";
            btnIdx.addEventListener("click", () => vscode.postMessage({ type: "indexSymbols" }));
            hint.appendChild(btnIdx);
            mainPane.appendChild(hint);
        }

        const tbl = document.createElement("table");
        tbl.innerHTML = '<thead><tr><th>ID</th><th>Name &amp; Role</th><th>Used By (Templates)</th><th>Base / Physics</th><th>Footstep</th><th>Rules</th></tr></thead>';
        const tb = document.createElement("tbody");

        for (const m of rows) {
            const tr = document.createElement("tr");
            tr.className = "click-row" + (selectedMatId === m.id ? " selected" : "");
            tr.addEventListener("click", () => {
                selectedMatId = m.id;
                inspectorTab = "auto";
                inspectorSearch = "";
                renderExplorer();
                renderDetail();
            });

            // ID + override tag
            const tdId = document.createElement("td");
            tdId.className = "mono";
            tdId.style.whiteSpace = "nowrap";
            tdId.innerHTML = '<strong>#' + m.id + '</strong>' +
                (m._isOverride ? (' <span class="tag tag-mod" title="' + escapeStr(layerTooltip(m.layer)) + '">' + escapeStr(formatLayerTag(m.layer, false)) + '</span>') : '');

            // Name + role + alias badge (only when attGroup/defGroup differs!)
            const tdName = document.createElement("td");
            const rm = ROLE_META[m._role] || ROLE_META.world;
            let aliasHtml = "";
            if (m.attGroup !== m.id || m.defGroup !== m.id) {
                const parts = [];
                if (m.attGroup !== m.id) parts.push("att→#" + m.attGroup);
                if (m.defGroup !== m.id) parts.push("def→#" + m.defGroup);
                aliasHtml = ' <span class="tag tag-alias" title="Shares damage group with another ID">' + parts.join(" ") + '</span>';
            }
            tdName.innerHTML = '<div><strong>' + escapeStr(m.name) + '</strong>' + aliasHtml + '</div>' +
                '<div style="margin-top:2px"><span class="tag ' + rm.cls + '">' + rm.label + '</span></div>';

            // Used By chips (.con templates + .sm COL meshes)
            const tdUsers = document.createElement("td");
            const uniqueSm = [];
            const seenSm = new Set();
            for (const s of m._smMeshes) {
                const sk = (s.name || "").toLowerCase();
                if (!seenSm.has(sk)) { seenSm.add(sk); uniqueSm.push(s); }
            }
            if (m._users.length > 0 || uniqueSm.length > 0) {
                let shown = 0;
                for (const u of m._users.slice(0, 3)) {
                    const chip = document.createElement("span");
                    chip.className = "user-chip" + (u.role === "splash" ? " splash" : (u.role === "emitter" ? " emitter" : ""));
                    chip.textContent = u.name;
                    chip.title = u.name + (u.type ? (" (" + u.type + ")") : "") + " [" + u.role + "] — click to open .con";
                    chip.addEventListener("click", (ev) => {
                        ev.stopPropagation();
                        openLoc(u);
                    });
                    tdUsers.appendChild(chip);
                    shown++;
                }
                const smSlots = Math.max(0, 3 - shown);
                for (const s of uniqueSm.slice(0, smSlots)) {
                    const chip = document.createElement("span");
                    chip.className = "user-chip sm-chip";
                    chip.textContent = s.name;
                    chip.title = "3D Preview: " + (s.rfaMember || s.absPath || s.name) + " (COL" + s.colIdx + ", " + s.layer + ")";
                    chip.addEventListener("click", (ev) => {
                        ev.stopPropagation();
                        openMesh(s);
                    });
                    tdUsers.appendChild(chip);
                    shown++;
                }
                const remCon = Math.max(0, m._users.length - Math.min(3, m._users.length));
                const remSm = Math.max(0, uniqueSm.length - Math.min(smSlots, uniqueSm.length));
                if (remCon > 0 || remSm > 0) {
                    const more = document.createElement("span");
                    more.className = "muted mono";
                    const bits = [];
                    if (remCon > 0) bits.push("+" + remCon + " tpl");
                    if (remSm > 0) bits.push("+" + remSm + " .sm");
                    more.textContent = " " + bits.join(", ");
                    tdUsers.appendChild(more);
                }
            } else if (m._role === "armor") {
                tdUsers.innerHTML = '<span class="muted" style="font-size:10.5px">.sm COL 0 hitmesh</span>';
            } else if (m._role === "terrain") {
                tdUsers.innerHTML = '<span class="muted" style="font-size:10.5px">Terrain Materialmap</span>';
            } else {
                tdUsers.innerHTML = '<span class="muted">—</span>';
            }

            // Base damage or Surface physics
            const tdPhys = document.createElement("td");
            tdPhys.className = "mono";
            tdPhys.style.whiteSpace = "nowrap";
            if (m._role === "terrain" || m.friction !== null || m.resistance !== null) {
                const bits = [];
                if (m.friction !== null) bits.push("Fric " + fmtNum(m.friction));
                if (m.resistance !== null) bits.push("Drag " + fmtNum(m.resistance));
                if (m.elasticity !== null && m.elasticity !== 0) bits.push("Elast " + fmtNum(m.elasticity));
                tdPhys.textContent = bits.join(" · ") || "—";
            } else if (m.damage > 0) {
                tdPhys.innerHTML = '<span class="muted">Base</span> <strong>' + fmtNum(m.damage) + '</strong>';
            } else {
                tdPhys.innerHTML = '<span class="muted">—</span>';
            }

            // Footstep sound
            const tdSnd = document.createElement("td");
            tdSnd.style.whiteSpace = "nowrap";
            if (m._sound) {
                tdSnd.innerHTML = '<span class="tag tag-sound" title="Soldier walking/running footstep sound from MaterialToSound.con (bullet impact sounds come from each rule EffectBundle)">' + escapeStr(m._sound) + '</span>';
            } else {
                tdSnd.innerHTML = '<span class="muted">—</span>';
            }

            // Outgoing / Incoming rule counts
            const tdRules = document.createElement("td");
            tdRules.className = "mono muted";
            tdRules.style.whiteSpace = "nowrap";
            const outNZ = m._outRules.filter((r) => r.damageMod > 0).length;
            const inNZ = m._inRules.filter((r) => r.damageMod > 0).length;
            tdRules.textContent = "↗" + outNZ + " · ↙" + inNZ;
            tdRules.title = outNZ + " non-zero outgoing attack rules (" + m._outRules.length + " total), " +
                inNZ + " non-zero incoming defense rules (" + m._inRules.length + " total)";

            tr.appendChild(tdId);
            tr.appendChild(tdName);
            tr.appendChild(tdUsers);
            tr.appendChild(tdPhys);
            tr.appendChild(tdSnd);
            tr.appendChild(tdRules);
            tb.appendChild(tr);
        }
        tbl.appendChild(tb);
        mainPane.appendChild(tbl);

        if (selectedMatId !== null) {
            const selRow = tb.querySelector("tr.selected");
            if (selRow) selRow.scrollIntoView({ block: "nearest" });
        }
    }

    function renderDetail() {
        if (activeTab === "matrix") {
            renderCellInspector();
            return;
        }
        if (selectedMatId === null || !matById.has(selectedMatId)) {
            detailPane.classList.add("hidden");
            detailPane.innerHTML = "";
            return;
        }
        const m = matById.get(selectedMatId);
        detailPane.classList.remove("hidden");
        detailPane.innerHTML = "";

        // Sticky top header (ID, Name, Role, Layer, Footstep)
        const rm = ROLE_META[m._role] || ROLE_META.world;
        const hdrWrap = document.createElement("div");
        hdrWrap.className = "detail-hdr";
        const top = document.createElement("div");
        top.style.cssText = "display:flex;justify-content:space-between;align-items:flex-start;gap:8px";
        const h = document.createElement("div");
        h.innerHTML = '<div style="font-size:14px;font-weight:600">#' + m.id + ' ' + escapeStr(m.name) + '</div>' +
            '<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;align-items:center">' +
            '<span class="tag ' + rm.cls + '">' + rm.label + '</span>' +
            (m._isOverride
                ? ('<span class="tag tag-mod" title="' + escapeStr(layerTooltip(m.layer)) + '">' + escapeStr(formatLayerTag(m.layer, true)) + '</span>')
                : '<span class="tag tag-role" title="' + escapeStr(layerTooltip("BF1942")) + '">BF1942</span>') +
            (m._sound ? ('<span class="tag tag-sound" title="Soldier footstep sound from Soldiers/Common/Sounds/MaterialToSound.con (walking/running/prone)">Footstep: ' + escapeStr(m._sound) + '</span>') : '') +
            '</div>';
        const closeBtn = document.createElement("button");
        closeBtn.className = "btn btn-sm";
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => { selectedMatId = null; renderExplorer(); renderDetail(); });
        top.appendChild(h);
        top.appendChild(closeBtn);
        hdrWrap.appendChild(top);
        detailPane.appendChild(hdrWrap);

        const bodyWrap = document.createElement("div");
        bodyWrap.className = "detail-body";
        detailPane.appendChild(bodyWrap);

        // Plain-English summary
        const outNZ = m._outRules.filter((r) => r.damageMod > 0).length;
        const inNZ = m._inRules.filter((r) => r.damageMod > 0).length;
        const sum = document.createElement("div");
        sum.className = m._undefined ? "warn-box" : "summary-box";
        if (m._undefined) {
            sum.innerHTML = '<strong>⚠ Not defined in Game.rfa!</strong> Collision faces using <code>#' + m.id +
                '</code> are physically solid, but take <strong>0 weapon damage</strong> with no impact FX or sound. Add <code>MaterialManager.material ' + m.id + '</code> in <code>Game.rfa</code> or remap these COL faces in the 3D Viewer.';
        } else if (m._role === "weapon") {
            sum.innerHTML = 'Deals <strong>' + fmtNum(m.damage) + ' × damageMod</strong> HP against <strong>' + outNZ + '</strong> target group(s).';
        } else if (m._role === "terrain") {
            sum.innerHTML = 'Terrain surface (Materialmap ID <strong>' + m.id + '</strong>). Friction <strong>' + fmtNum(m.friction) +
                '</strong>, drag <strong>' + fmtNum(m.resistance) + '</strong>' +
                (m._sound ? (', soldier footsteps <strong>' + escapeStr(m._sound) + '</strong>') : '') + '.';
        } else if (m._role === "armor") {
            sum.innerHTML = 'Armor / target defense group (<strong>' + inNZ + '</strong> damaging attackers). Assigned on <code>.sm COL 0</code> hitmesh faces or <code>ObjectTemplate.material</code>.';
        } else {
            sum.innerHTML = 'World / prop surface — hit by <strong>' + inNZ + '</strong> attacker(s)' +
                (outNZ > 0 ? (', deals crash damage to <strong>' + outNZ + '</strong> target(s)') : '') + '.';
        }
        bodyWrap.appendChild(sum);

        // Compact definition link + stats
        if (!m._undefined && m.sourceFile) {
            const defRow = document.createElement("div");
            defRow.style.cssText = "display:flex;justify-content:space-between;align-items:center;font-size:11px;margin-bottom:6px";
            defRow.innerHTML = '<span class="muted">Defined in:</span>';
            const defLink = document.createElement("button");
            defLink.className = "link-btn";
            defLink.textContent = m.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + m.sourceLine;
            defLink.addEventListener("click", () => openLoc(m));
            defRow.appendChild(defLink);
            bodyWrap.appendChild(defRow);
        }

        const stats = [];
        if (m.damage > 0 || m._role === "weapon") stats.push(["Base Damage", fmtNum(m.damage)]);
        if (m.friction !== null) stats.push(["Friction (Grip)", fmtNum(m.friction)]);
        if (m.resistance !== null) stats.push(["Resistance (Drag)", fmtNum(m.resistance)]);
        if (m.elasticity !== null && m.elasticity !== 0) stats.push(["Elasticity (Bounce)", fmtNum(m.elasticity)]);
        if (m.attGroup !== m.id) stats.push(["AttGroup Alias", "→ #" + m.attGroup]);
        if (m.defGroup !== m.id) stats.push(["DefGroup Alias", "→ #" + m.defGroup]);
        if (stats.length > 0) {
            const sg = document.createElement("div");
            sg.className = "stat-grid";
            sg.innerHTML = stats.map(([k, v]) =>
                '<div class="stat-card"><div class="stat-k">' + k + '</div><div class="stat-v">' + escapeStr(v) + '</div></div>'
            ).join("");
            bodyWrap.appendChild(sg);
        }

        // Collapsible Used By Templates section
        appendCollapsibleSection(bodyWrap, "usedTemplates", "Used By Templates (" + m._users.length + ")", (secEl) => {
            if (m._users.length === 0) {
                const emptyU = document.createElement("div");
                emptyU.className = "muted";
                emptyU.style.fontSize = "11px";
                emptyU.textContent = !DATA.hasSymbols
                    ? "Index mod symbols to list templates referencing #" + m.id + "."
                    : (m._role === "armor"
                        ? "No .con ObjectTemplate.material " + m.id + " found — vanilla armor IDs (39–76) are painted directly onto .sm COL 0 faces."
                        : (m._role === "terrain"
                            ? "Painted onto level Terrain Materialmaps (Materialmap.raw)."
                            : "No templates in the current mod reference #" + m.id + " via .con."));
                secEl.appendChild(emptyU);
            } else {
                const groups = [
                    ["direct", "Direct Hit / Body (ObjectTemplate.material)"],
                    ["splash", "Splash / Blast (ObjectTemplate.material2)"],
                    ["emitter", "Ground Dust Emitter (addWorkOnMaterial)"]
                ];
                for (const [roleKey, roleTitle] of groups) {
                    const subset = m._users.filter((u) => u.role === roleKey);
                    if (subset.length === 0) continue;
                    const gLbl = document.createElement("div");
                    gLbl.className = "muted";
                    gLbl.style.cssText = "font-size:10.5px;margin:6px 0 3px 0";
                    gLbl.textContent = roleTitle + " (" + subset.length + ")";
                    secEl.appendChild(gLbl);
                    const chipBox = document.createElement("div");
                    for (const u of subset.slice(0, 40)) {
                        const chip = document.createElement("span");
                        chip.className = "user-chip" + (roleKey === "splash" ? " splash" : (roleKey === "emitter" ? " emitter" : ""));
                        chip.textContent = u.name + (u.type ? (" · " + u.type) : "");
                        chip.title = "Open " + (u.rfaMember || u.absPath || "") + ":" + (u.line || 1);
                        chip.addEventListener("click", () => openLoc(u));
                        chipBox.appendChild(chip);
                    }
                    if (subset.length > 40) {
                        const more = document.createElement("span");
                        more.className = "muted mono";
                        more.textContent = " +" + (subset.length - 40) + " more";
                        chipBox.appendChild(more);
                    }
                    secEl.appendChild(chipBox);
                }
            }
        });

        // Collapsible 3D Collision Meshes (.sm COL) section
        if (m._smMeshes.length > 0) {
            appendCollapsibleSection(bodyWrap, "usedSmMeshes", "3D Collision Meshes (.sm COL) (" + m._smMeshes.length + ")", (secEl) => {
                const smBox = document.createElement("div");
                for (const s of m._smMeshes.slice(0, 60)) {
                    const chip = document.createElement("span");
                    chip.className = "user-chip sm-chip";
                    chip.textContent = s.name + " · COL" + s.colIdx + (s.layer && s.layer !== "BF1942" ? (" [" + formatLayerTag(s.layer, false) + "]") : "");
                    chip.title = "Open 3D .sm Viewer: " + (s.rfaMember || s.absPath || s.name);
                    chip.addEventListener("click", () => openMesh(s));
                    smBox.appendChild(chip);
                }
                if (m._smMeshes.length > 60) {
                    const more = document.createElement("span");
                    more.className = "muted mono";
                    more.textContent = " +" + (m._smMeshes.length - 60) + " more";
                    smBox.appendChild(more);
                }
                secEl.appendChild(smBox);
            });
        }

        // Collapsible Impact Effects & Sounds summary (deduplicated across outgoing + incoming rules!)
        const uniqueFx = new Map();
        for (const r of m._inRules.concat(m._outRules)) {
            if (r.effectTemplate) {
                const fk = r.effectTemplate.toLowerCase();
                if (!uniqueFx.has(fk)) uniqueFx.set(fk, r.effectTemplate);
            }
        }
        if (uniqueFx.size > 0) {
            appendCollapsibleSection(bodyWrap, "impactFx", "Impact Effects & Sounds (" + uniqueFx.size + " EffectBundle" + (uniqueFx.size === 1 ? "" : "s") + ")", (secEl) => {
                const noteFx = document.createElement("div");
                noteFx.className = "muted";
                noteFx.style.cssText = "font-size:10.5px;margin-bottom:4px";
                noteFx.textContent = "Click any EffectBundle to open its Effects.con (particles + .ssc impact sound):";
                secEl.appendChild(noteFx);
                const fxBox = document.createElement("div");
                for (const fxName of Array.from(uniqueFx.values()).sort((a, b) => a.localeCompare(b))) {
                    const chip = document.createElement("span");
                    chip.className = "user-chip fx-chip";
                    chip.textContent = fxName;
                    chip.title = "Open EffectBundle '" + fxName + "' (contains particles & .ssc impact sound)";
                    chip.addEventListener("click", () => openSymbol(fxName, false));
                    fxBox.appendChild(chip);
                }
                secEl.appendChild(fxBox);
            });
        }

        // Sub-tabs: As Attacker vs As Defender
        const resolvedSub = inspectorTab === "auto"
            ? (m._role === "weapon" || (outNZ > 0 && inNZ === 0) ? "att" : "def")
            : inspectorTab;

        const st = document.createElement("div");
        st.className = "subtabs";
        const bAtt = document.createElement("button");
        bAtt.className = "btn btn-sm" + (resolvedSub === "att" ? " active" : "");
        bAtt.textContent = "As Attacker (" + m._outRules.length + ")";
        bAtt.addEventListener("click", () => { inspectorTab = "att"; renderDetail(); });
        const bDef = document.createElement("button");
        bDef.className = "btn btn-sm" + (resolvedSub === "def" ? " active" : "");
        bDef.textContent = "As Defender (" + m._inRules.length + ")";
        bDef.addEventListener("click", () => { inspectorTab = "def"; renderDetail(); });
        st.appendChild(bAtt);
        st.appendChild(bDef);
        bodyWrap.appendChild(st);

        // Mini filter inside inspector
        const mf = document.createElement("div");
        mf.style.cssText = "display:flex;gap:6px;align-items:center;margin-bottom:6px";
        const minp = document.createElement("input");
        minp.type = "text";
        minp.style.cssText = "min-width:0;flex:1 1 auto;padding:3px 6px;font-size:11px";
        minp.placeholder = "Filter rules or effect...";
        minp.value = inspectorSearch;
        minp.addEventListener("input", () => { inspectorSearch = minp.value; renderDetailRulesList(rulesListBox, m, resolvedSub); });
        const mlbl = document.createElement("label");
        mlbl.className = "chk-lbl";
        mlbl.style.fontSize = "11px";
        const mchk = document.createElement("input");
        mchk.type = "checkbox";
        mchk.checked = inspectorHideZero;
        mchk.addEventListener("change", () => { inspectorHideZero = mchk.checked; renderDetailRulesList(rulesListBox, m, resolvedSub); });
        mlbl.appendChild(mchk);
        mlbl.appendChild(document.createTextNode("Hide 0×"));
        mf.appendChild(minp);
        mf.appendChild(mlbl);
        bodyWrap.appendChild(mf);

        const rulesListBox = document.createElement("div");
        bodyWrap.appendChild(rulesListBox);
        renderDetailRulesList(rulesListBox, m, resolvedSub);
    }

    function renderDetailRulesList(container, m, mode) {
        container.innerHTML = "";
        const rawList = mode === "att" ? m._outRules : m._inRules;
        const q = inspectorSearch.trim().toLowerCase();
        const filtered = rawList.filter((r) => {
            if (inspectorHideZero && (!r.damageMod || r.damageMod <= 0)) return false;
            if (!q) return true;
            const otherGrp = mode === "att" ? r.defGroup : r.attGroup;
            const otherMap = mode === "att" ? DATA.defGroups : DATA.attGroups;
            const hay = (friendlyGroupName(otherMap, otherGrp, true) + " " + (r.effectTemplate || "") + " " + (r.sourceFile || "")).toLowerCase();
            return hay.includes(q);
        }).slice().sort((a, b) => (b.damageMod || 0) - (a.damageMod || 0));

        if (filtered.length === 0) {
            container.innerHTML = '<div class="muted" style="font-size:11px;padding:4px 0">No matching rules.</div>';
            return;
        }

        for (const r of filtered.slice(0, 120)) {
            const row = document.createElement("div");
            row.className = "mini-row";

            const otherGrp = mode === "att" ? r.defGroup : r.attGroup;
            const otherMap = mode === "att" ? DATA.defGroups : DATA.attGroups;
            const attInfo = DATA.attGroups[String(r.attGroup)];
            const baseDmg = mode === "att" ? m.damage : (attInfo && attInfo.maxDamage > 0 ? attInfo.maxDamage : 0);
            const effHp = (baseDmg > 0 && r.damageMod !== null) ? (baseDmg * r.damageMod) : null;

            const left = document.createElement("div");
            left.style.minWidth = "0";
            const peerBtn = document.createElement("button");
            peerBtn.className = "link-btn";
            peerBtn.style.cssText = "text-decoration:none;font-family:inherit;font-weight:500";
            peerBtn.textContent = friendlyGroupName(otherMap, otherGrp, true);
            peerBtn.title = "Inspect material #" + otherGrp;
            peerBtn.addEventListener("click", () => jumpToMaterial(otherGrp));
            left.appendChild(peerBtn);

            const sub = document.createElement("div");
            sub.style.cssText = "font-size:10.5px;margin-top:2px;display:flex;flex-wrap:wrap;gap:6px;align-items:center";
            if (r.effectTemplate) {
                const fxBtn = document.createElement("button");
                fxBtn.className = "link-btn";
                fxBtn.style.fontSize = "10.5px";
                fxBtn.textContent = "FX: " + r.effectTemplate;
                fxBtn.title = "Open EffectBundle '" + r.effectTemplate + "' definition";
                fxBtn.addEventListener("click", () => openSymbol(r.effectTemplate, false));
                sub.appendChild(fxBtn);
            }
            const srcBtn = document.createElement("button");
            srcBtn.className = "link-btn muted";
            srcBtn.style.fontSize = "10px";
            srcBtn.textContent = r.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + r.sourceLine;
            srcBtn.addEventListener("click", () => openLoc(r));
            sub.appendChild(srcBtn);
            left.appendChild(sub);

            const right = document.createElement("div");
            right.style.cssText = "text-align:right;white-space:nowrap;flex:0 0 auto";
            const modStr = r.damageMod !== null ? ("×" + fmtNum(r.damageMod)) : "—";
            right.innerHTML = '<span class="mod-badge ' + modBadgeClass(r.damageMod) + '">' + modStr + '</span>' +
                (effHp !== null ? ('<div class="mono muted" style="font-size:10px;margin-top:2px">' + fmtNum(effHp) + ' HP</div>') : '');

            row.appendChild(left);
            row.appendChild(right);
            container.appendChild(row);
        }
        if (filtered.length > 120) {
            const more = document.createElement("div");
            more.className = "muted";
            more.style.cssText = "font-size:10.5px;padding-top:4px";
            more.textContent = "+ " + (filtered.length - 120) + " more — narrow the filter above.";
            container.appendChild(more);
        }
    }

    function renderCellInspector() {
        if (!selectedCell) {
            detailPane.classList.add("hidden");
            detailPane.innerHTML = "";
            return;
        }
        const { att, def } = selectedCell;
        const r = ruleLookup.get(att + "::" + def) || null;
        const attInfo = DATA.attGroups[String(att)];
        const baseDmg = attInfo && attInfo.maxDamage > 0 ? attInfo.maxDamage : 0;
        const effHp = (r && r.damageMod !== null && baseDmg > 0) ? (baseDmg * r.damageMod) : null;

        detailPane.classList.remove("hidden");
        detailPane.innerHTML = "";

        const hdrWrap = document.createElement("div");
        hdrWrap.className = "detail-hdr";
        const top = document.createElement("div");
        top.style.cssText = "display:flex;justify-content:space-between;align-items:flex-start;gap:8px";
        const h = document.createElement("div");
        h.innerHTML = '<div style="font-size:13px;font-weight:600">' + escapeStr(friendlyGroupName(DATA.attGroups, att, true)) + '</div>' +
            '<div class="muted" style="font-size:11px;margin:2px 0">↓ hits</div>' +
            '<div style="font-size:13px;font-weight:600">' + escapeStr(friendlyGroupName(DATA.defGroups, def, true)) + '</div>';
        const closeBtn = document.createElement("button");
        closeBtn.className = "btn btn-sm";
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => { selectedCell = null; renderMatrix(); renderDetail(); });
        top.appendChild(h);
        top.appendChild(closeBtn);
        hdrWrap.appendChild(top);
        detailPane.appendChild(hdrWrap);

        const bodyWrap = document.createElement("div");
        bodyWrap.className = "detail-body";
        detailPane.appendChild(bodyWrap);

        const sg = document.createElement("div");
        sg.className = "stat-grid";
        const hpSummary = (r && r.damageMod === 0)
            ? "0 HP"
            : (effHp !== null
                ? (fmtNum(effHp) + " HP")
                : (r && r.damageMod > 0 ? ("×" + fmtNum(r.damageMod) + " (velocity/collision scaled)") : "0 HP / No rule"));
        sg.innerHTML =
            '<div class="stat-card"><div class="stat-k">Attacker Base Damage</div><div class="stat-v">' + fmtNum(baseDmg) + '</div></div>' +
            '<div class="stat-card"><div class="stat-k">Damage Multiplier (damageMod)</div><div class="stat-v">' + (r && r.damageMod !== null ? ("×" + fmtNum(r.damageMod)) : "— (0)") + '</div></div>' +
            '<div class="stat-card" style="grid-column:1 / -1"><div class="stat-k">Damage Dealt (Base × Multiplier)</div><div class="stat-v" style="font-size:15px">' +
            hpSummary + '</div></div>';
        bodyWrap.appendChild(sg);

        const actions = document.createElement("div");
        actions.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px";
        if (r) {
            const bSrc = document.createElement("button");
            bSrc.className = "btn btn-sm active";
            bSrc.textContent = "Open " + r.sourceFile.replace(/^bf1942\\/game\\//i, "") + ":" + r.sourceLine;
            bSrc.addEventListener("click", () => openLoc(r));
            actions.appendChild(bSrc);
            if (r.effectTemplate) {
                const bFx = document.createElement("button");
                bFx.className = "btn btn-sm";
                bFx.textContent = "Open FX: " + r.effectTemplate;
                bFx.addEventListener("click", () => openSymbol(r.effectTemplate, false));
                actions.appendChild(bFx);
            }
        }
        if (matById.has(att)) {
            const bA = document.createElement("button");
            bA.className = "btn btn-sm";
            bA.textContent = "Explore #" + att;
            bA.addEventListener("click", () => jumpToMaterial(att));
            actions.appendChild(bA);
        }
        if (matById.has(def)) {
            const bD = document.createElement("button");
            bD.className = "btn btn-sm";
            bD.textContent = "Explore #" + def;
            bD.addEventListener("click", () => jumpToMaterial(def));
            actions.appendChild(bD);
        }
        bodyWrap.appendChild(actions);

        const attUsers = getUsersForGroup(DATA.attGroups, att);
        if (attUsers.length > 0) {
            appendCollapsibleSection(bodyWrap, "cellAttUsers", "Attacker #" + att + " Used By (" + attUsers.length + ")", (secEl) => {
                const box = document.createElement("div");
                for (const u of attUsers.slice(0, 20)) {
                    const c = document.createElement("span");
                    c.className = "user-chip" + (u.role === "splash" ? " splash" : "");
                    c.textContent = u.name;
                    c.addEventListener("click", () => openLoc(u));
                    box.appendChild(c);
                }
                secEl.appendChild(box);
            });
        }

        const defUsers = getUsersForGroup(DATA.defGroups, def);
        if (defUsers.length > 0) {
            appendCollapsibleSection(bodyWrap, "cellDefUsers", "Defender #" + def + " Used By (" + defUsers.length + ")", (secEl) => {
                const box = document.createElement("div");
                for (const u of defUsers.slice(0, 20)) {
                    const c = document.createElement("span");
                    c.className = "user-chip";
                    c.textContent = u.name;
                    c.addEventListener("click", () => openLoc(u));
                    box.appendChild(c);
                }
                secEl.appendChild(box);
            });
        }
    }

    function renderMatrix() {
        const qa = mxSearchAtt.trim().toLowerCase();
        const qd = mxSearchDef.trim().toLowerCase();

        let attIds = Object.keys(DATA.attGroups).map(Number).sort((a, b) => a - b);
        let defIds = Object.keys(DATA.defGroups).map(Number).sort((a, b) => a - b);

        if (mxPreset === "combat") {
            attIds = attIds.filter((g) => groupRole(DATA.attGroups, g) === "weapon");
            defIds = defIds.filter((g) => {
                const rl = groupRole(DATA.defGroups, g);
                return rl === "armor" || rl === "world";
            });
        } else if (mxPreset === "crash") {
            attIds = attIds.filter((g) => {
                const rl = groupRole(DATA.attGroups, g);
                return rl === "terrain" || rl === "world" || rl === "armor";
            });
            defIds = defIds.filter((g) => groupRole(DATA.defGroups, g) === "armor");
        } else {
            // "all" preset: include every group that participates in at least 1 rule (no silent cutoff of high IDs!)
            attIds = attIds.filter((g) => rulesByAtt.has(g));
            defIds = defIds.filter((g) => rulesByDef.has(g));
        }

        if (qa) {
            attIds = attIds.filter((g) => {
                const hay = (friendlyGroupName(DATA.attGroups, g, true) + " " + getUsersForGroup(DATA.attGroups, g).map((u) => u.name).join(" ")).toLowerCase();
                return hay.includes(qa);
            });
        }
        if (qd) {
            defIds = defIds.filter((g) => {
                const hay = (friendlyGroupName(DATA.defGroups, g, true) + " " + getUsersForGroup(DATA.defGroups, g).map((u) => u.name).join(" ")).toLowerCase();
                return hay.includes(qd);
            });
        }
        if (mxNonZero) {
            attIds = attIds.filter((a) => defIds.some((d) => { const r = ruleLookup.get(a + "::" + d); return r && r.damageMod > 0; }));
            defIds = defIds.filter((d) => attIds.some((a) => { const r = ruleLookup.get(a + "::" + d); return r && r.damageMod > 0; }));
        }

        const MAX_A = 300, MAX_D = 300;
        const capA = attIds.slice(0, MAX_A);
        const capD = defIds.slice(0, MAX_D);

        const note = document.createElement("div");
        note.className = "muted";
        note.style.marginBottom = "6px";
        note.textContent = capA.length + "/" + attIds.length + " Attackers × " + capD.length + "/" + defIds.length +
            " Defenders (" + (mxDisplay === "hp" ? "Damage Dealt in HP = Base × Multiplier; italic ×mod = velocity/collision-scaled" : "Raw damageMod multiplier") +
            ") — click any cell to inspect or jump to .con.";

        const wrap = document.createElement("div");
        wrap.className = "heatmap-wrap";
        const tbl = document.createElement("table");
        tbl.className = "hm";
        const thead = document.createElement("thead");
        const htr = document.createElement("tr");
        htr.innerHTML = '<th>Attacker &#92; Defender</th>' + capD.map((d) => {
            const lbl = friendlyGroupName(DATA.defGroups, d, true);
            return '<th class="hm-col" title="' + escapeStr(lbl) + '"><div class="hm-col-tilt"><span>' + escapeStr(lbl.slice(0, 28)) + '</span></div></th>';
        }).join("");
        thead.appendChild(htr);
        tbl.appendChild(thead);

        const tbody = document.createElement("tbody");
        for (const a of capA) {
            const tr = document.createElement("tr");
            const rHdr = document.createElement("td");
            rHdr.className = "hm-rowhdr";
            const attLbl = friendlyGroupName(DATA.attGroups, a, true);
            const attInfo = DATA.attGroups[String(a)];
            const baseDmg = attInfo && attInfo.maxDamage > 0 ? attInfo.maxDamage : 0;
            rHdr.textContent = attLbl.slice(0, 34);
            rHdr.title = attLbl + (baseDmg > 0 ? (" (base damage: " + fmtNum(baseDmg) + ")") : " (no static base damage — collision/velocity scaled)") + " — click to explore #" + a;
            rHdr.addEventListener("click", () => jumpToMaterial(a));
            tr.appendChild(rHdr);

            for (const d of capD) {
                const td = document.createElement("td");
                td.className = "hm-cell";
                if (selectedCell && selectedCell.att === a && selectedCell.def === d) {
                    td.className += " cell-selected";
                }
                const r = ruleLookup.get(a + "::" + d);
                if (r && r.damageMod !== null) {
                    const effHp = baseDmg > 0 ? (baseDmg * r.damageMod) : null;
                    if (mxDisplay === "hp") {
                        if (r.damageMod === 0) {
                            td.className += " mod-zero";
                            td.textContent = "0";
                        } else if (effHp !== null) {
                            td.className += " " + hpBadgeClass(effHp);
                            td.textContent = fmtNum(effHp);
                        } else {
                            td.className += " hm-vel-mod " + modBadgeClass(r.damageMod);
                            td.textContent = "×" + fmtNum(r.damageMod);
                        }
                    } else {
                        td.className += " " + modBadgeClass(r.damageMod);
                        td.textContent = "×" + fmtNum(r.damageMod);
                    }
                    td.title = attLbl + " → " + friendlyGroupName(DATA.defGroups, d, true) +
                        "\\nBase: " + fmtNum(baseDmg) + " × " + fmtNum(r.damageMod) +
                        (r.damageMod === 0 ? " = 0 HP" : (effHp !== null ? (" = " + fmtNum(effHp) + " HP") : " (velocity/collision scaled)")) +
                        (r.effectTemplate ? ("\\nFX: " + r.effectTemplate) : "") +
                        "\\nSource: " + r.sourceFile + ":" + r.sourceLine;
                } else {
                    td.className += " muted";
                    td.textContent = "·";
                }
                td.addEventListener("click", () => {
                    selectedCell = { att: a, def: d };
                    renderMatrix();
                    renderDetail();
                });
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
        mainPane.classList.toggle("hm-mode", activeTab === "matrix");
        renderFilterBar();
        if (activeTab === "explorer") renderExplorer();
        else renderMatrix();
        renderDetail();
    }

    for (const b of document.querySelectorAll("button[data-tab]")) {
        b.addEventListener("click", () => {
            activeTab = b.getAttribute("data-tab") || "explorer";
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
            activeTab = "explorer";
            inspectorTab = "auto";
            roleFilter = "all";
            layerFilter = "all";
            expSearch = "";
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
