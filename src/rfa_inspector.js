"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { buildRfaUriComponents } = require("./vfs_integration");

const RFA_INSPECTOR_VIEW_TYPE = "bf1942.rfaInspector";

const TEXT_EXTENSIONS = new Set([
    ".con", ".inc", ".ssc", ".rs", ".rcm", ".txt", ".dif", ".font", ".vs", ".cfg", ".lst", ".xml", ".md", ".ini"
]);

function isTextMemberPath(memberPath) {
    const ext = path.extname(String(memberPath || "")).toLowerCase();
    return TEXT_EXTENSIONS.has(ext);
}

function classifyMemberCategory(memberPath) {
    const ext = path.extname(String(memberPath || "")).toLowerCase();
    if (ext === ".con" || ext === ".inc") return "con";
    if (ext === ".ssc") return "ssc";
    if (ext === ".rs") return "rs";
    if (ext === ".rcm") return "rcm";
    if (ext === ".dds" || ext === ".tga" || ext === ".tif") return "texture";
    if (ext === ".sm" || ext === ".tm" || ext === ".ske" || ext === ".skn" || ext === ".baf") return "mesh";
    if (ext === ".wav" || ext === ".bik") return "audio";
    return isTextMemberPath(memberPath) ? "text" : "other";
}

function formatByteSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function detectLevelNameFromEntries(entries) {
    if (!Array.isArray(entries)) return null;
    for (const e of entries) {
        const p = String((e && (e.path || e.norm)) || "").replace(/\\/g, "/");
        const m = /^bf1942\/levels\/([^/]+)\//i.exec(p);
        if (m) return m[1];
    }
    return null;
}

function listModRfaArchives(gameInstallPath, modFolder) {
    if (!gameInstallPath || !modFolder) return [];
    const modsDir = path.join(gameInstallPath, "Mods");
    const modDir = path.join(modsDir, modFolder);
    const archDir = path.join(modDir, "Archives");
    if (!fs.existsSync(archDir)) return [];

    const results = [];
    try {
        for (const e of fs.readdirSync(archDir, { withFileTypes: true })) {
            if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                results.push({ label: e.name, group: "Base Archives", fsPath: path.join(archDir, e.name) });
            }
        }
        const bfDir = path.join(archDir, "bf1942");
        if (fs.existsSync(bfDir)) {
            for (const e of fs.readdirSync(bfDir, { withFileTypes: true })) {
                if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                    results.push({ label: `bf1942/${e.name}`, group: "Game Rules", fsPath: path.join(bfDir, e.name) });
                }
            }
            const lvlsDir = path.join(bfDir, "levels");
            if (fs.existsSync(lvlsDir)) {
                for (const e of fs.readdirSync(lvlsDir, { withFileTypes: true })) {
                    if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                        results.push({ label: `levels/${e.name}`, group: "Levels", fsPath: path.join(lvlsDir, e.name) });
                    }
                }
            }
        }
    } catch (_err) {
        // ignore unreadable directories
    }
    results.sort((a, b) => a.group.localeCompare(b.group) || a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    return results;
}

function escapeHtml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function buildInspectorHtml(webview, rfaPath, payload, errorMessage, initialFilter = "") {
    const nonce = crypto.randomBytes(16).toString("hex");
    const archiveName = path.basename(rfaPath);
    const entries = (payload && Array.isArray(payload.entries)) ? payload.entries : [];
    const totalBytes = entries.reduce((sum, e) => sum + (Number(e.size) || 0), 0);
    const levelName = detectLevelNameFromEntries(entries);

    const safeData = JSON.stringify(
        entries.map((e) => ({
            p: e.path,
            s: Number(e.size) || 0,
            t: isTextMemberPath(e.path),
            c: classifyMemberCategory(e.path)
        }))
    ).replace(/</g, "\\u003c");

    const errorBlock = errorMessage
        ? `<div class="err-box"><strong>Could not read archive:</strong> ${escapeHtml(errorMessage)}<div class="hint">Run <code>BF1942: Configure Paths &amp; RFA Engine...</code> to point to your Python environment with <code>python-lzo</code> and <code>BF1942-Extraction-Readout-Scripts</code>.</div></div>`
        : "";

    const stackBtn = (payload && Number(payload.siblingStackCount) > 1)
        ? `<button id="btn-merged-stack" class="btn-secondary" title="View all ${Number(payload.siblingStackCount)} base + _00x.rfa patch layers merged in Refractor 1 VFS order">View Merged Stack (${Number(payload.siblingStackCount)} archives)</button>`
        : "";
    const navButtons = `<button id="btn-switch-archive" class="btn-secondary" title="Switch to another .rfa archive in this mod">Mod Archives...</button><button id="btn-switch-level" class="btn-secondary" title="Jump to a Merged Level VFS">Levels...</button>`;
    const levelBtn = `<div class="level-actions"><div class="btn-row">${navButtons}${stackBtn}${levelName ? `<button id="btn-check-level" class="btn-primary" title="Validate and index all templates in ${escapeHtml(levelName)}">Check &amp; Index Level (${escapeHtml(levelName)})</button>` : ""}</div><span id="check-status" class="check-status"></span></div>`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(archiveName)}</title>
