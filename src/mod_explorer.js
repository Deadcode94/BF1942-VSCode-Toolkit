"use strict";

const fs = require("fs");
const path = require("path");
const {
    RFA_URI_SCHEME,
    parseRfaUriQuery,
    detectModFromRfaPath,
    stripRfaPatchSuffix,
    listLevelsInModFast,
    listUnpackedLevelsFast
} = require("./vfs_integration");
const { isTextMemberPath, formatByteSize, findSiblingRfaStack } = require("./rfa_inspector");

const SKIP_DISK_DIRS = new Set([".git", ".vscode", ".cache", "node_modules", "__pycache__", "builds"]);

function isPreviewableMedia(filePath) {
    return /\.(?:dds|tga|bmp|png|wav)$/i.test(String(filePath || ""));
}

function isAudioPath(filePath) {
    return /\.wav$/i.test(String(filePath || ""));
}

function findDirCaseInsensitive(parentDir, name) {
    if (!parentDir || !fs.existsSync(parentDir)) return null;
    const direct = path.join(parentDir, name);
    if (fs.existsSync(direct)) {
        try {
            if (fs.statSync(direct).isDirectory()) return direct;
        } catch (_e) { /* ignore */ }
    }
    try {
        const want = name.toLowerCase();
        for (const e of fs.readdirSync(parentDir, { withFileTypes: true })) {
            if (e.isDirectory() && e.name.toLowerCase() === want) {
                return path.join(parentDir, e.name);
            }
        }
    } catch (_e) { /* ignore */ }
    return null;
}

/**
 * Build a compacted virtual folder tree from RFA entry objects.
 * Each folder node stores { name, fullPath, dirs, files, fileCount, totalBytes, patchedCount }.
 */
function buildVirtualFolderTree(entries, stripLevelPrefix) {
    const root = { name: "", fullPath: "", dirs: new Map(), files: [], fileCount: 0, totalBytes: 0, patchedCount: 0 };
    for (const e of (entries || [])) {
        const rawPath = String(e.path || "").replace(/\\/g, "/").replace(/^\/+/, "");
        const dispPath = stripLevelPrefix
            ? rawPath.replace(/^bf1942\/levels\/[^/]+\//i, "")
            : rawPath;
        const parts = dispPath.split("/").filter(Boolean);
        const fileName = parts.length > 0 ? parts[parts.length - 1] : dispPath;
        let cur = root;
        const sz = Number(e.size) || 0;
        const pat = Boolean(e.is_patched);
        cur.fileCount++;
        cur.totalBytes += sz;
        if (pat) cur.patchedCount++;

        for (let i = 0; i < parts.length - 1; i++) {
            const seg = parts[i];
            const key = seg.toLowerCase();
            let child = cur.dirs.get(key);
            if (!child) {
                const fp = cur.fullPath ? `${cur.fullPath}/${seg}` : seg;
                child = { name: seg, fullPath: fp, dirs: new Map(), files: [], fileCount: 0, totalBytes: 0, patchedCount: 0 };
                cur.dirs.set(key, child);
            }
            cur = child;
            cur.fileCount++;
            cur.totalBytes += sz;
            if (pat) cur.patchedCount++;
        }
        cur.files.push({ entry: e, rawPath, dispPath, fileName });
    }

    function compact(node) {
        const dirList = [];
        for (const child of node.dirs.values()) {
            let c = child;
            while (c.files.length === 0 && c.dirs.size === 1) {
                const only = c.dirs.values().next().value;
                c = {
                    name: `${c.name}/${only.name}`,
                    fullPath: only.fullPath,
                    dirs: only.dirs,
                    files: only.files,
                    fileCount: only.fileCount,
                    totalBytes: only.totalBytes,
                    patchedCount: only.patchedCount
                };
            }
            compact(c);
            dirList.push(c);
        }
        dirList.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        node.dirList = dirList;
        node.files.sort((a, b) => a.fileName.toLowerCase().localeCompare(b.fileName.toLowerCase()));
    }
    compact(root);
    return root;
}

/**
 * List base .rfa archives in Mods/<modFolder>/Archives/ (non-level archives).
 */
function listModRootArchives(gameInstallPath, modFolder) {
    if (!gameInstallPath || !modFolder) return [];
    const archDir = path.join(gameInstallPath, "Mods", modFolder, "Archives");
    if (!fs.existsSync(archDir)) return [];
    const out = [];
    try {
        for (const e of fs.readdirSync(archDir, { withFileTypes: true })) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
            const full = path.join(archDir, e.name);
            let size = 0;
            try { size = fs.statSync(full).size; } catch (_e) { /* ignore */ }
            out.push({ name: e.name, fsPath: full, size });
        }
    } catch (_e) {
        return [];
    }
    out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return out;
}

