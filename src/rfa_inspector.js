"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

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

function buildInspectorHtml(webview, rfaPath, payload, errorMessage) {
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

    const levelBtn = levelName
        ? `<div class="level-actions"><button id="btn-check-level" class="btn-primary" title="Validate and index all templates in ${escapeHtml(levelName)}">Check &amp; Index Level (${escapeHtml(levelName)})</button><span id="check-status" class="check-status"></span></div>`
        : "";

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
        padding: 14px 18px;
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
    .count-note { opacity: 0.75; font-size: 0.88em; margin-bottom: 6px; }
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
    <input id="filter" type="text" placeholder="Filter internal paths (e.g. Objects.con, Colt, Init, .ssc, .rs, .rcm)..." autofocus />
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
</div>
<div class="count-note" id="count-note"></div>
<table>
    <thead><tr><th>Internal VFS Path (click text files to open read-only with highlighting &amp; Ctrl+Click)</th><th class="sz">Size</th></tr></thead>
    <tbody id="rows"></tbody>
</table>
<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const ALL = ${safeData};
    let activeCat = "all";
    const filterEl = document.getElementById("filter");
    const rowsEl = document.getElementById("rows");
    const countEl = document.getElementById("count-note");

    function fmtSize(n) {
        if (n < 1024) return n + " B";
        if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
        return (n / 1048576).toFixed(2) + " MB";
    }

    function render() {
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
        const limit = 500;
        const shown = matched.slice(0, limit);
        countEl.textContent = matched.length > limit
            ? "Showing first " + limit + " of " + matched.length.toLocaleString() + " matching files — type to narrow."
            : "Showing " + matched.length.toLocaleString() + " of " + ALL.length.toLocaleString() + " files.";

        rowsEl.innerHTML = "";
        const frag = document.createDocumentFragment();
        for (const it of shown) {
            const tr = document.createElement("tr");
            tr.className = it.t ? "clickable" : "dim";
            const td1 = document.createElement("td");
            const badge = document.createElement("span");
            badge.className = "badge";
            badge.textContent = it.c.toUpperCase();
            td1.appendChild(badge);
            td1.appendChild(document.createTextNode(it.p));
            const td2 = document.createElement("td");
            td2.className = "sz";
            td2.textContent = fmtSize(it.s);
            tr.appendChild(td1);
            tr.appendChild(td2);
            if (it.t) {
                tr.addEventListener("click", () => {
                    vscode.postMessage({ type: "openMember", member: it.p });
                });
            }
            frag.appendChild(tr);
        }
        rowsEl.appendChild(frag);
    }

    document.getElementById("chips").addEventListener("click", (e) => {
        const btn = e.target.closest(".chip");
        if (!btn) return;
        for (const el of document.querySelectorAll(".chip")) el.classList.remove("active");
        btn.classList.add("active");
        activeCat = btn.getAttribute("data-cat") || "all";
        render();
    });
    filterEl.addEventListener("input", render);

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
</script>
</body>
</html>`;
}

function registerRfaInspector(vscode, context, vfsCtrl) {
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
            webviewPanel.webview.options = { enableScripts: true };
            webviewPanel.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:18px;">Loading ${escapeHtml(path.basename(rfaPath))}...</body></html>`;

            const result = await listRfaEntries(rfaPath);
            webviewPanel.webview.html = buildInspectorHtml(
                webviewPanel.webview,
                rfaPath,
                result.ok ? result.payload : null,
                result.ok ? "" : result.error
            );

            const layerTag = path.basename(rfaPath, path.extname(rfaPath));
            webviewPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openMember" && msg.member) {
                    await vfsCtrl.openRfaMember(rfaPath, msg.member, layerTag);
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

    const subEditor = vscode.window.registerCustomEditorProvider(RFA_INSPECTOR_VIEW_TYPE, provider, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false
    });
    const subCmd = vscode.commands.registerCommand("bf1942.openFromRfa", openFromRfaCommand);
    context.subscriptions.push(subEditor, subCmd);
}

module.exports = {
    RFA_INSPECTOR_VIEW_TYPE,
    isTextMemberPath,
    classifyMemberCategory,
    detectLevelNameFromEntries,
    formatByteSize,
    registerRfaInspector
};