<style nonce="${nonce}">
    body {
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        margin: 0;
        padding: 14px 18px 0 18px;
        height: 100vh;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        overflow: hidden;
    }
    .table-wrap {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding-bottom: 18px;
    }
    thead th {
        position: sticky;
        top: 0;
        background: var(--vscode-editor-background);
        z-index: 1;
    }
    .hdr {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        border-bottom: 1px solid var(--vscode-panel-border);
        padding-bottom: 10px;
        margin-bottom: 12px;
    }
    .title { font-size: 1.15em; font-weight: 600; }
    .meta { opacity: 0.78; font-size: 0.9em; margin-top: 2px; }
    .controls {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-bottom: 10px;
    }
    input[type="text"] {
        flex: 1 1 260px;
        padding: 5px 8px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, transparent);
        border-radius: 3px;
        outline: none;
    }
    input[type="text"]:focus { border-color: var(--vscode-focusBorder); }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip {
        padding: 3px 9px;
        border-radius: 12px;
        font-size: 0.85em;
        cursor: pointer;
        border: 1px solid var(--vscode-panel-border);
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
    }
    .chip.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
    }
    .btn-primary {
        padding: 5px 11px;
        border: none;
        border-radius: 3px;
        cursor: pointer;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-weight: 500;
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
    .btn-primary:disabled { opacity: 0.6; cursor: wait; }
    .btn-secondary {
        padding: 5px 10px;
        border: none;
        border-radius: 3px;
        cursor: pointer;
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
        font-weight: 500;
    }
    .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .btn-row { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
    .btn-secondary {
        padding: 5px 11px;
        border: none;
        border-radius: 3px;
        cursor: pointer;
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
        font-weight: 500;
    }
    .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .btn-row { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
    .level-actions { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
    .check-status { font-size: 11px; color: var(--vscode-descriptionForeground); min-height: 14px; }
    .check-status.ok { color: var(--vscode-testing-iconPassed, #73c991); }
    .check-status.warn { color: var(--vscode-editorWarning-foreground, #cca700); }
    .check-status.err { color: var(--vscode-errorForeground, #f14c4c); }
    .err-box {
        padding: 10px 12px;
        border-left: 3px solid var(--vscode-errorForeground);
        background: var(--vscode-inputValidation-errorBackground, rgba(200,50,50,0.12));
        margin-bottom: 12px;
    }
    .hint { margin-top: 6px; opacity: 0.85; font-size: 0.9em; }
    table { width: 100%; border-collapse: collapse; font-family: var(--vscode-editor-font-family); font-size: 0.92em; }
    th { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); opacity: 0.8; font-weight: 600; }
    td { padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.15)); }
    tr.clickable { cursor: pointer; }
    tr.clickable:hover { background: var(--vscode-list-hoverBackground); }
    .sz { text-align: right; white-space: nowrap; opacity: 0.78; width: 90px; }
    .badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 3px;
        font-size: 0.78em;
        margin-right: 6px;
        background: var(--vscode-badge-background);
        color: var(--vscode-badge-foreground);
    }
    .dim { opacity: 0.58; }
    .count-note { opacity: 0.75; font-size: 0.88em; margin-bottom: 6px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
    .tree-actions { display: inline-flex; align-items: center; gap: 6px; }
    .view-toggle { display: inline-flex; border: 1px solid var(--vscode-panel-border); border-radius: 3px; overflow: hidden; }
    .view-btn {
        padding: 3px 9px;
        border: none;
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
        opacity: 0.75;
        cursor: pointer;
        font-size: 0.84em;
    }
    .view-btn + .view-btn { border-left: 1px solid var(--vscode-panel-border); }
    .view-btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        opacity: 1;
        font-weight: 600;
    }
    .btn-mini {
        padding: 3px 8px;
        border: 1px solid var(--vscode-panel-border);
        border-radius: 3px;
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
        cursor: pointer;
        font-size: 0.82em;
    }
    .btn-mini:hover { background: var(--vscode-list-hoverBackground); }
    tr.folder-row {
        cursor: pointer;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        user-select: none;
    }
    tr.folder-row:hover { background: var(--vscode-list-hoverBackground); }
    .folder-cell { display: flex; align-items: center; gap: 6px; }
    .tree-chev { display: inline-block; width: 12px; font-size: 0.78em; opacity: 0.78; text-align: center; flex: 0 0 auto; }
    .folder-name { font-weight: 600; }
    .folder-meta { opacity: 0.7; font-size: 0.85em; margin-left: 6px; font-family: var(--vscode-font-family); }
    .file-cell { display: flex; align-items: center; gap: 4px; }
    tr.more-row td { text-align: center; padding: 6px; background: var(--vscode-sideBar-background, rgba(128,128,128,0.04)); }
</style>
</head>
<body>
<div class="hdr">
    <div>
        <div class="title">${escapeHtml(archiveName)}</div>
        <div class="meta">${entries.length.toLocaleString()} file(s) &middot; ${escapeHtml(formatByteSize(totalBytes))} uncompressed &middot; ${escapeHtml(rfaPath)}</div>
    </div>
    <div>${levelBtn}</div>
</div>
${errorBlock}
<div class="controls">
    <input id="filter" type="text" value="${escapeHtml(initialFilter || "")}" placeholder="Filter internal paths (e.g. Objects.con, Colt, Init, .ssc, .rs, .rcm)..." />
    <div class="chips" id="chips">
        <button class="chip active" data-cat="all">All</button>
        <button class="chip" data-cat="con">.con / .inc</button>
        <button class="chip" data-cat="ssc">.ssc</button>
        <button class="chip" data-cat="rs">.rs</button>
        <button class="chip" data-cat="rcm">.rcm</button>
        <button class="chip" data-cat="texture">Textures</button>
        <button class="chip" data-cat="mesh">Meshes</button>
        <button class="chip" data-cat="audio">Audio</button>
    </div>
    <div class="tree-actions">
        <div class="view-toggle" id="view-toggle" role="group" aria-label="View mode">
            <button class="view-btn active" data-view="tree" title="Collapsible folder tree view">Tree</button>
            <button class="view-btn" data-view="flat" title="Flat file path table">Flat</button>
        </div>
        <button class="btn-mini" id="btn-expand-all" title="Expand all folders">Expand All</button>
        <button class="btn-mini" id="btn-collapse-all" title="Collapse all folders">Collapse All</button>
    </div>
</div>
<div class="count-note"><span id="count-note"></span></div>
<div class="table-wrap" id="table-wrap">
<table>
    <thead><tr><th id="path-col-hdr">Folders &amp; Files (click text files to open, or images/WAV to preview)</th><th class="sz">Size</th></tr></thead>
    <tbody id="rows"></tbody>
</table>
</div>
<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const ALL = ${safeData};
    let activeCat = "all";
    let viewMode = "tree";
    let expandedFolders = new Set();
    let hasCustomFolderState = false;
    const expandedFolderLimits = Object.create(null);
    const PER_FOLDER_LIMIT = 200;
    const filterEl = document.getElementById("filter");
    const rowsEl = document.getElementById("rows");
    const countEl = document.getElementById("count-note");
    const tableWrap = document.getElementById("table-wrap");
    const pathColHdr = document.getElementById("path-col-hdr");
    const btnExpandAll = document.getElementById("btn-expand-all");
    const btnCollapseAll = document.getElementById("btn-collapse-all");
    const HAS_INITIAL_FILTER = ${initialFilter ? "true" : "false"};
    let savedScrollY = 0;
    let scrollSaveTimer = null;
    let isPanelHidden = false;
    let scrollLockUntil = 0;
    let lastUserScrollAt = 0;
    let lastTreeRoot = null;

    function saveUiState() {
        try {
            const prev = vscode.getState() || {};
            vscode.setState(Object.assign({}, prev, {
                scrollY: savedScrollY,
                filter: filterEl.value || "",
                activeCat,
                viewMode,
                hasCustomFolderState,
                expandedFolders: Array.from(expandedFolders)
            }));
        } catch (_e) {}
    }

    function restoreScroll() {
        if (savedScrollY > 0 && tableWrap) {
            scrollLockUntil = Date.now() + 260;
            tableWrap.scrollTop = savedScrollY;
            requestAnimationFrame(() => {
                tableWrap.scrollTop = savedScrollY;
                setTimeout(() => { tableWrap.scrollTop = savedScrollY; }, 50);
                setTimeout(() => { tableWrap.scrollTop = savedScrollY; }, 140);
            });
        }
    }

    try {
        const prev = vscode.getState();
        if (prev && typeof prev === "object") {
            if (prev.viewMode === "tree" || prev.viewMode === "flat") {
                viewMode = prev.viewMode;
            }
            if (prev.hasCustomFolderState && Array.isArray(prev.expandedFolders)) {
                hasCustomFolderState = true;
                expandedFolders = new Set(prev.expandedFolders.map((s) => String(s || "")).filter(Boolean));
            }
            if (!HAS_INITIAL_FILTER && typeof prev.filter === "string") {
                filterEl.value = prev.filter;
            }
            if (!HAS_INITIAL_FILTER && typeof prev.activeCat === "string") {
                activeCat = prev.activeCat;
                for (const el of document.querySelectorAll(".chip")) {
                    el.classList.toggle("active", (el.getAttribute("data-cat") || "all") === activeCat);
                }
            }
            if (!HAS_INITIAL_FILTER && typeof prev.scrollY === "number" && prev.scrollY > 0) {
                savedScrollY = prev.scrollY;
            }
        }
    } catch (_e) {}

    function syncViewButtons() {
        for (const vb of document.querySelectorAll(".view-btn[data-view]")) {
            vb.classList.toggle("active", vb.getAttribute("data-view") === viewMode);
        }
        const inTree = viewMode === "tree";
        if (btnExpandAll) btnExpandAll.style.display = inTree ? "" : "none";
        if (btnCollapseAll) btnCollapseAll.style.display = inTree ? "" : "none";
        if (pathColHdr) {
            pathColHdr.textContent = inTree
                ? "Folders & Files (click folder to toggle, text files to open, images/WAV to preview)"
                : "Internal VFS Path (click text files to open, or images/WAV to preview)";
        }
    }

    const markUserScroll = () => { lastUserScrollAt = Date.now(); };
    tableWrap.addEventListener("wheel", markUserScroll, { passive: true });
    tableWrap.addEventListener("pointerdown", markUserScroll, { passive: true });
    tableWrap.addEventListener("touchmove", markUserScroll, { passive: true });
    window.addEventListener("keydown", (e) => {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) {
            markUserScroll();
        }
    }, { passive: true });

    tableWrap.addEventListener("scroll", () => {
        if (isPanelHidden || document.visibilityState === "hidden" || tableWrap.clientHeight === 0) return;
        const cur = tableWrap.scrollTop || 0;
        if (Date.now() < scrollLockUntil) {
            if (cur === 0 && savedScrollY > 0) tableWrap.scrollTop = savedScrollY;
            return;
        }
        if (cur === 0 && savedScrollY > 0 && (Date.now() - lastUserScrollAt) > 350) {
            tableWrap.scrollTop = savedScrollY;
            return;
        }
        savedScrollY = cur;
        if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(saveUiState, 120);
    }, { passive: true });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            isPanelHidden = true;
        } else {
            isPanelHidden = false;
            restoreScroll();
        }
    });

    function fmtSize(n) {
        if (n < 1024) return n + " B";
        if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
        return (n / 1048576).toFixed(2) + " MB";
    }

    function buildFolderTree(items) {
        const root = { name: "", fullPath: "", dirs: new Map(), files: [], fileCount: 0, totalBytes: 0 };
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const clean = String(it.p || "").replace(/\\\\/g, "/").replace(/^\\/+|\\/+$/g, "");
            const parts = clean.split("/").filter(Boolean);
            const fileName = parts.length > 0 ? parts[parts.length - 1] : clean;
            let cur = root;
            cur.fileCount++;
            cur.totalBytes += it.s || 0;
            for (let d = 0; d < parts.length - 1; d++) {
                const seg = parts[d];
                const key = seg.toLowerCase();
                let child = cur.dirs.get(key);
                if (!child) {
                    const fp = cur.fullPath ? (cur.fullPath + "/" + seg) : seg;
                    child = { name: seg, fullPath: fp, dirs: new Map(), files: [], fileCount: 0, totalBytes: 0 };
                    cur.dirs.set(key, child);
                }
                cur = child;
                cur.fileCount++;
                cur.totalBytes += it.s || 0;
            }
            cur.files.push({ it, fileName });
        }

        function compactNode(node, isRoot) {
            const nextDirs = [];
            for (const child of node.dirs.values()) {
                let c = child;
                while (c.files.length === 0 && c.dirs.size === 1) {
                    const only = c.dirs.values().next().value;
                    c = {
                        name: c.name + "/" + only.name,
                        fullPath: only.fullPath,
                        dirs: only.dirs,
                        files: only.files,
                        fileCount: only.fileCount,
                        totalBytes: only.totalBytes
                    };
                }
                compactNode(c, false);
                nextDirs.push(c);
            }
            nextDirs.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
            node.dirList = nextDirs;
            node.files.sort((a, b) => a.fileName.toLowerCase().localeCompare(b.fileName.toLowerCase()));
        }
        compactNode(root, true);
        return root;
    }

    function collectAllFolderPaths(node, out) {
        for (const d of (node.dirList || [])) {
            out.push(d.fullPath.toLowerCase());
            collectAllFolderPaths(d, out);
        }
    }

    function makeFileRow(it, labelText, indentPx) {
        const tr = document.createElement("tr");
        const isImg = /\\.(?:dds|tga|bmp|png)$/i.test(it.p);
        const isWav = /\\.wav$/i.test(it.p);
        const isMesh = /\\.sm$/i.test(it.p);
        const isMedia = !it.t && (isImg || isWav || isMesh);
        tr.className = (it.t || isMedia) ? "clickable" : "dim";
        if (isMesh) tr.title = "Click to preview 3D StandardMesh (" + it.p + ")";
        else if (isImg) tr.title = "Click to preview image (" + it.p + ")";
        else if (isWav) tr.title = "Click to play WAV sound (" + it.p + ")";
        else tr.title = it.p;

        const td1 = document.createElement("td");
        if (indentPx > 0) td1.style.paddingLeft = indentPx + "px";
        const wrap = document.createElement("span");
        wrap.className = "file-cell";
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = it.c.toUpperCase();
        wrap.appendChild(badge);
        wrap.appendChild(document.createTextNode(labelText));
        td1.appendChild(wrap);

        const td2 = document.createElement("td");
        td2.className = "sz";
        td2.textContent = fmtSize(it.s);
        tr.appendChild(td1);
        tr.appendChild(td2);

        if (it.t) {
            tr.addEventListener("click", () => {
                savedScrollY = tableWrap.scrollTop || savedScrollY;
                scrollLockUntil = Date.now() + 700;
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
                saveUiState();
                vscode.postMessage({ type: "openMember", member: it.p });
            });
        } else if (isMedia) {
            tr.addEventListener("click", () => {
                savedScrollY = tableWrap.scrollTop || savedScrollY;
                scrollLockUntil = Date.now() + 700;
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
                saveUiState();
                vscode.postMessage({ type: "previewMember", member: it.p, kind: isMesh ? "mesh" : (isWav ? "audio" : "image") });
            });
        }
        return tr;
    }

    function render() {
        syncViewButtons();
        const q = (filterEl.value || "").trim().toLowerCase();
        const terms = q ? q.split(/\\s+/) : [];
        const matched = [];
        for (let i = 0; i < ALL.length; i++) {
            const it = ALL[i];
            if (activeCat !== "all" && it.c !== activeCat) continue;
            const low = it.p.toLowerCase();
            let ok = true;
            for (let j = 0; j < terms.length; j++) {
                if (low.indexOf(terms[j]) === -1) { ok = false; break; }
            }
            if (ok) matched.push(it);
        }

        rowsEl.innerHTML = "";
        const frag = document.createDocumentFragment();

        if (viewMode === "flat") {
            const limit = 500;
            const shown = matched.slice(0, limit);
            countEl.textContent = matched.length > limit
                ? "Showing first " + limit + " of " + matched.length.toLocaleString() + " matching files — type to narrow or switch to Tree."
                : "Showing " + matched.length.toLocaleString() + " of " + ALL.length.toLocaleString() + " files.";
            for (const it of shown) {
                frag.appendChild(makeFileRow(it, it.p, 0));
            }
            rowsEl.appendChild(frag);
            return;
        }

        const root = buildFolderTree(matched);
        lastTreeRoot = root;
        const autoExpandAll = Boolean(q) || matched.length <= 35;

        // First render with no saved folder state: open single compacted root wrapper (e.g. bf1942/levels/MapName)
        if (!hasCustomFolderState && !autoExpandAll && root.files.length === 0 && root.dirList.length === 1) {
            expandedFolders.add(root.dirList[0].fullPath.toLowerCase());
        }

        countEl.textContent = "Showing " + matched.length.toLocaleString() + " of " + ALL.length.toLocaleString() + " files in collapsible folder tree.";

        function renderNode(node, depth) {
            for (const dir of node.dirList) {
                const key = dir.fullPath.toLowerCase();
                const isOpen = autoExpandAll || expandedFolders.has(key);
                const tr = document.createElement("tr");
                tr.className = "folder-row";
                const td1 = document.createElement("td");
                td1.style.paddingLeft = (8 + depth * 18) + "px";
                const box = document.createElement("span");
                box.className = "folder-cell";
                const chev = document.createElement("span");
                chev.className = "tree-chev";
                chev.textContent = isOpen ? "▼" : "▶";
                const ico = document.createElement("span");
                ico.textContent = isOpen ? "📂" : "📁";
                const nameEl = document.createElement("span");
                nameEl.className = "folder-name";
                nameEl.textContent = dir.name;
                const metaEl = document.createElement("span");
                metaEl.className = "folder-meta";
                metaEl.textContent = "(" + dir.fileCount.toLocaleString() + (dir.fileCount === 1 ? " file)" : " files)");
                box.appendChild(chev);
                box.appendChild(ico);
                box.appendChild(nameEl);
                box.appendChild(metaEl);
                td1.appendChild(box);

                const td2 = document.createElement("td");
                td2.className = "sz";
                td2.textContent = fmtSize(dir.totalBytes);

                tr.appendChild(td1);
                tr.appendChild(td2);
                tr.addEventListener("click", () => {
                    hasCustomFolderState = true;
                    if (expandedFolders.has(key)) expandedFolders.delete(key);
                    else expandedFolders.add(key);
                    savedScrollY = tableWrap.scrollTop || savedScrollY;
                    render();
                    tableWrap.scrollTop = savedScrollY;
                    saveUiState();
                });
                frag.appendChild(tr);

                if (isOpen) {
                    renderNode(dir, depth + 1);
                }
            }

            const folderKey = (node.fullPath || "__root__").toLowerCase();
            const lim = expandedFolderLimits[folderKey] ? node.files.length : PER_FOLDER_LIMIT;
            const visibleFiles = node.files.slice(0, lim);
            const fileIndent = 24 + depth * 18;
            for (const f of visibleFiles) {
                frag.appendChild(makeFileRow(f.it, f.fileName, fileIndent));
            }
            if (node.files.length > lim) {
                const moreTr = document.createElement("tr");
                moreTr.className = "more-row";
                const moreTd = document.createElement("td");
                moreTd.colSpan = 2;
                const moreBtn = document.createElement("button");
                moreBtn.className = "btn-mini";
                moreBtn.textContent = "Show all " + node.files.length.toLocaleString() + " files in " + (node.name || "root") + " (+" + (node.files.length - lim).toLocaleString() + " more)";
                moreBtn.addEventListener("click", () => {
                    expandedFolderLimits[folderKey] = true;
                    savedScrollY = tableWrap.scrollTop || savedScrollY;
                    render();
                    tableWrap.scrollTop = savedScrollY;
                });
                moreTd.appendChild(moreBtn);
                moreTr.appendChild(moreTd);
                frag.appendChild(moreTr);
            }
        }

        renderNode(root, 0);
        rowsEl.appendChild(frag);
    }

    document.getElementById("view-toggle").addEventListener("click", (ev) => {
        const btn = ev.target.closest(".view-btn[data-view]");
        if (!btn) return;
        const next = btn.getAttribute("data-view");
        if (next === "tree" || next === "flat") {
            viewMode = next;
            savedScrollY = 0;
            render();
            tableWrap.scrollTop = 0;
            saveUiState();
        }
    });
    if (btnExpandAll) {
        btnExpandAll.addEventListener("click", () => {
            if (!lastTreeRoot) return;
            hasCustomFolderState = true;
            const allPaths = [];
            collectAllFolderPaths(lastTreeRoot, allPaths);
            expandedFolders = new Set(allPaths);
            render();
            saveUiState();
        });
    }
    if (btnCollapseAll) {
        btnCollapseAll.addEventListener("click", () => {
            hasCustomFolderState = true;
            expandedFolders.clear();
            savedScrollY = 0;
            render();
            tableWrap.scrollTop = 0;
            saveUiState();
        });
    }

    document.getElementById("chips").addEventListener("click", (e) => {
        const btn = e.target.closest(".chip");
        if (!btn) return;
        for (const el of document.querySelectorAll(".chip")) el.classList.remove("active");
        btn.classList.add("active");
        activeCat = btn.getAttribute("data-cat") || "all";
        savedScrollY = 0;
        render();
        tableWrap.scrollTop = 0;
        saveUiState();
    });
    filterEl.addEventListener("input", () => {
        savedScrollY = 0;
        render();
        tableWrap.scrollTop = 0;
        saveUiState();
    });
    window.addEventListener("message", (ev) => {
        const m = ev.data;
        if (m && m.type === "setFilter" && typeof m.value === "string") {
            filterEl.value = m.value;
            savedScrollY = 0;
            render();
            tableWrap.scrollTop = 0;
            saveUiState();
        } else if (m && m.type === "panelHidden") {
            isPanelHidden = true;
            if (tableWrap.scrollTop > 0) {
                savedScrollY = tableWrap.scrollTop;
                saveUiState();
            }
        } else if (m && m.type === "restoreScroll") {
            isPanelHidden = false;
            restoreScroll();
        }
    });

    const switchArchiveBtn = document.getElementById("btn-switch-archive");
    if (switchArchiveBtn) {
        switchArchiveBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "switchModArchive" });
        });
    }
    const switchLevelBtn = document.getElementById("btn-switch-level");
    if (switchLevelBtn) {
        switchLevelBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "switchLevel" });
        });
    }
    const stackBtn = document.getElementById("btn-merged-stack");
    if (stackBtn) {
        stackBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "openMergedStack" });
        });
    }
    const checkBtn = document.getElementById("btn-check-level");
    const checkStatus = document.getElementById("check-status");
    const defaultCheckLabel = checkBtn ? checkBtn.textContent : "";
    if (checkBtn) {
        checkBtn.addEventListener("click", () => {
            checkBtn.disabled = true;
            checkBtn.textContent = "Checking & Indexing...";
            if (checkStatus) {
                checkStatus.className = "check-status";
                checkStatus.textContent = "Running validator against mod VFS...";
            }
            vscode.postMessage({ type: "checkLevel" });
        });
    }
    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (!msg || msg.type !== "checkDone" || !checkBtn) return;
        checkBtn.disabled = false;
        checkBtn.textContent = defaultCheckLabel;
        if (!checkStatus) return;
        if (!msg.ok) {
            checkStatus.className = "check-status err";
            checkStatus.textContent = msg.error || "Check failed (see Output channel).";
            return;
        }
        const errs = Number(msg.errors) || 0;
        const warns = Number(msg.warnings) || 0;
        checkStatus.className = errs > 0 ? "check-status err" : (warns > 0 ? "check-status warn" : "check-status ok");
        checkStatus.textContent = "Done: " + errs + " error(s), " + warns + " warning(s) — open any .con below to view squigglies.";
    });
    render();
    restoreScroll();
