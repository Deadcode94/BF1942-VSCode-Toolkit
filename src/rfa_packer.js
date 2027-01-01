"use strict";

const fs = require("fs");
const path = require("path");
const backupMgr = require("./backup_manager");
const opLog = require("./operation_log");
const levelDiffPanel = require("./level_diff_panel");
const rfaArchive = require("./rfa_archive");
const xmlCompiler = require("./bf42_xml_compiler");
const { detectUnpackedModRoot, detectModFromRfaPath } = require("./vfs_integration");

/**
 * Derive a sensible project root folder for local build/, backup/, and log/ folders.
 */
function resolveProjectRoot(vscode, sourcePathOrNull, currentModRoot) {
    if (sourcePathOrNull) {
        const gitRoot = backupMgr.findGitRepoRoot(sourcePathOrNull);
        if (gitRoot) return gitRoot;
    }
    if (currentModRoot) {
        const base = path.basename(currentModRoot).toLowerCase();
        return base === "src" ? path.dirname(currentModRoot) : currentModRoot;
    }
    if (Array.isArray(vscode.workspace.workspaceFolders) && vscode.workspace.workspaceFolders.length > 0) {
        return vscode.workspace.workspaceFolders[0].uri.fsPath;
    }
    if (sourcePathOrNull) {
        return path.dirname(path.resolve(sourcePathOrNull));
    }
    return null;
}

function getStorageSettings(vscode) {
    const cfg = vscode.workspace.getConfiguration("bf1942");
    return {
        backupsMode: String(cfg.get("backupsMode", "ask") || "ask").trim().toLowerCase(),
        backupsCustomPath: String(cfg.get("backupsCustomPath", "") || "").trim(),
        maxRollingBackups: Math.max(0, Math.min(20, Number(cfg.get("maxRollingBackups", 3)) || 0)),
        operationLogMode: String(cfg.get("operationLogMode", "ask") || "ask").trim().toLowerCase(),
        operationLogCustomPath: String(cfg.get("operationLogCustomPath", "") || "").trim()
    };
}

function parsePatchSuffix(filePath) {
    const baseName = path.basename(String(filePath || ""));
    const stem = baseName.toLowerCase().endsWith(".rfa") ? baseName.slice(0, -4) : baseName;
    const m = /^(.*?)_(\d{1,4})$/.exec(stem);
    if (m && m[1]) {
        return { baseStem: m[1], patchNum: parseInt(m[2], 10), isPatch: true, filename: baseName };
    }
    return { baseStem: stem, patchNum: -1, isPatch: false, filename: baseName };
}

/**
 * Find all base + _NNN.rfa files matching a base stem in targetDir (e.g. El_Alamein.rfa, El_Alamein_001.rfa),
 * sorted strictly from base (-1) -> _001 (1) -> _002 (2) -> ... -> _010 (10).
 */
function findMatchingArchiveStack(targetDir, baseStem) {
    if (!targetDir || !fs.existsSync(targetDir) || !baseStem) return [];
    const want = baseStem.toLowerCase();
    const found = [];
    try {
        for (const e of fs.readdirSync(targetDir, { withFileTypes: true })) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
            const info = parsePatchSuffix(e.name);
            if (info.baseStem.toLowerCase() === want) {
                found.push({ fullPath: path.join(targetDir, e.name), patchNum: info.patchNum, name: e.name });
            }
        }
    } catch (_err) {
        return [];
    }
    found.sort((a, b) => {
        if (a.patchNum !== b.patchNum) return a.patchNum - b.patchNum;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    });
    return found.map((x) => x.fullPath);
}

/**
 * Compute delta-patch target options for a sorted base + _NNN.rfa archive stack.
 *
 * When one or more _NNN.rfa patches already exist above a lower layer, offers:
 *   1. Update / Rebuild Latest Patch (_00k.rfa): diffs ONLY against layers strictly below _00k
 *      so previous edits inside _00k are preserved cumulatively (ideal for dev iteration).
 *   2. Create New Next Patch (_00k+1.rfa): diffs against the entire stack (for shipping a new patch).
 *   3. (If multiple patches exist) Rebuild Earlier Patch (_00j.rfa): diffs against layers below _00j.
 */
function computeDeltaPatchTargets(baseRfas) {
    const stack = Array.isArray(baseRfas) ? baseRfas.slice() : [];
    const parsed = stack.map((p) => Object.assign({ fullPath: p }, parsePatchSuffix(p)));
    parsed.sort((a, b) => {
        if (a.patchNum !== b.patchNum) return a.patchNum - b.patchNum;
        return a.filename.toLowerCase().localeCompare(b.filename.toLowerCase());
    });
    const sortedPaths = parsed.map((x) => x.fullPath);
    const baseStem = parsed.length > 0 ? parsed[0].baseStem : "patch";
    let maxPatch = 0;
    for (const item of parsed) {
        if (item.isPatch && item.patchNum > maxPatch) maxPatch = item.patchNum;
    }
    const nextNum = maxPatch + 1;
    const nextPatchName = `${baseStem}_${String(nextNum).padStart(3, "0")}.rfa`;

    const patchIndices = [];
    for (let i = 0; i < parsed.length; i++) {
        if (parsed[i].isPatch && i > 0) {
            patchIndices.push(i);
        }
    }

    const options = [];
    let latestPatch = null;

    if (patchIndices.length > 0) {
        const latestIdx = patchIndices[patchIndices.length - 1];
        const latest = parsed[latestIdx];
        const lowerPaths = sortedPaths.slice(0, latestIdx);
        latestPatch = {
            targetFilename: latest.filename,
            existingTargetPath: latest.fullPath,
            diffBaseRfas: lowerPaths,
            patchNum: latest.patchNum
        };
        options.push({
            mode: "update",
            targetFilename: latest.filename,
            existingTargetPath: latest.fullPath,
            diffBaseRfas: lowerPaths,
            label: `$(sync) Update Existing Patch: ${latest.filename}`,
            description: "Recommended for dev iteration — keeps all changes in one patch",
            detail: `Diffs strictly against [${lowerPaths.map((p) => path.basename(p)).join(" -> ")}] and overwrites ${latest.filename} (backup check)`
        });
    }

    options.push({
        mode: "new",
        targetFilename: nextPatchName,
        existingTargetPath: null,
        diffBaseRfas: sortedPaths,
        label: `$(add) Create New Patch: ${nextPatchName}`,
        description: patchIndices.length > 0
            ? "Incremental release patch on top of existing patches"
            : "First delta patch for this base archive",
        detail: `Diffs against full stack [${sortedPaths.map((p) => path.basename(p)).join(" -> ")}]`
    });

    // If 2+ patch layers exist (e.g. _001 and _002), also allow rebuilding an earlier patch layer
    if (patchIndices.length > 1) {
        for (let k = patchIndices.length - 2; k >= 0; k--) {
            const idx = patchIndices[k];
            const item = parsed[idx];
            const lowerPaths = sortedPaths.slice(0, idx);
            options.push({
                mode: "update",
                targetFilename: item.filename,
                existingTargetPath: item.fullPath,
                diffBaseRfas: lowerPaths,
                label: `$(history) Rebuild Earlier Patch: ${item.filename}`,
                description: "Replaces this specific patch layer",
                detail: `Diffs strictly against [${lowerPaths.map((p) => path.basename(p)).join(" -> ")}] and overwrites ${item.filename}`
            });
        }
    }

    return {
        baseStem,
        sortedPaths,
        nextPatchName,
        latestPatch,
        options
    };
}