function registerModExplorer(vscode, context, vfsCtrl) {
    const changeEmitter = new vscode.EventEmitter();
    // Cache loaded virtual trees by key (archivePath or mod::levelName)
    const rfaTreeCache = new Map();
    const rfaInFlight = new Map();
    let rootNodesCache = [];

    function getDisplayMeta() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const modName = vfsCtrl.getActiveMod() || "bf1942";
        const modRoot = vfsCtrl.getCurrentModRoot();
        return { cfg, modName, modRoot };
    }

    async function loadSingleRfaTree(rfaPath) {
        const key = `rfa::${path.resolve(rfaPath).toLowerCase()}`;
        if (rfaTreeCache.has(key)) return rfaTreeCache.get(key);
        if (rfaInFlight.has(key)) return await rfaInFlight.get(key);

        const p = (async () => {
            const cfg = vfsCtrl.getEffectiveConfig();
            const args = [];
            if (cfg.readoutScriptsPath) args.push("--readout-dir", cfg.readoutScriptsPath);
            if (cfg.pythonPath) args.push("--rfa-python", cfg.pythonPath);
            args.push("rfa-list", rfaPath, "--json");
            const res = await vfsCtrl.execTool(args);
            let payload = null;
            try { payload = JSON.parse(res.stdout); } catch (_e) { return null; }
            if (!payload || payload.ok === false || !Array.isArray(payload.entries)) return null;
            const entries = payload.entries.map((e) => ({
                path: e.path,
                size: Number(e.size) || 0,
                winning_rfa: path.basename(rfaPath),
                winning_rfa_path: path.resolve(rfaPath),
                is_patched: false,
                is_override: false
            }));
            const tree = buildVirtualFolderTree(entries, false);
            rfaTreeCache.set(key, tree);
            return tree;
        })();
        rfaInFlight.set(key, p);
        try {
            return await p;
        } finally {
            rfaInFlight.delete(key);
        }
    }

    async function loadMergedLevelTree(modName, levelName, fallbackRfaPath) {
        const key = `lvl::${(modName || "bf1942").toLowerCase()}::${levelName.toLowerCase()}`;
        if (rfaTreeCache.has(key)) return rfaTreeCache.get(key);
        if (rfaInFlight.has(key)) return await rfaInFlight.get(key);

        const p = (async () => {
            const cfg = vfsCtrl.getEffectiveConfig();
            const args = [];
            if (cfg.readoutScriptsPath) args.push("--readout-dir", cfg.readoutScriptsPath);
            if (cfg.pythonPath) args.push("--rfa-python", cfg.pythonPath);
            if (cfg.gameInstallPath) args.push("--game-dir", cfg.gameInstallPath);
            if (modName) args.push("--mod", modName);
            args.push("--level-name", levelName, "rfa-stack", "--json");
            const res = await vfsCtrl.execTool(args);
            let payload = null;
            try { payload = JSON.parse(res.stdout); } catch (_e) { payload = null; }
            if (!payload || payload.ok === false || !Array.isArray(payload.entries)) {
                if (fallbackRfaPath && fs.existsSync(fallbackRfaPath)) {
                    return await loadSingleRfaTree(fallbackRfaPath);
                }
                return null;
            }
            const tree = buildVirtualFolderTree(payload.entries, true);
            rfaTreeCache.set(key, tree);
            return tree;
        })();
        rfaInFlight.set(key, p);
        try {
            return await p;
        } finally {
            rfaInFlight.delete(key);
        }
    }

    function readDiskChildren(dirPath, parentNode, levelInfo) {
        if (!dirPath || !fs.existsSync(dirPath)) return [];
        let rawEntries = [];
        try {
            rawEntries = fs.readdirSync(dirPath, { withFileTypes: true });
        } catch (_e) {
            return [];
        }
        const dirs = [];
        const files = [];
        for (const e of rawEntries) {
            if (e.isDirectory()) {
                if (SKIP_DISK_DIRS.has(e.name.toLowerCase())) continue;
                dirs.push({
                    id: `diskDir::${path.join(dirPath, e.name).toLowerCase()}`,
                    kind: "diskFolder",
                    label: e.name,
                    fsPath: path.join(dirPath, e.name),
                    parent: parentNode,
                    levelInfo: levelInfo || null
                });
            } else if (e.isFile()) {
                const full = path.join(dirPath, e.name);
                files.push({
                    id: `diskFile::${full.toLowerCase()}`,
                    kind: "diskFile",
                    label: e.name,
                    fsPath: full,
                    parent: parentNode,
                    levelInfo: levelInfo || null
                });
            }
        }
        dirs.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
        files.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
        return [...dirs, ...files];
    }

    function wrapVirtualChildren(vNode, parentNode, meta) {
        const out = [];
        for (const d of (vNode.dirList || [])) {
            out.push({
                id: `${meta.scopeId}::dir::${d.fullPath.toLowerCase()}`,
                kind: "rfaFolder",
                label: d.name,
                description: `${d.fileCount} · ${formatByteSize(d.totalBytes)}${d.patchedCount > 0 ? ` · ${d.patchedCount} patched` : ""}`,
                vNode: d,
                meta,
                parent: parentNode
            });
        }
        for (const f of (vNode.files || [])) {
            const e = f.entry;
            const winRfa = e.winning_rfa || path.basename(meta.defaultRfaPath || "");
            const winRfaPath = e.winning_rfa_path || meta.defaultRfaPath || "";
            const patTag = e.is_override ? `${winRfa} (override)` : (e.is_patched ? `${winRfa} (new)` : "");
            out.push({
                id: `${meta.scopeId}::file::${f.rawPath.toLowerCase()}`,
                kind: "rfaFile",
                label: f.fileName,
                description: patTag || formatByteSize(Number(e.size) || 0),
                rawPath: f.rawPath,
                rfaPath: winRfaPath,
                rfaName: winRfa,
                isPatched: Boolean(e.is_patched),
                meta,
                parent: parentNode
            });
        }
        return out;
    }

    const provider = {
        onDidChangeTreeData: changeEmitter.event,

        getParent(element) {
            return element ? (element.parent || null) : null;
        },

        getTreeItem(node) {
            if (node.kind === "modHeader") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
                item.id = node.id;
                item.description = node.description || "";
                item.tooltip = node.tooltip || "Click to switch active BF1942 mod or unpacked dev environment";
                item.iconPath = new vscode.ThemeIcon("layers");
                item.contextValue = "modHeader";
                item.command = {
                    command: "bf1942.selectMod",
                    title: "Switch Active Mod"
                };
                return item;
            }
            if (node.kind === "section") {
                const item = new vscode.TreeItem(
                    node.label,
                    node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
                );
                item.id = node.id;
                item.description = node.description || "";
                item.iconPath = new vscode.ThemeIcon(node.icon || "folder");
                item.contextValue = node.contextValue || "section";
                return item;
            }
            if (node.kind === "unpackedLevel") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
                item.id = node.id;
                item.description = "unpacked";
                item.tooltip = node.fsPath;
                item.iconPath = new vscode.ThemeIcon("map");
                item.contextValue = "unpackedLevel";
                return item;
            }
            if (node.kind === "packedLevel") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
                item.id = node.id;
                item.description = node.rfaCount > 1 ? `${node.rfaCount} .rfa(s)` : ".rfa";
                item.tooltip = `${node.modName} :: ${node.archives.join(" -> ")}`;
                item.iconPath = new vscode.ThemeIcon("map");
                item.contextValue = "packedLevel";
                return item;
            }
            if (node.kind === "packedArchive") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
                item.id = node.id;
                item.description = formatByteSize(node.size || 0);
                item.tooltip = node.rfaPath;
                item.iconPath = new vscode.ThemeIcon("package");
                item.contextValue = "packedArchive";
                return item;
            }
            if (node.kind === "diskFolder") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
                item.id = node.id;
                item.tooltip = node.fsPath;
                item.iconPath = vscode.ThemeIcon.Folder;
                item.contextValue = "diskFolder";
                return item;
            }
            if (node.kind === "rfaFolder") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
                item.id = node.id;
                item.description = node.description || "";
                item.tooltip = `${node.vNode.fullPath} (${node.vNode.fileCount} files, ${formatByteSize(node.vNode.totalBytes)})`;
                item.iconPath = vscode.ThemeIcon.Folder;
                item.contextValue = "rfaFolder";
                return item;
            }
            if (node.kind === "diskFile") {
                const uri = vscode.Uri.file(node.fsPath);
                const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
                item.id = node.id;
                item.label = node.label;
                item.contextValue = "diskFile";
                if (isPreviewableMedia(node.fsPath)) {
                    item.command = {
                        command: "bf1942.previewAsset",
                        title: "Preview Media",
                        arguments: [{
                            kind: isAudioPath(node.fsPath) ? "audio" : "image",
                            absPath: node.fsPath,
                            rfaPath: "",
                            rfaMember: "",
                            relPath: node.label,
                            layer: "DISK",
                            isLevelFolder: Boolean(node.levelInfo),
                            levelName: node.levelInfo ? node.levelInfo.levelName : "",
                            modName: vfsCtrl.getActiveMod() || "bf1942"
                        }]
                    };
                } else {
                    item.command = {
                        command: "vscode.open",
                        title: "Open File",
                        arguments: [uri]
                    };
                }
                return item;
            }
            if (node.kind === "rfaFile") {
                const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
                item.id = node.id;
                item.description = node.description || "";
                item.tooltip = `${node.rfaName} :: ${node.rawPath}`;
                item.contextValue = "rfaFile";
                const isText = isTextMemberPath(node.rawPath);
                const isMedia = !isText && isPreviewableMedia(node.rawPath);
                if (isText) {
                    item.iconPath = new vscode.ThemeIcon("file-code");
                    item.command = {
                        command: "bf1942.openRfaLink",
                        title: "Open Packed File",
                        arguments: [{
                            rfaPath: node.rfaPath,
                            rfaMember: node.rawPath,
                            layer: node.meta.isLevel ? "LEVEL" : node.meta.layer,
                            line: 1
                        }]
                    };
                } else if (isMedia) {
                    item.iconPath = new vscode.ThemeIcon(isAudioPath(node.rawPath) ? "unmute" : "file-media");
                    item.command = {
                        command: "bf1942.previewAsset",
                        title: "Preview Packed Asset",
                        arguments: [{
                            kind: isAudioPath(node.rawPath) ? "audio" : "image",
                            rfaPath: node.rfaPath,
                            rfaMember: node.rawPath,
                            absPath: "",
                            relPath: node.rawPath,
                            layer: node.meta.isLevel ? "LEVEL" : node.meta.layer,
                            isLevelFolder: Boolean(node.meta.isLevel),
                            levelName: node.meta.levelName || "",
                            modName: node.meta.modName || "bf1942"
                        }]
                    };
                } else {
                    item.iconPath = new vscode.ThemeIcon("file-binary");
                }
                return item;
            }
            return new vscode.TreeItem(node.label || "(item)");
        },

        async getChildren(element) {
            const { cfg, modName, modRoot } = getDisplayMeta();

            if (!element) {
                const roots = [];
                if (modRoot && fs.existsSync(modRoot)) {
                    roots.push({
                        id: `hdr::unpacked::${modName.toLowerCase()}::${modRoot.toLowerCase()}`,
                        kind: "modHeader",
                        label: `Mod: ${modName}`,
                        description: "Unpacked · click to switch",
                        tooltip: `Active unpacked mod '${modName}'\n${modRoot}\nClick to switch mod or dev environment`
                    });

                    const bfDir = findDirCaseInsensitive(modRoot, "bf1942");
                    const lvlsDir = bfDir ? findDirCaseInsensitive(bfDir, "levels") : null;
                    const unpackedLvls = lvlsDir ? listUnpackedLevelsFast(lvlsDir) : [];

                    roots.push({
                        id: `sec::unpackedFolders::${modRoot.toLowerCase()}`,
                        kind: "section",
                        sectionType: "unpackedFolders",
                        label: "Mod Folders",
                        description: path.basename(modRoot),
                        icon: "folder-library",
                        expanded: true,
                        modRoot,
                        modName
                    });

                    if (unpackedLvls.length > 0) {
                        roots.push({
                            id: `sec::unpackedLevels::${modRoot.toLowerCase()}`,
                            kind: "section",
                            sectionType: "unpackedLevels",
                            label: "Unpacked Levels",
                            description: `${unpackedLvls.length}`,
                            icon: "map",
                            expanded: true,
                            levels: unpackedLvls,
                            modName
                        });
                    }

                    // Also show installed .rfa archives for this mod (or bf1942) collapsed below
                    if (cfg.gameInstallPath) {
                        const installedModArchs = listModRootArchives(cfg.gameInstallPath, modName);
                        const installedModLvls = listLevelsInModFast(cfg.gameInstallPath, modName);
                        const targetInstalledMod = (installedModArchs.length > 0 || installedModLvls.length > 0) ? modName : "bf1942";
                        const archs = targetInstalledMod === modName ? installedModArchs : listModRootArchives(cfg.gameInstallPath, "bf1942");
                        const lvls = targetInstalledMod === modName ? installedModLvls : listLevelsInModFast(cfg.gameInstallPath, "bf1942");
                        if (archs.length > 0 || lvls.length > 0) {
                            roots.push({
                                id: `sec::installedOverlay::${targetInstalledMod.toLowerCase()}`,
                                kind: "section",
                                sectionType: "installedGroup",
                                label: `Installed .rfa (${targetInstalledMod})`,
                                description: `${archs.length} archive(s) · ${lvls.length} level(s)`,
                                icon: "package",
                                expanded: false,
                                modName: targetInstalledMod,
                                archives: archs,
                                levels: lvls,
                                gameInstallPath: cfg.gameInstallPath
                            });
                        }
                    }
                } else if (cfg.gameInstallPath) {
                    const modDirPath = path.join(cfg.gameInstallPath, "Mods", modName);
                    roots.push({
                        id: `hdr::installed::${modName.toLowerCase()}`,
                        kind: "modHeader",
                        label: `Mod: ${modName}`,
                        description: "Installed · click to switch",
                        tooltip: `Active installed mod '${modName}'\n${modDirPath}\nClick to switch mod or dev environment`
                    });
                    const archs = listModRootArchives(cfg.gameInstallPath, modName);
                    const lvls = listLevelsInModFast(cfg.gameInstallPath, modName);
                    if (archs.length > 0) {
                        roots.push({
                            id: `sec::modArchives::${modName.toLowerCase()}`,
                            kind: "section",
                            sectionType: "packedArchives",
                            label: "Mod Archives",
                            description: `${archs.length}`,
                            icon: "package",
                            expanded: true,
                            modName,
                            archives: archs
                        });
                    }
                    if (lvls.length > 0) {
                        roots.push({
                            id: `sec::packedLevels::${modName.toLowerCase()}`,
                            kind: "section",
                            sectionType: "packedLevels",
                            label: "Levels",
                            description: `${lvls.length}`,
                            icon: "map",
                            expanded: true,
                            modName,
                            levels: lvls,
                            gameInstallPath: cfg.gameInstallPath
                        });
                    }
                }

                rootNodesCache = roots;
                return roots;
            }

            if (element.kind === "section") {
                if (element.sectionType === "unpackedFolders") {
                    return readDiskChildren(element.modRoot, element, null);
                }
                if (element.sectionType === "unpackedLevels") {
                    return (element.levels || []).map((l) => ({
                        id: `unpackedLvl::${l.dir.toLowerCase()}`,
                        kind: "unpackedLevel",
                        label: l.name,
                        levelName: l.name,
                        fsPath: l.dir,
                        modName: element.modName,
                        parent: element
                    }));
                }
                if (element.sectionType === "installedGroup") {
                    const sub = [];
                    if (element.archives && element.archives.length > 0) {
                        sub.push({
                            id: `sec::instArch::${element.modName.toLowerCase()}`,
                            kind: "section",
                            sectionType: "packedArchives",
                            label: "Mod Archives",
                            description: `${element.archives.length}`,
                            icon: "package",
                            expanded: false,
                            modName: element.modName,
                            archives: element.archives,
                            parent: element
                        });
                    }
                    if (element.levels && element.levels.length > 0) {
                        sub.push({
                            id: `sec::instLvls::${element.modName.toLowerCase()}`,
                            kind: "section",
                            sectionType: "packedLevels",
                            label: "Levels",
                            description: `${element.levels.length}`,
                            icon: "map",
                            expanded: false,
                            modName: element.modName,
                            levels: element.levels,
                            gameInstallPath: element.gameInstallPath,
                            parent: element
                        });
                    }
                    return sub;
                }
                if (element.sectionType === "packedArchives") {
                    return (element.archives || []).map((a) => ({
                        id: `packedArch::${a.fsPath.toLowerCase()}`,
                        kind: "packedArchive",
                        label: a.name,
                        rfaPath: a.fsPath,
                        size: a.size,
                        modName: element.modName,
                        parent: element
                    }));
                }
                if (element.sectionType === "packedLevels") {
                    const lvlsDir = path.join(element.gameInstallPath, "Mods", element.modName, "Archives", "bf1942", "levels");
                    return (element.levels || []).map((l) => {
                        const stack = findSiblingRfaStack(lvlsDir, l.name);
                        const topRfa = stack.length > 0 ? stack[stack.length - 1] : path.join(lvlsDir, l.archives[0] || `${l.name}.rfa`);
                        return {
                            id: `packedLvl::${element.modName.toLowerCase()}::${l.name.toLowerCase()}`,
                            kind: "packedLevel",
                            label: l.name,
                            levelName: l.name,
                            modName: element.modName,
                            rfaCount: l.rfaCount,
                            archives: l.archives,
                            topRfaPath: topRfa,
                            parent: element
                        };
                    });
                }
                return [];
            }

            if (element.kind === "unpackedLevel") {
                return readDiskChildren(element.fsPath, element, { levelName: element.levelName, levelDir: element.fsPath });
            }
            if (element.kind === "diskFolder") {
                return readDiskChildren(element.fsPath, element, element.levelInfo);
            }
            if (element.kind === "packedArchive") {
                const tree = await loadSingleRfaTree(element.rfaPath);
                if (!tree) return [];
                const layer = element.modName.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${element.modName}`;
                return wrapVirtualChildren(tree, element, {
                    scopeId: element.id,
                    isLevel: false,
                    levelName: "",
                    modName: element.modName,
                    layer,
                    defaultRfaPath: element.rfaPath
                });
            }
            if (element.kind === "packedLevel") {
                const tree = await loadMergedLevelTree(element.modName, element.levelName, element.topRfaPath);
                if (!tree) return [];
                return wrapVirtualChildren(tree, element, {
                    scopeId: element.id,
                    isLevel: true,
                    levelName: element.levelName,
                    modName: element.modName,
                    layer: "LEVEL",
                    defaultRfaPath: element.topRfaPath
                });
            }
            if (element.kind === "rfaFolder") {
                return wrapVirtualChildren(element.vNode, element, element.meta);
            }
            return [];
        }
    };

    const treeView = vscode.window.createTreeView("bf1942.modExplorer", {
        treeDataProvider: provider,
        showCollapseAll: true
    });

    function syncHeaderDescription() {
        const { modName, modRoot, cfg } = getDisplayMeta();
        if (modRoot) {
            treeView.title = `Mod Explorer — ${modName}`;
            treeView.description = "Unpacked";
        } else if (cfg.gameInstallPath) {
            treeView.title = `Mod Explorer — ${modName}`;
            treeView.description = "Installed";
        } else {
            treeView.title = "Mod Explorer";
            treeView.description = "Not configured";
        }
    }
    syncHeaderDescription();

    function refresh(clearCaches = false) {
        if (clearCaches) rfaTreeCache.clear();
        syncHeaderDescription();
        changeEmitter.fire();
    }

    async function revealActiveFileCommand() {
        const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (!doc) {
            vscode.window.showInformationMessage("BF1942: Open a script or asset file first to reveal it in Mod Explorer.");
            return;
        }
        const roots = await provider.getChildren(undefined);
        if (!roots || roots.length === 0) {
            vscode.window.showInformationMessage("BF1942: Mod Explorer has no active mod or game folder configured.");
            return;
        }

        if (doc.uri.scheme === "file") {
            const targetNorm = path.resolve(doc.uri.fsPath).toLowerCase();
            // Prefer matching inside Unpacked Levels first, then Unpacked Mod Folders
            const walkDisk = async (parentNode) => {
                const kids = await provider.getChildren(parentNode);
                for (const k of kids) {
                    if (k.kind === "diskFile" && path.resolve(k.fsPath).toLowerCase() === targetNorm) {
                        return k;
                    }
                    if (k.fsPath) {
                        const dirNorm = path.resolve(k.fsPath).toLowerCase();
                        if (targetNorm === dirNorm) return k;
                        if (targetNorm.startsWith(dirNorm + path.sep)) {
                            const hit = await walkDisk(k);
                            if (hit) return hit;
                        }
                    }
                }
                return null;
            };
            const ordered = [
                ...roots.filter((r) => r.sectionType === "unpackedLevels"),
                ...roots.filter((r) => r.sectionType === "unpackedFolders")
            ];
            for (const sec of ordered) {
                const hit = await walkDisk(sec);
                if (hit) {
                    await treeView.reveal(hit, { select: true, focus: true, expand: true });
                    return;
                }
            }
            vscode.window.showInformationMessage("BF1942: Active file is outside the current Mod Explorer root.");
            return;
        }

        if (doc.uri.scheme === RFA_URI_SCHEME) {
            const parsed = parseRfaUriQuery(doc.uri.query);
            if (!parsed || !parsed.rfaPath || !parsed.rfaMember) return;
            const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
            const targetMemberLower = String(parsed.rfaMember).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();

            const findInVirtual = async (parentNode) => {
                const kids = await provider.getChildren(parentNode);
                for (const k of kids) {
                    if (k.kind === "rfaFile" && String(k.rawPath || "").toLowerCase() === targetMemberLower) {
                        return k;
                    }
                    if (k.kind === "rfaFolder" && k.vNode) {
                        const fp = String(k.vNode.fullPath || "").toLowerCase();
                        const strippedTarget = k.meta && k.meta.isLevel
                            ? targetMemberLower.replace(/^bf1942\/levels\/[^/]+\//i, "")
                            : targetMemberLower;
                        if (strippedTarget.startsWith(fp + "/")) {
                            const hit = await findInVirtual(k);
                            if (hit) return hit;
                        }
                    }
                }
                return null;
            };

            const collectSections = async (list) => {
                const out = [];
                for (const s of list) {
                    if (s.sectionType === "installedGroup") {
                        out.push(...(await provider.getChildren(s)));
                    } else {
                        out.push(s);
                    }
                }
                return out;
            };
            const allSecs = await collectSections(roots);

            if (rfaInfo && rfaInfo.isLevelRfa) {
                const lvlNameLower = stripRfaPatchSuffix(parsed.rfaPath).toLowerCase();
                for (const sec of allSecs.filter((s) => s.sectionType === "packedLevels")) {
                    const lvls = await provider.getChildren(sec);
                    const matchLvl = lvls.find((l) => l.levelName.toLowerCase() === lvlNameLower);
                    if (matchLvl) {
                        const hit = await findInVirtual(matchLvl);
                        if (hit) {
                            await treeView.reveal(hit, { select: true, focus: true, expand: true });
                            return;
                        }
                        await treeView.reveal(matchLvl, { select: true, focus: true, expand: true });
                        return;
                    }
                }
            } else {
                const rfaNorm = path.resolve(parsed.rfaPath).toLowerCase();
                for (const sec of allSecs.filter((s) => s.sectionType === "packedArchives")) {
                    const archs = await provider.getChildren(sec);
                    const matchArch = archs.find((a) => path.resolve(a.rfaPath).toLowerCase() === rfaNorm);
                    if (matchArch) {
                        const hit = await findInVirtual(matchArch);
                        if (hit) {
                            await treeView.reveal(hit, { select: true, focus: true, expand: true });
                            return;
                        }
                        await treeView.reveal(matchArch, { select: true, focus: true, expand: true });
                        return;
                    }
                }
            }
            vscode.window.showInformationMessage("BF1942: Could not locate this packed file in the current Mod Explorer view (try switching to its mod).");
        }
    }

    const subRefresh = vscode.commands.registerCommand("bf1942.refreshModExplorer", () => refresh(true));
    const subReveal = vscode.commands.registerCommand("bf1942.revealInExplorer", revealActiveFileCommand);
    const subOpenNodeVfs = vscode.commands.registerCommand("bf1942.explorerOpenVfs", async (node) => {
        if (!node) return;
        if (node.kind === "packedLevel") {
            await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                rawPath: node.levelName,
                filterPrefix: "",
                isLevelFolder: true,
                levelName: node.levelName,
                modName: node.modName,
                rfaPath: node.topRfaPath || "",
                absDir: ""
            });
        } else if (node.kind === "packedArchive" && node.rfaPath) {
            await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(node.rfaPath), "bf1942.rfaInspector");
        }
    });
    const subCheckNode = vscode.commands.registerCommand("bf1942.explorerCheckLevel", async (node) => {
        if (!node) return;
        if (node.kind === "packedLevel" && node.topRfaPath) {
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `BF1942: Checking level '${node.levelName}'...` },
                () => vfsCtrl.checkLevelRfa(node.topRfaPath)
            );
        } else if (node.kind === "unpackedLevel" && node.fsPath) {
            const initCon = path.join(node.fsPath, "Init.con");
            if (fs.existsSync(initCon)) {
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(initCon));
                await vscode.window.showTextDocument(doc, { preview: false });
            }
            await vscode.commands.executeCommand("bf1942.checkLevel");
        }
    });
    const subRevealFolder = vscode.commands.registerCommand("bf1942.explorerRevealFolder", async (node) => {
        if (node && node.fsPath && fs.existsSync(node.fsPath)) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(node.fsPath));
        }
    });

    const subCtx = typeof vfsCtrl.onDidChangeContext === "function"
        ? vfsCtrl.onDidChangeContext(() => refresh(false))
        : { dispose: () => {} };

    context.subscriptions.push(
        treeView, changeEmitter, subCtx,
        subRefresh, subReveal, subOpenNodeVfs, subCheckNode, subRevealFolder
    );

    return { refresh, revealActiveFile: revealActiveFileCommand };
}

module.exports = {
    buildVirtualFolderTree,
    listModRootArchives,
    registerModExplorer
};