</script>
</body>
</html>`;
}

function findSiblingRfaStack(dirPath, baseStem) {
    if (!dirPath || !baseStem || !fs.existsSync(dirPath)) return [];
    const want = baseStem.toLowerCase();
    const rePatch = /^(.*?)(?:_(\d{1,4}))?$/;
    const found = [];
    try {
        for (const e of fs.readdirSync(dirPath, { withFileTypes: true })) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
            const stem = e.name.slice(0, -4);
            const m = rePatch.exec(stem);
            const base = (m && m[2] !== undefined && m[1]) ? m[1] : stem;
            const num = (m && m[2] !== undefined && m[1]) ? Number(m[2]) : -1;
            if (base.toLowerCase() === want) {
                found.push({ fsPath: path.join(dirPath, e.name), num, name: e.name.toLowerCase() });
            }
        }
    } catch (_err) {
        return [];
    }
    found.sort((a, b) => (a.num - b.num) || a.name.localeCompare(b.name));
    return found.map((x) => x.fsPath);
}

function listMergedLevelsForMod(gameInstallPath, modFolder, cascade) {
    if (!gameInstallPath || !modFolder) return [];
    const modsDir = path.join(gameInstallPath, "Mods");
    const orderedMods = Array.isArray(cascade) && cascade.length > 0 ? cascade : [modFolder];
    const rePatch = /^(.*?)(?:_(\d{1,4}))?$/;
    const targetLower = modFolder.toLowerCase();

    // First collect all level stems present in the target mod (or all cascade mods if target is bf1942)
    const byLevel = new Map();
    const inTargetMod = new Set();

    for (const mname of orderedMods) {
        const lvlsDir = path.join(modsDir, mname, "Archives", "bf1942", "levels");
        if (!fs.existsSync(lvlsDir)) continue;
        let files = [];
        try {
            files = fs.readdirSync(lvlsDir, { withFileTypes: true })
                .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".rfa"))
                .map((e) => e.name);
        } catch (_err) {
            continue;
        }
        // Sort base before _000, _001, ...
        files.sort((a, b) => {
            const sa = a.slice(0, -4);
            const sb = b.slice(0, -4);
            const ma = rePatch.exec(sa);
            const mb = rePatch.exec(sb);
            const na = (ma && ma[2] !== undefined && ma[1]) ? Number(ma[2]) : -1;
            const nb = (mb && mb[2] !== undefined && mb[1]) ? Number(mb[2]) : -1;
            return (na - nb) || a.toLowerCase().localeCompare(b.toLowerCase());
        });

        for (const fname of files) {
            const stem = fname.slice(0, -4);
            const m = rePatch.exec(stem);
            const base = (m && m[2] !== undefined && m[1]) ? m[1] : stem;
            const key = base.toLowerCase();
            if (mname.toLowerCase() === targetLower) inTargetMod.add(key);
            if (!byLevel.has(key)) {
                byLevel.set(key, { name: base, archiveLabels: [] });
            }
            const rec = byLevel.get(key);
            if (mname.toLowerCase() === targetLower) rec.name = base;
            const label = orderedMods.length > 1 ? `${mname}/${fname}` : fname;
            rec.archiveLabels.push(label);
        }
    }

    const results = [];
    for (const [key, rec] of byLevel.entries()) {
        if (inTargetMod.size > 0 && !inTargetMod.has(key)) continue;
        results.push({
            name: rec.name,
            archiveCount: rec.archiveLabels.length,
            archiveLabels: rec.archiveLabels
        });
    }
    results.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return results;
}

function buildMergedStackHtml(levelName, modName, payload, errorMessage, initialFilter = "") {
    const nonce = crypto.randomBytes(16).toString("hex");
    const archives = (payload && Array.isArray(payload.archives)) ? payload.archives : [];
    const entries = (payload && Array.isArray(payload.entries)) ? payload.entries : [];
    const totalBytes = entries.reduce((sum, e) => sum + (Number(e.size) || 0), 0);
    const patchedCount = Number((payload && payload.patched_files) || 0);
    const overriddenCount = Number((payload && payload.overridden_files) || 0);
    const multipleMods = new Set(archives.map((a) => (a.mod || "").toLowerCase()).filter(Boolean)).size > 1;

    const stackChain = archives.map((a, idx) => {
        const prefix = multipleMods && a.mod ? `${a.mod}/` : "";
        const cls = idx === 0 ? "layer-pill base" : "layer-pill patch";
        return `<span class="${cls}" title="${escapeHtml(a.path)} (${a.file_count} files)">${escapeHtml(prefix + a.name)}</span>`;
    }).join('<span class="arrow">&rarr;</span>');

    const safeData = JSON.stringify(
        entries.map((e) => {
            const shortPath = String(e.path || "").replace(/^bf1942\/levels\/[^/]+\//i, "");
            return {
                p: e.path,
                sp: shortPath,
                s: Number(e.size) || 0,
                t: isTextMemberPath(e.path),
                c: classifyMemberCategory(e.path),
                wr: e.winner_rfa || "",
                wrp: e.winner_rfa_path || "",
                wm: e.winner_mod || "",
                pat: Boolean(e.is_patched),
                ov: Boolean(e.overrides),
                br: e.base_rfa || "",
                brp: e.base_rfa_path || "",
                bm: e.base_member || ""
            };
        })
    ).replace(/</g, "\\u003c");

    const errorBlock = errorMessage
        ? `<div class="err-box"><strong>Could not merge archive stack:</strong> ${escapeHtml(errorMessage)}</div>`
        : "";

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Merged Level VFS: ${escapeHtml(levelName)}</title>
<style nonce="${nonce}">
    body {
        font-family: var(--vscode-font-family);
        font-size: var(--vscode-font-size);
        color: var(--vscode-foreground);
        background: var(--vscode-editor-background);
        margin: 0;
        padding: 14px 18px 0 18px;
        height: 100vh;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        overflow: hidden;
    }
    .table-wrap {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding-bottom: 18px;
    }
    thead th {
        position: sticky;
        top: 0;
        background: var(--vscode-editor-background);
        z-index: 1;
    }
    .hdr {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        border-bottom: 1px solid var(--vscode-panel-border);
        padding-bottom: 12px;
        margin-bottom: 12px;
    }
    .title { font-size: 1.2em; font-weight: 600; }
    .meta { opacity: 0.8; font-size: 0.9em; margin-top: 3px; }
    .chain { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
    .layer-pill {
        padding: 2px 8px;
        border-radius: 4px;
        font-family: var(--vscode-editor-font-family);
        font-size: 0.85em;
        border: 1px solid var(--vscode-panel-border);
    }
    .layer-pill.base { background: var(--vscode-editorWidget-background); opacity: 0.9; }
    .layer-pill.patch {
        background: rgba(210, 153, 34, 0.16);
        border-color: rgba(210, 153, 34, 0.45);
        color: var(--vscode-editorWarning-foreground, #d29922);
        font-weight: 600;
    }
    .arrow { opacity: 0.55; font-weight: 600; }
    .controls { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
    input[type="text"] {
        flex: 1 1 260px;
        padding: 5px 8px;
        background: var(--vscode-input-background);
        color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, transparent);
        border-radius: 3px;
        outline: none;
    }
    input[type="text"]:focus { border-color: var(--vscode-focusBorder); }
    .chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .chip {
        padding: 3px 9px;
        border-radius: 12px;
        font-size: 0.85em;
        cursor: pointer;
        border: 1px solid var(--vscode-panel-border);
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
    }
    .chip.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        border-color: var(--vscode-button-background);
    }
    .chip-patch { border-color: rgba(210, 153, 34, 0.45); color: var(--vscode-editorWarning-foreground, #d29922); }
    .btn-primary {
        padding: 5px 11px;
        border: none;
        border-radius: 3px;
        cursor: pointer;
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        font-weight: 500;
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
    .btn-primary:disabled { opacity: 0.6; cursor: wait; }
    .btn-secondary {
        padding: 5px 10px;
        border: none;
        border-radius: 3px;
        cursor: pointer;
        background: var(--vscode-button-secondaryBackground);
        color: var(--vscode-button-secondaryForeground);
        font-weight: 500;
    }
    .btn-secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .btn-row { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
    .btn-diff {
        padding: 2px 7px;
        border: 1px solid rgba(210, 153, 34, 0.45);
        border-radius: 3px;
        cursor: pointer;
        background: rgba(210, 153, 34, 0.14);
        color: var(--vscode-editorWarning-foreground, #d29922);
        font-size: 0.8em;
        white-space: nowrap;
    }
    .btn-diff:hover { background: rgba(210, 153, 34, 0.28); }
    .level-actions { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
    .check-status { font-size: 11px; color: var(--vscode-descriptionForeground); min-height: 14px; }
    .check-status.ok { color: var(--vscode-testing-iconPassed, #73c991); }
    .check-status.warn { color: var(--vscode-editorWarning-foreground, #cca700); }
    .check-status.err { color: var(--vscode-errorForeground, #f14c4c); }
    .err-box {
        padding: 10px 12px;
        border-left: 3px solid var(--vscode-errorForeground);
        background: var(--vscode-inputValidation-errorBackground, rgba(200,50,50,0.12));
        margin-bottom: 12px;
    }
    .count-note { opacity: 0.75; font-size: 0.88em; margin-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; font-family: var(--vscode-editor-font-family); font-size: 0.91em; }
    th { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--vscode-panel-border); opacity: 0.8; font-weight: 600; }
    td { padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.15)); vertical-align: middle; }
    tr.clickable { cursor: pointer; }
    tr.clickable:hover { background: var(--vscode-list-hoverBackground); }
    .sz { text-align: right; white-space: nowrap; opacity: 0.78; width: 85px; }
    .src-col { white-space: nowrap; width: 1%; }
    .diff-col { white-space: nowrap; width: 1%; text-align: right; }
    .win-badge {
        display: inline-block;
        padding: 1px 6px;
        border-radius: 3px;
        font-size: 0.8em;
        background: var(--vscode-badge-background);
        color: var(--vscode-badge-foreground);
        opacity: 0.78;
    }
    .win-badge.patched {
        background: rgba(210, 153, 34, 0.18);
        color: var(--vscode-editorWarning-foreground, #d29922);
        border: 1px solid rgba(210, 153, 34, 0.4);
        opacity: 1;
        font-weight: 600;
    }
    .win-badge.added-patch {
        background: rgba(63, 185, 80, 0.16);
        color: var(--vscode-testing-iconPassed, #3fb950);
        border: 1px solid rgba(63, 185, 80, 0.4);
        opacity: 1;
        font-weight: 600;
    }
    .dim { opacity: 0.58; }
    .tree-actions { display: inline-flex; align-items: center; gap: 6px; }
    .view-toggle { display: inline-flex; border: 1px solid var(--vscode-panel-border); border-radius: 3px; overflow: hidden; }
    .view-btn {
        padding: 3px 9px;
        border: none;
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
        opacity: 0.75;
        cursor: pointer;
        font-size: 0.84em;
    }
    .view-btn + .view-btn { border-left: 1px solid var(--vscode-panel-border); }
    .view-btn.active {
        background: var(--vscode-button-background);
        color: var(--vscode-button-foreground);
        opacity: 1;
        font-weight: 600;
    }
    .btn-mini {
        padding: 3px 8px;
        border: 1px solid var(--vscode-panel-border);
        border-radius: 3px;
        background: var(--vscode-editorWidget-background);
        color: var(--vscode-foreground);
        cursor: pointer;
        font-size: 0.82em;
    }
    .btn-mini:hover { background: var(--vscode-list-hoverBackground); }
    tr.folder-row {
        cursor: pointer;
        background: var(--vscode-sideBar-background, rgba(128,128,128,0.06));
        user-select: none;
    }
    tr.folder-row:hover { background: var(--vscode-list-hoverBackground); }
    .folder-cell { display: flex; align-items: center; gap: 6px; }
    .tree-chev { display: inline-block; width: 12px; font-size: 0.78em; opacity: 0.78; text-align: center; flex: 0 0 auto; }
    .folder-name { font-weight: 600; }
    .folder-meta { opacity: 0.7; font-size: 0.85em; margin-left: 6px; font-family: var(--vscode-font-family); }
    tr.more-row td { text-align: center; padding: 6px; background: var(--vscode-sideBar-background, rgba(128,128,128,0.04)); }
</style>
</head>
<body>
<div class="hdr">
    <div>
        <div class="title">Merged Level VFS: ${escapeHtml(levelName)} <span style="opacity:0.65;font-weight:400;">(${escapeHtml(modName)})</span></div>
        <div class="meta">${entries.length.toLocaleString()} unique file(s) &middot; ${escapeHtml(formatByteSize(totalBytes))} uncompressed &middot; ${archives.length} archive layer(s)${patchedCount > 0 ? ` &middot; ${patchedCount} patched (${overriddenCount} override base)` : ""}</div>
        <div class="chain">${stackChain}</div>
    </div>
    <div class="level-actions">
        <div class="btn-row">
            <button id="btn-switch-level" class="btn-secondary" title="Jump to another level in this mod">Switch Level...</button>
            <button id="btn-switch-archive" class="btn-secondary" title="Browse mod .rfa archives (Objects, Texture, StandardMesh, Sound, Menu...)">Mod Archives...</button>
            <button id="btn-check-level" class="btn-primary">Check &amp; Index Level (${escapeHtml(levelName)})</button>
        </div>
        <span id="check-status" class="check-status"></span>
    </div>
</div>
${errorBlock}
<div class="controls">
    <input id="filter" type="text" value="${escapeHtml(initialFilter || "")}" placeholder="Filter level files (e.g. Init.con, ObjectSpawns, Conquest/, .rcm, .dds)..." />
    <div class="chips" id="chips">
        <button class="chip active" data-cat="all">All</button>
        ${patchedCount > 0 ? `<button class="chip chip-patch" data-cat="patched">Patched Only (${patchedCount})</button>` : ""}
        <button class="chip" data-cat="con">.con / .inc</button>
        <button class="chip" data-cat="ssc">.ssc</button>
        <button class="chip" data-cat="rs">.rs</button>
        <button class="chip" data-cat="rcm">.rcm</button>
        <button class="chip" data-cat="texture">Textures</button>
        <button class="chip" data-cat="mesh">Meshes</button>
        <button class="chip" data-cat="audio">Audio</button>
    </div>
    <div class="tree-actions">
        <div class="view-toggle" id="view-toggle" role="group" aria-label="View mode">
            <button class="view-btn active" data-view="tree" title="Collapsible folder tree view">Tree</button>
            <button class="view-btn" data-view="flat" title="Flat file path table">Flat</button>
        </div>
        <button class="btn-mini" id="btn-expand-all" title="Expand all folders">Expand All</button>
        <button class="btn-mini" id="btn-collapse-all" title="Collapse all folders">Collapse All</button>
    </div>
</div>
<div class="count-note" id="count-note"></div>
<div class="table-wrap" id="table-wrap">
<table>
    <thead><tr><th id="path-col-hdr">Folders &amp; Files (click folder to toggle, text files to open, images/WAV to preview)</th><th>Winning Archive</th><th></th><th class="sz">Size</th></tr></thead>
    <tbody id="rows"></tbody>
</table>
</div>
<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const ALL = ${safeData};
    const MULTI_MODS = ${multipleMods ? "true" : "false"};
    const HAS_INITIAL_FILTER = ${initialFilter ? "true" : "false"};
    let activeCat = "all";
    let viewMode = "tree";
    let expandedFolders = new Set();
    let hasCustomFolderState = false;
    const expandedFolderLimits = Object.create(null);
    const PER_FOLDER_LIMIT = 200;
    const filterEl = document.getElementById("filter");
    const rowsEl = document.getElementById("rows");
    const countEl = document.getElementById("count-note");
    const tableWrap = document.getElementById("table-wrap");
    const pathColHdr = document.getElementById("path-col-hdr");
    const btnExpandAll = document.getElementById("btn-expand-all");
    const btnCollapseAll = document.getElementById("btn-collapse-all");
    let savedScrollY = 0;
    let scrollSaveTimer = null;
    let isPanelHidden = false;
    let scrollLockUntil = 0;
    let lastUserScrollAt = 0;
    let lastTreeRoot = null;

    function saveUiState(extra) {
        try {
            const prev = vscode.getState() || {};
            vscode.setState(Object.assign({}, prev, {
                scrollY: savedScrollY,
                filter: filterEl.value || "",
                activeCat,
                viewMode,
                hasCustomFolderState,
                expandedFolders: Array.from(expandedFolders)
            }, extra || {}));
        } catch (_e) {}
    }

    function restoreScroll() {
        if (savedScrollY > 0 && tableWrap) {
            scrollLockUntil = Date.now() + 260;
            tableWrap.scrollTop = savedScrollY;
            requestAnimationFrame(() => {
                tableWrap.scrollTop = savedScrollY;
                setTimeout(() => { tableWrap.scrollTop = savedScrollY; }, 50);
                setTimeout(() => { tableWrap.scrollTop = savedScrollY; }, 140);
            });
        }
    }

    try {
        const prev = vscode.getState();
        if (prev && typeof prev === "object") {
            if (prev.viewMode === "tree" || prev.viewMode === "flat") {
                viewMode = prev.viewMode;
            }
            if (prev.hasCustomFolderState && Array.isArray(prev.expandedFolders)) {
                hasCustomFolderState = true;
                expandedFolders = new Set(prev.expandedFolders.map((s) => String(s || "")).filter(Boolean));
            }
            if (!HAS_INITIAL_FILTER && typeof prev.filter === "string") {
                filterEl.value = prev.filter;
            }
            if (!HAS_INITIAL_FILTER && typeof prev.activeCat === "string") {
                activeCat = prev.activeCat;
                for (const el of document.querySelectorAll(".chip")) {
                    el.classList.toggle("active", (el.getAttribute("data-cat") || "all") === activeCat);
                }
            }
            if (!HAS_INITIAL_FILTER && typeof prev.scrollY === "number" && prev.scrollY > 0) {
                savedScrollY = prev.scrollY;
            }
        }
    } catch (_e) {}

    function syncViewButtons() {
        for (const vb of document.querySelectorAll(".view-btn[data-view]")) {
            vb.classList.toggle("active", vb.getAttribute("data-view") === viewMode);
        }
        const inTree = viewMode === "tree";
        if (btnExpandAll) btnExpandAll.style.display = inTree ? "" : "none";
        if (btnCollapseAll) btnCollapseAll.style.display = inTree ? "" : "none";
        if (pathColHdr) {
            pathColHdr.textContent = inTree
                ? "Folders & Files (click folder to toggle, text files to open, images/WAV to preview)"
                : "Level Path (click text files to open, or images/WAV to preview)";
        }
    }

    const markUserScroll = () => { lastUserScrollAt = Date.now(); };
    tableWrap.addEventListener("wheel", markUserScroll, { passive: true });
    tableWrap.addEventListener("pointerdown", markUserScroll, { passive: true });
    tableWrap.addEventListener("touchmove", markUserScroll, { passive: true });
    window.addEventListener("keydown", (e) => {
        if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) {
            markUserScroll();
        }
    }, { passive: true });

    tableWrap.addEventListener("scroll", () => {
        if (isPanelHidden || document.visibilityState === "hidden" || tableWrap.clientHeight === 0) return;
        const cur = tableWrap.scrollTop || 0;
        if (Date.now() < scrollLockUntil) {
            if (cur === 0 && savedScrollY > 0) tableWrap.scrollTop = savedScrollY;
            return;
        }
        if (cur === 0 && savedScrollY > 0 && (Date.now() - lastUserScrollAt) > 350) {
            tableWrap.scrollTop = savedScrollY;
            return;
        }
        savedScrollY = cur;
        if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
        scrollSaveTimer = setTimeout(() => saveUiState(), 120);
    }, { passive: true });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            isPanelHidden = true;
        } else {
            isPanelHidden = false;
            restoreScroll();
        }
    });

    window.addEventListener("message", (ev) => {
        const m = ev.data;
        if (m && m.type === "persistState" && m.state) {
            saveUiState(m.state);
        } else if (m && m.type === "setFilter" && typeof m.value === "string") {
            filterEl.value = m.value;
            savedScrollY = 0;
            render();
            tableWrap.scrollTop = 0;
            saveUiState({ initialFilter: m.value });
        } else if (m && m.type === "panelHidden") {
            isPanelHidden = true;
            if (tableWrap.scrollTop > 0) {
                savedScrollY = tableWrap.scrollTop;
                saveUiState();
            }
        } else if (m && m.type === "restoreScroll") {
            isPanelHidden = false;
            restoreScroll();
        }
    });
    vscode.postMessage({ type: "ready" });

    function fmtSize(n) {
        if (n < 1024) return n + " B";
        if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
        return (n / 1048576).toFixed(2) + " MB";
    }

    function buildMergedFolderTree(items) {
        const root = { name: "", fullPath: "", dirs: new Map(), files: [], fileCount: 0, totalBytes: 0, patchedCount: 0 };
        for (let i = 0; i < items.length; i++) {
            const e = items[i];
            const clean = String(e.sp || e.p || "").replace(/\\\\/g, "/").replace(/^\\/+|\\/+$/g, "");
            const parts = clean.split("/").filter(Boolean);
            const fileName = parts.length > 0 ? parts[parts.length - 1] : clean;
            let cur = root;
            cur.fileCount++;
            cur.totalBytes += e.s || 0;
            if (e.pat) cur.patchedCount++;
            for (let d = 0; d < parts.length - 1; d++) {
                const seg = parts[d];
                const key = seg.toLowerCase();
                let child = cur.dirs.get(key);
                if (!child) {
                    const fp = cur.fullPath ? (cur.fullPath + "/" + seg) : seg;
                    child = { name: seg, fullPath: fp, dirs: new Map(), files: [], fileCount: 0, totalBytes: 0, patchedCount: 0 };
                    cur.dirs.set(key, child);
                }
                cur = child;
                cur.fileCount++;
                cur.totalBytes += e.s || 0;
                if (e.pat) cur.patchedCount++;
            }
            cur.files.push({ e, fileName });
        }

        function compactNode(node) {
            const nextDirs = [];
            for (const child of node.dirs.values()) {
                let c = child;
                while (c.files.length === 0 && c.dirs.size === 1) {
                    const only = c.dirs.values().next().value;
                    c = {
                        name: c.name + "/" + only.name,
                        fullPath: only.fullPath,
                        dirs: only.dirs,
                        files: only.files,
                        fileCount: only.fileCount,
                        totalBytes: only.totalBytes,
                        patchedCount: only.patchedCount
                    };
                }
                compactNode(c);
                nextDirs.push(c);
            }
            nextDirs.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
            node.dirList = nextDirs;
            node.files.sort((a, b) => a.fileName.toLowerCase().localeCompare(b.fileName.toLowerCase()));
        }
        compactNode(root);
        return root;
    }

    function collectAllFolderPaths(node, out) {
        for (const d of (node.dirList || [])) {
            out.push(d.fullPath.toLowerCase());
            collectAllFolderPaths(d, out);
        }
    }

    function makeMergedFileRow(e, labelText, indentPx) {
        const tr = document.createElement("tr");
        const isImg = /\\.(?:dds|tga|bmp|png)$/i.test(e.p);
        const isWav = /\\.wav$/i.test(e.p);
        const isMesh = /\\.sm$/i.test(e.p);
        const isMedia = !e.t && (isImg || isWav || isMesh);
        if (e.t) {
            tr.className = "clickable";
            tr.title = "Open winning VFS version from " + e.wr + " (" + e.p + ")";
            tr.addEventListener("click", () => {
                savedScrollY = tableWrap.scrollTop || savedScrollY;
                scrollLockUntil = Date.now() + 700;
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
                saveUiState();
                vscode.postMessage({ type: "openMember", rfaPath: e.wrp, rfaName: e.wr, member: e.p });
            });
        } else if (isMedia) {
            tr.className = "clickable";
            tr.title = (isMesh ? "Preview 3D mesh from " : (isWav ? "Play WAV sound from " : "Preview image from ")) + e.wr + " (" + e.p + ")";
            tr.addEventListener("click", () => {
                savedScrollY = tableWrap.scrollTop || savedScrollY;
                scrollLockUntil = Date.now() + 700;
                if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
                saveUiState();
                vscode.postMessage({ type: "previewMember", rfaPath: e.wrp, rfaName: e.wr, member: e.p, kind: isMesh ? "mesh" : (isWav ? "audio" : "image") });
            });
        } else {
            tr.className = "dim";
            tr.title = "Binary asset in " + e.wr + " (" + e.p + ")";
        }

        const tdPath = document.createElement("td");
        if (indentPx > 0) tdPath.style.paddingLeft = indentPx + "px";
        tdPath.textContent = labelText;
        tr.appendChild(tdPath);

        const tdSrc = document.createElement("td");
        tdSrc.className = "src-col";
        const badge = document.createElement("span");
        badge.className = "win-badge" + (e.ov ? " patched" : (e.pat ? " added-patch" : ""));
        const modPrefix = (MULTI_MODS && e.wm) ? (e.wm + "/") : "";
        badge.textContent = modPrefix + e.wr + (e.ov ? " (override)" : (e.pat ? " (new)" : ""));
        tdSrc.appendChild(badge);
        tr.appendChild(tdSrc);

        const tdDiff = document.createElement("td");
        tdDiff.className = "diff-col";
        if (e.ov && e.t && e.brp) {
            const btn = document.createElement("button");
            btn.className = "btn-diff";
            btn.textContent = "Compare vs " + e.br;
            btn.title = "Side-by-side diff: " + e.br + " <-> " + e.wr;
            btn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                vscode.postMessage({
                    type: "compareBase",
                    rfaPath: e.wrp,
                    rfaName: e.wr,
                    member: e.p,
                    baseRfaPath: e.brp,
                    baseRfaName: e.br,
                    baseMember: e.bm
                });
            });
            tdDiff.appendChild(btn);
        }
        tr.appendChild(tdDiff);

        const tdSz = document.createElement("td");
        tdSz.className = "sz";
        tdSz.textContent = fmtSize(e.s);
        tr.appendChild(tdSz);

        return tr;
    }

    function render() {
        syncViewButtons();
        const q = (filterEl.value || "").trim().toLowerCase();
        const filtered = [];
        for (let i = 0; i < ALL.length; i++) {
            const e = ALL[i];
            if (activeCat === "patched") {
                if (!e.pat) continue;
            } else if (activeCat !== "all" && e.c !== activeCat) {
                continue;
            }
            if (q && e.sp.toLowerCase().indexOf(q) === -1 && e.p.toLowerCase().indexOf(q) === -1 && e.wr.toLowerCase().indexOf(q) === -1) {
                continue;
            }
            filtered.push(e);
        }

        rowsEl.innerHTML = "";
        const frag = document.createDocumentFragment();

        if (viewMode === "flat") {
            const limit = 800;
            const shown = filtered.slice(0, limit);
            countEl.textContent = filtered.length > limit
                ? ("Showing first " + limit + " of " + filtered.length.toLocaleString() + " matching files — refine search or switch to Tree.")
                : ("Showing " + filtered.length.toLocaleString() + " of " + ALL.length.toLocaleString() + " merged VFS files.");
            for (const e of shown) {
                frag.appendChild(makeMergedFileRow(e, e.sp, 0));
            }
            rowsEl.appendChild(frag);
            return;
        }

        const root = buildMergedFolderTree(filtered);
        lastTreeRoot = root;
        const autoExpandAll = Boolean(q) || activeCat === "patched" || filtered.length <= 35;

        if (!hasCustomFolderState && !autoExpandAll && root.files.length === 0 && root.dirList.length === 1) {
            expandedFolders.add(root.dirList[0].fullPath.toLowerCase());
        }

        countEl.textContent = "Showing " + filtered.length.toLocaleString() + " of " + ALL.length.toLocaleString() + " merged VFS files in collapsible folder tree.";

        function renderNode(node, depth) {
            for (const dir of node.dirList) {
                const key = dir.fullPath.toLowerCase();
                const isOpen = autoExpandAll || expandedFolders.has(key);
                const tr = document.createElement("tr");
                tr.className = "folder-row";

                const td1 = document.createElement("td");
                td1.style.paddingLeft = (8 + depth * 18) + "px";
                const box = document.createElement("span");
                box.className = "folder-cell";
                const chev = document.createElement("span");
                chev.className = "tree-chev";
                chev.textContent = isOpen ? "▼" : "▶";
                const ico = document.createElement("span");
                ico.textContent = isOpen ? "📂" : "📁";
                const nameEl = document.createElement("span");
                nameEl.className = "folder-name";
                nameEl.textContent = dir.name;
                const metaEl = document.createElement("span");
                metaEl.className = "folder-meta";
                metaEl.textContent = "(" + dir.fileCount.toLocaleString() + (dir.fileCount === 1 ? " file)" : " files)");
                box.appendChild(chev);
                box.appendChild(ico);
                box.appendChild(nameEl);
                box.appendChild(metaEl);
                td1.appendChild(box);
                tr.appendChild(td1);

                const tdSrc = document.createElement("td");
                tdSrc.className = "src-col";
                if (dir.patchedCount > 0) {
                    const pb = document.createElement("span");
                    pb.className = "win-badge patched";
                    pb.textContent = dir.patchedCount + " patched";
                    tdSrc.appendChild(pb);
                }
                tr.appendChild(tdSrc);

                const tdDiff = document.createElement("td");
                tdDiff.className = "diff-col";
                tr.appendChild(tdDiff);

                const tdSz = document.createElement("td");
                tdSz.className = "sz";
                tdSz.textContent = fmtSize(dir.totalBytes);
                tr.appendChild(tdSz);

                tr.addEventListener("click", () => {
                    hasCustomFolderState = true;
                    if (expandedFolders.has(key)) expandedFolders.delete(key);
                    else expandedFolders.add(key);
                    savedScrollY = tableWrap.scrollTop || savedScrollY;
                    render();
                    tableWrap.scrollTop = savedScrollY;
                    saveUiState();
                });
                frag.appendChild(tr);

                if (isOpen) {
                    renderNode(dir, depth + 1);
                }
            }

            const folderKey = (node.fullPath || "__root__").toLowerCase();
            const lim = expandedFolderLimits[folderKey] ? node.files.length : PER_FOLDER_LIMIT;
            const visibleFiles = node.files.slice(0, lim);
            const fileIndent = 24 + depth * 18;
            for (const f of visibleFiles) {
                frag.appendChild(makeMergedFileRow(f.e, f.fileName, fileIndent));
            }
            if (node.files.length > lim) {
                const moreTr = document.createElement("tr");
                moreTr.className = "more-row";
                const moreTd = document.createElement("td");
                moreTd.colSpan = 4;
                const moreBtn = document.createElement("button");
                moreBtn.className = "btn-mini";
                moreBtn.textContent = "Show all " + node.files.length.toLocaleString() + " files in " + (node.name || "root") + " (+" + (node.files.length - lim).toLocaleString() + " more)";
                moreBtn.addEventListener("click", () => {
                    expandedFolderLimits[folderKey] = true;
                    savedScrollY = tableWrap.scrollTop || savedScrollY;
                    render();
                    tableWrap.scrollTop = savedScrollY;
                });
                moreTd.appendChild(moreBtn);
                moreTr.appendChild(moreTd);
                frag.appendChild(moreTr);
            }
        }

        renderNode(root, 0);
        rowsEl.appendChild(frag);
    }

    document.getElementById("view-toggle").addEventListener("click", (ev) => {
        const btn = ev.target.closest(".view-btn[data-view]");
        if (!btn) return;
        const next = btn.getAttribute("data-view");
        if (next === "tree" || next === "flat") {
            viewMode = next;
            savedScrollY = 0;
            render();
            tableWrap.scrollTop = 0;
            saveUiState();
        }
    });
    if (btnExpandAll) {
        btnExpandAll.addEventListener("click", () => {
            if (!lastTreeRoot) return;
            hasCustomFolderState = true;
            const allPaths = [];
            collectAllFolderPaths(lastTreeRoot, allPaths);
            expandedFolders = new Set(allPaths);
            render();
            saveUiState();
        });
    }
    if (btnCollapseAll) {
        btnCollapseAll.addEventListener("click", () => {
            hasCustomFolderState = true;
            expandedFolders.clear();
            savedScrollY = 0;
            render();
            tableWrap.scrollTop = 0;
            saveUiState();
        });
    }

    document.getElementById("chips").addEventListener("click", (ev) => {
        const btn = ev.target.closest(".chip");
        if (!btn) return;
        for (const el of document.querySelectorAll(".chip")) el.classList.remove("active");
        btn.classList.add("active");
        activeCat = btn.getAttribute("data-cat") || "all";
        savedScrollY = 0;
        render();
        tableWrap.scrollTop = 0;
        saveUiState();
    });
    filterEl.addEventListener("input", () => {
        savedScrollY = 0;
        render();
        tableWrap.scrollTop = 0;
        saveUiState();
    });

    const switchLevelBtn = document.getElementById("btn-switch-level");
    if (switchLevelBtn) {
        switchLevelBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "switchLevel" });
        });
    }
    const switchArchiveBtn = document.getElementById("btn-switch-archive");
    if (switchArchiveBtn) {
        switchArchiveBtn.addEventListener("click", () => {
            vscode.postMessage({ type: "switchModArchive" });
        });
    }
    const checkBtn = document.getElementById("btn-check-level");
    const checkStatus = document.getElementById("check-status");
    const defaultCheckLabel = checkBtn ? checkBtn.textContent : "";
    if (checkBtn) {
        checkBtn.addEventListener("click", () => {
            checkBtn.disabled = true;
            checkBtn.textContent = "Checking & Indexing...";
            if (checkStatus) {
                checkStatus.className = "check-status";
                checkStatus.textContent = "Running validator against merged level stack...";
            }
            vscode.postMessage({ type: "checkLevel" });
        });
    }
    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (!msg || msg.type !== "checkDone" || !checkBtn) return;
        checkBtn.disabled = false;
        checkBtn.textContent = defaultCheckLabel;
        if (!checkStatus) return;
        if (!msg.ok) {
            checkStatus.className = "check-status err";
            checkStatus.textContent = msg.error || "Check failed.";
            return;
        }
        const errs = Number(msg.errors) || 0;
        const warns = Number(msg.warnings) || 0;
        checkStatus.className = errs > 0 ? "check-status err" : (warns > 0 ? "check-status warn" : "check-status ok");
        checkStatus.textContent = "Done: " + errs + " error(s), " + warns + " warning(s) — open any .con below to view squigglies.";
    });
    render();
    restoreScroll();
</script>
</body>
</html>`;
}

