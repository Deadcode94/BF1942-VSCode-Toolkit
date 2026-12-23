"use strict";

const crypto = require("crypto");
const path = require("path");
const backupMgr = require("./backup_manager");
const { buildRfaUriComponents } = require("./vfs_integration");

const TEXT_EXTENSIONS = new Set([
    ".con", ".inc", ".ssc", ".rs", ".rcm", ".txt", ".xml", ".cfg", ".ini",
    ".bat", ".cmd", ".py", ".json", ".md", ".lst", ".shader", ".hlsl", ".fx"
]);

function isTextAssetPath(filePath) {
    const ext = path.extname(String(filePath || "")).toLowerCase();
    return TEXT_EXTENSIONS.has(ext);
}

function stripVfsPrefix(internalPath, vfsPrefix) {
    const norm = String(internalPath || "").replace(/\\/g, "/");
    const pref = String(vfsPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (pref && norm.toLowerCase().startsWith(pref.toLowerCase() + "/")) {
        return norm.slice(pref.length + 1);
    }
    return norm;
}

function prepareDiffViewData(meta, diffPayload) {
    const vfsPrefix = String((diffPayload && diffPayload.vfs_prefix) || meta.vfsPrefix || "");
    const added = (Array.isArray(diffPayload && diffPayload.added) ? diffPayload.added : []).map((a) => ({
        kind: "added",
        internalPath: String(a.internal_path || ""),
        shortPath: stripVfsPrefix(a.internal_path, vfsPrefix),
        diskPath: String(a.disk_path || ""),
        sizeLabel: backupMgr.formatBytes(a.size || 0),
        isText: isTextAssetPath(a.internal_path)
    }));

    const modified = (Array.isArray(diffPayload && diffPayload.modified) ? diffPayload.modified : []).map((m) => ({
        kind: "modified",
        internalPath: String(m.internal_path || ""),
        shortPath: stripVfsPrefix(m.internal_path, vfsPrefix),
        diskPath: String(m.disk_path || ""),
        baseRfa: String(m.base_rfa || ""),
        baseRfaPath: String(m.base_rfa_path || ""),
        baseMember: String(m.base_member || m.internal_path || ""),
        sizeLabel: m.base_size !== undefined
            ? `${backupMgr.formatBytes(m.base_size)} -> ${backupMgr.formatBytes(m.size || 0)}`
            : backupMgr.formatBytes(m.size || 0),
        isText: isTextAssetPath(m.internal_path)
    }));

    const missing = (Array.isArray(diffPayload && diffPayload.missing_from_disk_items) ? diffPayload.missing_from_disk_items : []).map((x) => ({
        kind: "missing",
        internalPath: String(x.internal_path || ""),
        shortPath: stripVfsPrefix(x.internal_path, vfsPrefix),
        baseRfa: String(x.base_rfa || ""),
        baseRfaPath: String(x.base_rfa_path || ""),
        baseMember: String(x.base_member || x.internal_path || ""),
        sizeLabel: backupMgr.formatBytes(x.base_size || 0),
        isText: isTextAssetPath(x.internal_path)
    }));

    const baseRfas = Array.isArray(diffPayload && diffPayload.base_rfas) ? diffPayload.base_rfas : (meta.baseRfas || []);
    const baseRfaNames = baseRfas.map((p) => path.basename(p));
    const latestName = baseRfaNames.length >= 2 ? baseRfaNames[baseRfaNames.length - 1] : "";
    const canUpdateLatestPatch = Boolean(latestName && /_\d{1,4}\.rfa$/i.test(latestName));
    return {
        levelName: String(meta.levelName || path.basename(meta.sourceDir || "")),
        modName: String(meta.modName || "bf1942"),
        sourceDir: String(meta.sourceDir || ""),
        vfsPrefix,
        suggestedPatchName: String((diffPayload && diffPayload.suggested_patch_name) || `${meta.levelName || "level"}_001.rfa`),
        latestPatchName: canUpdateLatestPatch ? latestName : "",
        canUpdateLatestPatch,
        baseRfaNames,
        baseRfaDir: baseRfas.length > 0 ? path.dirname(baseRfas[0]) : "",
        addedCount: added.length,
        modifiedCount: modified.length,
        deltaCount: added.length + modified.length,
        unchangedCount: Number((diffPayload && diffPayload.unchanged_count) || 0),
        missingCount: Number((diffPayload && diffPayload.missing_from_disk_count) || missing.length),
        skippedJunkCount: Array.isArray(diffPayload && diffPayload.skipped_junk) ? diffPayload.skipped_junk.length : 0,
        items: modified.concat(added).concat(missing)
    };
}

function buildLevelDiffHtml(nonce) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BF1942: Level Diff</title>
<style nonce="${nonce}">
    :root {
        --bg: var(--vscode-editor-background);
        --fg: var(--vscode-editor-foreground);
        --muted: var(--vscode-descriptionForeground);
        --border: var(--vscode-panel-border, rgba(128,128,128,0.28));
        --card: var(--vscode-sideBar-background, rgba(128,128,128,0.08));
        --input-bg: var(--vscode-input-background);
        --input-fg: var(--vscode-input-foreground);
        --input-border: var(--vscode-input-border, rgba(128,128,128,0.35));
        --btn-bg: var(--vscode-button-background);
        --btn-fg: var(--vscode-button-foreground);
        --btn-hover: var(--vscode-button-hoverBackground);
        --btn2-bg: var(--vscode-button-secondaryBackground);
        --btn2-fg: var(--vscode-button-secondaryForeground);
        --btn2-hover: var(--vscode-button-secondaryHoverBackground);
        --ok: var(--vscode-testing-iconPassed, #3fb950);
        --warn: var(--vscode-editorWarning-foreground, #d29922);
        --err: var(--vscode-editorError-foreground, #f85149);
        --info: var(--vscode-textLink-foreground, #58a6ff);
    }
    * { box-sizing: border-box; }
    body {
        margin: 0;
        padding: 18px 22px 32px;
        background: var(--bg);
        color: var(--fg);
        font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        font-size: 13px;
        line-height: 1.45;
    }
    .wrap { max-width: 1020px; margin: 0 auto; }
    header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding-bottom: 12px;
        margin-bottom: 14px;
        border-bottom: 1px solid var(--border);
    }
    h1 { margin: 0; font-size: 18px; font-weight: 600; }
    .meta {
        margin-top: 4px;
        color: var(--muted);
        font-size: 12px;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .meta code {
        font-family: var(--vscode-editor-font-family, Consolas, monospace);
        font-size: 11.5px;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    button {
        cursor: pointer;
        border: none;
        border-radius: 4px;
        padding: 6px 12px;
        font-size: 12px;
        font-weight: 500;
        font-family: inherit;
        background: var(--btn2-bg);
        color: var(--btn2-fg);
        white-space: nowrap;
    }
    button:hover { background: var(--btn2-hover); }
    button.primary { background: var(--btn-bg); color: var(--btn-fg); }
    button.primary:hover { background: var(--btn-hover); }
    button.sm { padding: 3px 8px; font-size: 11.5px; }
    button:disabled { opacity: 0.45; cursor: default; }

    .stats {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
        gap: 10px;
        margin-bottom: 14px;
    }
    .stat {
        background: var(--card);
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 10px 12px;
    }
    .stat-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.4px; }
    .stat-val { font-size: 20px; font-weight: 600; margin-top: 2px; }
    .c-mod { color: var(--warn); }
    .c-add { color: var(--ok); }
    .c-miss { color: var(--err); }

    .banner {
        padding: 10px 14px;
        border-radius: 6px;
        margin-bottom: 14px;
        font-size: 12.5px;
        border: 1px solid var(--border);
    }
    .banner.ok {
        border-color: rgba(63, 185, 80, 0.4);
        background: rgba(63, 185, 80, 0.1);
        color: var(--ok);
    }
    .banner.warn {
        border-color: rgba(210, 153, 34, 0.4);
        background: rgba(210, 153, 34, 0.1);
        color: var(--warn);
    }
    .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-bottom: 12px;
    }
    .search {
        flex: 1 1 240px;
        background: var(--input-bg);
        color: var(--input-fg);
        border: 1px solid var(--input-border);
        border-radius: 4px;
        padding: 6px 10px;
        font-size: 12.5px;
        font-family: inherit;
    }
    .pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .pill {
        padding: 4px 10px;
        border-radius: 999px;
        font-size: 11.5px;
        background: var(--card);
        border: 1px solid var(--border);
        color: var(--fg);
    }
    .pill.active {
        background: var(--btn-bg);
        color: var(--btn-fg);
        border-color: transparent;
    }

    .list {
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: hidden;
        background: var(--card);
    }
    .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 12px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--border);
    }
    .row:last-child { border-bottom: none; }
    .row:hover { background: rgba(128, 128, 128, 0.08); }
    .row-left {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        min-width: 0;
        flex: 1 1 320px;
    }
    .tag {
        font-size: 10.5px;
        font-weight: 700;
        padding: 2px 7px;
        border-radius: 4px;
        letter-spacing: 0.3px;
        text-transform: uppercase;
        white-space: nowrap;
    }
    .tag-modified { color: var(--warn); background: rgba(210, 153, 34, 0.16); }
    .tag-added { color: var(--ok); background: rgba(63, 185, 80, 0.16); }
    .tag-missing { color: var(--err); background: rgba(248, 81, 73, 0.16); }
    .filepath {
        font-family: var(--vscode-editor-font-family, Consolas, monospace);
        font-size: 12.5px;
        word-break: break-all;
    }
    .sub {
        color: var(--muted);
        font-size: 11.5px;
        white-space: nowrap;
    }
    .row-actions { display: flex; gap: 6px; flex-wrap: wrap; }
    .empty-state {
        padding: 22px;
        text-align: center;
        color: var(--muted);
    }
    .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
    <header>
        <div>
            <h1 id="title">BF1942 Level Diff</h1>
            <div class="meta">
                <div>Unpacked: <code id="srcDir"></code></div>
                <div>Compared vs (<span id="modName"></span>): <code id="baseStack"></code></div>
            </div>
        </div>
        <div class="actions">
            <button class="primary" id="btnPack" data-action="packDelta">Pack Delta Patch...</button>
            <button id="btnUpdateLatest" data-action="updateLatestPatch" class="hidden" title="Rebuild the existing latest _00x.rfa patch cumulatively against lower base layers (ideal for dev iteration)">Update Latest Patch...</button>
            <button data-action="refresh">Refresh Diff</button>
        </div>
    </header>

    <div class="stats">
        <div class="stat"><div class="stat-label">Modified</div><div class="stat-val c-mod" id="stMod">0</div></div>
        <div class="stat"><div class="stat-label">Added</div><div class="stat-val c-add" id="stAdd">0</div></div>
        <div class="stat"><div class="stat-label">Unchanged</div><div class="stat-val" id="stUnch">0</div></div>
        <div class="stat"><div class="stat-label">Missing on Disk</div><div class="stat-val c-miss" id="stMiss">0</div></div>
    </div>

    <div id="cleanBanner" class="banner ok hidden"></div>
    <div id="missingBanner" class="banner warn hidden"></div>

    <div class="toolbar">
        <input class="search" id="searchInput" type="text" placeholder="Filter changed files by path...">
        <div class="pills">
            <button class="pill active" data-filter="changes">Patchable (<span id="cntChanges">0</span>)</button>
            <button class="pill" data-filter="modified">Modified (<span id="cntMod">0</span>)</button>
            <button class="pill" data-filter="added">Added (<span id="cntAdd">0</span>)</button>
            <button class="pill" data-filter="missing">Missing (<span id="cntMiss">0</span>)</button>
        </div>
    </div>

    <div class="list" id="fileList"></div>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    let state = null;
    let activeFilter = "changes";

    function renderList() {
        const listEl = document.getElementById("fileList");
        if (!state) return;
        const q = (document.getElementById("searchInput").value || "").trim().toLowerCase();
        const filtered = state.items.filter((item) => {
            if (activeFilter === "changes" && item.kind === "missing") return false;
            if (activeFilter !== "changes" && item.kind !== activeFilter) return false;
            if (q && !item.shortPath.toLowerCase().includes(q) && !item.internalPath.toLowerCase().includes(q)) return false;
            return true;
        });

        listEl.innerHTML = "";
        if (filtered.length === 0) {
            const div = document.createElement("div");
            div.className = "empty-state";
            div.textContent = state.deltaCount === 0 && activeFilter === "changes"
                ? "No modified or added files — unpacked level matches the installed .rfa stack."
                : "No files match the current filter.";
            listEl.appendChild(div);
            return;
        }

        for (const item of filtered) {
            const row = document.createElement("div");
            row.className = "row";

            const left = document.createElement("div");
            left.className = "row-left";

            const tag = document.createElement("span");
            tag.className = "tag tag-" + item.kind;
            tag.textContent = item.kind;
            left.appendChild(tag);

            const fp = document.createElement("span");
            fp.className = "filepath";
            fp.title = item.internalPath;
            fp.textContent = item.shortPath;
            left.appendChild(fp);

            const sub = document.createElement("span");
            sub.className = "sub";
            sub.textContent = item.baseRfa ? (item.sizeLabel + " · in " + item.baseRfa) : item.sizeLabel;
            left.appendChild(sub);

            const acts = document.createElement("div");
            acts.className = "row-actions";

            if (item.kind === "modified") {
                if (item.isText && item.baseRfaPath) {
                    const bDiff = document.createElement("button");
                    bDiff.className = "sm primary";
                    bDiff.textContent = "Compare Diff";
                    bDiff.onclick = () => vscode.postMessage({ type: "compareDiff", item });
                    acts.appendChild(bDiff);
                }
                const bOpen = document.createElement("button");
                bOpen.className = "sm";
                bOpen.textContent = item.isText ? "Open Local" : "Reveal Local";
                bOpen.onclick = () => vscode.postMessage({ type: item.isText ? "openLocal" : "revealLocal", item });
                acts.appendChild(bOpen);
            } else if (item.kind === "added") {
                const bOpen = document.createElement("button");
                bOpen.className = "sm";
                bOpen.textContent = item.isText ? "Open Local" : "Reveal Local";
                bOpen.onclick = () => vscode.postMessage({ type: item.isText ? "openLocal" : "revealLocal", item });
                acts.appendChild(bOpen);
            } else if (item.kind === "missing" && item.baseRfaPath) {
                if (item.isText) {
                    const bRfa = document.createElement("button");
                    bRfa.className = "sm";
                    bRfa.textContent = "Open in .rfa";
                    bRfa.onclick = () => vscode.postMessage({ type: "openRfa", item });
                    acts.appendChild(bRfa);
                }
            }

            row.appendChild(left);
            row.appendChild(acts);
            listEl.appendChild(row);
        }
    }

    function render(data) {
        state = data;
        document.getElementById("title").textContent = "Level Diff: " + data.levelName;
        document.getElementById("srcDir").textContent = data.sourceDir;
        document.getElementById("modName").textContent = data.modName;
        document.getElementById("baseStack").textContent = data.baseRfaNames.join(" -> ") || "(none)";

        const btnPack = document.getElementById("btnPack");
        btnPack.textContent = data.deltaCount > 0
            ? ("Pack " + data.deltaCount + " Change(s) -> " + data.suggestedPatchName)
            : "No Changes to Pack";
        btnPack.disabled = data.deltaCount === 0;

        const btnUpdate = document.getElementById("btnUpdateLatest");
        if (btnUpdate) {
            if (data.canUpdateLatestPatch && data.latestPatchName) {
                btnUpdate.textContent = "Update " + data.latestPatchName + "...";
                btnUpdate.classList.remove("hidden");
            } else {
                btnUpdate.classList.add("hidden");
            }
        }

        document.getElementById("stMod").textContent = String(data.modifiedCount);
        document.getElementById("stAdd").textContent = String(data.addedCount);
        document.getElementById("stUnch").textContent = String(data.unchangedCount);
        document.getElementById("stMiss").textContent = String(data.missingCount);

        document.getElementById("cntChanges").textContent = String(data.deltaCount);
        document.getElementById("cntMod").textContent = String(data.modifiedCount);
        document.getElementById("cntAdd").textContent = String(data.addedCount);
        document.getElementById("cntMiss").textContent = String(data.missingCount);

        const cleanB = document.getElementById("cleanBanner");
        if (data.deltaCount === 0) {
            cleanB.textContent = "All " + data.unchangedCount + " local file(s) match the installed .rfa stack byte-for-byte — no delta patch needed.";
            cleanB.classList.remove("hidden");
        } else {
            cleanB.classList.add("hidden");
        }

        const missB = document.getElementById("missingBanner");
        if (data.missingCount > 0) {
            missB.textContent = "Note: " + data.missingCount + " file(s) exist in the installed .rfa stack but are absent in your unpacked folder. If this is an override-only folder, that's expected (_00x.rfa patches overlay files and cannot delete base files).";
            missB.classList.remove("hidden");
        } else {
            missB.classList.add("hidden");
        }

        renderList();
    }

    document.addEventListener("click", (e) => {
        const pill = e.target.closest("button.pill");
        if (pill) {
            activeFilter = pill.getAttribute("data-filter");
            document.querySelectorAll("button.pill").forEach((b) => b.classList.toggle("active", b === pill));
            renderList();
            return;
        }
        const btn = e.target.closest("button[data-action]");
        if (!btn || btn.disabled) return;
        vscode.postMessage({ type: btn.getAttribute("data-action") });
    });

    document.getElementById("searchInput").addEventListener("input", renderList);

    window.addEventListener("message", (event) => {
        const msg = event.data;
        if (msg && msg.type === "diffData" && msg.data) {
            if (msg.meta) {
                try { vscode.setState({ meta: msg.meta }); } catch (_e) {}
            }
            render(msg.data);
        }
    });

    vscode.postMessage({ type: "ready" });
})();
</script>
</body>
</html>`;
}

function attachLevelDiffPanel(vscode, panel, meta, diffPayload, callbacks) {
    const nonce = crypto.randomBytes(16).toString("hex");
    let currentMeta = meta;
    let currentDiff = diffPayload;

    panel.title = `BF1942 Diff: ${meta.levelName}`;
    panel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-diff.svg"));
    panel.webview.options = { enableScripts: true };
    panel.webview.html = buildLevelDiffHtml(nonce);

    function pushData() {
        panel.webview.postMessage({
            type: "diffData",
            meta: currentMeta,
            data: prepareDiffViewData(currentMeta, currentDiff)
        });
    }

    panel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || !msg.type) return;
        try {
            if (msg.type === "ready") {
                pushData();
            } else if (msg.type === "compareDiff" && msg.item) {
                const it = msg.item;
                const leftUri = vscode.Uri.from(buildRfaUriComponents(it.baseRfaPath, it.baseMember, "LEVEL"));
                const rightUri = vscode.Uri.file(it.diskPath);
                const title = `${path.basename(it.shortPath)} (${it.baseRfa} <-> Local)`;
                await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title);
            } else if (msg.type === "openLocal" && msg.item && msg.item.diskPath) {
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(msg.item.diskPath));
                await vscode.window.showTextDocument(doc, { preview: false });
            } else if (msg.type === "revealLocal" && msg.item && msg.item.diskPath) {
                await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(msg.item.diskPath));
            } else if (msg.type === "openRfa" && msg.item && msg.item.baseRfaPath) {
                const uri = vscode.Uri.from(buildRfaUriComponents(msg.item.baseRfaPath, msg.item.baseMember, "LEVEL"));
                const doc = await vscode.workspace.openTextDocument(uri);
                await vscode.window.showTextDocument(doc, { preview: false });
            } else if (msg.type === "refresh" && callbacks && typeof callbacks.onRefresh === "function") {
                const refreshed = await callbacks.onRefresh();
                if (refreshed && refreshed.diffPayload) {
                    currentMeta = refreshed.meta || currentMeta;
                    currentDiff = refreshed.diffPayload;
                    pushData();
                }
            } else if (msg.type === "packDelta" && callbacks && typeof callbacks.onPackDelta === "function") {
                const packed = await callbacks.onPackDelta(currentMeta, currentDiff);
                if (packed && callbacks.onRefresh) {
                    const refreshed = await callbacks.onRefresh();
                    if (refreshed && refreshed.diffPayload) {
                        currentMeta = refreshed.meta || currentMeta;
                        currentDiff = refreshed.diffPayload;
                        pushData();
                    }
                }
            } else if (msg.type === "updateLatestPatch" && callbacks && typeof callbacks.onUpdateLatestPatch === "function") {
                const packed = await callbacks.onUpdateLatestPatch(currentMeta);
                if (packed && callbacks.onRefresh) {
                    const refreshed = await callbacks.onRefresh();
                    if (refreshed && refreshed.diffPayload) {
                        currentMeta = refreshed.meta || currentMeta;
                        currentDiff = refreshed.diffPayload;
                        pushData();
                    }
                }
            }
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942 Diff action failed: ${err && err.message ? err.message : String(err)}`);
        }
    });

    return panel;
}

function showLevelDiffPanel(vscode, meta, diffPayload, callbacks) {
    const panel = vscode.window.createWebviewPanel(
        "bf1942.levelDiffPanel",
        `BF1942 Diff: ${meta.levelName}`,
        vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true }
    );
    return attachLevelDiffPanel(vscode, panel, meta, diffPayload, callbacks);
}

module.exports = {
    isTextAssetPath,
    stripVfsPrefix,
    prepareDiffViewData,
    buildLevelDiffHtml,
    attachLevelDiffPanel,
    showLevelDiffPanel
};
