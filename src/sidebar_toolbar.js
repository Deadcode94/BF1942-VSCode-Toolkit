"use strict";

const crypto = require("crypto");

const TOOLBAR_VIEW_ID = "bf1942.toolbar";

const ALLOWED_COMMANDS = new Set([
    "bf1942.selectMod",
    "bf1942.validateMod",
    "bf1942.openAuditReport",
    "bf1942.browseSymbols",
    "bf1942.openMaterialMatrix",
    "bf1942.scaffoldNew",
    "bf1942.configurePaths",
    "bf1942.quickBuildPack",
    "bf1942.runGame",
    "bf1942.launchDebugger",
    "bf1942.checkLevel",
    "bf1942.refreshModExplorer",
    "bf1942.openWalkthrough"
]);

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function buildSidebarToolbarHtml(initialState = {}) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const safeState = JSON.stringify(initialState || {}).replace(/</g, "\\u003c");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
    :root {
        --bg: var(--vscode-sideBar-background, #252526);
        --fg: var(--vscode-foreground, #cccccc);
        --muted: var(--vscode-descriptionForeground, #999999);
        --border: var(--vscode-panel-border, rgba(128,128,128,0.28));
        --btn-bg: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.16));
        --btn-fg: var(--vscode-button-secondaryForeground, var(--vscode-foreground, #cccccc));
        --btn-hover: var(--vscode-button-secondaryHoverBackground, rgba(128,128,128,0.28));
        --pri-bg: var(--vscode-button-background, #0e639c);
        --pri-fg: var(--vscode-button-foreground, #ffffff);
        --pri-hover: var(--vscode-button-hoverBackground, #1177bb);
        --warn: var(--vscode-editorWarning-foreground, #cca700);
        --err: var(--vscode-editorError-foreground, #f14c4c);
        --ok: var(--vscode-testing-iconPassed, #3fb950);
        --accent: var(--vscode-textLink-foreground, #3794ff);
    }
    * { box-sizing: border-box; }
    html, body {
        margin: 0;
        padding: 0;
        background: var(--bg);
        color: var(--fg);
        font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        font-size: 11.5px;
        user-select: none;
        overflow-x: hidden;
    }
    .wrap {
        padding: 6px 8px 7px;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .mod-row {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
    }
    button {
        font-family: inherit;
        font-size: 11px;
        color: var(--btn-fg);
        background: var(--btn-bg);
        border: 1px solid var(--border);
        border-radius: 4px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        padding: 4px 7px;
        line-height: 1.2;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        transition: background 0.1s ease, border-color 0.1s ease;
    }
    button:hover { background: var(--btn-hover); }
    button:focus-visible {
        outline: 1px solid var(--vscode-focusBorder, #007fd4);
        outline-offset: 1px;
    }
    button svg {
        width: 13px;
        height: 13px;
        flex: 0 0 auto;
        stroke: currentColor;
        fill: none;
        stroke-width: 1.75;
        stroke-linecap: round;
        stroke-linejoin: round;
    }
    .mod-btn {
        flex: 1 1 auto;
        min-width: 0;
        justify-content: space-between;
        padding: 4px 7px;
        background: rgba(128,128,128,0.12);
    }
    .mod-btn-left {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        overflow: hidden;
    }
    .mod-name {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .mod-tag {
        font-size: 9.5px;
        padding: 1px 4px;
        border-radius: 3px;
        background: rgba(55, 148, 255, 0.16);
        color: var(--accent);
        flex: 0 0 auto;
    }
    .mod-tag.unpacked {
        background: rgba(63, 185, 80, 0.16);
        color: var(--ok);
    }
    .mod-tag.unconfigured {
        background: rgba(204, 167, 0, 0.2);
        color: var(--warn);
    }
    .chev { opacity: 0.7; font-size: 9px; flex: 0 0 auto; }

    .status-pill {
        flex: 0 0 auto;
        font-size: 10px;
        padding: 4px 6px;
        border-radius: 4px;
        font-weight: 600;
        gap: 4px;
    }
    .status-pill.ok {
        border-color: rgba(63, 185, 80, 0.45);
        background: rgba(63, 185, 80, 0.14);
        color: var(--ok);
    }
    .status-pill.stale {
        border-color: rgba(204, 167, 0, 0.55);
        background: rgba(204, 167, 0, 0.18);
        color: var(--warn);
    }
    .status-pill.err {
        border-color: rgba(241, 76, 76, 0.45);
        background: rgba(241, 76, 76, 0.14);
        color: var(--err);
    }
    .status-pill.busy {
        border-color: rgba(55, 148, 255, 0.45);
        background: rgba(55, 148, 255, 0.14);
        color: var(--accent);
    }
    .status-pill.none {
        color: var(--muted);
    }

    .btn-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 4px;
    }
    .act-btn {
        padding: 5px 5px;
        font-size: 11px;
        justify-content: center;
    }
    .act-btn.primary {
        background: var(--pri-bg);
        color: var(--pri-fg);
        border-color: transparent;
    }
    .act-btn.primary:hover { background: var(--pri-hover); }
    .act-btn.stale-hi {
        border-color: rgba(204, 167, 0, 0.65);
        background: rgba(204, 167, 0, 0.16);
    }
    .act-btn.stale-hi:hover { background: rgba(204, 167, 0, 0.26); }
    .act-btn.warn-btn {
        border-color: rgba(204, 167, 0, 0.6);
        background: rgba(204, 167, 0, 0.13);
        color: var(--warn);
    }
    .act-btn.warn-btn:hover { background: rgba(204, 167, 0, 0.24); }
    .act-btn.muted-btn {
        opacity: 0.52;
        color: var(--muted);
        border-style: dashed;
    }
    .act-btn.muted-btn:hover { opacity: 0.85; }
    .act-btn.ready-run {
        border-color: rgba(63, 185, 80, 0.35);
    }

    .foot-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        padding-top: 2px;
        border-top: 1px solid var(--border);
    }
    .foot-left {
        display: inline-flex;
        align-items: center;
        gap: 4px;
    }
    .link-btn {
        background: transparent;
        border-color: transparent;
        color: var(--muted);
        padding: 2px 5px;
        font-size: 10.5px;
    }
    .link-btn:hover {
        background: var(--btn-hover);
        color: var(--fg);
    }
    .link-btn.guide {
        color: var(--accent);
    }
    .dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: currentColor;
        display: inline-block;
        flex: 0 0 auto;
    }
    @media (max-width: 215px) {
        .btn-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
</style>
</head>
<body>
<div class="wrap">
    <div class="mod-row">
        <button id="btn-mod" class="mod-btn" data-cmd="bf1942.selectMod" title="Switch active BF1942 mod or unpacked dev folder">
            <span class="mod-btn-left">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2 14 5.5 8 9 2 5.5 8 2Z"/><path d="M2 8.5 8 12 14 8.5"/><path d="M2 11.5 8 15 14 11.5"/></svg>
                <span id="mod-name" class="mod-name">${escapeHtml(initialState.modName || "bf1942")}</span>
                <span id="mod-tag" class="mod-tag">${escapeHtml(initialState.modeLabel || "Installed")}</span>
            </span>
            <span class="chev" aria-hidden="true">&#9662;</span>
        </button>
        <button id="btn-status" class="status-pill none" data-cmd="bf1942.validateMod" title="Audit status — click to validate or open report">
            <span class="dot" aria-hidden="true"></span>
            <span id="status-txt">Audit</span>
        </button>
    </div>

    <div class="btn-grid">
        <button id="btn-validate" class="act-btn" data-cmd="bf1942.validateMod" title="Validate entire mod (all .con, .ssc, .rs, .sm &amp; levels) and refresh Problems">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8.5 6 12 13.5 4.5"/></svg>
            <span>Validate</span>
        </button>
        <button id="btn-audit" class="act-btn" data-cmd="bf1942.openAuditReport" title="Open interactive Audit Report dashboard">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M3 8h7M3 12h5"/><path d="M11 10.5 12.5 12 15 9.5"/></svg>
            <span>Audit</span>
        </button>
        <button id="btn-symbols" class="act-btn" data-cmd="bf1942.browseSymbols" title="Search all templates, inspect assets &amp; launch 3D Assembly">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>
            <span>Symbols</span>
        </button>
        <button id="btn-materials" class="act-btn" data-cmd="bf1942.openMaterialMatrix" title="Open MaterialManager &amp; Damage Matchup Matrix">
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="1.5"/><path d="M2 6h12M2 10h12M6 2v12M10 2v12"/></svg>
            <span>Materials</span>
        </button>
        <button id="btn-new" class="act-btn" data-cmd="bf1942.scaffoldNew" title="Create a new BF1942 map, vehicle, weapon, or mod skeleton">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>
            <span>New...</span>
        </button>
        <button id="btn-settings" class="act-btn" data-cmd="bf1942.configurePaths" title="Settings: BF1942 game path, built-in RFA/validator engine, backups &amp; logs">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4"/></svg>
            <span>Settings</span>
        </button>
        <button id="btn-build" class="act-btn" data-cmd="bf1942.quickBuildPack" title="Build &amp; Pack unpacked level/mod (.rfa, delta _00x.rfa, XMLs)">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2 14 5.2v5.6L8 14 2 10.8V5.2L8 2Z"/><path d="M2 5.2 8 8.4l6-3.2M8 8.4V14"/></svg>
            <span>Build</span>
        </button>
        <button id="btn-run" class="act-btn" data-cmd="bf1942.runGame" title="Run retail BF1942.exe from your game install folder">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 3v10l8.5-5-8.5-5Z"/></svg>
            <span>Run</span>
        </button>
        <button id="btn-debug" class="act-btn" data-cmd="bf1942.launchDebugger" title="Debug with BF1942_r.exe and capture engine logs">
            <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="6" height="7" rx="3"/><path d="M6.5 5V3.5a1.5 1.5 0 0 1 3 0V5M2.5 7.5H5M11 7.5h2.5M2.5 10.5H5M11 10.5h2.5M3.5 4.8 5.2 6M12.5 4.8 10.8 6"/></svg>
            <span>Debug</span>
        </button>
    </div>

    <div class="foot-row">
        <span class="foot-left">
            <button class="link-btn" data-cmd="bf1942.checkLevel" title="Check active file or level">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3v10l9-5-9-5Z"/></svg>
                <span>Check File</span>
            </button>
            <button class="link-btn" data-cmd="bf1942.refreshModExplorer" title="Refresh Mod Browser &amp; Files tree">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7"/><path d="M13.5 2.5v3h-3"/></svg>
                <span>Refresh</span>
            </button>
        </span>
        <button class="link-btn guide" data-cmd="bf1942.openWalkthrough" title="Open the BF1942 Toolkit Getting Started Guide">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M6.4 6.2a1.8 1.8 0 0 1 3.3.9c0 1.2-1.7 1.4-1.7 2.4"/><circle cx="8" cy="11.7" r="0.5" fill="currentColor"/></svg>
            <span>Guide</span>
        </button>
    </div>
</div>
<script nonce="${nonce}">
(function() {
    const vscode = acquireVsCodeApi();
    const modNameEl = document.getElementById("mod-name");
    const modTagEl = document.getElementById("mod-tag");
    const modBtnEl = document.getElementById("btn-mod");
    const statusBtnEl = document.getElementById("btn-status");
    const statusTxtEl = document.getElementById("status-txt");
    const validateBtnEl = document.getElementById("btn-validate");
    const auditBtnEl = document.getElementById("btn-audit");
    const buildBtnEl = document.getElementById("btn-build");
    const runBtnEl = document.getElementById("btn-run");
    const debugBtnEl = document.getElementById("btn-debug");

    function applyState(st) {
        const s = st && typeof st === "object" ? st : {};
        const isConfigured = Boolean(s.isConfigured);
        const isUnpacked = Boolean(s.isUnpacked);
        const modName = String(s.modName || "bf1942");

        modNameEl.textContent = isConfigured ? modName : "Setup BF1942";
        modTagEl.textContent = !isConfigured ? "Setup" : (isUnpacked ? "Unpacked" : "Installed");
        modTagEl.className = "mod-tag" + (!isConfigured ? " unconfigured" : (isUnpacked ? " unpacked" : ""));
        modBtnEl.setAttribute("data-cmd", isConfigured ? "bf1942.selectMod" : "bf1942.configurePaths");
        modBtnEl.title = !isConfigured
            ? "Click to configure your BF1942 game folder or unpacked mod"
            : (isUnpacked
                ? "Active unpacked mod: " + modName + (s.modRoot ? " (" + s.modRoot + ")" : "") + " — Click to switch"
                : "Active installed mod: " + modName + " — Click to switch");

        validateBtnEl.classList.remove("stale-hi", "primary");
        if (s.isBusy) {
            statusBtnEl.className = "status-pill busy";
            statusTxtEl.textContent = "Working…";
            statusBtnEl.setAttribute("data-cmd", "bf1942.openAuditReport");
            statusBtnEl.title = s.busyText ? ("Running: " + s.busyText) : "BF1942 Toolkit is indexing or checking...";
        } else if (!isConfigured) {
            statusBtnEl.className = "status-pill stale";
            statusTxtEl.textContent = "Configure";
            statusBtnEl.setAttribute("data-cmd", "bf1942.configurePaths");
            statusBtnEl.title = "Configure BF1942 install path or unpacked mod root";
        } else if (s.hasAudit && s.isStale) {
            const cnt = Number(s.staleCount) || 0;
            statusBtnEl.className = "status-pill stale";
            statusTxtEl.textContent = cnt > 0 ? ("Stale (" + cnt + ")") : "Stale";
            statusBtnEl.setAttribute("data-cmd", "bf1942.validateMod");
            statusBtnEl.title = "Audit snapshot is out of date — click to Re-validate Entire Mod";
            validateBtnEl.classList.add("stale-hi");
        } else if (s.hasAudit) {
            const errs = Number(s.auditErrors) || 0;
            const warns = Number(s.auditWarnings) || 0;
            if (errs > 0) {
                statusBtnEl.className = "status-pill err";
                statusTxtEl.textContent = errs + "E · " + warns + "W";
            } else if (warns > 0) {
                statusBtnEl.className = "status-pill stale";
                statusTxtEl.textContent = warns + "W";
            } else {
                statusBtnEl.className = "status-pill ok";
                statusTxtEl.textContent = "Clean";
            }
            statusBtnEl.setAttribute("data-cmd", "bf1942.openAuditReport");
            statusBtnEl.title = "Audit up to date (" + errs + " error(s), " + warns + " warning(s)) — click to open Audit Report";
        } else {
            statusBtnEl.className = "status-pill none";
            statusTxtEl.textContent = "No Audit";
            statusBtnEl.setAttribute("data-cmd", "bf1942.validateMod");
            statusBtnEl.title = "No mod audit yet — click to Validate Entire Mod";
            validateBtnEl.classList.add("primary");
        }

        if (auditBtnEl) {
            auditBtnEl.title = s.hasAudit
                ? ("Open Audit Report (" + (Number(s.auditErrors) || 0) + " errors, " + (Number(s.auditWarnings) || 0) + " warnings)")
                : "Open Audit Report (runs full mod validation if not yet audited)";
        }

        const hasUnpacked = Boolean(s.hasUnpackedTarget || s.isUnpacked);
        if (buildBtnEl) {
            buildBtnEl.classList.toggle("muted-btn", !hasUnpacked);
            buildBtnEl.title = hasUnpacked
                ? ("Build & Pack unpacked " + modName + " (.rfa, delta _00x.rfa, diff, Lexicon/Menu XMLs)")
                : "Build / Pack (not pertinent for read-only installed .rfa mods — click to browse an unpacked folder)";
        }
        if (runBtnEl) {
            const hasRetail = Boolean(s.retailExeFound);
            runBtnEl.classList.toggle("warn-btn", !hasRetail);
            runBtnEl.classList.toggle("muted-btn", hasRetail && hasUnpacked);
            runBtnEl.classList.toggle("ready-run", hasRetail && !hasUnpacked);
            runBtnEl.title = !hasRetail
                ? "BF1942.exe not found in game install folder — click to locate BF1942.exe"
                : (hasUnpacked
                    ? "Runs installed packed BF1942.exe (unpacked edits require Build & Deploy first; use Debug for live unpacked testing)"
                    : ("Run retail BF1942.exe for '" + modName + "'"));
        }
        if (debugBtnEl) {
            const hasDbg = Boolean(s.debuggerExeFound);
            const needsSep = Boolean(s.debuggerNeedsSeparate);
            debugBtnEl.classList.toggle("warn-btn", !hasDbg);
            debugBtnEl.title = hasDbg
                ? ("Debug '" + modName + "' with BF1942_r.exe (log capture)")
                : (needsSep
                    ? "Unpacked mod active: separate BF1942_r.exe not found in dev folder — click to locate or use game folder debugger"
                    : "BF1942_r.exe not found — click to locate BF1942_r.exe");
        }
    }

    document.addEventListener("click", (ev) => {
        const btn = ev.target && ev.target.closest ? ev.target.closest("button[data-cmd]") : null;
        if (!btn) return;
        const cmd = btn.getAttribute("data-cmd");
        if (cmd) {
            vscode.postMessage({ type: "command", command: cmd });
        }
    });

    window.addEventListener("message", (ev) => {
        const msg = ev.data;
        if (msg && msg.type === "state") {
            applyState(msg.state);
        }
    });

    applyState(${safeState});
})();
</script>
</body>
</html>`;
}

function registerSidebarToolbar(vscode, context, vfsCtrl) {
    let activeView = null;

    const getState = () => (vfsCtrl && typeof vfsCtrl.getToolbarState === "function")
        ? vfsCtrl.getToolbarState()
        : { modName: "bf1942", isUnpacked: false, isConfigured: false, hasAudit: false };

    const pushState = () => {
        if (!activeView || !activeView.webview) return;
        try {
            activeView.webview.postMessage({ type: "state", state: getState() });
        } catch (_e) {
            // webview may be disposed
        }
    };

    const provider = {
        resolveWebviewView(webviewView) {
            activeView = webviewView;
            webviewView.webview.options = { enableScripts: true };
            webviewView.webview.html = buildSidebarToolbarHtml(getState());

            webviewView.webview.onDidReceiveMessage((msg) => {
                if (!msg || msg.type !== "command" || typeof msg.command !== "string") return;
                if (!ALLOWED_COMMANDS.has(msg.command)) return;
                Promise.resolve(vscode.commands.executeCommand(msg.command)).catch((err) => {
                    const errMsg = (err && err.message) ? err.message : String(err);
                    if (vfsCtrl && vfsCtrl.outputChannel && typeof vfsCtrl.outputChannel.appendLine === "function") {
                        vfsCtrl.outputChannel.appendLine(`[BF1942 Toolbar] Command '${msg.command}' failed: ${errMsg}`);
                    }
                    if (vscode.window && typeof vscode.window.showErrorMessage === "function") {
                        vscode.window.showErrorMessage(`BF1942: Action '${msg.command}' failed: ${errMsg}`);
                    }
                });
            });

            webviewView.onDidChangeVisibility(() => {
                if (webviewView.visible) pushState();
            });

            webviewView.onDidDispose(() => {
                if (activeView === webviewView) activeView = null;
            });
        }
    };

    const reg = vscode.window.registerWebviewViewProvider(TOOLBAR_VIEW_ID, provider, {
        webviewOptions: { retainContextWhenHidden: true }
    });

    const subs = [reg];
    if (vfsCtrl && typeof vfsCtrl.onDidChangeContext === "function") {
        subs.push(vfsCtrl.onDidChangeContext(() => pushState()));
    }
    if (vscode.workspace && typeof vscode.workspace.onDidChangeConfiguration === "function") {
        subs.push(vscode.workspace.onDidChangeConfiguration((e) => {
            if (e && typeof e.affectsConfiguration === "function" && e.affectsConfiguration("bf1942")) {
                pushState();
            }
        }));
    }
    context.subscriptions.push(...subs);

    return { refresh: pushState };
}

module.exports = {
    TOOLBAR_VIEW_ID,
    ALLOWED_COMMANDS,
    buildSidebarToolbarHtml,
    registerSidebarToolbar
};