function registerRfaInspector(vscode, context, vfsCtrl) {
    const pendingRfaFilter = new Map();
    const activeCustomPanels = new Map();
    const activeMergedPanels = new Map();

    async function listRfaEntries(rfaPath) {
        const cfg = vfsCtrl.getEffectiveConfig();
        const args = [];
        if (cfg.readoutScriptsPath) args.push("--readout-dir", cfg.readoutScriptsPath);
        if (cfg.pythonPath) args.push("--rfa-python", cfg.pythonPath);
        args.push("rfa-list", rfaPath, "--json");

        const res = await vfsCtrl.execTool(args);
        let payload = null;
        try {
            payload = JSON.parse(res.stdout);
        } catch (_err) {
            return { ok: false, error: (res.stderr || res.stdout || "Failed to list .rfa archive").trim() };
        }
        if (payload && payload.ok === false) {
            return { ok: false, error: payload.error || payload.code || "RFA engine error" };
        }
        return { ok: true, payload };
    }

    // 1. Custom Readonly Editor for *.rfa files (handles File -> Open File and Explorer click!)
    const provider = {
        async openCustomDocument(uri) {
            return { uri, dispose: () => {} };
        },
        async resolveCustomEditor(document, webviewPanel) {
            const rfaPath = document.uri.fsPath;
            const normKey = path.resolve(rfaPath).toLowerCase();
            const initialFilter = pendingRfaFilter.get(normKey) || "";
            pendingRfaFilter.delete(normKey);
            activeCustomPanels.set(normKey, webviewPanel);
            webviewPanel.onDidChangeViewState((ev) => {
                if (ev.webviewPanel.visible) {
                    webviewPanel.webview.postMessage({ type: "restoreScroll" });
                } else {
                    webviewPanel.webview.postMessage({ type: "panelHidden" });
                }
            });
            webviewPanel.onDidDispose(() => {
                if (activeCustomPanels.get(normKey) === webviewPanel) {
                    activeCustomPanels.delete(normKey);
                }
            });
            webviewPanel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-rfa.svg"));
            webviewPanel.webview.options = { enableScripts: true };
            webviewPanel.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:18px;">Loading ${escapeHtml(path.basename(rfaPath))}...</body></html>`;

            const result = await listRfaEntries(rfaPath);
            // Check if sibling _00x.rfa patch files exist in the same folder
            const stem = path.basename(rfaPath, ".rfa").replace(/_\d{1,4}$/, "");
            const siblingStack = findSiblingRfaStack(path.dirname(rfaPath), stem);
            if (result.ok && result.payload) {
                result.payload.siblingStackCount = siblingStack.length;
                if (typeof vfsCtrl.rememberRfaEntries === "function") {
                    vfsCtrl.rememberRfaEntries(rfaPath, result.payload.entries, path.basename(rfaPath, path.extname(rfaPath)));
                }
            }
            webviewPanel.webview.html = buildInspectorHtml(
                webviewPanel.webview,
                rfaPath,
                result.ok ? result.payload : null,
                result.ok ? "" : result.error,
                initialFilter
            );

            const layerTag = path.basename(rfaPath, path.extname(rfaPath));
            const detectedLevelName = (result.ok && result.payload && Array.isArray(result.payload.entries))
                ? detectLevelNameFromEntries(result.payload.entries)
                : "";
            const isLevelArchive = Boolean(detectedLevelName);
            webviewPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openMember" && msg.member) {
                    await vfsCtrl.openRfaMember(rfaPath, msg.member, layerTag);
                } else if (msg.type === "previewMember" && msg.member) {
                    await vscode.commands.executeCommand("bf1942.previewAsset", {
                        kind: msg.kind || (/\.wav$/i.test(msg.member) ? "audio" : "image"),
                        rfaPath,
                        rfaMember: msg.member,
                        absPath: "",
                        relPath: msg.member,
                        layer: layerTag,
                        isLevelFolder: isLevelArchive,
                        levelName: isLevelArchive ? (detectedLevelName || stem) : "",
                        modName: vfsCtrl.getActiveMod() || "bf1942"
                    });
                } else if (msg.type === "switchLevel") {
                    await inspectLevelVfsCommand();
                } else if (msg.type === "switchModArchive") {
                    await pickModArchiveToInspect(vfsCtrl.getActiveMod() || "bf1942");
                } else if (msg.type === "openMergedStack") {
                    await openMergedStackPanel({
                        levelName: stem,
                        modName: vfsCtrl.getActiveMod() || "bf1942",
                        explicitRfas: siblingStack.length > 0 ? siblingStack : [rfaPath]
                    });
                } else if (msg.type === "checkLevel") {
                    const lvlLabel = path.basename(rfaPath, path.extname(rfaPath));
                    try {
                        const payload = await vscode.window.withProgress(
                            {
                                location: vscode.ProgressLocation.Notification,
                                title: `BF1942: Checking & indexing '${lvlLabel}'...`,
                                cancellable: false
                            },
                            () => vfsCtrl.checkLevelRfa(rfaPath)
                        );
                        if (payload && payload.summary) {
                            webviewPanel.webview.postMessage({
                                type: "checkDone",
                                ok: true,
                                errors: payload.summary.errors || 0,
                                warnings: payload.summary.warnings || 0
                            });
                        } else {
                            webviewPanel.webview.postMessage({
                                type: "checkDone",
                                ok: false,
                                error: "Checker returned no summary (see BF1942 Toolkit Output)."
                            });
                        }
                    } catch (err) {
                        webviewPanel.webview.postMessage({
                            type: "checkDone",
                            ok: false,
                            error: err && err.message ? err.message : "Check failed"
                        });
                    }
                }
            });
        }
    };

    // 2. Keyboard Quick Pick command: BF1942: Open File from .rfa Archive...
    async function openFromRfaCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const mods = vfsCtrl.listInstalledMods();
        const modPicks = mods.map((m) => ({
            label: `$(layers) ${m.folder}`,
            description: `${m.archiveCount} base rfa · ${m.levelRfaCount} levels`,
            action: "mod",
            modFolder: m.folder
        }));
        modPicks.push({
            label: "$(folder-opened) Browse for any .rfa file on disk...",
            description: "Open any standalone .rfa archive",
            action: "browse"
        });

        const chosenMod = await vscode.window.showQuickPick(modPicks, {
            title: "BF1942: Open File from .rfa Archive (Step 1/3 — Choose Source)",
            placeHolder: "Select an installed mod or browse for a .rfa file"
        });
        if (!chosenMod) return;

        let targetRfa = "";
        let layerTag = "RFA";
        if (chosenMod.action === "browse") {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { "BF1942 Archives": ["rfa"] },
                openLabel: "Inspect .rfa Archive"
            });
            if (!dlg || dlg.length === 0) return;
            targetRfa = dlg[0].fsPath;
            layerTag = path.basename(targetRfa, path.extname(targetRfa));
        } else {
            const archives = listModRfaArchives(cfg.gameInstallPath, chosenMod.modFolder);
            if (archives.length === 0) {
                vscode.window.showWarningMessage(`No .rfa archives found in Mods/${chosenMod.modFolder}/Archives.`);
                return;
            }
            const archPick = await vscode.window.showQuickPick(
                archives.map((a) => ({
                    label: `$(file-zip) ${a.label}`,
                    description: a.group,
                    fsPath: a.fsPath
                })),
                {
                    title: `BF1942: Choose Archive in '${chosenMod.modFolder}' (Step 2/3)`,
                    placeHolder: "Pick Objects.rfa, Game.rfa, menu.rfa, or any level .rfa"
                }
            );
            if (!archPick) return;
            targetRfa = archPick.fsPath;
            layerTag = chosenMod.modFolder.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${chosenMod.modFolder}`;
        }

        const listed = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Reading ${path.basename(targetRfa)}...` },
            () => listRfaEntries(targetRfa)
        );
        if (!listed.ok) {
            vscode.window.showWarningMessage(`Could not list '${path.basename(targetRfa)}': ${listed.error}`);
            return;
        }

        const textEntries = (listed.payload.entries || []).filter((e) => isTextMemberPath(e.path));
        if (textEntries.length === 0) {
            vscode.window.showInformationMessage(`No text script files (.con/.ssc/.rs/.rcm/.txt) found inside ${path.basename(targetRfa)}.`);
            return;
        }

        const pickedMember = await vscode.window.showQuickPick(
            textEntries.map((e) => ({
                label: `$(file-code) ${e.path}`,
                description: formatByteSize(e.size),
                member: e.path
            })),
            {
                title: `${path.basename(targetRfa)} (${textEntries.length} text files — Step 3/3)`,
                placeHolder: "Type to fuzzy-search any .con, .ssc, .rs, or .rcm file inside this archive..."
            }
        );
        if (!pickedMember) return;

        await vfsCtrl.openRfaMember(targetRfa, pickedMember.member, layerTag);
    }

    async function listMergedStackEntries({ levelName, modName, explicitRfas }) {
        const cfg = vfsCtrl.getEffectiveConfig();
        const args = [];
        if (cfg.readoutScriptsPath) args.push("--readout-dir", cfg.readoutScriptsPath);
        if (cfg.pythonPath) args.push("--rfa-python", cfg.pythonPath);
        if (Array.isArray(explicitRfas) && explicitRfas.length > 0) {
            for (const p of explicitRfas) args.push("--rfa", p);
        } else {
            if (cfg.gameInstallPath) args.push("--game-dir", cfg.gameInstallPath);
            if (modName) args.push("--mod", modName);
            if (levelName) args.push("--level-name", levelName);
        }
        args.push("rfa-stack", "--json");

        const res = await vfsCtrl.execTool(args);
        let payload = null;
        try {
            payload = JSON.parse(res.stdout);
        } catch (_err) {
            return { ok: false, error: (res.stderr || res.stdout || "Failed to merge .rfa stack").trim() };
        }
        if (!payload || payload.ok === false) {
            return { ok: false, error: (payload && (payload.error || payload.code)) || "RFA stack error" };
        }
        return { ok: true, payload };
    }

    async function populateMergedStackPanel(panel, { levelName, modName, explicitRfas, initialFilter, isArchiveStack }) {
        const displayName = levelName || (explicitRfas && explicitRfas[0] ? path.basename(explicitRfas[0], ".rfa") : "Level");
        const archiveMode = Boolean(isArchiveStack);
        const persistPayload = {
            levelName: levelName || "",
            modName: modName || "bf1942",
            explicitRfas: Array.isArray(explicitRfas) ? explicitRfas : null,
            initialFilter: initialFilter || "",
            isArchiveStack: archiveMode
        };
        const stackKey = `${archiveMode ? "arch::" : ""}${(modName || "bf1942").toLowerCase()}::${displayName.toLowerCase()}`;
        activeMergedPanels.set(stackKey, panel);
        panel.onDidChangeViewState((ev) => {
            if (ev.webviewPanel.visible) {
                panel.webview.postMessage({ type: "restoreScroll" });
            } else {
                panel.webview.postMessage({ type: "panelHidden" });
            }
        });
        panel.onDidDispose(() => {
            if (activeMergedPanels.get(stackKey) === panel) {
                activeMergedPanels.delete(stackKey);
            }
        });
        panel.title = archiveMode ? `BF1942 Archive VFS: ${displayName}` : `BF1942 Level VFS: ${displayName}`;
        panel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-rfa.svg"));
        panel.webview.options = { enableScripts: true };
        panel.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:18px;">Merging VFS archive stack for ${escapeHtml(displayName)}...</body></html>`;

        const result = await listMergedStackEntries({ levelName, modName, explicitRfas });
        if (result.ok && result.payload && Array.isArray(result.payload.entries) && typeof vfsCtrl.rememberRfaEntries === "function") {
            for (const a of (result.payload.archives || [])) {
                vfsCtrl.rememberRfaEntries(a.path, result.payload.entries, path.basename(a.name, ".rfa"));
            }
        }
        const topRfaPath = result.ok && result.payload && Array.isArray(result.payload.archives) && result.payload.archives.length > 0
            ? result.payload.archives[result.payload.archives.length - 1].path
            : (explicitRfas && explicitRfas[0]) || "";

        panel.webview.onDidReceiveMessage(async (msg) => {
            if (!msg || typeof msg !== "object") return;
            if (msg.type === "ready") {
                panel.webview.postMessage({ type: "persistState", state: persistPayload });
                return;
            }
            if (msg.type === "openMember" && msg.rfaPath && msg.member) {
                const layerTag = msg.rfaName ? path.basename(msg.rfaName, ".rfa") : (archiveMode ? (modName || "BF1942") : "LEVEL");
                await vfsCtrl.openRfaMember(msg.rfaPath, msg.member, layerTag);
            } else if (msg.type === "previewMember" && msg.rfaPath && msg.member) {
                const layerTag = msg.rfaName ? path.basename(msg.rfaName, ".rfa") : (archiveMode ? (modName || "BF1942") : "LEVEL");
                await vscode.commands.executeCommand("bf1942.previewAsset", {
                    kind: msg.kind || (/\.wav$/i.test(msg.member) ? "audio" : "image"),
                    rfaPath: msg.rfaPath,
                    rfaMember: msg.member,
                    absPath: "",
                    relPath: msg.member,
                    layer: layerTag,
                    isLevelFolder: !archiveMode,
                    levelName: archiveMode ? "" : displayName,
                    modName: modName || vfsCtrl.getActiveMod() || "bf1942"
                });
            } else if (msg.type === "compareBase" && msg.baseRfaPath && msg.baseMember && msg.rfaPath && msg.member) {
                const diffLayer = archiveMode ? (modName || "BF1942") : "LEVEL";
                const leftUri = vscode.Uri.from(buildRfaUriComponents(msg.baseRfaPath, msg.baseMember, diffLayer));
                const rightUri = vscode.Uri.from(buildRfaUriComponents(msg.rfaPath, msg.member, diffLayer));
                const title = `${path.basename(msg.member)} (${msg.baseRfaName} <-> ${msg.rfaName})`;
                await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title);
            } else if (msg.type === "switchLevel") {
                await inspectLevelVfsCommand();
            } else if (msg.type === "switchModArchive") {
                await pickModArchiveToInspect(modName || vfsCtrl.getActiveMod() || "bf1942");
            } else if (msg.type === "checkLevel" && topRfaPath) {
                try {
                    const payload = await vscode.window.withProgress(
                        {
                            location: vscode.ProgressLocation.Notification,
                            title: `BF1942: Checking & indexing merged level '${displayName}'...`,
                            cancellable: false
                        },
                        () => vfsCtrl.checkLevelRfa(topRfaPath)
                    );
                    if (payload && payload.summary) {
                        panel.webview.postMessage({
                            type: "checkDone",
                            ok: true,
                            errors: payload.summary.errors || 0,
                            warnings: payload.summary.warnings || 0
                        });
                    } else {
                        panel.webview.postMessage({
                            type: "checkDone",
                            ok: false,
                            error: "Checker returned no summary."
                        });
                    }
                } catch (err) {
                    panel.webview.postMessage({
                        type: "checkDone",
                        ok: false,
                        error: err && err.message ? err.message : "Check failed"
                    });
                }
            }
        });

        panel.webview.html = buildMergedStackHtml(
            displayName,
            modName || "bf1942",
            result.ok ? result.payload : null,
            result.ok ? "" : result.error,
            initialFilter || ""
        );
    }

    async function openMergedStackPanel({ levelName, modName, explicitRfas, initialFilter, isArchiveStack }) {
        const displayName = levelName || (explicitRfas && explicitRfas[0] ? path.basename(explicitRfas[0], ".rfa") : "Level");
        const archiveMode = Boolean(isArchiveStack);
        const stackKey = `${archiveMode ? "arch::" : ""}${(modName || "bf1942").toLowerCase()}::${displayName.toLowerCase()}`;
        const existing = activeMergedPanels.get(stackKey);
        if (existing) {
            existing.reveal(vscode.ViewColumn.Active);
            if (typeof initialFilter === "string") {
                existing.webview.postMessage({ type: "setFilter", value: initialFilter });
            }
            return;
        }
        const panel = vscode.window.createWebviewPanel(
            "bf1942.levelVfsInspector",
            archiveMode ? `BF1942 Archive VFS: ${displayName}` : `BF1942 Level VFS: ${displayName}`,
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        await populateMergedStackPanel(panel, { levelName, modName, explicitRfas, initialFilter, isArchiveStack: archiveMode });
    }

    async function pickModArchiveToInspect(modFolder) {
        const cfg = vfsCtrl.getEffectiveConfig();
        if (!cfg.gameInstallPath) {
            vscode.window.showInformationMessage("Configure your BF1942 game install folder first.");
            return;
        }
        const archDir = path.join(cfg.gameInstallPath, "Mods", modFolder || "bf1942", "Archives");
        const items = [];
        if (fs.existsSync(archDir)) {
            try {
                for (const e of fs.readdirSync(archDir, { withFileTypes: true })) {
                    if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                        const full = path.join(archDir, e.name);
                        items.push({
                            label: `$(package) ${e.name}`,
                            description: `Mods/${modFolder}/Archives/`,
                            rfaPath: full
                        });
                    }
                }
            } catch (_err) { /* ignore */ }
        }
        items.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
        items.push({
            label: "$(folder-opened) Browse Any .rfa Archive...",
            browse: true
        });
        const picked = await vscode.window.showQuickPick(items, {
            title: `BF1942: Mod Archives (${modFolder || "bf1942"})`,
            placeHolder: "Select a mod archive to inspect its folder tree"
        });
        if (!picked) return;
        if (picked.browse) {
            await openFromRfaCommand();
            return;
        }
        if (picked.rfaPath) {
            await openRfaWithFilter(picked.rfaPath, "");
        }
    }

    async function openRfaWithFilter(rfaPath, initialFilter) {
        const resolved = path.resolve(rfaPath);
        const key = resolved.toLowerCase();
        const existing = activeCustomPanels.get(key);
        if (existing) {
            existing.reveal(vscode.ViewColumn.Active);
            if (typeof initialFilter === "string") {
                existing.webview.postMessage({ type: "setFilter", value: initialFilter });
            }
            return;
        }
        if (initialFilter) {
            pendingRfaFilter.set(key, initialFilter);
        }
        await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(resolved), RFA_INSPECTOR_VIEW_TYPE);
    }

    async function openVfsFolderCommand(arg) {
        if (!arg || typeof arg !== "object") return;
        if (arg.absDir && fs.existsSync(arg.absDir)) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(arg.absDir));
            return;
        }
        if (Array.isArray(arg.explicitRfas) && arg.explicitRfas.length > 1) {
            await openMergedStackPanel({
                levelName: arg.levelName || arg.rawPath || path.basename(arg.explicitRfas[0], ".rfa"),
                modName: arg.modName || vfsCtrl.getActiveMod() || "bf1942",
                explicitRfas: arg.explicitRfas,
                initialFilter: arg.filterPrefix || "",
                isArchiveStack: !arg.isLevelFolder
            });
            return;
        }
        if (arg.isLevelFolder && arg.levelName) {
            await openMergedStackPanel({
                levelName: arg.levelName,
                modName: arg.modName || vfsCtrl.getActiveMod() || "bf1942",
                explicitRfas: null,
                initialFilter: arg.filterPrefix || ""
            });
            return;
        }
        if (arg.rfaPath && fs.existsSync(arg.rfaPath)) {
            await openRfaWithFilter(arg.rfaPath, arg.filterPrefix || "");
            return;
        }
        vscode.window.showInformationMessage(
            `BF1942 VFS folder '${arg.rawPath || arg.filterPrefix || ""}' has 0 files in the active VFS.`
        );
    }

    // 3. Command: BF1942: Inspect Merged Level VFS (.rfa Stack)...
    async function inspectLevelVfsCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const mods = vfsCtrl.listInstalledMods();
        const activeMod = vfsCtrl.getActiveMod() || "bf1942";

        const modPicks = mods.map((m) => ({
            label: `${m.folder.toLowerCase() === activeMod.toLowerCase() ? "$(check) " : "$(layers) "}${m.folder}`,
            description: `${m.levelRfaCount} level archive(s)`,
            detail: m.cascade && m.cascade.length > 1 ? `Cascade: ${m.cascade.join(" -> ")}` : "Base mod",
            action: "mod",
            modFolder: m.folder,
            cascade: m.cascade || [m.folder]
        }));
        modPicks.push({
            label: "$(folder-opened) Browse for any Level .rfa on Disk...",
            description: "Automatically includes sibling _00x.rfa patch files in the same folder",
            action: "browse"
        });

        const chosenMod = await vscode.window.showQuickPick(modPicks, {
            title: "BF1942: Inspect Merged Level VFS — Step 1/2: Choose Mod",
            placeHolder: "Select an installed mod (resolves full mod cascade + _00x.rfa patches) or browse"
        });
        if (!chosenMod) return;

        if (chosenMod.action === "browse") {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { "BF1942 Archives": ["rfa"] },
                openLabel: "Inspect Level Archive Stack"
            });
            if (!dlg || dlg.length === 0) return;
            const chosenRfa = dlg[0].fsPath;
            const stem = path.basename(chosenRfa, ".rfa").replace(/_\d{1,4}$/, "");
            const stack = findSiblingRfaStack(path.dirname(chosenRfa), stem);
            await openMergedStackPanel({
                levelName: stem,
                modName: activeMod,
                explicitRfas: stack.length > 0 ? stack : [chosenRfa]
            });
            return;
        }

        const levels = listMergedLevelsForMod(cfg.gameInstallPath, chosenMod.modFolder, chosenMod.cascade);
        if (levels.length === 0) {
            vscode.window.showWarningMessage(`No packed level .rfa archives found for mod '${chosenMod.modFolder}'.`);
            return;
        }

        const lvlPick = await vscode.window.showQuickPick(
            levels.map((l) => ({
                label: `$(map) ${l.name}`,
                description: l.archiveCount > 1 ? `${l.archiveCount} archives (base + ${l.archiveCount - 1} patch/override)` : "1 archive",
                detail: l.archiveLabels.join(" -> "),
                levelName: l.name
            })),
            {
                title: `BF1942: Inspect Merged Level VFS (${chosenMod.modFolder}) — Step 2/2: Choose Level`,
                placeHolder: "Pick a level to inspect its merged VFS file tree across base + _00x.rfa patches"
            }
        );
        if (!lvlPick) return;

        await openMergedStackPanel({
            levelName: lvlPick.levelName,
            modName: chosenMod.modFolder,
            explicitRfas: null
        });
    }

    const subEditor = vscode.window.registerCustomEditorProvider(RFA_INSPECTOR_VIEW_TYPE, provider, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false
    });
    const subStackSerializer = vscode.window.registerWebviewPanelSerializer("bf1942.levelVfsInspector", {
        async deserializeWebviewPanel(webviewPanel, savedState) {
            if (savedState && (savedState.levelName || (Array.isArray(savedState.explicitRfas) && savedState.explicitRfas.length > 0))) {
                await populateMergedStackPanel(webviewPanel, {
                    levelName: savedState.levelName || "",
                    modName: savedState.modName || "bf1942",
                    explicitRfas: Array.isArray(savedState.explicitRfas) ? savedState.explicitRfas : null,
                    initialFilter: savedState.initialFilter || ""
                });
            } else {
                webviewPanel.dispose();
            }
        }
    });
    const subCmd = vscode.commands.registerCommand("bf1942.openFromRfa", openFromRfaCommand);
    const subStackCmd = vscode.commands.registerCommand("bf1942.inspectLevelVfs", inspectLevelVfsCommand);
    const subFolderCmd = vscode.commands.registerCommand("bf1942.openVfsFolder", openVfsFolderCommand);
    context.subscriptions.push(subEditor, subStackSerializer, subCmd, subStackCmd, subFolderCmd);
}

module.exports = {
    RFA_INSPECTOR_VIEW_TYPE,
    isTextMemberPath,
    classifyMemberCategory,
    detectLevelNameFromEntries,
    formatByteSize,
    findSiblingRfaStack,
    listMergedLevelsForMod,
    buildMergedStackHtml,
    registerRfaInspector
};
