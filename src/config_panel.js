"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function escapeHtml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function buildConfigPanelHtml(nonce) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>BF1942: Configuration &amp; Storage</title>
<style nonce="${nonce}">
    :root {
        --bg: var(--vscode-editor-background);
        --fg: var(--vscode-editor-foreground);
        --muted: var(--vscode-descriptionForeground);
        --border: var(--vscode-panel-border, rgba(128,128,128,0.28));
        --card-bg: var(--vscode-sideBar-background, rgba(128,128,128,0.08));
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
        padding: 20px 24px 36px;
        background: var(--bg);
        color: var(--fg);
        font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
        font-size: 13px;
        line-height: 1.45;
    }
    .wrap {
        max-width: 920px;
        margin: 0 auto;
    }
    header {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 18px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--border);
    }
    h1 {
        margin: 0;
        font-size: 19px;
        font-weight: 600;
    }
    .subtitle {
        color: var(--muted);
        font-size: 12px;
        margin-top: 3px;
    }
    .header-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .card {
        background: var(--card-bg);
        border: 1px solid var(--border);
        border-radius: 6px;
        margin-bottom: 16px;
        overflow: hidden;
    }
    .card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 14px;
        border-bottom: 1px solid var(--border);
        font-weight: 600;
        font-size: 13px;
        letter-spacing: 0.2px;
    }
    .row {
        display: grid;
        grid-template-columns: minmax(210px, 1.1fr) minmax(240px, 2fr) auto;
        align-items: center;
        gap: 12px 14px;
        padding: 12px 14px;
        border-bottom: 1px solid var(--border);
    }
    .row:last-child { border-bottom: none; }
    @media (max-width: 720px) {
        .row { grid-template-columns: 1fr; }
    }
    .label-col {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .label-title {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        font-weight: 600;
    }
    .label-desc {
        color: var(--muted);
        font-size: 11.5px;
    }
    .badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.2px;
        white-space: nowrap;
        border: 1px solid transparent;
    }
    .badge .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        display: inline-block;
    }
    .badge-ok {
        color: var(--ok);
        background: rgba(63, 185, 80, 0.14);
        border-color: rgba(63, 185, 80, 0.35);
    }
    .badge-ok .dot { background: var(--ok); }
    .badge-warn {
        color: var(--warn);
        background: rgba(210, 153, 34, 0.14);
        border-color: rgba(210, 153, 34, 0.38);
    }
    .badge-warn .dot { background: var(--warn); }
    .badge-err {
        color: var(--err);
        background: rgba(248, 81, 73, 0.14);
        border-color: rgba(248, 81, 73, 0.38);
    }
    .badge-err .dot { background: var(--err); }
    .badge-info {
        color: var(--info);
        background: rgba(88, 166, 255, 0.14);
        border-color: rgba(88, 166, 255, 0.35);
    }
    .badge-info .dot { background: var(--info); }
    .badge-off {
        color: var(--muted);
        background: rgba(128, 128, 128, 0.14);
        border-color: rgba(128, 128, 128, 0.35);
    }
    .badge-off .dot { background: var(--muted); }

    .value-col {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    .path-box {
        font-family: var(--vscode-editor-font-family, Consolas, monospace);
        font-size: 12px;
        padding: 5px 8px;
        border-radius: 4px;
        background: var(--input-bg);
        border: 1px solid var(--input-border);
        color: var(--input-fg);
        word-break: break-all;
    }
    .path-box.empty {
        color: var(--muted);
        font-style: italic;
        font-family: inherit;
    }
    .inline-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
    }
    .actions-col {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        justify-content: flex-end;
    }
    select, input[type="number"] {
        background: var(--input-bg);
        color: var(--input-fg);
        border: 1px solid var(--input-border);
        border-radius: 4px;
        padding: 5px 8px;
        font-size: 12.5px;
        font-family: inherit;
    }
    input[type="number"] { width: 76px; }
    button {
        cursor: pointer;
        border: none;
        border-radius: 4px;
        padding: 5px 11px;
        font-size: 12px;
        font-family: inherit;
        font-weight: 500;
        background: var(--btn2-bg);
        color: var(--btn2-fg);
        white-space: nowrap;
    }
    button:hover { background: var(--btn2-hover); }
    button.primary {
        background: var(--btn-bg);
        color: var(--btn-fg);
    }
    button.primary:hover { background: var(--btn-hover); }
    button:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .probe-banner {
        margin: 0 0 16px;
        padding: 10px 14px;
        border-radius: 6px;
        font-size: 12.5px;
        font-weight: 500;
        border: 1px solid var(--border);
        display: none;
    }
    .probe-banner.show { display: block; }
    .probe-banner.ok {
        border-color: rgba(63, 185, 80, 0.45);
        background: rgba(63, 185, 80, 0.1);
        color: var(--ok);
    }
    .probe-banner.err {
        border-color: rgba(248, 81, 73, 0.45);
        background: rgba(248, 81, 73, 0.1);
        color: var(--err);
    }
    .probe-banner.busy {
        border-color: rgba(88, 166, 255, 0.45);
        background: rgba(88, 166, 255, 0.1);
        color: var(--info);
    }
    .meta-note {
        font-size: 11.5px;
        color: var(--muted);
    }
    .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
    <header>
        <div>
            <h1>Battlefield 1942 Toolkit — Configuration &amp; Storage</h1>
            <div class="subtitle" id="envSummary">Loading status...</div>
        </div>
        <div class="header-actions">
            <button class="primary" data-action="testEngine">Test RFA Engine</button>
            <button data-action="clearCache">Clear VFS Cache</button>
            <button data-action="openRawSettings">Open VS Code Settings</button>
        </div>
    </header>

    <div id="probeBanner" class="probe-banner"></div>

    <!-- Section 1: Core Paths & RFA Engine -->
    <section class="card">
        <div class="card-header">
            <span>Core Paths &amp; RFA Engine</span>
            <span class="meta-note">Tier 1 editing works without these; required for .rfa browsing, auditing &amp; packing</span>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>BF1942 Game Install Folder</span>
                    <span id="badgeGame" class="badge badge-warn"><span class="dot"></span><span>Missing</span></span>
                </div>
                <div class="label-desc">Main Battlefield 1942 folder containing <code>Mods/bf1942/Archives/</code></div>
            </div>
            <div class="value-col">
                <div id="valGame" class="path-box empty">Not configured</div>
                <div id="noteGame" class="meta-note"></div>
            </div>
            <div class="actions-col">
                <button class="primary" data-action="browseGame">Browse...</button>
                <button data-action="clearGame" id="btnClearGame">Clear</button>
            </div>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>Extraction Readout Scripts</span>
                    <span id="badgeReadout" class="badge badge-warn"><span class="dot"></span><span>Missing</span></span>
                </div>
                <div class="label-desc">External <code>BF1942-Extraction-Readout-Scripts</code> folder with <code>refractor_flat_archive.py</code></div>
            </div>
            <div class="value-col">
                <div id="valReadout" class="path-box empty">Not configured</div>
                <div id="noteReadout" class="meta-note"></div>
            </div>
            <div class="actions-col">
                <button class="primary" data-action="browseReadout">Browse...</button>
                <button data-action="clearReadout" id="btnClearReadout">Clear</button>
            </div>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>Python Executable (python-lzo)</span>
                    <span id="badgePython" class="badge badge-info"><span class="dot"></span><span>System PATH</span></span>
                </div>
                <div class="label-desc">Python interpreter from an env with <code>python-lzo</code> installed</div>
            </div>
            <div class="value-col">
                <div id="valPython" class="path-box">python</div>
                <div id="notePython" class="meta-note"></div>
            </div>
            <div class="actions-col">
                <button class="primary" data-action="browsePython">Browse...</button>
                <button data-action="clearPython" id="btnClearPython">Reset</button>
            </div>
        </div>
    </section>

    <!-- Section 2: Backups & Disk Usage -->
    <section class="card">
        <div class="card-header">
            <span>.rfa Backups &amp; Disk Storage</span>
            <span class="meta-note" id="backupUsageHeader">0 B used</span>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>Backup Policy</span>
                    <span id="badgeBackups" class="badge badge-info"><span class="dot"></span><span>Ask First</span></span>
                </div>
                <div class="label-desc">Saves a pristine <code>.original</code> + rolling snapshots off-game-dir before overwriting existing <code>.rfa</code> files</div>
            </div>
            <div class="value-col">
                <div class="inline-controls">
                    <select id="selBackupsMode" aria-label="Backup Mode">
                        <option value="ask">Ask on first overwrite (default)</option>
                        <option value="workspace">Workspace folder (&lt;project&gt;/backup/)</option>
                        <option value="system">VS Code System Storage</option>
                        <option value="custom">Custom folder...</option>
                        <option value="disabled">Disabled (no backups)</option>
                    </select>
                </div>
                <div id="valBackupRoot" class="path-box empty">No backup folder active</div>
                <div id="noteBackups" class="meta-note"></div>
            </div>
            <div class="actions-col">
                <button data-action="browseBackupCustom" id="btnBrowseBackupCustom" class="hidden">Folder...</button>
                <button data-action="revealBackups" id="btnRevealBackups">Open Folder</button>
                <button data-action="manageBackups">Manage / Clean...</button>
            </div>
        </div>

        <div class="row" id="rowMaxRolling">
            <div class="label-col">
                <div class="label-title">
                    <span>Max Rolling Snapshots</span>
                </div>
                <div class="label-desc">Per archive: <code>0</code> keeps only the pristine <code>.original</code> copy; <code>3</code> is recommended (max 20)</div>
            </div>
            <div class="value-col">
                <div class="inline-controls">
                    <input type="number" id="inpMaxRolling" min="0" max="20" step="1" value="3">
                    <button data-action="saveMaxRolling">Save Limit</button>
                </div>
            </div>
            <div class="actions-col"></div>
        </div>
    </section>

    <!-- Section 3: Operation Audit Log -->
    <section class="card">
        <div class="card-header">
            <span>Operation Audit Log</span>
            <span class="meta-note">Tracks every pack, delta patch, XML compile, and backup restore</span>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>Audit Log Policy</span>
                    <span id="badgeLog" class="badge badge-info"><span class="dot"></span><span>Ask First</span></span>
                </div>
                <div class="label-desc">Appends a compact JSONL history of build and overwrite operations</div>
            </div>
            <div class="value-col">
                <div class="inline-controls">
                    <select id="selLogMode" aria-label="Operation Log Mode">
                        <option value="ask">Ask on first operation (default)</option>
                        <option value="workspace">Workspace folder (&lt;project&gt;/log/)</option>
                        <option value="system">VS Code System Storage</option>
                        <option value="custom">Custom folder...</option>
                        <option value="disabled">Disabled</option>
                    </select>
                </div>
                <div id="valLogPath" class="path-box empty">No log file active</div>
            </div>
            <div class="actions-col">
                <button data-action="browseLogCustom" id="btnBrowseLogCustom" class="hidden">Folder...</button>
                <button class="primary" data-action="showLog">Show Log</button>
            </div>
        </div>
    </section>

    <!-- Section 4: Editor Tabs & Problems Panel -->
    <section class="card">
        <div class="card-header">
            <span>Editor Tabs &amp; Problems Panel</span>
            <span class="meta-note">Controls split behavior and what appears in VS Code's bottom Problems panel</span>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>Target Editor Column</span>
                    <span id="badgeOpenCol" class="badge badge-info"><span class="dot"></span><span>Auto</span></span>
                </div>
                <div class="label-desc"><code>Auto</code> reuses the other split if 2+ editor groups are open, or stays in the active group when only 1 column is open (great alongside side chat panels).</div>
            </div>
            <div class="value-col">
                <div class="inline-controls">
                    <select id="selOpenTargetColumn" aria-label="Target Editor Column">
                        <option value="auto">Auto — reuse split if open, else Active (Recommended)</option>
                        <option value="active">Active — always open in current editor group</option>
                        <option value="beside">Beside — always split beside current editor</option>
                    </select>
                </div>
            </div>
            <div class="actions-col"></div>
        </div>

        <div class="row">
            <div class="label-col">
                <div class="label-title">
                    <span>Problems Panel Scope</span>
                    <span id="badgeProblemsScope" class="badge badge-ok"><span class="dot"></span><span>Visible Files</span></span>
                </div>
                <div class="label-desc"><code>Visible Editors Only</code> keeps the bottom Problems panel fast and clean across side-by-side splits, while Mod Browser badges and the Audit Report always show full-mod findings.</div>
            </div>
            <div class="value-col">
                <div class="inline-controls">
                    <select id="selProblemsPanelScope" aria-label="Problems Panel Scope">
                        <option value="visibleEditors">Visible Editors Only — active &amp; side-by-side files (Recommended)</option>
                        <option value="activeLevel">Active Level — all files in current level</option>
                        <option value="all">Entire Mod — publish all audit findings</option>
                    </select>
                </div>
            </div>
            <div class="actions-col"></div>
        </div>
    </section>