function registerRfaPacker(vscode, context, vfsCtrl) {
    const globalStorageDir = context.globalStorageUri.fsPath;

    function getResolvedStorage(sourcePathOrNull = null) {
        const s = getStorageSettings(vscode);
        const projectRoot = resolveProjectRoot(vscode, sourcePathOrNull, vfsCtrl.getCurrentModRoot());
        const backupRoot = backupMgr.resolveBackupRoot(s.backupsMode, s.backupsCustomPath, projectRoot, globalStorageDir);
        const logFilePath = opLog.resolveOperationLogPath(s.operationLogMode, s.operationLogCustomPath, projectRoot, globalStorageDir);
        return {
            settings: s,
            projectRoot,
            backupRoot,
            logFilePath
        };
    }

    async function maybeOfferGitignoreUpdate(projectRoot, folderNames) {
        const gitRoot = backupMgr.findGitRepoRoot(projectRoot);
        if (!gitRoot) return;
        const missing = backupMgr.findMissingGitignoreEntries(gitRoot, folderNames);
        if (missing.length === 0) return;
        const choice = await vscode.window.showInformationMessage(
            `Git repository detected. Add ${missing.map((x) => `'${x}'`).join(", ")} to .gitignore so large .rfa builds/backups aren't committed?`,
            "Add to .gitignore",
            "Not Now"
        );
        if (choice === "Add to .gitignore") {
            backupMgr.appendGitignoreEntries(gitRoot, missing);
            vscode.window.showInformationMessage(`Added ${missing.join(", ")} to ${path.join(gitRoot, ".gitignore")}.`);
        }
    }

    async function configureBackupsMenu(sourcePathOrNull = null, isFirstTimePrompt = false) {
        const { settings, projectRoot, backupRoot } = getResolvedStorage(sourcePathOrNull);
        const gitRoot = backupMgr.findGitRepoRoot(projectRoot || sourcePathOrNull || "");
        const hasGit = Boolean(gitRoot);
        const wsPreview = projectRoot ? path.join(projectRoot, "backup") : path.join(globalStorageDir, "backups");
        const sysPreview = path.join(globalStorageDir, "backups");

        const items = [];
        const disableItem = {
            label: `$(circle-slash) Disable Backups${hasGit ? " (Recommended — Git repo detected)" : ""}`,
            description: settings.backupsMode === "disabled" ? "Current" : "No backup copies written",
            detail: hasGit
                ? `Git detected at ${gitRoot}; skip redundant archive copies when you track source in Git`
                : "You manage original .rfa backups manually",
            action: "disabled"
        };
        const originalOnlyItem = {
            label: "$(shield) Keep Pristine Original Only (.original, 0 rolling)",
            description: "Smallest backup footprint",
            detail: `Saves 1 copy the first time a game .rfa is ever overwritten (protects vanilla/mod files not in Git) -> ${wsPreview}`,
            action: "original-only"
        };
        const wsFullItem = {
            label: `$(folder) Enable Backups in Workspace Folder${!hasGit ? " (Recommended — no Git detected)" : ""}`,
            description: settings.backupsMode === "workspace" ? "Current" : `${settings.maxRollingBackups || 3} rolling + .original`,
            detail: `Stored visibly alongside build/ & src/: ${wsPreview}`,
            action: "workspace"
        };
        const sysFullItem = {
            label: "$(database) Enable Backups in VS Code System Storage",
            description: settings.backupsMode === "system" ? "Current" : `${settings.maxRollingBackups || 3} rolling + .original`,
            detail: `Shared across all projects: ${sysPreview}`,
            action: "system"
        };
        const customItem = {
            label: "$(folder-opened) Enable Backups in Custom Folder...",
            description: settings.backupsMode === "custom" ? (settings.backupsCustomPath || "Current") : "Choose any drive/folder",
            detail: "Great if your C: drive is small and you want backups on another drive",
            action: "custom"
        };

        if (hasGit) {
            items.push(disableItem, originalOnlyItem, wsFullItem, sysFullItem, customItem);
        } else {
            items.push(wsFullItem, sysFullItem, customItem, originalOnlyItem, disableItem);
        }

        if (!isFirstTimePrompt) {
            items.push({ label: "Options", kind: vscode.QuickPickItemKind.Separator });
            items.push({
                label: `$(list-ordered) Change Max Rolling Backups (Currently: ${settings.maxRollingBackups})`,
                description: "0 = keep .original only, 3 = recommended default, up to 20",
                action: "set-cap"
            });
            if (backupRoot && fs.existsSync(backupRoot)) {
                items.push({
                    label: "$(folder) Reveal Current Backups Folder in Explorer",
                    description: backupRoot,
                    action: "reveal"
                });
            }
        }

        const picked = await vscode.window.showQuickPick(items, {
            title: isFirstTimePrompt
                ? "BF1942: Backup Preference (Before Overwriting Existing .rfa)"
                : "BF1942: Configure .rfa Backups",
            placeHolder: isFirstTimePrompt
                ? "Choose whether to back up existing .rfa files before overwriting (changeable anytime in Configure)"
                : "Choose backup mode, storage folder, or rolling snapshot limit"
        });
        if (!picked) return null;

        const cfg = vscode.workspace.getConfiguration("bf1942");
        if (picked.action === "reveal" && backupRoot) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(backupRoot));
            return getResolvedStorage(sourcePathOrNull);
        }
        if (picked.action === "set-cap") {
            const raw = await vscode.window.showInputBox({
                title: "Max Rolling Backup Snapshots per Archive",
                value: String(settings.maxRollingBackups),
                prompt: "Enter 0 (keep .original only) through 20 (recommended: 3)",
                validateInput: (v) => (/^\d+$/.test(v.trim()) && Number(v) >= 0 && Number(v) <= 20) ? null : "Enter an integer between 0 and 20"
            });
            if (raw !== undefined) {
                await cfg.update("maxRollingBackups", Number(raw.trim()), vscode.ConfigurationTarget.Global);
            }
            return getResolvedStorage(sourcePathOrNull);
        }

        if (picked.action === "disabled") {
            await cfg.update("backupsMode", "disabled", vscode.ConfigurationTarget.Global);
        } else if (picked.action === "original-only") {
            await cfg.update("backupsMode", projectRoot ? "workspace" : "system", vscode.ConfigurationTarget.Global);
            await cfg.update("maxRollingBackups", 0, vscode.ConfigurationTarget.Global);
            if (projectRoot) await maybeOfferGitignoreUpdate(projectRoot, ["backup/", "build/"]);
        } else if (picked.action === "workspace") {
            await cfg.update("backupsMode", "workspace", vscode.ConfigurationTarget.Global);
            if (settings.maxRollingBackups === 0) {
                await cfg.update("maxRollingBackups", 3, vscode.ConfigurationTarget.Global);
            }
            if (projectRoot) await maybeOfferGitignoreUpdate(projectRoot, ["backup/", "build/"]);
        } else if (picked.action === "system") {
            await cfg.update("backupsMode", "system", vscode.ConfigurationTarget.Global);
            if (settings.maxRollingBackups === 0) {
                await cfg.update("maxRollingBackups", 3, vscode.ConfigurationTarget.Global);
            }
        } else if (picked.action === "custom") {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Backup Folder"
            });
            if (!dlg || dlg.length === 0) return null;
            await cfg.update("backupsCustomPath", dlg[0].fsPath, vscode.ConfigurationTarget.Global);
            await cfg.update("backupsMode", "custom", vscode.ConfigurationTarget.Global);
        }

        return getResolvedStorage(sourcePathOrNull);
    }

    async function configureOperationLogMenu(sourcePathOrNull = null, isFirstTimePrompt = false) {
        const { settings, projectRoot, logFilePath } = getResolvedStorage(sourcePathOrNull);
        const wsPreview = projectRoot ? path.join(projectRoot, "log", "bf42-operations.jsonl") : path.join(globalStorageDir, "bf42-operations.jsonl");
        const sysPreview = path.join(globalStorageDir, "bf42-operations.jsonl");

        const items = [
            {
                label: "$(output) Enable Operation Log in Workspace Folder",
                description: settings.operationLogMode === "workspace" ? "Current" : "Tiny text log (~KB)",
                detail: wsPreview,
                action: "workspace"
            },
            {
                label: "$(database) Enable Operation Log in VS Code System Storage",
                description: settings.operationLogMode === "system" ? "Current" : "Shared across all projects",
                detail: sysPreview,
                action: "system"
            },
            {
                label: "$(folder-opened) Enable Operation Log in Custom Folder...",
                description: settings.operationLogMode === "custom" ? (settings.operationLogCustomPath || "Current") : "Choose folder",
                action: "custom"
            },
            {
                label: "$(circle-slash) Disable Operation Log",
                description: settings.operationLogMode === "disabled" ? "Current" : "No log file written",
                action: "disabled"
            }
        ];

        if (!isFirstTimePrompt && logFilePath && fs.existsSync(logFilePath)) {
            items.push({ label: "Actions", kind: vscode.QuickPickItemKind.Separator });
            items.push({ label: "$(file-text) Show Operation Log", description: logFilePath, action: "show" });
        }

        const picked = await vscode.window.showQuickPick(items, {
            title: isFirstTimePrompt
                ? "BF1942: Operation Audit Log Preference"
                : "BF1942: Configure Operation Log",
            placeHolder: "Record every pack, patch, deploy, and backup restore? (Changeable anytime in Configure)"
        });
        if (!picked) return null;

        const cfg = vscode.workspace.getConfiguration("bf1942");
        if (picked.action === "show") {
            await showOperationLogCommand();
            return getResolvedStorage(sourcePathOrNull);
        }
        if (picked.action === "disabled") {
            await cfg.update("operationLogMode", "disabled", vscode.ConfigurationTarget.Global);
        } else if (picked.action === "workspace") {
            await cfg.update("operationLogMode", "workspace", vscode.ConfigurationTarget.Global);
            if (projectRoot) await maybeOfferGitignoreUpdate(projectRoot, ["log/"]);
        } else if (picked.action === "system") {
            await cfg.update("operationLogMode", "system", vscode.ConfigurationTarget.Global);
        } else if (picked.action === "custom") {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Operation Log Folder"
            });
            if (!dlg || dlg.length === 0) return null;
            await cfg.update("operationLogCustomPath", dlg[0].fsPath, vscode.ConfigurationTarget.Global);
            await cfg.update("operationLogMode", "custom", vscode.ConfigurationTarget.Global);
        }
        return getResolvedStorage(sourcePathOrNull);
    }

    async function ensureLogPathForOp(sourcePathOrNull) {
        const cur = getResolvedStorage(sourcePathOrNull);
        if (cur.settings.operationLogMode === "ask") {
            const updated = await configureOperationLogMenu(sourcePathOrNull, true);
            return updated ? updated.logFilePath : null;
        }
        return cur.logFilePath;
    }

    async function runPrePackLevelValidation(levelDir, modName, modRootPath) {
        const cfg = vfsCtrl.getEffectiveConfig();
        const args = vfsCtrl.buildCliArgs(cfg, modName, modRootPath);
        args.push("--level", levelDir, "check", "--json");
        const res = await vfsCtrl.execTool(args);
        try {
            const payload = JSON.parse(res.stdout);
            if (payload && payload.summary) {
                return {
                    ok: true,
                    errors: Number(payload.summary.errors) || 0,
                    warnings: Number(payload.summary.warnings) || 0
                };
            }
        } catch (_err) {
            // ignore parse error; fall through
        }
        return { ok: false, errors: 0, warnings: 0 };
    }

    async function pickPackDestination({ suggestedFilename, modName, gameSubdirParts, projectRoot, isDelta }) {
        const cfg = vfsCtrl.getEffectiveConfig();
        const localBuildDir = projectRoot ? path.join(projectRoot, "build") : path.join(globalStorageDir, "build");
        const localDest = path.join(localBuildDir, suggestedFilename);

        const items = [
            {
                label: `$(package) Safe Local Build: build/${suggestedFilename}`,
                description: "Recommended — always writable",
                detail: localDest,
                destPath: localDest,
                isGameDir: false
            }
        ];

        if (cfg.gameInstallPath) {
            const gameDestDir = path.join(cfg.gameInstallPath, "Mods", modName, "Archives", ...gameSubdirParts);
            const gameDest = path.join(gameDestDir, suggestedFilename);
            const existsNow = fs.existsSync(gameDest);
            items.push({
                label: `$(rocket) Direct Deploy to Game: Mods/${modName}/Archives/${gameSubdirParts.concat(suggestedFilename).join("/")}`,
                description: existsNow ? "Overwrites existing .rfa (backup check)" : (isDelta ? "New _00x patch file" : "New .rfa file"),
                detail: gameDest,
                destPath: gameDest,
                isGameDir: true
            });
        }

        items.push({
            label: "$(folder-opened) Choose Custom Output Location...",
            description: "Save As dialog",
            action: "custom"
        });

        const pick = await vscode.window.showQuickPick(items, {
            title: `BF1942: Choose Output Destination (${suggestedFilename})`,
            placeHolder: "Pack safely to local build/, deploy directly to game Archives/, or choose a custom path"
        });
        if (!pick) return null;

        if (pick.action === "custom") {
            const uri = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(localDest),
                filters: { "BF1942 Archive": ["rfa"] },
                saveLabel: "Pack .rfa Here"
            });
            if (!uri) return null;
            return { destPath: uri.fsPath, isGameDir: false, fellBackFromProtected: false };
        }

        if (pick.isGameDir) {
            const probe = backupMgr.probeDirectoryWritable(path.dirname(pick.destPath));
            if (!probe.writable) {
                const choice = await vscode.window.showWarningMessage(
                    `Cannot write directly into '${path.dirname(pick.destPath)}' (likely Windows Program Files / UAC: ${probe.error}). Pack into safe local folder '${localDest}' instead?`,
                    "Pack to Local build/",
                    "Cancel"
                );
                if (choice !== "Pack to Local build/") return null;
                return {
                    destPath: localDest,
                    isGameDir: false,
                    fellBackFromProtected: true,
                    blockedGameDir: path.dirname(pick.destPath)
                };
            }
        }

        return { destPath: pick.destPath, isGameDir: pick.isGameDir, fellBackFromProtected: false };
    }

    async function maybeBackupExistingTarget(destPath, modName, sourcePathOrNull, isGameDir) {
        if (!fs.existsSync(destPath)) {
            return { created: false, tier: "none", backupPath: "", exceedsSoftLimit: false };
        }
        // Only trigger backup prompt when overwriting inside game dir OR when backups are explicitly enabled
        let storage = getResolvedStorage(sourcePathOrNull);
        if (storage.settings.backupsMode === "ask") {
            if (!isGameDir) {
                return { created: false, tier: "skipped", backupPath: "", exceedsSoftLimit: false };
            }
            const updated = await configureBackupsMenu(sourcePathOrNull, true);
            if (!updated) return null; // user cancelled backup prompt -> abort overwrite safely!
            storage = updated;
        }
        if (!storage.backupRoot) {
            return { created: false, tier: "disabled", backupPath: "", exceedsSoftLimit: false };
        }
        return backupMgr.createBackupBeforeOverwrite(
            destPath,
            modName,
            storage.backupRoot,
            storage.settings.maxRollingBackups
        );
    }

    // --- Command 1: BF1942: Pack Level (.rfa)... ---
    async function packLevelCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const curLevelDir = vfsCtrl.getCurrentLevelDir();
        const curModRoot = vfsCtrl.getCurrentModRoot();

        let levelDir = curLevelDir;
        if (curLevelDir) {
            const pick = await vscode.window.showQuickPick([
                {
                    label: `$(map) Active Level: ${path.basename(curLevelDir)}`,
                    description: curLevelDir,
                    kind: "active"
                },
                {
                    label: "$(folder-opened) Browse Another Unpacked Level Folder...",
                    kind: "browse"
                }
            ], {
                title: "BF1942: Pack Level (.rfa) — Step 1: Select Unpacked Level",
                placeHolder: "Pack the active level or choose another unpacked level directory"
            });
            if (!pick) return;
            if (pick.kind === "browse") levelDir = null;
        }

        if (!levelDir) {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Unpacked Level Folder"
            });
            if (!dlg || dlg.length === 0) return;
            levelDir = dlg[0].fsPath;
        }

        const levelName = path.basename(levelDir);
        const mods = vfsCtrl.listInstalledMods();
        let modName = vfsCtrl.getActiveMod() || "bf1942";
        if (mods.length > 1) {
            const modPick = await vscode.window.showQuickPick(
                mods.map((m) => ({
                    label: `${m.folder.toLowerCase() === modName.toLowerCase() ? "$(check) " : "$(layers) "}${m.folder}`,
                    description: m.version ? `v${m.version}` : "",
                    modFolder: m.folder
                })),
                {
                    title: `BF1942: Pack Level '${levelName}' — Step 2: Target Mod`,
                    placeHolder: "Select which mod this level belongs to (for validation & deploy path)"
                }
            );
            if (!modPick) return;
            modName = modPick.modFolder;
        }

        // Pre-pack Validation Gate
        const validation = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `BF1942: Validating '${levelName}' before packing...` },
            () => runPrePackLevelValidation(levelDir, modName, curModRoot)
        );
        if (validation.ok && validation.errors > 0) {
            const proceed = await vscode.window.showWarningMessage(
                `Pre-pack validation found ${validation.errors} error(s) and ${validation.warnings} warning(s) in '${levelName}'.`,
                { modal: false },
                "Cancel & Fix First",
                "Pack Anyway"
            );
            if (proceed !== "Pack Anyway") return;
        }

        const projectRoot = resolveProjectRoot(vscode, levelDir, curModRoot);
        const destChoice = await pickPackDestination({
            suggestedFilename: `${levelName}.rfa`,
            modName,
            gameSubdirParts: ["bf1942", "levels"],
            projectRoot,
            isDelta: false
        });
        if (!destChoice) return;

        const backupRes = await maybeBackupExistingTarget(destChoice.destPath, modName, levelDir, destChoice.isGameDir);
        if (backupRes === null) return; // cancelled

        const logFilePath = await ensureLogPathForOp(levelDir);
        const vfsPrefix = `bf1942/levels/${levelName}`;

        const packPayload = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `BF1942: Packing '${levelName}.rfa' (${vfsPrefix}/)...` },
            async () => {
                try {
                    const { packed: filePairs, skipped: skippedJunk } = rfaArchive.collectPackableFiles(levelDir, vfsPrefix);
                    if (filePairs.length === 0) {
                        return {
                            ok: false,
                            code: "NOTHING_TO_PACK",
                            error: "No packable files found in level directory."
                        };
                    }
                    const packRes = rfaArchive.packRfaFiles(destChoice.destPath, filePairs, { compressed: true });
                    return {
                        ok: true,
                        dest_path: packRes.dest_path,
                        vfs_prefix: vfsPrefix.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
                        file_count: packRes.file_count,
                        size: packRes.size,
                        compressed: true,
                        skipped_junk_count: skippedJunk.length,
                        skipped_junk: skippedJunk.slice(0, 30),
                        files: filePairs.map((p) => p[0])
                    };
                } catch (err) {
                    return { ok: false, error: (err && err.message) ? err.message : "Pack failed" };
                }
            }
        );

        if (!packPayload || packPayload.ok === false) {
            const errMsg = (packPayload && packPayload.error) || "Unknown error packing .rfa";
            opLog.appendOperationEntry(logFilePath, {
                op: "Pack Level (.rfa)",
                mod: modName,
                source: levelDir,
                output: destChoice.destPath,
                vfsPrefix,
                validation,
                status: "error",
                note: errMsg
            });
            vscode.window.showErrorMessage(`BF1942 Pack failed: ${errMsg}`);
            return;
        }

        if (destChoice.isGameDir) {
            vfsCtrl.invalidateAfterPack();
        }

        opLog.appendOperationEntry(logFilePath, {
            op: "Pack Level (.rfa)",
            mod: modName,
            source: levelDir,
            output: packPayload.dest_path,
            vfsPrefix,
            fileCount: packPayload.file_count,
            sizeBytes: packPayload.size,
            validation,
            backupPath: backupRes.backupPath || "",
            backupTier: backupRes.tier || "",
            status: "ok",
            note: packPayload.skipped_junk_count ? `Skipped ${packPayload.skipped_junk_count} junk file(s)` : ""
        });

        const btns = ["Reveal in Explorer", "Inspect .rfa"];
        if (destChoice.fellBackFromProtected && destChoice.blockedGameDir) {
            btns.push("Open Game Archives Folder");
        }
        const clicked = await vscode.window.showInformationMessage(
            `Packed '${path.basename(packPayload.dest_path)}' (${packPayload.file_count} files, ${backupMgr.formatBytes(packPayload.size)})${backupRes.created ? ` · Backup saved (${backupRes.tier})` : ""}.`,
            ...btns
        );
        if (clicked === "Reveal in Explorer") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(packPayload.dest_path));
        } else if (clicked === "Inspect .rfa") {
            await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(packPayload.dest_path), "bf1942.rfaInspector");
        } else if (clicked === "Open Game Archives Folder" && destChoice.blockedGameDir) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(destChoice.blockedGameDir));
        }

        if (backupRes.exceedsSoftLimit) {
            const mPick = await vscode.window.showInformationMessage(
                `BF1942 backups now use ${backupMgr.formatBytes(backupRes.totalBackupBytes)} on disk.`,
                "Manage Backups"
            );
            if (mPick === "Manage Backups") await manageBackupsCommand();
        }
    }

    // --- Command 2: BF1942: Pack Delta Patch (_00x.rfa)... ---
    async function packPatchCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const curLevelDir = vfsCtrl.getCurrentLevelDir();
        const curModRoot = vfsCtrl.getCurrentModRoot();

        const kindPick = await vscode.window.showQuickPick([
            {
                label: "$(map) Patch a Level (<MapName>_00x.rfa)",
                description: "Diff an unpacked level (or tiny override folder) against an installed level .rfa stack",
                detail: "Automatically computes SHA-256 diff and packs ONLY added/modified files with bf1942/levels/<Map>/",
                kind: "level"
            },
            {
                label: "$(package) Patch a Mod Archive (Objects_00x.rfa, StandardMesh_00x.rfa, ...)",
                description: "Diff an unpacked folder (e.g. objects/) against an installed mod archive stack",
                detail: "Packs ONLY added/modified files into the next _00x.rfa patch",
                kind: "mod-archive"
            }
        ], {
            title: "BF1942: Pack Delta Patch (_00x.rfa) — Step 1: Patch Type",
            placeHolder: "Choose whether to patch a level or a mod archive"
        });
        if (!kindPick) return;

        let sourceDir = null;
        let modName = vfsCtrl.getActiveMod() || "bf1942";
        let baseRfas = [];
        let vfsPrefix = "";
        let gameSubdirParts = [];
        const mods = vfsCtrl.listInstalledMods();

        if (kindPick.kind === "level") {
            if (curLevelDir) {
                const sp = await vscode.window.showQuickPick([
                    { label: `$(map) Active Level Folder: ${path.basename(curLevelDir)}`, description: curLevelDir, useActive: true },
                    { label: "$(folder-opened) Browse Unpacked Level / Override Folder...", useActive: false }
                ], { title: "BF1942: Pack Level Patch — Step 2: Unpacked Source Folder" });
                if (!sp) return;
                if (sp.useActive) sourceDir = curLevelDir;
            }
            if (!sourceDir) {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    openLabel: "Select Unpacked Level or Override Folder"
                });
                if (!dlg || dlg.length === 0) return;
                sourceDir = dlg[0].fsPath;
            }

            if (mods.length > 0) {
                const modPick = await vscode.window.showQuickPick(
                    mods.map((m) => ({
                        label: `${m.folder.toLowerCase() === modName.toLowerCase() ? "$(check) " : "$(layers) "}${m.folder}`,
                        description: `${m.levelRfaCount} level .rfa(s)`,
                        modFolder: m.folder
                    })),
                    { title: "BF1942: Pack Level Patch — Step 3: Installed Mod Containing Base Level" }
                );
                if (!modPick) return;
                modName = modPick.modFolder;
            }

            const installedLevels = cfg.gameInstallPath ? vfsCtrl.listLevelsInMod(modName) : [];
            const levelItems = installedLevels.map((l) => ({
                label: `$(file-zip) ${l.name}`,
                description: `${l.rfaCount} .rfa(s)`,
                detail: l.archives.join(", "),
                levelName: l.name,
                browse: false
            }));
            levelItems.push({ label: "$(folder-opened) Browse for Base Level .rfa File...", browse: true });

            const basePick = await vscode.window.showQuickPick(levelItems, {
                title: `BF1942: Pack Level Patch — Step 4: Base Level to Diff Against (${modName})`,
                placeHolder: "Pick the base level .rfa stack (base + existing _00x.rfa patches)"
            });
            if (!basePick) return;

            let baseLevelName = path.basename(sourceDir);
            if (basePick.browse) {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: { "BF1942 Archive": ["rfa"] },
                    openLabel: "Select Base Level .rfa"
                });
                if (!dlg || dlg.length === 0) return;
                const chosenRfa = dlg[0].fsPath;
                const stem = path.basename(chosenRfa, ".rfa").replace(/_\d{1,4}$/, "");
                baseLevelName = stem;
                baseRfas = findMatchingArchiveStack(path.dirname(chosenRfa), stem);
                if (baseRfas.length === 0) baseRfas = [chosenRfa];
            } else {
                baseLevelName = basePick.levelName;
                const lvlsDir = path.join(cfg.gameInstallPath, "Mods", modName, "Archives", "bf1942", "levels");
                baseRfas = findMatchingArchiveStack(lvlsDir, baseLevelName);
            }
            vfsPrefix = `bf1942/levels/${baseLevelName}`;
            gameSubdirParts = ["bf1942", "levels"];
        } else {
            // Mod archive patch (Objects_00x.rfa, StandardMesh_00x.rfa, etc.)
            const dlgSrc = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Unpacked Mod Subfolder (e.g. objects/ or standardmesh/)"
            });
            if (!dlgSrc || dlgSrc.length === 0) return;
            sourceDir = dlgSrc[0].fsPath;

            const dlgBase = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { "BF1942 Archive": ["rfa"] },
                openLabel: "Select Base Archive .rfa (e.g. Objects.rfa)"
            });
            if (!dlgBase || dlgBase.length === 0) return;
            const chosenRfa = dlgBase[0].fsPath;
            const stem = path.basename(chosenRfa, ".rfa").replace(/_\d{1,4}$/, "");
            baseRfas = findMatchingArchiveStack(path.dirname(chosenRfa), stem);
            if (baseRfas.length === 0) baseRfas = [chosenRfa];

            const defaultPrefix = stem.toLowerCase() === "game" ? "bf1942/game" : stem;
            const enteredPrefix = await vscode.window.showInputBox({
                title: "Internal VFS Prefix for Archive Patch",
                value: defaultPrefix,
                prompt: "Prefix inside the .rfa (e.g. Objects, StandardMesh, bf1942/game — leave blank if source folder already starts with it)"
            });
            if (enteredPrefix === undefined) return;
            vfsPrefix = enteredPrefix.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
            gameSubdirParts = stem.toLowerCase() === "game" ? ["bf1942"] : [];
        }

        if (baseRfas.length === 0) {
            vscode.window.showWarningMessage("Could not locate any base .rfa archive to diff against.");
            return;
        }

        // Choose whether to update an existing _00x.rfa patch (excluding it from the diff base stack)
        // or create the next incremental _00x+1.rfa patch on top of the full stack.
        const targetPlan = computeDeltaPatchTargets(baseRfas);
        let chosenTarget = targetPlan.options[0];
        if (targetPlan.options.length > 1) {
            const targetPick = await vscode.window.showQuickPick(targetPlan.options, {
                title: `BF1942: Pack Delta Patch — Choose Target Patch (${targetPlan.baseStem})`,
                placeHolder: "Update the existing latest patch (dev iteration) or create a brand-new _00x patch"
            });
            if (!targetPick) return;
            chosenTarget = targetPick;
        }

        const effectiveBaseRfas = chosenTarget.diffBaseRfas;
        const targetPatchName = chosenTarget.targetFilename;

        // Compute SHA-256 delta diff against the selected base stack
        const diffPayload = await runRfaDiff(cfg, sourceDir, vfsPrefix, effectiveBaseRfas);
        if (!diffPayload || diffPayload.ok === false) {
            vscode.window.showErrorMessage(`BF1942 Delta Diff failed: ${(diffPayload && diffPayload.error) || "Unknown error"}`);
            return;
        }

        const addedCount = (diffPayload.added || []).length;
        const modCount = (diffPayload.modified || []).length;
        const deltaCount = addedCount + modCount;
        if (deltaCount === 0) {
            vscode.window.showInformationMessage(
                `No changed or added files found (${diffPayload.unchanged_count || 0} file(s) match [${effectiveBaseRfas.map((p) => path.basename(p)).join(" -> ")}] byte-for-byte). Nothing to patch!`
            );
            return;
        }

        // Confirmation preview Quick Pick listing changed/added files
        const suggestedName = targetPatchName || diffPayload.suggested_patch_name || `${path.basename(sourceDir)}_001.rfa`;
        const actionVerb = chosenTarget.mode === "update" ? "Update" : "Pack";
        const previewItems = [
            {
                label: `$(check) ${actionVerb} ${deltaCount} Changed/Added File(s) into ${suggestedName}`,
                description: `${addedCount} added · ${modCount} modified · ${diffPayload.unchanged_count || 0} unchanged skipped`,
                detail: diffPayload.missing_from_disk_count > 0
                    ? `Base: [${effectiveBaseRfas.map((p) => path.basename(p)).join(" -> ")}] · Note: ${diffPayload.missing_from_disk_count} base file(s) absent on disk (_00x.rfa cannot delete base files)`
                    : `Base: [${effectiveBaseRfas.map((p) => path.basename(p)).join(" -> ")}] · Prefix: ${vfsPrefix || "(root)"}/`,
                confirm: true
            },
            { label: "Cancel", confirm: false },
            { label: `Delta File Preview (${deltaCount} files)`, kind: vscode.QuickPickItemKind.Separator }
        ];
        for (const a of (diffPayload.added || []).slice(0, 40)) {
            previewItems.push({ label: `$(diff-added) ${a.internal_path}`, description: `Added · ${backupMgr.formatBytes(a.size)}`, confirm: true });
        }
        for (const m of (diffPayload.modified || []).slice(0, 40)) {
            previewItems.push({ label: `$(diff-modified) ${m.internal_path}`, description: `Modified (was in ${m.base_rfa}) · ${backupMgr.formatBytes(m.size)}`, confirm: true });
        }

        const confirmPick = await vscode.window.showQuickPick(previewItems, {
            title: `BF1942 Delta Patch Preview — ${actionVerb} ${suggestedName}`,
            placeHolder: "Review added/modified files and select the top item to proceed"
        });
        if (!confirmPick || !confirmPick.confirm) return;

        await executeDeltaPatchPack({
            cfg,
            sourceDir,
            modName,
            vfsPrefix,
            baseRfas: effectiveBaseRfas,
            gameSubdirParts,
            suggestedName,
            curModRoot
        });
    }

    async function runRfaDiff(_cfg, sourceDir, vfsPrefix, baseRfas) {
        return vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `BF1942: Computing SHA-256 diff against ${baseRfas.length} archive(s)...` },
            async () => {
                try {
                    return rfaArchive.diffDirAgainstRfas(sourceDir, vfsPrefix, baseRfas);
                } catch (err) {
                    return { ok: false, error: (err && err.message) ? err.message : "Diff failed" };
                }
            }
        );
    }

    async function executeDeltaPatchPack({ sourceDir, modName, vfsPrefix, baseRfas, gameSubdirParts, suggestedName, curModRoot }) {
        const projectRoot = resolveProjectRoot(vscode, sourceDir, curModRoot);
        const destChoice = await pickPackDestination({
            suggestedFilename: suggestedName,
            modName,
            gameSubdirParts,
            projectRoot,
            isDelta: true
        });
        if (!destChoice) return false;

        const backupRes = await maybeBackupExistingTarget(destChoice.destPath, modName, sourceDir, destChoice.isGameDir);
        if (backupRes === null) return false;

        const logFilePath = await ensureLogPathForOp(sourceDir);

        const packPayload = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `BF1942: Packing delta patch '${path.basename(destChoice.destPath)}'...` },
            async () => {
                try {
                    const diffSummary = rfaArchive.diffDirAgainstRfas(sourceDir, vfsPrefix, baseRfas);
                    const filePairs = [...diffSummary.added, ...diffSummary.modified]
                        .map((item) => [item.internal_path, item.disk_path]);
                    if (filePairs.length === 0) {
                        return {
                            ok: false,
                            code: "NOTHING_TO_PACK",
                            error: "No changed or added files found to write into delta patch .rfa.",
                            diff: diffSummary
                        };
                    }
                    const packRes = rfaArchive.packRfaFiles(destChoice.destPath, filePairs, { compressed: true });
                    return {
                        ok: true,
                        dest_path: packRes.dest_path,
                        vfs_prefix: String(vfsPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
                        file_count: packRes.file_count,
                        size: packRes.size,
                        compressed: true,
                        skipped_junk_count: diffSummary.skipped_junk.length,
                        skipped_junk: diffSummary.skipped_junk.slice(0, 30),
                        files: filePairs.map((p) => p[0]),
                        diff: {
                            added: diffSummary.added.length,
                            modified: diffSummary.modified.length,
                            unchanged: diffSummary.unchanged_count,
                            missing_from_disk: diffSummary.missing_from_disk_count
                        }
                    };
                } catch (err) {
                    return { ok: false, error: (err && err.message) ? err.message : "Pack failed" };
                }
            }
        );

        if (!packPayload || packPayload.ok === false) {
            const errMsg = (packPayload && packPayload.error) || "Unknown error packing delta patch";
            opLog.appendOperationEntry(logFilePath, {
                op: "Pack Delta Patch (_00x.rfa)",
                mod: modName,
                source: sourceDir,
                output: destChoice.destPath,
                vfsPrefix,
                status: "error",
                note: errMsg
            });
            vscode.window.showErrorMessage(`BF1942 Delta Patch failed: ${errMsg}`);
            return false;
        }

        if (destChoice.isGameDir) {
            vfsCtrl.invalidateAfterPack();
        }

        opLog.appendOperationEntry(logFilePath, {
            op: "Pack Delta Patch (_00x.rfa)",
            mod: modName,
            source: sourceDir,
            output: packPayload.dest_path,
            vfsPrefix,
            fileCount: packPayload.file_count,
            sizeBytes: packPayload.size,
            diff: packPayload.diff || null,
            backupPath: backupRes.backupPath || "",
            backupTier: backupRes.tier || "",
            status: "ok"
        });

        const clicked = await vscode.window.showInformationMessage(
            `Packed delta patch '${path.basename(packPayload.dest_path)}' (${packPayload.file_count} changed files, ${backupMgr.formatBytes(packPayload.size)}).`,
            "Reveal in Explorer",
            "Inspect .rfa"
        );
        if (clicked === "Reveal in Explorer") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(packPayload.dest_path));
        } else if (clicked === "Inspect .rfa") {
            await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(packPayload.dest_path), "bf1942.rfaInspector");
        }
        return true;
    }

    // --- Command 2b: BF1942: Diff Level Against Installed .rfa... ---
    async function diffLevelCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const curLevelDir = vfsCtrl.getCurrentLevelDir();
        const curModRoot = vfsCtrl.getCurrentModRoot();

        let sourceDir = curLevelDir;
        if (curLevelDir) {
            const srcPick = await vscode.window.showQuickPick([
                {
                    label: `$(map) Active Level: ${path.basename(curLevelDir)}`,
                    description: curLevelDir,
                    kind: "active"
                },
                {
                    label: "$(folder-opened) Browse Another Unpacked Level Folder...",
                    kind: "browse"
                }
            ], {
                title: "BF1942: Diff Level vs Installed .rfa — Step 1: Unpacked Level",
                placeHolder: "Compare the active level or choose another unpacked level directory"
            });
            if (!srcPick) return;
            if (srcPick.kind === "browse") sourceDir = null;
        }
        if (!sourceDir) {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Unpacked Level Folder to Diff"
            });
            if (!dlg || dlg.length === 0) return;
            sourceDir = dlg[0].fsPath;
        }

        const detectedModFromSrc = detectUnpackedModRoot(sourceDir);
        const activeMod = (detectedModFromSrc && detectedModFromSrc.modName) || vfsCtrl.getActiveMod() || "bf1942";
        const defaultLevelName = path.basename(sourceDir);
        const installedMods = vfsCtrl.listInstalledMods();
        let modName = activeMod;
        let baseLevelName = defaultLevelName;
        let baseRfas = [];
        let baseDirPath = "";

        // 1. Check all installed mods for exact <defaultLevelName>.rfa matches (preferring inferred/active mod)
        const exactMatches = [];
        if (cfg.gameInstallPath) {
            const modOrder = [];
            const seenMods = new Set();
            const addModCand = (m) => {
                if (!m) return;
                const low = m.toLowerCase();
                if (seenMods.has(low)) return;
                seenMods.add(low);
                modOrder.push(m);
            };
            addModCand(activeMod);
            for (const m of installedMods) addModCand(m.folder);
            addModCand("bf1942");

            for (const m of modOrder) {
                const lvlsDir = path.join(cfg.gameInstallPath, "Mods", m, "Archives", "bf1942", "levels");
                const stack = findMatchingArchiveStack(lvlsDir, defaultLevelName);
                if (stack.length > 0) {
                    exactMatches.push({ modFolder: m, lvlsDir, stack });
                }
            }
        }

        // Fast path: exact match inside the inferred/active mod AND no ambiguity with another mod
        if (exactMatches.length === 1 && exactMatches[0].modFolder.toLowerCase() === activeMod.toLowerCase()) {
            modName = exactMatches[0].modFolder;
            baseDirPath = exactMatches[0].lvlsDir;
            baseRfas = exactMatches[0].stack;
        }

        // 2. Otherwise let the user pick the Mod + Base Level .rfa (including exact matches from other mods!)
        if (baseRfas.length === 0) {
            let selectedMod = activeMod;
            const modExists = installedMods.some((m) => m.folder.toLowerCase() === selectedMod.toLowerCase());
            if (!modExists && installedMods.length > 0) {
                selectedMod = installedMods[0].folder;
            }

            // If multiple mods are installed (or exact matches exist in other mods), let user pick the mod first
            if (cfg.gameInstallPath && installedMods.length > 1) {
                const modItems = [];
                for (const em of exactMatches) {
                    modItems.push({
                        label: `$(check) ${em.modFolder} — ${defaultLevelName}.rfa`,
                        description: `${em.stack.length} archive layer(s) (exact match)`,
                        detail: em.stack.map((p) => path.basename(p)).join(" -> "),
                        directMatch: em
                    });
                }
                if (exactMatches.length > 0) {
                    modItems.push({ label: "Browse Installed Mods", kind: vscode.QuickPickItemKind.Separator });
                }
                for (const m of installedMods) {
                    modItems.push({
                        label: `${m.folder.toLowerCase() === selectedMod.toLowerCase() ? "$(layers) " : "$(folder) "}${m.folder}`,
                        description: `${m.levelRfaCount} level .rfa(s)`,
                        modFolder: m.folder
                    });
                }
                modItems.push({
                    label: "$(folder-opened) Browse for Any Base Level .rfa File...",
                    browse: true
                });

                const modPick = await vscode.window.showQuickPick(modItems, {
                    title: `BF1942: Diff '${defaultLevelName}' — Select Mod / Base Archive`,
                    placeHolder: "Pick an exact match, choose an installed mod, or browse for a .rfa file"
                });
                if (!modPick) return;

                if (modPick.directMatch) {
                    modName = modPick.directMatch.modFolder;
                    baseDirPath = modPick.directMatch.lvlsDir;
                    baseRfas = modPick.directMatch.stack;
                } else if (modPick.browse) {
                    const dlg = await vscode.window.showOpenDialog({
                        canSelectFiles: true,
                        canSelectFolders: false,
                        canSelectMany: false,
                        filters: { "BF1942 Archive": ["rfa"] },
                        openLabel: "Select Base Level .rfa"
                    });
                    if (!dlg || dlg.length === 0) return;
                    const chosenRfa = dlg[0].fsPath;
                    const rfaModInfo = detectModFromRfaPath(chosenRfa);
                    if (rfaModInfo && rfaModInfo.modName) modName = rfaModInfo.modName;
                    baseLevelName = path.basename(chosenRfa, ".rfa").replace(/_\d{1,4}$/, "");
                    baseDirPath = path.dirname(chosenRfa);
                    baseRfas = findMatchingArchiveStack(baseDirPath, baseLevelName);
                    if (baseRfas.length === 0) baseRfas = [chosenRfa];
                } else if (modPick.modFolder) {
                    selectedMod = modPick.modFolder;
                    modName = selectedMod;
                }
            }

            // Pick a level inside selectedMod (with ability to switch mod or browse)
            while (baseRfas.length === 0) {
                const pickItems = [];
                if (cfg.gameInstallPath) {
                    const lvls = vfsCtrl.listLevelsInMod(selectedMod);
                    const lvlsDir = path.join(cfg.gameInstallPath, "Mods", selectedMod, "Archives", "bf1942", "levels");
                    for (const l of lvls) {
                        pickItems.push({
                            label: `$(map) ${l.name}`,
                            description: `${selectedMod} · ${l.rfaCount} .rfa(s)`,
                            detail: l.archives.join(" -> "),
                            levelName: l.name,
                            lvlsDir
                        });
                    }
                }
                if (installedMods.length > 1) {
                    pickItems.push({
                        label: "$(layers) Switch Mod...",
                        description: `Currently browsing: ${selectedMod}`,
                        switchMod: true
                    });
                }
                pickItems.push({
                    label: "$(folder-opened) Browse for Installed Base Level .rfa...",
                    browse: true
                });

                const picked = await vscode.window.showQuickPick(pickItems, {
                    title: `BF1942: Diff '${defaultLevelName}' — Select Base Level .rfa (${selectedMod})`,
                    placeHolder: `Pick a level in '${selectedMod}' to compare against, switch mod, or browse`
                });
                if (!picked) return;

                if (picked.switchMod) {
                    const mp = await vscode.window.showQuickPick(
                        installedMods.map((m) => ({
                            label: `${m.folder.toLowerCase() === selectedMod.toLowerCase() ? "$(check) " : "$(layers) "}${m.folder}`,
                            description: `${m.levelRfaCount} level .rfa(s)`,
                            modFolder: m.folder
                        })),
                        { title: "BF1942: Select Installed Mod" }
                    );
                    if (!mp) continue;
                    selectedMod = mp.modFolder;
                    modName = selectedMod;
                    continue;
                }

                if (picked.browse) {
                    const dlg = await vscode.window.showOpenDialog({
                        canSelectFiles: true,
                        canSelectFolders: false,
                        canSelectMany: false,
                        filters: { "BF1942 Archive": ["rfa"] },
                        openLabel: "Select Base Level .rfa"
                    });
                    if (!dlg || dlg.length === 0) return;
                    const chosenRfa = dlg[0].fsPath;
                    const rfaModInfo = detectModFromRfaPath(chosenRfa);
                    if (rfaModInfo && rfaModInfo.modName) modName = rfaModInfo.modName;
                    baseLevelName = path.basename(chosenRfa, ".rfa").replace(/_\d{1,4}$/, "");
                    baseDirPath = path.dirname(chosenRfa);
                    baseRfas = findMatchingArchiveStack(baseDirPath, baseLevelName);
                    if (baseRfas.length === 0) baseRfas = [chosenRfa];
                } else {
                    modName = selectedMod;
                    baseLevelName = picked.levelName;
                    baseDirPath = picked.lvlsDir;
                    baseRfas = findMatchingArchiveStack(baseDirPath, baseLevelName);
                }
            }
        }

        if (baseRfas.length === 0) {
            vscode.window.showWarningMessage("Could not locate any installed .rfa archive to compare against.");
            return;
        }

        const vfsPrefix = `bf1942/levels/${baseLevelName}`;
        const diffPayload = await runRfaDiff(cfg, sourceDir, vfsPrefix, baseRfas);
        if (!diffPayload || diffPayload.ok === false) {
            vscode.window.showErrorMessage(`BF1942 Level Diff failed: ${(diffPayload && diffPayload.error) || "Unknown error"}`);
            return;
        }

        const initialMeta = {
            levelName: baseLevelName,
            modName,
            sourceDir,
            vfsPrefix,
            baseRfas,
            baseDirPath,
            curModRoot: curModRoot || ""
        };

        levelDiffPanel.showLevelDiffPanel(vscode, initialMeta, diffPayload, makeLevelDiffCallbacks(initialMeta));
    }

    function makeLevelDiffCallbacks(initialMeta) {
        return {
            async onRefresh() {
                const freshCfg = vfsCtrl.getEffectiveConfig();
                const freshStack = initialMeta.baseDirPath
                    ? findMatchingArchiveStack(initialMeta.baseDirPath, initialMeta.levelName)
                    : initialMeta.baseRfas;
                const effectiveStack = freshStack.length > 0 ? freshStack : initialMeta.baseRfas;
                const refreshedDiff = await runRfaDiff(freshCfg, initialMeta.sourceDir, initialMeta.vfsPrefix, effectiveStack);
                if (!refreshedDiff || refreshedDiff.ok === false) {
                    vscode.window.showErrorMessage(`BF1942 Level Diff refresh failed: ${(refreshedDiff && refreshedDiff.error) || "Unknown error"}`);
                    return null;
                }
                return {
                    meta: Object.assign({}, initialMeta, { baseRfas: effectiveStack }),
                    diffPayload: refreshedDiff
                };
            },
            async onPackDelta(curMeta, curDiff) {
                const freshCfg = vfsCtrl.getEffectiveConfig();
                const suggestedName = (curDiff && curDiff.suggested_patch_name) || `${curMeta.levelName}_001.rfa`;
                return executeDeltaPatchPack({
                    cfg: freshCfg,
                    sourceDir: curMeta.sourceDir,
                    modName: curMeta.modName,
                    vfsPrefix: curMeta.vfsPrefix,
                    baseRfas: curMeta.baseRfas,
                    gameSubdirParts: ["bf1942", "levels"],
                    suggestedName,
                    curModRoot: curMeta.curModRoot || vfsCtrl.getCurrentModRoot()
                });
            },
            async onUpdateLatestPatch(curMeta) {
                const freshCfg = vfsCtrl.getEffectiveConfig();
                const targetPlan = computeDeltaPatchTargets(curMeta.baseRfas);
                if (!targetPlan.latestPatch) {
                    vscode.window.showInformationMessage("No existing _00x.rfa patch layer found to update — use Pack Delta Patch to create _001.rfa.");
                    return false;
                }
                const { targetFilename, diffBaseRfas } = targetPlan.latestPatch;
                const cumDiff = await runRfaDiff(freshCfg, curMeta.sourceDir, curMeta.vfsPrefix, diffBaseRfas);
                if (!cumDiff || cumDiff.ok === false) {
                    vscode.window.showErrorMessage(`BF1942 cumulative diff failed: ${(cumDiff && cumDiff.error) || "Unknown error"}`);
                    return false;
                }
                const addedCount = (cumDiff.added || []).length;
                const modCount = (cumDiff.modified || []).length;
                const deltaCount = addedCount + modCount;
                if (deltaCount === 0) {
                    vscode.window.showInformationMessage(
                        `Unpacked level matches [${diffBaseRfas.map((p) => path.basename(p)).join(" -> ")}] byte-for-byte — nothing to pack into ${targetFilename}.`
                    );
                    return false;
                }
                const confirm = await vscode.window.showQuickPick([
                    {
                        label: `$(sync) Update ${targetFilename} with ${deltaCount} Cumulative File(s)`,
                        description: `${addedCount} added · ${modCount} modified vs [${diffBaseRfas.map((p) => path.basename(p)).join(" -> ")}]`,
                        detail: `Excludes ${targetFilename} from the diff base so all cumulative edits stay in ${targetFilename}`,
                        confirm: true
                    },
                    { label: "Cancel", confirm: false }
                ], {
                    title: `BF1942: Update Existing Patch — ${targetFilename}`,
                    placeHolder: "Confirm updating the existing patch archive"
                });
                if (!confirm || !confirm.confirm) return false;

                return executeDeltaPatchPack({
                    cfg: freshCfg,
                    sourceDir: curMeta.sourceDir,
                    modName: curMeta.modName,
                    vfsPrefix: curMeta.vfsPrefix,
                    baseRfas: diffBaseRfas,
                    gameSubdirParts: ["bf1942", "levels"],
                    suggestedName: targetFilename,
                    curModRoot: curMeta.curModRoot || vfsCtrl.getCurrentModRoot()
                });
            }
        };
    }

    // --- Command 3: BF1942: Manage / Clean Backups... ---
    async function manageBackupsCommand() {
        const { settings, backupRoot } = getResolvedStorage();
        if (!backupRoot) {
            const pick = await vscode.window.showInformationMessage(
                `BF1942 backups are currently ${settings.backupsMode === "disabled" ? "disabled" : "not configured yet"}. Configure backup storage now?`,
                "Configure Backups",
                "Cancel"
            );
            if (pick === "Configure Backups") await configureBackupsMenu(null, false);
            return;
        }

        const info = backupMgr.inspectBackups(backupRoot);
        const totalRolling = info.targets.reduce((sum, t) => sum + t.rolling.length, 0);
        const items = [
            {
                label: "$(folder-opened) Reveal Backups Folder in Explorer",
                description: backupRoot,
                action: "reveal"
            },
            {
                label: "$(sliders) Change Backup Settings (Mode / Folder / Cap)...",
                description: `${settings.backupsMode} · max ${settings.maxRollingBackups} rolling`,
                action: "config"
            }
        ];
        if (totalRolling > 0) {
            items.push({
                label: `$(trash) Clean All Rolling Snapshots (${totalRolling} files, keep .original)`,
                description: "Frees disk space while preserving pristine originals",
                action: "clean-all-rolling"
            });
        }
        if (info.targets.length > 0) {
            items.push({ label: `Backed-Up Archives (${info.targets.length})`, kind: vscode.QuickPickItemKind.Separator });
            for (const t of info.targets) {
                const parts = [];
                if (t.original) parts.push("1 .original");
                if (t.rolling.length > 0) parts.push(`${t.rolling.length} rolling`);
                items.push({
                    label: `$(file-zip) ${t.modName} / ${t.archiveName}`,
                    description: `${backupMgr.formatBytes(t.totalBytes)} (${parts.join(", ")})`,
                    detail: t.dir,
                    action: "target",
                    target: t
                });
            }
        } else {
            items.push({ label: "No backup files stored yet", description: "0 B", action: "noop" });
        }

        const chosen = await vscode.window.showQuickPick(items, {
            title: `BF1942 Backups — ${backupMgr.formatBytes(info.totalBytes)} (${settings.backupsMode})`,
            placeHolder: "Inspect backup sizes, clean rolling snapshots, or restore an archive"
        });
        if (!chosen || chosen.action === "noop") return;

        if (chosen.action === "reveal") {
            fs.mkdirSync(backupRoot, { recursive: true });
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(backupRoot));
            return;
        }
        if (chosen.action === "config") {
            await configureBackupsMenu(null, false);
            return;
        }
        if (chosen.action === "clean-all-rolling") {
            const res = backupMgr.cleanRollingBackups(backupRoot);
            vscode.window.showInformationMessage(`Cleaned ${res.deletedCount} rolling snapshot(s), freed ${backupMgr.formatBytes(res.freedBytes)} (.original files kept).`);
            return;
        }
        if (chosen.action === "target" && chosen.target) {
            const t = chosen.target;
            const subItems = [];
            if (t.original) {
                subItems.push({
                    label: `$(history) Restore Pristine Original (${t.original.name})`,
                    description: backupMgr.formatBytes(t.original.size),
                    action: "restore",
                    filePath: t.original.fsPath
                });
            }
            for (const r of t.rolling) {
                subItems.push({
                    label: `$(history) Restore Rolling Snapshot (${r.name})`,
                    description: backupMgr.formatBytes(r.size),
                    action: "restore",
                    filePath: r.fsPath
                });
            }
            if (t.rolling.length > 0) {
                subItems.push({
                    label: `$(trash) Clean Rolling Snapshots for ${t.archiveName} (keep .original)`,
                    action: "clean-rolling"
                });
            }
            subItems.push({
                label: `$(warning) Delete ALL Backups for ${t.archiveName} (including .original)`,
                description: backupMgr.formatBytes(t.totalBytes),
                action: "delete-all"
            });

            const sub = await vscode.window.showQuickPick(subItems, {
                title: `BF1942 Backup: ${t.modName} / ${t.archiveName}`,
                placeHolder: "Choose a snapshot to restore or clean"
            });
            if (!sub) return;

            if (sub.action === "clean-rolling") {
                const r = backupMgr.cleanRollingBackups(backupRoot, t.dir);
                vscode.window.showInformationMessage(`Deleted ${r.deletedCount} rolling snapshot(s), freed ${backupMgr.formatBytes(r.freedBytes)}.`);
            } else if (sub.action === "delete-all") {
                const confirm = await vscode.window.showWarningMessage(
                    `Permanently delete ALL backups (including .original) for ${t.modName}/${t.archiveName}?`,
                    "Delete",
                    "Cancel"
                );
                if (confirm === "Delete") {
                    const r = backupMgr.deleteTargetBackups(t.dir);
                    vscode.window.showInformationMessage(`Deleted ${r.deletedCount} backup file(s), freed ${backupMgr.formatBytes(r.freedBytes)}.`);
                }
            } else if (sub.action === "restore") {
                const cfg = vfsCtrl.getEffectiveConfig();
                const defaultDest = cfg.gameInstallPath
                    ? path.join(cfg.gameInstallPath, "Mods", t.modName, "Archives", t.archiveName)
                    : t.archiveName;
                const saveUri = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file(defaultDest),
                    filters: { "BF1942 Archive": ["rfa"] },
                    saveLabel: "Restore Backup Here"
                });
                if (!saveUri) return;
                const probe = backupMgr.probeDirectoryWritable(path.dirname(saveUri.fsPath));
                if (!probe.writable) {
                    vscode.window.showErrorMessage(`Cannot write to '${saveUri.fsPath}': ${probe.error}`);
                    return;
                }
                backupMgr.restoreBackupFile(sub.filePath, saveUri.fsPath);
                vfsCtrl.invalidateAfterPack();
                const { logFilePath } = getResolvedStorage();
                opLog.appendOperationEntry(logFilePath, {
                    op: "Restore Backup",
                    mod: t.modName,
                    source: sub.filePath,
                    output: saveUri.fsPath,
                    status: "ok"
                });
                vscode.window.showInformationMessage(`Restored '${path.basename(sub.filePath)}' -> ${saveUri.fsPath}`);
            }
        }
    }

    // --- Command 4: BF1942: Show Operation Log ---
    async function showOperationLogCommand() {
        const { settings, logFilePath } = getResolvedStorage();
        if (!logFilePath) {
            const pick = await vscode.window.showInformationMessage(
                `BF1942 Operation Log is currently ${settings.operationLogMode === "disabled" ? "disabled" : "not configured yet"}. Configure it now?`,
                "Configure Operation Log",
                "Cancel"
            );
            if (pick === "Configure Operation Log") await configureOperationLogMenu(null, false);
            return;
        }
        const entries = opLog.readOperationEntries(logFilePath, 200);
        const md = opLog.formatOperationLogMarkdown(entries, logFilePath);
        const doc = await vscode.workspace.openTextDocument({ content: md, language: "markdown" });
        await vscode.window.showTextDocument(doc, { preview: false });
    }

    async function pickModRootForPack(title) {
        const curModRoot = vfsCtrl.getCurrentModRoot();
        let modRoot = curModRoot;
        if (curModRoot) {
            const pick = await vscode.window.showQuickPick([
                {
                    label: `$(layers) Active Mod Folder: ${vfsCtrl.getActiveMod() || path.basename(curModRoot)}`,
                    description: curModRoot,
                    useActive: true
                },
                {
                    label: "$(folder-opened) Browse Another Unpacked Mod Folder...",
                    useActive: false
                }
            ], {
                title,
                placeHolder: "Use the active unpacked mod root or browse for another mod folder"
            });
            if (!pick) return null;
            if (!pick.useActive) modRoot = null;
        }
        if (!modRoot) {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Unpacked Mod Root Folder (or src/)"
            });
            if (!dlg || dlg.length === 0) return null;
            modRoot = dlg[0].fsPath;
        }
        return modRoot;
    }

    // --- Command 5: BF1942: Compile Lexicon & Menu XMLs... ---
    async function compileModXmlCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const modRoot = await pickModRootForPack("BF1942: Compile Lexicon & Menu XMLs — Step 1: Select Mod Folder");
        if (!modRoot) return;

        const modePick = await vscode.window.showQuickPick([
            {
                label: "$(zap) Compile Changed Only (Recommended)",
                description: "Skips XML files whose binary output is already newer",
                compileAll: false
            },
            {
                label: "$(sync) Force Recompile All",
                description: "Recompiles lexiconAll.xml and every Menu/*.meme.xml unconditionally",
                compileAll: true
            }
        ], {
            title: "BF1942: Compile Lexicon & Menu XMLs — Step 2: Mode",
            placeHolder: "Compile only modified XMLs or force recompile all"
        });
        if (!modePick) return;

        const logFilePath = await ensureLogPathForOp(modRoot);

        const payload = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: "BF1942: Compiling Lexicon & Menu XMLs...",
                cancellable: false
            },
            async () => {
                try {
                    return xmlCompiler.compileModXmls(modRoot, {
                        onlyChanged: !modePick.compileAll
                    });
                } catch (err) {
                    return { ok: false, error: (err && err.message) ? err.message : "XML compilation failed." };
                }
            }
        );

        if (!payload) {
            vscode.window.showErrorMessage("BF1942 Compile XML failed: Unknown error.");
            return;
        }

        const compiled = Array.isArray(payload.compiled) ? payload.compiled : [];
        const skipped = Array.isArray(payload.skipped_up_to_date) ? payload.skipped_up_to_date : [];
        const errors = Array.isArray(payload.errors) ? payload.errors : [];

        if (!payload.ok && errors.length === 0) {
            vscode.window.showErrorMessage(`BF1942 Compile XML failed: ${payload.error || "Unknown error"}`);
            return;
        }

        opLog.appendOperationEntry(logFilePath, {
            op: "Compile XML",
            mod: payload.mod_name || path.basename(modRoot),
            source: payload.mod_root || modRoot,
            output: payload.mod_root || modRoot,
            fileCount: compiled.length,
            sizeBytes: compiled.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
            status: errors.length > 0 ? "error" : "ok",
            note: `${compiled.length} compiled, ${skipped.length} up-to-date, ${errors.length} error(s)`
        });

        if (payload.total_targets === 0) {
            vscode.window.showInformationMessage(
                `No lexiconAll.xml or Menu/*.meme.xml files found under '${payload.mod_root || modRoot}'.`
            );
            return;
        }

        if (errors.length > 0) {
            const firstErr = errors[0];
            vscode.window.showErrorMessage(
                `Compiled ${compiled.length} XML(s), but ${errors.length} failed (first: ${path.basename(firstErr.source || "")}: ${firstErr.error}).`
            );
            return;
        }

        const btn = await vscode.window.showInformationMessage(
            `Compiled ${compiled.length} XML file(s) (${skipped.length} already up-to-date) for '${payload.mod_name}'.`,
            "Reveal Mod Folder",
            "Show Operation Log"
        );
        if (btn === "Reveal Mod Folder") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(payload.mod_root || modRoot));
        } else if (btn === "Show Operation Log") {
            await showOperationLogCommand();
        }
    }

    // --- Command 6: BF1942: Pack Mod (Full Release)... ---
    async function packModCommand() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const modRoot = await pickModRootForPack("BF1942: Pack Mod (Full Release) — Step 1: Select Unpacked Mod Folder");
        if (!modRoot) return;

        // Dry-run plan to discover archives, levels, hybrid RFAs, and XMLs
        const plan = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: "BF1942: Scanning unpacked mod structure...",
                cancellable: false
            },
            async () => {
                try {
                    return rfaArchive.planModPack(modRoot);
                } catch (err) {
                    return { ok: false, error: (err && err.message) ? err.message : "Unknown error" };
                }
            }
        );

        if (!plan || !plan.ok) {
            vscode.window.showErrorMessage(
                `BF1942 Pack Mod failed to scan '${modRoot}': ${(plan && plan.error) || "Unknown error"}`
            );
            return;
        }

        const modName = plan.mod_name || path.basename(modRoot);
        const allArchives = Array.isArray(plan.archives) ? plan.archives : [];
        const hybridCount = Array.isArray(plan.hybrid_rfas) ? plan.hybrid_rfas.length : 0;
        if (allArchives.length === 0 && plan.manifest_file_count === 0) {
            vscode.window.showWarningMessage(
                `No packable BF1942 mod archives (objects/, menu/, bf1942/game/, bf1942/levels/, ...) found in '${plan.mod_root}'.`
            );
            return;
        }

        // Step 2: Scope Selection
        const scopeItems = [
            {
                label: `$(package) Full Mod Release (${plan.core_archive_count} core + ${plan.level_archive_count} level archive(s))`,
                description: `${plan.manifest_file_count} manifest file(s)${hybridCount > 0 ? `, ${hybridCount} hybrid .rfa(s)` : ""}`,
                detail: "Packs all canonical mod archives, all levels, loose manifest files (Init.con, lexiconAll.dat), and untouched hybrid .rfa files",
                scope: "full"
            }
        ];
        if (plan.level_archive_count > 0 && plan.core_archive_count > 0) {
            scopeItems.push({
                label: `$(layers) Mod Core Only (${plan.core_archive_count} core archive(s), skip ${plan.level_archive_count} level(s))`,
                description: "Fast rebuild after editing objects/menu/game scripts",
                detail: "Packs core archives + manifest files without re-packing levels",
                scope: "core"
            });
        }
        if (allArchives.length > 1) {
            scopeItems.push({
                label: "$(checklist) Select Specific Archives & Levels...",
                description: `Choose any subset from ${allArchives.length} discovered archive(s)`,
                detail: "Multi-select exact archives to pack (e.g. only Objects.rfa and Menu.rfa)",
                scope: "select"
            });
        }

        const scopePick = await vscode.window.showQuickPick(scopeItems, {
            title: `BF1942: Pack Mod '${modName}' — Step 2: Pack Scope`,
            placeHolder: "Pack the full mod release, core archives only, or a custom selection"
        });
        if (!scopePick) return;

        let onlyKeys = [];
        let includeLevels = true;
        let copyManifest = true;
        let copyHybridRfas = true;
        let selectedArchives = allArchives;

        if (scopePick.scope === "core") {
            includeLevels = false;
            selectedArchives = allArchives.filter((a) => a.kind !== "level");
        } else if (scopePick.scope === "select") {
            const pickedArchives = await vscode.window.showQuickPick(
                allArchives.map((a) => ({
                    label: `${a.kind === "level" ? "$(map)" : "$(package)"} ${a.rel_archive}`,
                    description: `${a.file_count} file(s)`,
                    detail: a.kind === "level" ? `Level (${a.vfs_prefix})` : `Core Archive (${a.vfs_prefix})`,
                    picked: a.kind === "core",
                    arch: a
                })),
                {
                    title: `BF1942: Pack Mod '${modName}' — Select Archives`,
                    placeHolder: "Check the archives you want to pack",
                    canPickMany: true
                }
            );
            if (!pickedArchives || pickedArchives.length === 0) return;
            selectedArchives = pickedArchives.map((p) => p.arch);
            onlyKeys = selectedArchives.map((a) => a.key);
            copyHybridRfas = false;
        }

        // Step 3: XML compilation option (only ask if stale XMLs exist)
        let skipXml = false;
        let forceXml = false;
        if (Array.isArray(plan.xml_targets) && plan.xml_targets.length > 0) {
            if (plan.xml_stale_count > 0) {
                const xmlPick = await vscode.window.showQuickPick([
                    {
                        label: `$(zap) Compile ${plan.xml_stale_count} Changed XML(s) Before Packing (Recommended)`,
                        description: "Updates lexiconAll.dat and modified Menu binaries before packing Menu.rfa",
                        skipXml: false,
                        forceXml: false
                    },
                    {
                        label: `$(sync) Force Recompile All ${plan.xml_targets.length} XML(s) Before Packing`,
                        skipXml: false,
                        forceXml: true
                    },
                    {
                        label: "$(debug-step-over) Skip XML Compilation",
                        description: "Pack existing binary files as-is",
                        skipXml: true,
                        forceXml: false
                    }
                ], {
                    title: `BF1942: Pack Mod '${modName}' — XML Assets`,
                    placeHolder: `${plan.xml_stale_count} XML source file(s) are newer than their compiled binaries`
                });
                if (!xmlPick) return;
                skipXml = xmlPick.skipXml;
                forceXml = xmlPick.forceXml;
            }
        } else {
            skipXml = true;
        }

        // Step 4: Choose Output Mod Directory
        const projectRoot = resolveProjectRoot(vscode, modRoot, modRoot);
        const localModDest = path.join(projectRoot || globalStorageDir, "build", modName);
        const destItems = [
            {
                label: `$(package) Safe Local Release Folder: build/${modName}/`,
                description: "Recommended — always writable",
                detail: localModDest,
                destDir: localModDest,
                isGameDir: false
            }
        ];
        if (cfg.gameInstallPath) {
            const gameModDest = path.join(cfg.gameInstallPath, "Mods", modName);
            const existsNow = fs.existsSync(gameModDest);
            destItems.push({
                label: `$(rocket) Direct Deploy to Game: Mods/${modName}/`,
                description: existsNow ? "Updates existing mod in-place (preserves untouched files, backup check)" : "Creates new mod folder in game directory",
                detail: gameModDest,
                destDir: gameModDest,
                isGameDir: true
            });
        }
        destItems.push({
            label: "$(folder-opened) Choose Custom Output Folder...",
            description: "Select a destination directory",
            action: "custom"
        });

        const destPick = await vscode.window.showQuickPick(destItems, {
            title: `BF1942: Pack Mod '${modName}' — Step 3: Output Destination`,
            placeHolder: "Build safely to local build/, deploy directly to game Mods/, or choose a custom folder"
        });
        if (!destPick) return;

        let destModDir = destPick.destDir || "";
        let isGameDir = Boolean(destPick.isGameDir);
        let fellBackFromProtected = false;
        let blockedGameDir = "";

        if (destPick.action === "custom") {
            const dlg = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Destination Folder for Packed Mod"
            });
            if (!dlg || dlg.length === 0) return;
            const pickedDir = dlg[0].fsPath;
            destModDir = path.basename(pickedDir).toLowerCase() === modName.toLowerCase()
                ? pickedDir
                : path.join(pickedDir, modName);
            isGameDir = false;
        } else if (isGameDir) {
            const probe = backupMgr.probeDirectoryWritable(destModDir);
            if (!probe.writable) {
                const choice = await vscode.window.showWarningMessage(
                    `Cannot write directly into '${destModDir}' (likely Windows Program Files / UAC: ${probe.error}). Pack into safe local folder '${localModDest}' instead?`,
                    "Pack to Local build/",
                    "Cancel"
                );
                if (choice !== "Pack to Local build/") return;
                blockedGameDir = destModDir;
                destModDir = localModDest;
                isGameDir = false;
                fellBackFromProtected = true;
            }
        }

        // Step 5: Backup any existing .rfa archives that will be overwritten
        let backedUpCount = 0;
        let lastBackupRes = { created: false, tier: "none", backupPath: "", exceedsSoftLimit: false, totalBackupBytes: 0 };
        for (const arch of selectedArchives) {
            const targetRfa = path.join(destModDir, "Archives", ...arch.rel_archive.split("/"));
            if (!fs.existsSync(targetRfa)) continue;
            const bRes = await maybeBackupExistingTarget(targetRfa, modName, modRoot, isGameDir);
            if (bRes === null) return; // user cancelled backup preference prompt -> abort safely
            if (bRes.created) {
                backedUpCount += 1;
                lastBackupRes = bRes;
            }
        }

        const logFilePath = await ensureLogPathForOp(modRoot);

        // Step 6: Execute mod-pack in-process via pure-JS RFA & XML engine
        const payload = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `BF1942: Packing mod '${modName}' (${selectedArchives.length} archive(s))...`,
                cancellable: false
            },
            async () => {
                try {
                    return rfaArchive.packModRelease({
                        modRoot,
                        destModDir,
                        modName,
                        onlyKeys: onlyKeys.length > 0 ? onlyKeys : null,
                        includeLevels,
                        copyManifest,
                        copyHybridRfas,
                        compileXml: !skipXml,
                        onlyChangedXml: !forceXml,
                        compressed: true,
                        compileModXmlFn: xmlCompiler.compileModXmls
                    });
                } catch (err) {
                    return { ok: false, error: (err && err.message) ? err.message : "Mod packing failed." };
                }
            }
        );

        if (!payload || !payload.ok) {
            const errMsg = (payload && payload.error) || "Mod packing failed.";
            opLog.appendOperationEntry(logFilePath, {
                op: "Pack Mod",
                mod: modName,
                source: modRoot,
                output: destModDir,
                status: "error",
                note: errMsg
            });
            vscode.window.showErrorMessage(`BF1942 Pack Mod failed: ${errMsg}`);
            return;
        }

        if (isGameDir) {
            vfsCtrl.invalidateAfterPack();
        }

        const xmlCompiledCount = payload.xml_compile && Array.isArray(payload.xml_compile.compiled)
            ? payload.xml_compile.compiled.length
            : 0;
        const manifestCount = Array.isArray(payload.copied_manifest_files) ? payload.copied_manifest_files.length : 0;
        const hybridCopiedCount = Array.isArray(payload.copied_hybrid_rfas) ? payload.copied_hybrid_rfas.length : 0;
        const noteParts = [
            `${payload.total_archives} archive(s)`,
            `${manifestCount} manifest file(s)`
        ];
        if (hybridCopiedCount > 0) noteParts.push(`${hybridCopiedCount} hybrid .rfa(s) preserved`);
        if (xmlCompiledCount > 0) noteParts.push(`${xmlCompiledCount} XML(s) compiled`);
        if (backedUpCount > 0) noteParts.push(`${backedUpCount} existing .rfa(s) backed up`);

        opLog.appendOperationEntry(logFilePath, {
            op: "Pack Mod",
            mod: modName,
            source: payload.mod_root || modRoot,
            output: payload.dest_mod_dir || destModDir,
            fileCount: payload.total_files_packed || 0,
            sizeBytes: payload.total_bytes || 0,
            backupPath: lastBackupRes.backupPath || "",
            backupTier: backedUpCount > 0 ? lastBackupRes.tier : "",
            status: "ok",
            note: noteParts.join(", ")
        });

        const btns = ["Reveal Output Folder", "Show Operation Log"];
        if (fellBackFromProtected && blockedGameDir) {
            btns.push("Open Game Mod Folder");
        }
        const clicked = await vscode.window.showInformationMessage(
            `Packed mod '${modName}' -> ${payload.dest_mod_dir} (${payload.total_archives} archive(s), ${payload.total_files_packed} files, ${backupMgr.formatBytes(payload.total_bytes)})${backedUpCount > 0 ? ` · ${backedUpCount} backup(s) saved` : ""}.`,
            ...btns
        );
        if (clicked === "Reveal Output Folder") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(payload.dest_mod_dir || destModDir));
        } else if (clicked === "Show Operation Log") {
            await showOperationLogCommand();
        } else if (clicked === "Open Game Mod Folder" && blockedGameDir) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(path.dirname(blockedGameDir)));
        }

        if (lastBackupRes.exceedsSoftLimit) {
            const mPick = await vscode.window.showInformationMessage(
                `BF1942 backups now use ${backupMgr.formatBytes(lastBackupRes.totalBackupBytes)} on disk.`,
                "Manage Backups"
            );
            if (mPick === "Manage Backups") await manageBackupsCommand();
        }
    }

    function getStorageStatusSummary() {
        const { settings, backupRoot, logFilePath } = getResolvedStorage();
        const backupInfo = backupRoot ? backupMgr.inspectBackups(backupRoot) : { totalBytes: 0, targetCount: 0 };
        return {
            backupsMode: settings.backupsMode,
            maxRollingBackups: settings.maxRollingBackups,
            backupRoot: backupRoot || "",
            backupTotalBytes: backupInfo.totalBytes,
            backupTotalLabel: backupMgr.formatBytes(backupInfo.totalBytes),
            backupTargetCount: backupInfo.targetCount,
            operationLogMode: settings.operationLogMode,
            logFilePath: logFilePath || ""
        };
    }

    const subDiffSerializer = vscode.window.registerWebviewPanelSerializer("bf1942.levelDiffPanel", {
        async deserializeWebviewPanel(webviewPanel, savedState) {
            const meta = savedState && savedState.meta;
            if (!meta || !meta.sourceDir || !meta.vfsPrefix || !Array.isArray(meta.baseRfas) || meta.baseRfas.length === 0) {
                webviewPanel.dispose();
                return;
            }
            const freshCfg = vfsCtrl.getEffectiveConfig();
            const freshStack = meta.baseDirPath
                ? findMatchingArchiveStack(meta.baseDirPath, meta.levelName)
                : meta.baseRfas;
            const effectiveStack = freshStack.length > 0 ? freshStack : meta.baseRfas;
            const refreshedDiff = await runRfaDiff(freshCfg, meta.sourceDir, meta.vfsPrefix, effectiveStack);
            if (!refreshedDiff || refreshedDiff.ok === false) {
                webviewPanel.dispose();
                return;
            }
            const nextMeta = Object.assign({}, meta, { baseRfas: effectiveStack });
            levelDiffPanel.attachLevelDiffPanel(vscode, webviewPanel, nextMeta, refreshedDiff, makeLevelDiffCallbacks(nextMeta));
        }
    });

    async function quickBuildPackCommand() {
        const curModRoot = vfsCtrl.getCurrentModRoot();
        const curLevelDir = vfsCtrl.getCurrentLevelDir();
        const modName = vfsCtrl.getActiveMod() || "bf1942";
        const isUnpacked = Boolean(curModRoot || curLevelDir);

        const items = [];
        if (curLevelDir) {
            items.push({
                label: `$(package) Pack Active Level: ${path.basename(curLevelDir)}.rfa`,
                description: "Full LZO .rfa pack (with pre-pack validation & destination picker)",
                detail: curLevelDir,
                action: "packLevel"
            });
            items.push({
                label: `$(diff) Pack Delta Patch (_00x.rfa) for ${path.basename(curLevelDir)}`,
                description: "SHA-256 diff vs base .rfa stack (update existing _00k or create _00k+1)",
                detail: "Smallest & fastest patch for iterating on an existing level",
                action: "packPatch"
            });
            items.push({
                label: `$(git-compare) Diff ${path.basename(curLevelDir)} vs Packed .rfa`,
                description: "Inspect added, modified & unchanged files before packing",
                action: "diffLevel"
            });
        }
        if (curModRoot) {
            items.push({
                label: `$(archive) Pack Mod '${modName}' (Full Release / Core Only / Custom)`,
                description: "Packs core archives, levels, manifest & compiles Lexicon/Menu XMLs",
                detail: curModRoot,
                action: "packMod"
            });
            items.push({
                label: "$(file-code) Compile Lexicon & Menu XMLs Only",
                description: "Compile lexiconAll.xml -> lexiconAll.dat & *.meme.xml -> MemeFile 2.0",
                action: "compileXml"
            });
        }
        if (!curLevelDir) {
            items.push({
                label: "$(package) Pack Level (.rfa)...",
                description: isUnpacked ? "Choose an unpacked level folder to pack" : "Browse for an unpacked level folder",
                action: "packLevel"
            });
            items.push({
                label: "$(diff) Pack Delta Patch (_00x.rfa)...",
                description: "Build or update a minimal _00x.rfa patch against a base .rfa stack",
                action: "packPatch"
            });
            items.push({
                label: "$(git-compare) Diff Unpacked Level vs Packed .rfa...",
                description: "Compare an unpacked level folder against packed .rfa archive(s)",
                action: "diffLevel"
            });
        }
        if (!curModRoot) {
            items.push({
                label: "$(archive) Pack Mod (Full Release / Core Only)...",
                description: "Browse for an unpacked mod folder to pack & compile XMLs",
                action: "packMod"
            });
            items.push({
                label: "$(file-code) Compile Lexicon & Menu XMLs...",
                description: "Compile lexiconAll.xml & *.meme.xml in an unpacked mod folder",
                action: "compileXml"
            });
        }

        const pick = await vscode.window.showQuickPick(items, {
            title: isUnpacked
                ? `BF1942: Build & Pack (${modName} — Unpacked)`
                : `BF1942: Build & Pack (Active mod '${modName}' is packed/read-only — pick unpacked target)`,
            placeHolder: "Choose a pack, delta-patch, diff, or XML compile operation"
        });
        if (!pick) return;

        if (pick.action === "packLevel") await packLevelCommand();
        else if (pick.action === "packPatch") await packPatchCommand();
        else if (pick.action === "diffLevel") await diffLevelCommand();
        else if (pick.action === "packMod") await packModCommand();
        else if (pick.action === "compileXml") await compileModXmlCommand();
    }

    const subQuickBuildPack = vscode.commands.registerCommand("bf1942.quickBuildPack", quickBuildPackCommand);
    const subPackLevel = vscode.commands.registerCommand("bf1942.packLevel", packLevelCommand);
    const subDiffLevel = vscode.commands.registerCommand("bf1942.diffLevel", diffLevelCommand);
    const subPackPatch = vscode.commands.registerCommand("bf1942.packPatch", packPatchCommand);
    const subPackMod = vscode.commands.registerCommand("bf1942.packMod", packModCommand);
    const subCompileXml = vscode.commands.registerCommand("bf1942.compileModXml", compileModXmlCommand);
    const subManageBackups = vscode.commands.registerCommand("bf1942.manageBackups", manageBackupsCommand);
    const subShowOpLog = vscode.commands.registerCommand("bf1942.showOperationLog", showOperationLogCommand);

    context.subscriptions.push(subDiffSerializer, subQuickBuildPack, subPackLevel, subDiffLevel, subPackPatch, subPackMod, subCompileXml, subManageBackups, subShowOpLog);

    return {
        configureBackupsMenu,
        configureOperationLogMenu,
        manageBackupsCommand,
        showOperationLogCommand,
        diffLevelCommand,
        packModCommand,
        compileModXmlCommand,
        getStorageStatusSummary
    };
}

module.exports = {
    resolveProjectRoot,
    parsePatchSuffix,
    findMatchingArchiveStack,
    computeDeltaPatchTargets,
    registerRfaPacker
};