</div>

<script nonce="${nonce}">
(function () {
    const vscode = acquireVsCodeApi();
    try { vscode.setState({ view: "bf1942.configPanel" }); } catch (_e) {}

    function setBadge(el, tone, text) {
        el.className = "badge badge-" + tone;
        el.innerHTML = '<span class="dot"></span><span></span>';
        el.lastChild.textContent = text;
    }

    function setPathBox(el, value, emptyLabel) {
        if (value) {
            el.className = "path-box";
            el.textContent = value;
        } else {
            el.className = "path-box empty";
            el.textContent = emptyLabel;
        }
    }

    function render(s) {
        const parts = [];
        parts.push("Active Mod: " + (s.activeMod || "bf1942"));
        if (s.currentModRoot) parts.push("Unpacked Mod: " + s.currentModRoot);
        if (s.gitDetected) parts.push("Git repo detected");
        document.getElementById("envSummary").textContent = parts.join("  ·  ");

        // Game Install
        if (s.gameOk) {
            setBadge(document.getElementById("badgeGame"), "ok", "Configured");
            document.getElementById("noteGame").textContent = s.gameSource === "local-paths" ? "Loaded from local-paths.json" : (s.installedModsCount > 0 ? s.installedModsCount + " mod(s) detected in Mods/" : "");
        } else if (s.gameInstallPath) {
            setBadge(document.getElementById("badgeGame"), "err", "Path Not Found");
            document.getElementById("noteGame").textContent = "Directory does not exist on disk";
        } else {
            setBadge(document.getElementById("badgeGame"), "warn", "Missing");
            document.getElementById("noteGame").textContent = "Optional — required for game Mods/*.rfa lookups & direct deploy";
        }
        setPathBox(document.getElementById("valGame"), s.gameInstallPath, "Not configured — click Browse...");
        document.getElementById("btnClearGame").disabled = !s.gameSettingExplicit;

        // Readout Scripts
        if (s.readoutOk) {
            setBadge(document.getElementById("badgeReadout"), "ok", "Configured");
            document.getElementById("noteReadout").textContent = s.readoutSource === "local-paths" ? "Loaded from local-paths.json" : "refractor_flat_archive.py verified";
        } else if (s.readoutScriptsPath) {
            setBadge(document.getElementById("badgeReadout"), "err", "Invalid Folder");
            document.getElementById("noteReadout").textContent = "refractor_flat_archive.py not found in this folder";
        } else {
            setBadge(document.getElementById("badgeReadout"), "warn", "Missing");
            document.getElementById("noteReadout").textContent = "Required to read/pack .rfa archives and compile XMLs";
        }
        setPathBox(document.getElementById("valReadout"), s.readoutScriptsPath, "Not configured — click Browse...");
        document.getElementById("btnClearReadout").disabled = !s.readoutSettingExplicit;

        // Python
        if (s.pythonExplicit && s.pythonExists) {
            setBadge(document.getElementById("badgePython"), "ok", "Configured");
            document.getElementById("notePython").textContent = s.pythonSource === "local-paths" ? "Loaded from local-paths.json" : "Custom interpreter configured";
        } else if (s.pythonExplicit && !s.pythonExists) {
            setBadge(document.getElementById("badgePython"), "err", "Not Found");
            document.getElementById("notePython").textContent = "Configured python executable was not found on disk";
        } else {
            setBadge(document.getElementById("badgePython"), "info", "System PATH");
            document.getElementById("notePython").textContent = "Using default 'python' from PATH (click Test RFA Engine to verify python-lzo)";
        }
        setPathBox(document.getElementById("valPython"), s.pythonPath || "python", "python (system PATH)");
        document.getElementById("btnClearPython").disabled = !s.pythonSettingExplicit;

        // Backups
        const bMode = s.backupsMode || "ask";
        document.getElementById("selBackupsMode").value = bMode;
        document.getElementById("inpMaxRolling").value = String(s.maxRollingBackups ?? 3);
        document.getElementById("btnBrowseBackupCustom").classList.toggle("hidden", bMode !== "custom");
        document.getElementById("btnRevealBackups").disabled = !s.backupRoot;
        document.getElementById("backupUsageHeader").textContent =
            bMode === "disabled" ? "Disabled" : (s.backupTotalLabel + " across " + s.backupTargetCount + " archive(s)");

        if (bMode === "disabled") {
            setBadge(document.getElementById("badgeBackups"), "off", "Disabled");
            setPathBox(document.getElementById("valBackupRoot"), "", "Backups are disabled");
            document.getElementById("noteBackups").textContent = s.gitDetected ? "Git repo detected — source files are tracked in Git" : "No backup copies will be written before overwriting .rfa files";
        } else if (bMode === "ask") {
            setBadge(document.getElementById("badgeBackups"), "info", "Ask First");
            setPathBox(document.getElementById("valBackupRoot"), "", "Will ask before overwriting an existing game .rfa");
            document.getElementById("noteBackups").textContent = s.gitDetected ? "Git repo detected — will suggest Disabled or .original-only on first overwrite" : "Will suggest Workspace (<project>/backup/) on first overwrite";
        } else {
            const capLabel = Number(s.maxRollingBackups) === 0 ? ".original only" : (s.maxRollingBackups + " rolling + .original");
            setBadge(document.getElementById("badgeBackups"), "ok", "Enabled · " + bMode);
            setPathBox(document.getElementById("valBackupRoot"), s.backupRoot, bMode === "custom" ? "Select a custom backup folder..." : "Pending workspace root");
            document.getElementById("noteBackups").textContent = "Retention: " + capLabel + " · Using " + s.backupTotalLabel;
        }

        // Operation Log
        const lMode = s.operationLogMode || "ask";
        document.getElementById("selLogMode").value = lMode;
        document.getElementById("btnBrowseLogCustom").classList.toggle("hidden", lMode !== "custom");
        if (lMode === "disabled") {
            setBadge(document.getElementById("badgeLog"), "off", "Disabled");
            setPathBox(document.getElementById("valLogPath"), "", "Operation log is disabled");
        } else if (lMode === "ask") {
            setBadge(document.getElementById("badgeLog"), "info", "Ask First");
            setPathBox(document.getElementById("valLogPath"), "", "Will ask on first pack, patch, or XML compile");
        } else {
            setBadge(document.getElementById("badgeLog"), "ok", "Enabled · " + lMode);
            setPathBox(document.getElementById("valLogPath"), s.logFilePath, lMode === "custom" ? "Select a custom log folder..." : "Pending workspace root");
        }

        // Target Editor Column
        const openCol = s.openTargetColumn || "auto";
        document.getElementById("selOpenTargetColumn").value = openCol;
        if (openCol === "auto") {
            setBadge(document.getElementById("badgeOpenCol"), "ok", "Auto");
        } else if (openCol === "beside") {
            setBadge(document.getElementById("badgeOpenCol"), "info", "Beside");
        } else {
            setBadge(document.getElementById("badgeOpenCol"), "info", "Active");
        }

        // Problems Panel Scope
        const probScope = s.problemsPanelScope || "visibleEditors";
        document.getElementById("selProblemsPanelScope").value = probScope;
        if (probScope === "visibleEditors") {
            setBadge(document.getElementById("badgeProblemsScope"), "ok", "Visible Files");
        } else if (probScope === "activeLevel") {
            setBadge(document.getElementById("badgeProblemsScope"), "info", "Active Level");
        } else {
            setBadge(document.getElementById("badgeProblemsScope"), "warn", "Entire Mod");
        }

        // Probe status banner
        const banner = document.getElementById("probeBanner");
        if (s.probeState && s.probeState.text) {
            banner.className = "probe-banner show " + (s.probeState.tone || "busy");
            banner.textContent = s.probeState.text;
        } else {
            banner.className = "probe-banner";
        }
    }

    document.addEventListener("click", (e) => {
        const btn = e.target.closest("button[data-action]");
        if (!btn || btn.disabled) return;
        const action = btn.getAttribute("data-action");
        if (action === "saveMaxRolling") {
            const val = Number(document.getElementById("inpMaxRolling").value);
            vscode.postMessage({ type: "setMaxRolling", value: val });
            return;
        }
        vscode.postMessage({ type: action });
    });

    document.getElementById("selBackupsMode").addEventListener("change", (e) => {
        vscode.postMessage({ type: "setBackupsMode", value: e.target.value });
    });
    document.getElementById("selLogMode").addEventListener("change", (e) => {
        vscode.postMessage({ type: "setLogMode", value: e.target.value });
    });
    document.getElementById("selOpenTargetColumn").addEventListener("change", (e) => {
        vscode.postMessage({ type: "setOpenTargetColumn", value: e.target.value });
    });
    document.getElementById("selProblemsPanelScope").addEventListener("change", (e) => {
        vscode.postMessage({ type: "setProblemsPanelScope", value: e.target.value });
    });

    window.addEventListener("message", (event) => {
        const msg = event.data;
        if (msg && msg.type === "state" && msg.data) {
            render(msg.data);
        }
    });

    vscode.postMessage({ type: "ready" });
})();
</script>
</body>
</html>`;
}

function createConfigPanelController(vscode, context, handlers) {
    let panel = null;
    let lastProbeState = null;

    function collectState() {
        const base = handlers.getSnapshot();
        return Object.assign({}, base, { probeState: lastProbeState });
    }

    function pushState() {
        if (!panel) return;
        panel.webview.postMessage({ type: "state", data: collectState() });
    }

    const cfgWatcher = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("bf1942")) {
            pushState();
        }
    });
    context.subscriptions.push(cfgWatcher);

    function attachPanel(targetPanel) {
        panel = targetPanel;
        panel.title = "BF1942: Configuration & Storage";
        panel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-settings.svg"));
        panel.webview.options = { enableScripts: true };
        const nonce = crypto.randomBytes(16).toString("hex");
        panel.webview.html = buildConfigPanelHtml(nonce);

        panel.onDidDispose(() => {
            if (panel === targetPanel) {
                panel = null;
            }
        });

        panel.webview.onDidReceiveMessage(async (msg) => {
            if (!msg || !msg.type) return;
            try {
                if (msg.type === "ready") {
                    pushState();
                    return;
                }
                if (msg.type === "browseGame") {
                    await handlers.browseGame();
                } else if (msg.type === "clearGame") {
                    await handlers.clearSetting("gameInstallPath");
                } else if (msg.type === "browseReadout") {
                    await handlers.browseReadout();
                } else if (msg.type === "clearReadout") {
                    await handlers.clearSetting("readoutScriptsPath");
                } else if (msg.type === "browsePython") {
                    await handlers.browsePython();
                } else if (msg.type === "clearPython") {
                    await handlers.clearSetting("pythonPath");
                } else if (msg.type === "testEngine") {
                    lastProbeState = { tone: "busy", text: "Testing Python, python-lzo, Readout Scripts, and game install path..." };
                    pushState();
                    const res = await handlers.testEngine();
                    lastProbeState = {
                        tone: res.ok ? "ok" : "err",
                        text: res.message
                    };
                } else if (msg.type === "setBackupsMode") {
                    await handlers.setBackupsMode(msg.value);
                } else if (msg.type === "browseBackupCustom") {
                    await handlers.browseBackupCustom();
                } else if (msg.type === "setMaxRolling") {
                    await handlers.setMaxRolling(msg.value);
                } else if (msg.type === "revealBackups") {
                    await handlers.revealBackups();
                } else if (msg.type === "manageBackups") {
                    await handlers.manageBackups();
                } else if (msg.type === "setLogMode") {
                    await handlers.setLogMode(msg.value);
                } else if (msg.type === "setOpenTargetColumn") {
                    if (typeof handlers.setOpenTargetColumn === "function") {
                        await handlers.setOpenTargetColumn(msg.value);
                    }
                } else if (msg.type === "setProblemsPanelScope") {
                    if (typeof handlers.setProblemsPanelScope === "function") {
                        await handlers.setProblemsPanelScope(msg.value);
                    }
                } else if (msg.type === "browseLogCustom") {
                    await handlers.browseLogCustom();
                } else if (msg.type === "showLog") {
                    await handlers.showLog();
                } else if (msg.type === "clearCache") {
                    await handlers.clearCache();
                } else if (msg.type === "openRawSettings") {
                    await vscode.commands.executeCommand("workbench.action.openSettings", "bf1942.");
                }
            } catch (err) {
                lastProbeState = { tone: "err", text: `Error: ${err && err.message ? err.message : String(err)}` };
            }
            pushState();
        });
    }

    function open() {
        if (panel) {
            panel.reveal(vscode.ViewColumn.Active);
            pushState();
            return;
        }

        const newPanel = vscode.window.createWebviewPanel(
            "bf1942.configPanel",
            "BF1942: Configuration & Storage",
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true }
        );
        attachPanel(newPanel);
    }

    function revive(existingPanel) {
        if (panel && panel !== existingPanel) {
            try { panel.dispose(); } catch (_e) {}
        }
        attachPanel(existingPanel);
    }

    return { open, revive, pushState };
}

module.exports = {
    buildConfigPanelHtml,
    createConfigPanelController
};
