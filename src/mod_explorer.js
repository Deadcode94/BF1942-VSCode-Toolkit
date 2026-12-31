"use strict";

const fs = require("fs");
const path = require("path");
const {
    RFA_URI_SCHEME,
    buildRfaUriComponents,
    parseRfaUriQuery,
    parseRfaUri,
    parseModInitFast,
    detectModFromRfaPath,
    stripRfaPatchSuffix,
    listLevelsInModFast,
    listUnpackedLevelsFast
} = require("./vfs_integration");
const { isTextMemberPath, formatByteSize, findSiblingRfaStack } = require("./rfa_inspector");
const rfaArchive = require("./rfa_archive");

const EXPLORER_DIAG_SCHEME = "bf1942-explorer-diag";
const SKIP_DISK_DIRS = new Set([".git", ".vscode", ".cache", "node_modules", "__pycache__", "builds"]);

function isPreviewableMedia(filePath) {
    return /\.(?:dds|tga|bmp|png|wav|sm)$/i.test(String(filePath || ""));
}

function isAudioPath(filePath) {
    return /\.wav$/i.test(String(filePath || ""));
}

function isMeshPath(filePath) {
    return /\.sm$/i.test(String(filePath || ""));
}

function getCustomBfFileIconUri(vscode, filePath) {
    const ext = path.extname(String(filePath || "")).toLowerCase();
    const map = {
        ".con": "lang-con.svg",
        ".inc": "lang-con.svg",
        ".ssc": "lang-ssc.svg",
        ".rs": "lang-rs.svg",
        ".rfa": "tab-rfa.svg",
        ".sm": "lang-sm.svg",
        ".tm": "lang-tm.svg",
        ".rcm": "lang-rcm.svg",
        ".ske": "lang-anim.svg",
        ".skn": "lang-anim.svg",
        ".baf": "lang-anim.svg",
        ".raw": "lang-raw.svg",
        ".bik": "lang-bik.svg"
    };
    const file = map[ext];
    if (!file) return null;
    return vscode.Uri.file(path.resolve(__dirname, "..", "icons", file));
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

const RE_WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

/**
 * Validate and resolve a user-supplied relative file or folder path strictly inside `baseDir`.
 * Rejects empty names, absolute paths, path traversal (`..`), illegal Windows filename chars,
 * and Windows reserved device names.
 */
function resolveSafeChildPath(baseDir, rawRelPath) {
    if (!baseDir || typeof baseDir !== "string") {
        return { ok: false, error: "Target folder is not available." };
    }
    const trimmed = String(rawRelPath || "").trim();
    if (!trimmed) {
        return { ok: false, error: "Name cannot be empty." };
    }
    if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\")) {
        return { ok: false, error: "Enter a relative path inside the selected folder." };
    }
    const parts = trimmed.replace(/\\/g, "/").split("/").filter((p) => p.length > 0);
    if (parts.length === 0) {
        return { ok: false, error: "Name cannot be empty." };
    }
    for (const seg of parts) {
        if (seg === "." || seg === "..") {
            return { ok: false, error: "Path cannot contain '.' or '..' traversal segments." };
        }
        if (/[<>:"|?*\x00-\x1f]/.test(seg)) {
            return { ok: false, error: `Invalid filename character in '${seg}'.` };
        }
        if (RE_WINDOWS_RESERVED.test(seg)) {
            return { ok: false, error: `'${seg}' is a reserved Windows device name.` };
        }
    }
    const resolvedBase = path.resolve(baseDir);
    const fullPath = path.resolve(resolvedBase, ...parts);
    const relCheck = path.relative(resolvedBase, fullPath);
    if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
        return { ok: false, error: "Path escapes the target folder." };
    }
    return { ok: true, fullPath, relPath: parts.join("/") };
}

/**
 * Guard against deleting critical OS folders, drive roots, or vanilla Mods/bf1942 files.
 */
function isProtectedDeletePath(targetPath) {
    if (!targetPath || typeof targetPath !== "string") {
        return "Invalid target path.";
    }
    const resolved = path.resolve(targetPath);
    const norm = resolved.replace(/\\/g, "/").toLowerCase();
    if (/^[a-z]:\/?$/.test(norm) || norm === "/") {
        return "Cannot delete a drive or filesystem root.";
    }
    if (/^[a-z]:\/(?:windows|program files(?: \(x86\))?)(?:\/|$)/i.test(norm)) {
        return "Refusing to delete inside Windows or Program Files.";
    }
    if (/(?:^|\/)mods\/bf1942(?:\/|$)/i.test(norm)) {
        return "Refusing to delete inside the vanilla Mods/bf1942 directory.";
    }
    return null;
}

/**
 * Suggest a clean non-colliding duplicate name for a file or folder (e.g. Objects_copy.con, Willy_copy2).
 */
function suggestDuplicateName(dirPath, baseName, isDir = false) {
    const ext = isDir ? "" : path.extname(baseName);
    const stem = ext ? baseName.slice(0, -ext.length) : baseName;
    for (let i = 1; i <= 999; i++) {
        const suffix = i === 1 ? "_copy" : `_copy${i}`;
        const candidate = `${stem}${suffix}${ext}`;
        if (!dirPath || !fs.existsSync(path.join(dirPath, candidate))) {
            return candidate;
        }
    }
    return `${stem}_copy_${Date.now()}${ext}`;
}

/**
 * Format a clean BF1942 engine-relative VFS path (forward slashes, no leading slash)
 * from either an unpacked disk path or a packed .rfa member path.
 */
function formatBf1942VfsPath({ absPath = "", rfaMember = "", modRoot = "", levelDir = "" } = {}) {
    if (rfaMember) {
        return String(rfaMember).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    }
    if (absPath) {
        const resolved = path.resolve(absPath);
        if (modRoot) {
            const relMod = path.relative(path.resolve(modRoot), resolved).replace(/\\/g, "/");
            if (relMod && !relMod.startsWith("..") && !path.isAbsolute(relMod)) {
                return relMod.replace(/^\/+|\/+$/g, "");
            }
        }
        if (levelDir) {
            const relLvl = path.relative(path.resolve(levelDir), resolved).replace(/\\/g, "/");
            if (relLvl && !relLvl.startsWith("..") && !path.isAbsolute(relLvl)) {
                return relLvl.replace(/^\/+|\/+$/g, "");
            }
        }
        return resolved.replace(/\\/g, "/");
    }
    return "";
}

/**
 * Compute the safe relative extraction destination for a packed .rfa member inside
 * an unpacked mod root or standalone unpacked level folder.
 */
function computeExtractRelativePath({ rfaMember = "", targetIsLevel = false } = {}) {
    let norm = String(rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!norm) return "";
    if (targetIsLevel) {
        norm = norm.replace(/^bf1942\/levels\/[^/]+\//i, "");
    }
    return norm;
}

/**
 * Generate clean, retail-verified Refractor 1 starter template content (zero BF2 constructs).
 */
function buildStarterTemplateContent(kind, opts = {}) {
    const rawName = String(opts.name || "MyTemplate").trim();
    const safeName = rawName.replace(/[^A-Za-z0-9_-]/g, "_") || "MyTemplate";
    if (kind === "object-con") {
        const objType = String(opts.objectType || "SimpleObject").trim();
        const hasGeom = ["SimpleObject", "Bundle", "PlayerControlObject", "Obstacle", "GenericProjectile", "FireArms", "RotationalBundle"].includes(objType);
        const lines = [
            `rem *** ${safeName} (${objType}) ***`,
            `ObjectTemplate.create ${objType} ${safeName}`
        ];
        if (hasGeom) {
            lines.push(`ObjectTemplate.geometry ${safeName}_m1`);
        }
        if (objType === "SimpleObject" || objType === "Obstacle") {
            lines.push("ObjectTemplate.hasCollisionPhysics 1");
            lines.push("ObjectTemplate.saveInSeparateFile 1");
        } else if (objType === "PlayerControlObject") {
            lines.push("ObjectTemplate.setNetworkableInfo BasicInfo");
            lines.push("ObjectTemplate.saveInSeparateFile 1");
            lines.push("ObjectTemplate.hasMobilePhysics 1");
            lines.push("ObjectTemplate.hasDynamicShadow 1");
            lines.push("ObjectTemplate.hasCollisionPhysics 1");
            lines.push("ObjectTemplate.hasResponsePhysics 1");
            lines.push("ObjectTemplate.setHitpoints 100");
            lines.push("ObjectTemplate.setMaxHitpoints 100");
        } else if (objType === "EffectBundle") {
            lines.push("ObjectTemplate.saveInSeparateFile 1");
            lines.push("ObjectTemplate.timeToLive CRD_NONE/1.0/0/0");
        } else {
            lines.push("ObjectTemplate.saveInSeparateFile 1");
        }
        lines.push("");
        return lines.join("\n");
    }
    if (kind === "override-con") {
        return [
            `rem *** Override existing template: ${safeName} ***`,
            `rem Uses ObjectTemplate.active so the base definition is modified in-place without duplicate create errors.`,
            `ObjectTemplate.active ${safeName}`,
            `rem ObjectTemplate.setHitpoints 100`,
            ""
        ].join("\n");
    }
    if (kind === "geometry-con") {
        const geomType = String(opts.geometryType || "StandardMesh").trim();
        return [
            `rem *** ${safeName} (${geomType}) ***`,
            `GeometryTemplate.create ${geomType} ${safeName}_m1`,
            `GeometryTemplate.file ${safeName}_m1`,
            `GeometryTemplate.setLodDistance 0 0`,
            ""
        ].join("\n");
    }
    if (kind === "sound-ssc") {
        return [
            `### ${safeName} Sound Script ###`,
            `newPatch`,
            `load @ROOT/Sound/@RTD/${safeName}.wav`,
            `minDistance 5`,
            `priority 5`,
            `dopplerOff`,
            `*** Distance Volume ***`,
            `beginEffect`,
            `\tcontrolDestination Volume`,
            `\tcontrolSource Distance`,
            `\tenvelope Ramp`,
            `\tparam 5`,
            `\tparam 80`,
            `\tparam 1`,
            `\tparam -1`,
            `endEffect`,
            ""
        ].join("\n");
    }
    if (kind === "shader-rs") {
        const texPath = String(opts.texturePath || `texture/${safeName}`).replace(/\\/g, "/");
        return [
            `subshader "${safeName}_Material" "StandardMesh/Default"`,
            `{`,
            `\tlighting true;`,
            `\tlightingSpecular false;`,
            `\tmaterialDiffuse 1 1 1;`,
            `\tstage`,
            `\t{`,
            `\t\ttexture "${texPath}";`,
            `\t\tcombine color mul texture diffuse;`,
            `\t\tcombine alpha single texture;`,
            `\t}`,
            `}`,
            ""
        ].join("\n");
    }
    return `rem *** ${safeName} ***\n`;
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

function getArchiveStackKey(rfaPath) {
    if (!rfaPath) return "";
    const resolved = path.resolve(rfaPath);
    return `${path.dirname(resolved).toLowerCase()}::${stripRfaPatchSuffix(resolved).toLowerCase()}`;
}

function getRfaPatchNumber(fileName) {
    const m = /_(\d+)\.rfa$/i.exec(String(fileName || ""));
    return m ? parseInt(m[1], 10) : 0;
}

/**
 * List base .rfa archives in Mods/<modFolder>/Archives/ (non-level archives),
 * grouping sibling patch archives (e.g. texture.rfa + texture_001.rfa,
 * sound.rfa + sound_001.rfa, bf1942/Game.rfa + bf1942/Game_001.rfa) into
 * ordered VFS stacks matching Refractor 1 patch resolution order.
 */
function listModRootArchives(gameInstallPath, modFolder) {
    if (!gameInstallPath || !modFolder) return [];
    const archDir = path.join(gameInstallPath, "Mods", modFolder, "Archives");
    if (!fs.existsSync(archDir)) return [];
    const groups = new Map();
    const scanDir = (dir, labelPrefix = "") => {
        try {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
                const full = path.join(dir, e.name);
                let size = 0;
                try { size = fs.statSync(full).size; } catch (_err) { /* ignore */ }
                const stem = stripRfaPatchSuffix(e.name);
                const key = `${labelPrefix.toLowerCase()}${stem.toLowerCase()}`;
                let grp = groups.get(key);
                if (!grp) {
                    grp = { labelPrefix, dir, stem, layers: [] };
                    groups.set(key, grp);
                }
                const patchNum = getRfaPatchNumber(e.name);
                if (patchNum === 0) grp.stem = stem;
                grp.layers.push({ name: e.name, fsPath: full, size, patchNum });
            }
        } catch (_err) { /* ignore */ }
    };
    scanDir(archDir, "");
    // Also include Archives/bf1942/*.rfa (e.g. Game.rfa, Game_001.rfa) — global game/material/damage rules!
    const bfSub = findDirCaseInsensitive(archDir, "bf1942");
    if (bfSub) {
        scanDir(bfSub, "bf1942/");
    }

    const out = [];
    for (const grp of groups.values()) {
        grp.layers.sort((a, b) => (a.patchNum - b.patchNum) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        const rfaPaths = grp.layers.map((x) => x.fsPath);
        const rfaNames = grp.layers.map((x) => x.name);
        const rfaCount = grp.layers.length;
        const totalSize = grp.layers.reduce((acc, x) => acc + (x.size || 0), 0);
        const topRfa = rfaPaths[rfaPaths.length - 1];
        const displayName = rfaCount > 1
            ? `${grp.labelPrefix}${grp.stem}`
            : `${grp.labelPrefix}${grp.layers[0].name}`;
        out.push({
            name: displayName,
            fsPath: topRfa,
            rfaPaths,
            rfaNames,
            rfaCount,
            size: totalSize,
            stackKey: getArchiveStackKey(rfaPaths[0])
        });
    }
    out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return out;
}

/**
 * Discover inherited read-only base mods for an unpacked dev mod root (parent mods from
 * Init.con game.addModPath + vanilla bf1942). Never includes the unpacked mod itself so
 * stale packed copies in the game directory are never confused with active dev files.
 */
function discoverInheritedBaseMods(modRoot, modName, gameInstallPath) {
    if (!gameInstallPath || !fs.existsSync(gameInstallPath)) return [];
    const selfLower = String(modName || "").toLowerCase();
    const initCandidates = [];
    if (modRoot) {
        initCandidates.push(path.join(modRoot, "Init.con"));
        const modsDir = findDirCaseInsensitive(modRoot, "Mods");
        if (modsDir && modName) {
            const mDir = findDirCaseInsensitive(modsDir, modName);
            if (mDir) initCandidates.push(path.join(mDir, "Init.con"));
        }
        // Handle <Repo>/src/ layout where Mods/<Mod>/Init.con sits one level above src/
        const parentDir = path.dirname(modRoot);
        const parentMods = findDirCaseInsensitive(parentDir, "Mods");
        if (parentMods && modName) {
            const mDir = findDirCaseInsensitive(parentMods, modName);
            if (mDir) initCandidates.push(path.join(mDir, "Init.con"));
        }
    }

    const orderedNames = [];
    const seen = new Set();
    const pushMod = (name) => {
        const clean = String(name || "").trim();
        if (!clean) return;
        const low = clean.toLowerCase();
        if (low === selfLower || seen.has(low)) return;
        seen.add(low);
        orderedNames.push(clean);
    };

    for (const ic of initCandidates) {
        if (!fs.existsSync(ic)) continue;
        const parsed = parseModInitFast(ic);
        if (parsed && Array.isArray(parsed.modPaths)) {
            for (const mp of parsed.modPaths) {
                const low = String(mp || "").toLowerCase();
                if (low && low !== "bf1942" && low !== selfLower) {
                    pushMod(mp);
                }
            }
            if (orderedNames.length > 0) break;
        }
    }
    pushMod("bf1942");

    const results = [];
    for (const m of orderedNames) {
        const archs = listModRootArchives(gameInstallPath, m);
        const lvls = listLevelsInModFast(gameInstallPath, m);
        if (archs.length > 0 || lvls.length > 0) {
            results.push({ modName: m, archives: archs, levels: lvls });
        }
    }
    return results;
}

function outlineKindToThemeIcon(kindKey) {
    const map = {
        Class: "symbol-class",
        Struct: "symbol-struct",
        Interface: "symbol-interface",
        Module: "symbol-module",
        Method: "symbol-method",
        Function: "symbol-function",
        Object: "symbol-object",
        File: "file-symlink-file",
        Field: "symbol-field",
        Property: "symbol-property",
        Variable: "symbol-variable"
    };
    return map[kindKey] || "symbol-misc";
}

function registerModExplorer(vscode, context, vfsCtrl, outlineExtractors = {}) {
    const modChangeEmitter = new vscode.EventEmitter();
    const activeLevelEmitter = new vscode.EventEmitter();
    const outlineEmitter = new vscode.EventEmitter();
    const diagDecoEmitter = new vscode.EventEmitter();

    // Cache loaded virtual trees by key (archivePath or mod::levelName)
    const rfaTreeCache = new Map();
    const rfaInFlight = new Map();

    // Live rolled-up diagnostic counters keyed directly by canonical lookup keys
    // (never wiped before provideFileDecoration runs — eliminates stale/missing hover counts!)
    let diskDirDiagStats = new Map();
    let rfaLevelDiagStats = new Map();
    let rfaArchDiagStats = new Map();
    let rfaFolderDiagStats = new Map();
    let diskFileDiags = new Map();
    let rfaFileDiags = new Map();
    let diagRefreshTimer = null;
    let outlineRefreshTimer = null;

    function addStat(map, key, errs, warns) {
        if (!key || (errs === 0 && warns === 0)) return;
        let rec = map.get(key);
        if (!rec) {
            rec = { errors: 0, warnings: 0 };
            map.set(key, rec);
        }
        rec.errors += errs;
        rec.warnings += warns;
    }

    function recordDiskPathStat(nextDisk, rawFsPath, errs, warns) {
        if (!rawFsPath || (errs === 0 && warns === 0)) return;
        const resolved = path.resolve(rawFsPath);
        let isDir = false;
        try {
            isDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
        } catch (_e) {
            isDir = !path.extname(resolved);
        }
        let cur = isDir ? resolved : path.dirname(resolved);
        for (let depth = 0; depth < 24 && cur; depth++) {
            addStat(nextDisk, cur.toLowerCase(), errs, warns);
            const up = path.dirname(cur);
            if (!up || up === cur) break;
            cur = up;
        }
    }

    function recordRfaPathStat(nextLvl, nextArch, nextRfaDir, rfaPath, rfaMember, errs, warns) {
        if (!rfaPath || (errs === 0 && warns === 0)) return;
        const rfaNorm = path.resolve(rfaPath).toLowerCase();
        const rfaInfo = detectModFromRfaPath(rfaPath);
        const rawMem = String(rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();

        if (rfaInfo && rfaInfo.isLevelRfa) {
            const lvlKey = `${rfaInfo.modName.toLowerCase()}::${stripRfaPatchSuffix(rfaPath).toLowerCase()}`;
            addStat(nextLvl, lvlKey, errs, warns);
            const stripped = rawMem.replace(/^bf1942\/levels\/[^/]+\//i, "");
            const segs = stripped.split("/").filter(Boolean);
            let prefix = "";
            for (let i = 0; i < segs.length - 1; i++) {
                prefix = prefix ? `${prefix}/${segs[i]}` : segs[i];
                addStat(nextRfaDir, `packedLvl::${lvlKey}::${prefix}`, errs, warns);
            }
        } else {
            const stackKey = getArchiveStackKey(rfaPath);
            addStat(nextArch, stackKey, errs, warns);
            const segs = rawMem.split("/").filter(Boolean);
            let prefix = "";
            for (let i = 0; i < segs.length - 1; i++) {
                prefix = prefix ? `${prefix}/${segs[i]}` : segs[i];
                addStat(nextRfaDir, `packedArch::${stackKey}::${prefix}`, errs, warns);
                addStat(nextRfaDir, `packedArch::${rfaNorm}::${prefix}`, errs, warns);
            }
        }
    }

    function rebuildDiagnosticRollups() {
        const nextDisk = new Map();
        const nextLvl = new Map();
        const nextArch = new Map();
        const nextRfaDir = new Map();
        const nextDiskFiles = new Map();
        const nextRfaFiles = new Map();

        const pushFileDiag = (map, key, item) => {
            if (!key) return;
            let list = map.get(key);
            if (!list) { list = []; map.set(key, list); }
            list.push(item);
        };

        // When a full-mod validation / audit is active, roll up from allModDiagnostics so Mod Browser
        // keeps accurate counts for ALL levels even when the bottom Problems panel is filtered to 1 level,
        // and never double-counts across live + audit collections.
        const allModDiags = typeof vfsCtrl.getAllModDiagnostics === "function" ? vfsCtrl.getAllModDiagnostics() : null;
        if (Array.isArray(allModDiags) && allModDiags.length > 0) {
            for (const d of allModDiags) {
                if (!d) continue;
                const sev = String(d.severity || "").toUpperCase();
                const errs = sev === "ERROR" ? 1 : 0;
                const warns = sev === "WARN" ? 1 : 0;
                const rfaPath = String(d.rfa_path || d.rfaPath || "");
                const rfaMember = String(d.rfa_member || d.rfaMember || "");
                const absPath = String(d.abs_path || d.absPath || "");
                const rec = {
                    sev: sev || "WARN",
                    line: Number(d.line) || 1,
                    code: String(d.code || "BF42"),
                    msg: String(d.message || d.code || "BF1942 issue")
                };
                if (rfaPath && rfaMember) {
                    const rfKey = `${path.resolve(rfaPath).toLowerCase()}::${rfaMember.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`;
                    pushFileDiag(nextRfaFiles, rfKey, rec);
                    if (errs > 0 || warns > 0) {
                        recordRfaPathStat(nextLvl, nextArch, nextRfaDir, rfaPath, rfaMember, errs, warns);
                    }
                } else if (absPath) {
                    pushFileDiag(nextDiskFiles, path.resolve(absPath).toLowerCase(), rec);
                    if (errs > 0 || warns > 0) {
                        recordDiskPathStat(nextDisk, absPath, errs, warns);
                    }
                }
            }
        } else {
            const all = vscode.languages.getDiagnostics() || [];
            // Deduplicate per lowercased URI string so no file can ever be counted twice
            const perUri = new Map();
            for (const [uri, list] of all) {
                if (!uri || !Array.isArray(list) || list.length === 0) continue;
                const key = uri.toString().toLowerCase();
                let errs = 0;
                let warns = 0;
                for (const d of list) {
                    if (d.severity === vscode.DiagnosticSeverity.Error) errs++;
                    else if (d.severity === vscode.DiagnosticSeverity.Warning) warns++;
                }
                const prev = perUri.get(key);
                if (!prev || list.length > prev.list.length) {
                    perUri.set(key, { uri, list, errs, warns });
                }
            }
            for (const { uri, list, errs, warns } of perUri.values()) {
                const mapped = list.map((d) => ({
                    sev: d.severity === vscode.DiagnosticSeverity.Error ? "ERROR"
                        : (d.severity === vscode.DiagnosticSeverity.Warning ? "WARN" : "INFO"),
                    line: (d.range && d.range.start ? d.range.start.line + 1 : 1),
                    code: typeof d.code === "object" && d.code ? String(d.code.value || "BF42") : String(d.code || "BF42"),
                    msg: String(d.message || "BF1942 issue")
                }));
                if (uri.scheme === "file") {
                    const fk = path.resolve(uri.fsPath).toLowerCase();
                    for (const item of mapped) pushFileDiag(nextDiskFiles, fk, item);
                    if (errs > 0 || warns > 0) recordDiskPathStat(nextDisk, uri.fsPath, errs, warns);
                } else if (uri.scheme === RFA_URI_SCHEME) {
                    const parsed = parseRfaUri(uri);
                    if (parsed && parsed.rfaPath) {
                        const rfKey = `${path.resolve(parsed.rfaPath).toLowerCase()}::${String(parsed.rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`;
                        for (const item of mapped) pushFileDiag(nextRfaFiles, rfKey, item);
                        if (errs > 0 || warns > 0) recordRfaPathStat(nextLvl, nextArch, nextRfaDir, parsed.rfaPath, parsed.rfaMember || "", errs, warns);
                    }
                }
            }
        }

        diskDirDiagStats = nextDisk;
        rfaLevelDiagStats = nextLvl;
        rfaArchDiagStats = nextArch;
        rfaFolderDiagStats = nextRfaDir;
        diskFileDiags = nextDiskFiles;
        rfaFileDiags = nextRfaFiles;
    }

    function buildFileDiagTooltip(headerLine, diags) {
        if (!Array.isArray(diags) || diags.length === 0) return headerLine;
        const md = new vscode.MarkdownString("", true);
        md.supportThemeIcons = true;
        md.appendMarkdown(`**${headerLine}**\n\n`);
        const maxShow = 8;
        for (const d of diags.slice(0, maxShow)) {
            const icon = d.sev === "ERROR" ? "$(error)" : (d.sev === "WARN" ? "$(warning)" : "$(info)");
            const ln = d.line > 1 ? `L${d.line} ` : "";
            md.appendMarkdown(`${icon} ${ln}\`${d.code}\` — ${d.msg}\n\n`);
        }
        if (diags.length > maxShow) {
            md.appendMarkdown(`*+${diags.length - maxShow} more — right-click → Filter Problems to This File*`);
        } else {
            md.appendMarkdown(`*Right-click → Filter Problems to This File to isolate in Problems*`);
        }
        return md;
    }

    function summarizeFileDiags(diags) {
        if (!Array.isArray(diags) || diags.length === 0) return "";
        let e = 0, w = 0;
        for (const d of diags) {
            if (d.sev === "ERROR") e++;
            else if (d.sev === "WARN") w++;
        }
        const parts = [];
        if (e > 0) parts.push(`${e} err`);
        if (w > 0) parts.push(`${w} warn`);
        return parts.join(", ");
    }

    function getRollupLookup(node) {
        if (!node) return null;
        if ((node.kind === "diskFolder" || node.kind === "unpackedModFolder" || node.kind === "unpackedLevel") && node.fsPath) {
            return { bucket: "disk", key: path.resolve(node.fsPath).toLowerCase() };
        }
        if (node.kind === "packedLevel") {
            return { bucket: "lvl", key: `${(node.modName || "bf1942").toLowerCase()}::${(node.levelName || "").toLowerCase()}` };
        }
        if (node.kind === "packedArchive" && (node.stackKey || node.rfaPath)) {
            return { bucket: "arch", key: node.stackKey || getArchiveStackKey(node.rfaPath) };
        }
        if (node.kind === "rfaFolder" && node.vNode && node.meta) {
            return { bucket: "rfaDir", key: `${node.meta.scopeId}::${String(node.vNode.fullPath || "").toLowerCase()}` };
        }
        return null;
    }

    function lookupRollupStats(bucket, key) {
        if (bucket === "disk") return diskDirDiagStats.get(key) || null;
        if (bucket === "lvl") return rfaLevelDiagStats.get(key) || null;
        if (bucket === "arch") return rfaArchDiagStats.get(key) || null;
        if (bucket === "rfaDir") return rfaFolderDiagStats.get(key) || null;
        return null;
    }

    function attachRollupDecoration(item, node) {
        const ref = getRollupLookup(node);
        if (!ref) return;
        // Always assign a consistent resourceUri for rollup-capable nodes so sibling rows
        // share the same VS Code TreeItem DOM template (prevents virtualized row text overlay glitches).
        item.resourceUri = vscode.Uri.from({
            scheme: EXPLORER_DIAG_SCHEME,
            path: `/${ref.bucket}/${encodeURIComponent(ref.key)}`
        });
        const st = lookupRollupStats(ref.bucket, ref.key);
        if (!st || (st.errors === 0 && st.warnings === 0)) return;
        const parts = [];
        if (st.errors > 0) parts.push(`${st.errors} err`);
        if (st.warnings > 0) parts.push(`${st.warnings} warn`);
        item.description = item.description ? `${item.description} · ${parts.join(", ")}` : parts.join(", ");
    }

    rebuildDiagnosticRollups();

    const subExplorerDiagDeco = vscode.window.registerFileDecorationProvider({
        onDidChangeFileDecorations: diagDecoEmitter.event,
        provideFileDecoration(uri) {
            if (!uri) return undefined;
            if (uri.scheme === "file" && uri.fsPath) {
                const list = diskFileDiags.get(path.resolve(uri.fsPath).toLowerCase());
                if (!list || list.length === 0) return undefined;
                let errors = 0;
                let warnings = 0;
                for (const d of list) {
                    if (d.sev === "ERROR") errors++;
                    else if (d.sev === "WARN") warnings++;
                }
                if (errors === 0 && warnings === 0) return undefined;
                // When VS Code already has published diagnostics for this file (e.g. open tab),
                // let VS Code's built-in Problems decoration handle the color/badge without duplicating.
                const liveDiags = vscode.languages.getDiagnostics(uri) || [];
                const hasLiveErrOrWarn = liveDiags.some((d) =>
                    d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning
                );
                if (hasLiveErrOrWarn) return undefined;
                const hasErr = errors > 0;
                const count = hasErr ? errors : warnings;
                return {
                    badge: count > 9 ? "9+" : String(count),
                    color: new vscode.ThemeColor(hasErr ? "list.errorForeground" : "list.warningForeground"),
                    tooltip: `${errors} error(s), ${warnings} warning(s)`
                };
            }
            if (uri.scheme !== EXPLORER_DIAG_SCHEME) return undefined;
            const raw = String(uri.path || "").replace(/^\/+/, "");
            const slash = raw.indexOf("/");
            if (slash < 0) return undefined;
            const bucket = raw.slice(0, slash);
            const key = decodeURIComponent(raw.slice(slash + 1));
            const st = lookupRollupStats(bucket, key);
            if (!st || (st.errors === 0 && st.warnings === 0)) return undefined;
            const hasErr = st.errors > 0;
            const count = hasErr ? st.errors : st.warnings;
            return {
                badge: count > 9 ? "9+" : String(count),
                color: new vscode.ThemeColor(hasErr ? "list.errorForeground" : "list.warningForeground"),
                tooltip: `${st.errors} error(s), ${st.warnings} warning(s)`
            };
        }
    });

    const subDiagWatcher = vscode.languages.onDidChangeDiagnostics(() => {
        if (diagRefreshTimer) clearTimeout(diagRefreshTimer);
        diagRefreshTimer = setTimeout(() => {
            diagRefreshTimer = null;
            rebuildDiagnosticRollups();
            diagDecoEmitter.fire(undefined);
            modChangeEmitter.fire();
            activeLevelEmitter.fire();
        }, 120);
    });

    function getDisplayMeta() {
        const cfg = vfsCtrl.getEffectiveConfig();
        const modName = vfsCtrl.getActiveMod() || "bf1942";
        const modRoot = vfsCtrl.getCurrentModRoot();
        const levelDir = vfsCtrl.getCurrentLevelDir();
        const levelName = typeof vfsCtrl.getCurrentLevelName === "function" ? vfsCtrl.getCurrentLevelName() : null;
        const levelRfa = typeof vfsCtrl.getCurrentLevelRfa === "function" ? vfsCtrl.getCurrentLevelRfa() : null;
        const problemsScope = typeof vfsCtrl.getProblemsScope === "function" ? vfsCtrl.getProblemsScope() : null;
        return { cfg, modName, modRoot, levelDir, levelName, levelRfa, problemsScope };
    }

    // Selected target displayed in Pane 2 ("Files"): a Level, Packed Archive, or Unpacked Mod Folder.
    // When null, Pane 2 automatically mirrors the active level from vfsCtrl (if any).
    let selectedTarget = null;
    let filesShowOnlyIssues = false;
    let lastContextModKey = "";
    let lastContextLevelKey = "";

    function syncFilesIssuesOnlyContext() {
        vscode.commands.executeCommand("setContext", "bf1942.filesShowOnlyIssues", Boolean(filesShowOnlyIssues));
    }
    syncFilesIssuesOnlyContext();

    function nodeHasIssues(node) {
        if (!node) return false;
        if (node.kind === "diskFolder" && node.fsPath) {
            const st = diskDirDiagStats.get(path.resolve(node.fsPath).toLowerCase());
            return Boolean(st && (st.errors > 0 || st.warnings > 0));
        }
        if (node.kind === "diskFile" && node.fsPath) {
            const list = diskFileDiags.get(path.resolve(node.fsPath).toLowerCase());
            return Boolean(list && list.length > 0);
        }
        if (node.kind === "rfaFolder" && node.vNode && node.meta) {
            const st = rfaFolderDiagStats.get(`${node.meta.scopeId}::${String(node.vNode.fullPath || "").toLowerCase()}`);
            return Boolean(st && (st.errors > 0 || st.warnings > 0));
        }
        if (node.kind === "rfaFile" && node.rfaPath && node.rawPath) {
            const key = `${path.resolve(node.rfaPath).toLowerCase()}::${String(node.rawPath).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`;
            const list = rfaFileDiags.get(key);
            return Boolean(list && list.length > 0);
        }
        return true;
    }

    function getEffectiveTarget() {
        if (selectedTarget) {
            if (selectedTarget.kind === "folder") {
                if (selectedTarget.fsPath && fs.existsSync(selectedTarget.fsPath)) return selectedTarget;
                selectedTarget = null;
            } else if (selectedTarget.kind === "archive") {
                if (selectedTarget.rfaPath && fs.existsSync(selectedTarget.rfaPath)) return selectedTarget;
                selectedTarget = null;
            } else if (selectedTarget.kind === "level") {
                if (selectedTarget.levelDir) {
                    if (fs.existsSync(selectedTarget.levelDir)) return selectedTarget;
                    selectedTarget = null;
                } else if (selectedTarget.levelName) {
                    return selectedTarget;
                }
            }
        }
        const { modName, levelDir, levelName, levelRfa } = getDisplayMeta();
        if (levelDir && fs.existsSync(levelDir)) {
            return { kind: "level", levelName: levelName || path.basename(levelDir), levelDir, levelRfa: null, modName };
        }
        if (levelName) {
            return { kind: "level", levelName, levelDir: null, levelRfa: levelRfa || "", modName };
        }
        return null;
    }

    function isNodeActiveTarget(node) {
        const t = getEffectiveTarget();
        if (!t || !node) return false;
        if (node.kind === "unpackedLevel" && t.kind === "level" && t.levelDir && node.fsPath) {
            return path.resolve(t.levelDir).toLowerCase() === path.resolve(node.fsPath).toLowerCase();
        }
        if (node.kind === "packedLevel" && t.kind === "level" && !t.levelDir && t.levelName && node.levelName) {
            return t.levelName.toLowerCase() === node.levelName.toLowerCase() &&
                String(t.modName || "bf1942").toLowerCase() === String(node.modName || "bf1942").toLowerCase();
        }
        if (node.kind === "packedArchive" && t.kind === "archive") {
            if (t.stackKey && node.stackKey && t.stackKey === node.stackKey) return true;
            if (t.rfaPath && node.rfaPath) {
                return path.resolve(t.rfaPath).toLowerCase() === path.resolve(node.rfaPath).toLowerCase();
            }
        }
        if (node.kind === "unpackedModFolder" && t.kind === "folder" && t.fsPath && node.fsPath) {
            const tLow = path.resolve(t.fsPath).toLowerCase();
            const nLow = path.resolve(node.fsPath).toLowerCase();
            return tLow === nLow || tLow.startsWith(nLow + path.sep);
        }
        return false;
    }

    async function loadSingleRfaTree(rfaPath) {
        const key = `rfa::${path.resolve(rfaPath).toLowerCase()}`;
        if (rfaTreeCache.has(key)) return rfaTreeCache.get(key);
        if (rfaInFlight.has(key)) return await rfaInFlight.get(key);

        const p = (async () => {
            let rawEntries = null;
            try {
                rawEntries = rfaArchive.listRfaEntries(rfaPath);
            } catch (_e) {
                return null;
            }
            if (!Array.isArray(rawEntries)) return null;
            const winName = path.basename(rfaPath);
            const winFull = path.resolve(rfaPath);
            const entries = rawEntries.map((e) => ({
                path: e.path,
                size: Number(e.size) || 0,
                winner_rfa: winName,
                winner_rfa_path: winFull,
                winning_rfa: winName,
                winning_rfa_path: winFull,
                is_patched: false,
                overrides: false,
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

    async function loadMergedArchiveStackTree(rfaPaths) {
        const cleanPaths = (rfaPaths || []).filter((p) => p && fs.existsSync(p));
        if (cleanPaths.length === 0) return null;
        if (cleanPaths.length === 1) return await loadSingleRfaTree(cleanPaths[0]);
        const sortedPaths = rfaArchive.sortRfaPaths(cleanPaths);
        const key = `archStack::${sortedPaths.map((p) => path.resolve(p).toLowerCase()).join("|")}`;
        if (rfaTreeCache.has(key)) return rfaTreeCache.get(key);
        if (rfaInFlight.has(key)) return await rfaInFlight.get(key);

        const p = (async () => {
            let payload = null;
            try {
                payload = rfaArchive.mergeRfaStackEntries(sortedPaths);
            } catch (_e) {
                payload = null;
            }
            if (!payload || !Array.isArray(payload.entries)) {
                return await loadSingleRfaTree(sortedPaths[sortedPaths.length - 1]);
            }
            const tree = buildVirtualFolderTree(payload.entries, false);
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
            let payload = null;
            try {
                const stackRfas = cfg.gameInstallPath
                    ? rfaArchive.discoverLevelRfas(cfg.gameInstallPath, levelName, modName)
                    : [];
                if (stackRfas.length > 0) {
                    payload = rfaArchive.mergeRfaStackEntries(stackRfas);
                }
            } catch (_e) {
                payload = null;
            }
            if (!payload || !Array.isArray(payload.entries)) {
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

    function readDiskChildren(dirPath, parentNode, levelInfo, idPrefix = "mod") {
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
                    id: `${idPrefix}::diskDir::${path.join(dirPath, e.name).toLowerCase()}`,
                    kind: "diskFolder",
                    label: e.name,
                    fsPath: path.join(dirPath, e.name),
                    parent: parentNode,
                    levelInfo: levelInfo || null,
                    idPrefix
                });
            } else if (e.isFile()) {
                const full = path.join(dirPath, e.name);
                files.push({
                    id: `${idPrefix}::diskFile::${full.toLowerCase()}`,
                    kind: "diskFile",
                    label: e.name,
                    fsPath: full,
                    parent: parentNode,
                    levelInfo: levelInfo || null,
                    idPrefix
                });
            }
        }
        dirs.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
        files.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
        return [...dirs, ...files];
    }

    function wrapVirtualChildren(vNode, parentNode, meta, idPrefix = "mod") {
        const out = [];
        for (const d of (vNode.dirList || [])) {
            out.push({
                id: `${idPrefix}::${meta.scopeId}::dir::${d.fullPath.toLowerCase()}`,
                kind: "rfaFolder",
                label: d.name,
                description: `${d.fileCount} · ${formatByteSize(d.totalBytes)}${d.patchedCount > 0 ? ` · ${d.patchedCount} patched` : ""}`,
                vNode: d,
                meta,
                parent: parentNode,
                idPrefix
            });
        }
        for (const f of (vNode.files || [])) {
            const e = f.entry;
            const winRfa = e.winner_rfa || e.winning_rfa || path.basename(meta.defaultRfaPath || "");
            const winRfaPath = e.winner_rfa_path || e.winning_rfa_path || meta.defaultRfaPath || "";
            const isOverride = Boolean(e.overrides || e.is_override);
            const patTag = isOverride ? `${winRfa} (override)` : (e.is_patched ? `${winRfa} (new)` : "");
            out.push({
                id: `${idPrefix}::${meta.scopeId}::file::${f.rawPath.toLowerCase()}`,
                kind: "rfaFile",
                label: f.fileName,
                description: patTag || formatByteSize(Number(e.size) || 0),
                rawPath: f.rawPath,
                rfaPath: winRfaPath,
                rfaName: winRfa,
                isPatched: Boolean(e.is_patched),
                meta,
                parent: parentNode,
                idPrefix
            });
        }
        return out;
    }

    function buildCommonTreeItem(node) {
        if (node.kind === "parentStepUp") {
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            item.description = node.description || "";
            item.tooltip = `Step up to parent folder: ${node.fsPath}`;
            item.iconPath = new vscode.ThemeIcon("arrow-up");
            item.contextValue = "parentStepUp";
            item.command = {
                command: "bf1942.selectTarget",
                title: "Go Up to Parent Folder",
                arguments: [{
                    kind: "unpackedModFolder",
                    label: node.parentLabel,
                    fsPath: node.fsPath,
                    modName: node.modName
                }]
            };
            return item;
        }
        if (node.kind === "issuesOnlyEmpty") {
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            item.description = node.description || "";
            item.tooltip = "Click to show all files and folders again";
            item.iconPath = new vscode.ThemeIcon("check", new vscode.ThemeColor("charts.green"));
            item.command = { command: "bf1942.filesShowAllItems", title: "Show All Files" };
            return item;
        }
        if (node.kind === "modHeader") {
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            item.description = node.description || "";
            item.tooltip = node.tooltip || "Click to switch active BF1942 mod or unpacked dev environment";
            item.iconPath = new vscode.ThemeIcon("layers");
            item.contextValue = "modHeader";
            item.command = { command: "bf1942.selectMod", title: "Switch Active Mod" };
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
            const active = isNodeActiveTarget(node);
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            item.description = active ? "● active · unpacked" : "unpacked";
            item.tooltip = `${node.fsPath}\nClick to open in Files view`;
            item.iconPath = active
                ? new vscode.ThemeIcon("map", new vscode.ThemeColor("charts.green"))
                : new vscode.ThemeIcon("map");
            item.contextValue = "unpackedLevel";
            item.command = { command: "bf1942.selectTarget", title: "Open Level in Files View", arguments: [node] };
            attachRollupDecoration(item, node);
            return item;
        }
        if (node.kind === "packedLevel") {
            const active = isNodeActiveTarget(node);
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            const baseDesc = node.rfaCount > 1 ? `${node.rfaCount} .rfa(s)` : ".rfa";
            item.description = active ? `● active · ${baseDesc}` : baseDesc;
            item.tooltip = `${node.modName} :: ${node.archives.join(" -> ")}\nClick to open in Files view`;
            item.iconPath = active
                ? new vscode.ThemeIcon("map", new vscode.ThemeColor("charts.green"))
                : new vscode.ThemeIcon("map");
            item.contextValue = "packedLevel";
            item.command = { command: "bf1942.selectTarget", title: "Open Level in Files View", arguments: [node] };
            attachRollupDecoration(item, node);
            return item;
        }
        if (node.kind === "packedArchive") {
            const active = isNodeActiveTarget(node);
            const isStack = Array.isArray(node.rfaPaths) && node.rfaPaths.length > 1;
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            const sz = formatByteSize(node.size || 0);
            const baseDesc = isStack ? `${node.rfaPaths.length} .rfa(s) · ${sz}` : sz;
            item.description = active ? `● active · ${baseDesc}` : baseDesc;
            item.tooltip = isStack
                ? `${node.modName} :: ${(node.rfaNames || []).join(" -> ")} (merged VFS)\nClick to browse merged files in Files view\nRight-click to inspect an individual .rfa layer or open Merged Stack Inspector`
                : `${node.rfaPath}\nClick to browse archive files in Files view`;
            item.iconPath = active
                ? new vscode.ThemeIcon("package", new vscode.ThemeColor("charts.green"))
                : new vscode.ThemeIcon("package");
            item.contextValue = isStack ? "packedArchiveStack" : "packedArchive";
            item.command = { command: "bf1942.selectTarget", title: "Open Archive in Files View", arguments: [node] };
            attachRollupDecoration(item, node);
            return item;
        }
        if (node.kind === "unpackedModFolder") {
            const active = isNodeActiveTarget(node);
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            const kindTag = node.folderHint ? `${node.folderHint} · folder` : "folder";
            item.description = active ? `● active · ${kindTag}` : kindTag;
            item.tooltip = `${node.fsPath}\nClick to browse folder in Files view`;
            item.iconPath = active
                ? new vscode.ThemeIcon("folder", new vscode.ThemeColor("charts.green"))
                : new vscode.ThemeIcon("folder");
            item.contextValue = "unpackedModFolder";
            item.command = { command: "bf1942.selectTarget", title: "Open Folder in Files View", arguments: [node] };
            attachRollupDecoration(item, node);
            return item;
        }
        if (node.kind === "diskFolder") {
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
            item.id = node.id;
            item.tooltip = node.fsPath;
            item.iconPath = vscode.ThemeIcon.Folder;
            item.contextValue = "diskFolder";
            attachRollupDecoration(item, node);
            return item;
        }
        if (node.kind === "rfaFolder") {
            const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
            item.id = node.id;
            item.description = node.description || "";
            item.tooltip = `${node.vNode.fullPath} (${node.vNode.fileCount} files, ${formatByteSize(node.vNode.totalBytes)})`;
            item.iconPath = vscode.ThemeIcon.Folder;
            item.contextValue = "rfaFolder";
            attachRollupDecoration(item, node);
            return item;
        }
        if (node.kind === "diskFile") {
            const uri = vscode.Uri.file(node.fsPath);
            const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            item.label = node.label;
            item.contextValue = "diskFile";
            const fileDiags = diskFileDiags.get(path.resolve(node.fsPath).toLowerCase()) || [];
            if (fileDiags.length > 0) {
                item.tooltip = buildFileDiagTooltip(node.label, fileDiags);
                const sum = summarizeFileDiags(fileDiags);
                if (sum) item.description = sum;
            }
            const customIcon = getCustomBfFileIconUri(vscode, node.fsPath);
            if (customIcon) item.iconPath = customIcon;
            if (isMeshPath(node.fsPath)) {
                // Open unpacked .sm files via our registered CustomReadonlyEditor directly in a permanent Active tab
                item.command = {
                    command: "vscode.open",
                    title: "Open 3D Mesh",
                    arguments: [uri, { viewColumn: vscode.ViewColumn.Active, preview: false }]
                };
            } else if (isPreviewableMedia(node.fsPath)) {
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
                        modName: vfsCtrl.getActiveMod() || "bf1942",
                        fromSidebar: true
                    }]
                };
            } else {
                item.command = {
                    command: "vscode.open",
                    title: "Open File",
                    arguments: [uri, { viewColumn: vscode.ViewColumn.Active, preview: false }]
                };
            }
            return item;
        }
        if (node.kind === "rfaFile") {
            const rfaLayer = node.meta.isLevel ? "LEVEL" : node.meta.layer;
            const rfaUri = (node.rfaPath && node.rawPath)
                ? vscode.Uri.from(buildRfaUriComponents(node.rfaPath, node.rawPath, rfaLayer))
                : null;
            const item = rfaUri
                ? new vscode.TreeItem(rfaUri, vscode.TreeItemCollapsibleState.None)
                : new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
            item.id = node.id;
            item.label = node.label;
            const rfKey = (node.rfaPath && node.rawPath)
                ? `${path.resolve(node.rfaPath).toLowerCase()}::${String(node.rawPath).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`
                : "";
            const fileDiags = rfKey ? (rfaFileDiags.get(rfKey) || []) : [];
            const diagSum = summarizeFileDiags(fileDiags);
            item.description = diagSum
                ? (node.description ? `${node.description} · ${diagSum}` : diagSum)
                : (node.description || "");
            item.tooltip = fileDiags.length > 0
                ? buildFileDiagTooltip(`${node.rfaName} :: ${node.rawPath}`, fileDiags)
                : `${node.rfaName} :: ${node.rawPath}`;
            item.contextValue = "rfaFile";
            const isText = isTextMemberPath(node.rawPath);
            const isMedia = !isText && isPreviewableMedia(node.rawPath);
            const customIcon = getCustomBfFileIconUri(vscode, node.rawPath);
            if (isText) {
                item.iconPath = customIcon || new vscode.ThemeIcon("file-code");
                item.command = {
                    command: "bf1942.openRfaLink",
                    title: "Open Packed File",
                    arguments: [{
                        rfaPath: node.rfaPath,
                        rfaMember: node.rawPath,
                        layer: rfaLayer,
                        line: 1,
                        fromSidebar: true
                    }]
                };
            } else if (isMedia) {
                item.iconPath = customIcon || new vscode.ThemeIcon(isAudioPath(node.rawPath) ? "unmute" : "file-media");
                item.command = {
                    command: "bf1942.previewAsset",
                    title: isMeshPath(node.rawPath) ? "Preview 3D Mesh" : "Preview Packed Asset",
                    arguments: [{
                        kind: isMeshPath(node.rawPath) ? "mesh" : (isAudioPath(node.rawPath) ? "audio" : "image"),
                        rfaPath: node.rfaPath,
                        rfaMember: node.rawPath,
                        fromSidebar: true,
                        absPath: "",
                        relPath: node.rawPath,
                        layer: rfaLayer,
                        isLevelFolder: Boolean(node.meta.isLevel),
                        levelName: node.meta.levelName || "",
                        modName: node.meta.modName || "bf1942"
                    }]
                };
            } else if (/\.raw$/i.test(node.rawPath)) {
                item.iconPath = customIcon || new vscode.ThemeIcon("map");
                item.command = {
                    command: "bf1942.openLevelMap",
                    title: "Open Tactical Map & Terrain",
                    arguments: [{
                        levelRfaPath: node.rfaPath,
                        levelName: node.meta.levelName || "",
                        modName: node.meta.modName || "bf1942",
                        initialLayer: /material/i.test(node.rawPath) ? "material" : "heightShaded"
                    }]
                };
            } else {
                item.iconPath = customIcon || new vscode.ThemeIcon("file-binary");
            }
            return item;
        }
        return new vscode.TreeItem(node.label || "(item)");
    }

    // --- Pane 1: Mod Browser (top — collapsed root sections when an Active Level is open) ---
    const modBrowserProvider = {
        onDidChangeTreeData: modChangeEmitter.event,
        getParent(element) { return element ? (element.parent || null) : null; },
        getTreeItem(node) { return buildCommonTreeItem(node); },

        async getChildren(element) {
            const { cfg, modName, modRoot } = getDisplayMeta();
            const hasActiveTarget = Boolean(getEffectiveTarget());

            if (!element) {
                const roots = [];
                if (modRoot && fs.existsSync(modRoot)) {
                    const isStale = typeof vfsCtrl.isModValidationStale === "function" && vfsCtrl.isModValidationStale();
                    roots.push({
                        id: `hdr::unpacked::${modName.toLowerCase()}::${modRoot.toLowerCase()}`,
                        kind: "modHeader",
                        label: `Mod: ${modName}`,
                        description: isStale ? "Unpacked · shared edits (re-validate)" : "Unpacked · click to switch",
                        tooltip: `Active unpacked mod '${modName}'\n${modRoot}\n${isStale ? "Shared mod files were edited — click Validate Entire Mod to refresh all levels." : "Click to switch mod or dev environment"}`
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
                        expanded: !hasActiveTarget,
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
                            expanded: !hasActiveTarget,
                            levels: unpackedLvls,
                            modName
                        });
                    }

                    if (cfg.gameInstallPath) {
                        const inherited = discoverInheritedBaseMods(modRoot, modName, cfg.gameInstallPath);
                        if (inherited.length === 1) {
                            const base = inherited[0];
                            roots.push({
                                id: `sec::baseRef::${base.modName.toLowerCase()}`,
                                kind: "section",
                                sectionType: "installedGroup",
                                label: `Base Game Reference (${base.modName})`,
                                description: `${base.archives.length} archive(s) · ${base.levels.length} level(s)`,
                                icon: "library",
                                expanded: false,
                                modName: base.modName,
                                archives: base.archives,
                                levels: base.levels,
                                gameInstallPath: cfg.gameInstallPath
                            });
                        } else if (inherited.length > 1) {
                            roots.push({
                                id: `sec::inheritedMods::${inherited.map((x) => x.modName.toLowerCase()).join("+")}`,
                                kind: "section",
                                sectionType: "inheritedModsContainer",
                                label: "Inherited Base Mods",
                                description: inherited.map((x) => x.modName).join(" → "),
                                icon: "library",
                                expanded: false,
                                inheritedMods: inherited,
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
                            expanded: !hasActiveTarget,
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
                            expanded: !hasActiveTarget,
                            modName,
                            levels: lvls,
                            gameInstallPath: cfg.gameInstallPath
                        });
                    }
                }
                return roots;
            }

            if (element.kind === "section") {
                if (element.sectionType === "unpackedFolders") {
                    const entries = readDiskChildren(element.modRoot, element, null, "mod");
                    const out = [];
                    for (const e of entries) {
                        if (e.kind === "diskFolder" && e.label.toLowerCase() === "bf1942") {
                            // Promote bf1942/game directly (mirrors packed bf1942/Game.rfa) and skip bf1942/levels
                            // since unpacked levels already have their own dedicated "Unpacked Levels" section below.
                            const bfChildren = readDiskChildren(e.fsPath, element, null, "mod");
                            for (const sub of bfChildren) {
                                const low = sub.label.toLowerCase();
                                if (sub.kind === "diskFolder" && low === "levels") continue;
                                if (sub.kind === "diskFolder") {
                                    out.push(Object.assign({}, sub, {
                                        id: `unpackedModDir::${sub.fsPath.toLowerCase()}`,
                                        kind: "unpackedModFolder",
                                        label: `${e.label}/${sub.label}`,
                                        folderHint: low === "game" ? "Game.rfa" : "",
                                        modName: element.modName
                                    }));
                                } else {
                                    out.push(Object.assign({}, sub, { label: `${e.label}/${sub.label}` }));
                                }
                            }
                            continue;
                        }
                        if (e.kind === "diskFolder") {
                            out.push(Object.assign({}, e, {
                                id: `unpackedModDir::${e.fsPath.toLowerCase()}`,
                                kind: "unpackedModFolder",
                                modName: element.modName
                            }));
                        } else {
                            out.push(e);
                        }
                    }
                    return out;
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
                if (element.sectionType === "inheritedModsContainer") {
                    return (element.inheritedMods || []).map((im) => ({
                        id: `sec::inheritedMod::${im.modName.toLowerCase()}`,
                        kind: "section",
                        sectionType: "installedGroup",
                        label: im.modName,
                        description: `${im.archives.length} archive(s) · ${im.levels.length} level(s)`,
                        icon: "package",
                        expanded: false,
                        modName: im.modName,
                        archives: im.archives,
                        levels: im.levels,
                        gameInstallPath: element.gameInstallPath,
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
                        id: `packedArch::${a.stackKey || path.resolve(a.fsPath).toLowerCase()}`,
                        kind: "packedArchive",
                        label: a.name,
                        rfaPath: a.fsPath,
                        rfaPaths: a.rfaPaths || [a.fsPath],
                        rfaNames: a.rfaNames || [path.basename(a.fsPath)],
                        rfaCount: a.rfaCount || 1,
                        stackKey: a.stackKey || getArchiveStackKey(a.fsPath),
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
                return readDiskChildren(element.fsPath, element, { levelName: element.levelName, levelDir: element.fsPath }, "mod");
            }
            if (element.kind === "diskFolder") {
                return readDiskChildren(element.fsPath, element, element.levelInfo, element.idPrefix || "mod");
            }
            if (element.kind === "packedArchive") {
                const paths = Array.isArray(element.rfaPaths) && element.rfaPaths.length > 0 ? element.rfaPaths : [element.rfaPath];
                const tree = paths.length > 1
                    ? await loadMergedArchiveStackTree(paths)
                    : await loadSingleRfaTree(paths[0]);
                if (!tree) return [];
                const layer = element.modName.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${element.modName}`;
                return wrapVirtualChildren(tree, element, {
                    scopeId: element.id,
                    isLevel: false,
                    levelName: "",
                    modName: element.modName,
                    layer,
                    defaultRfaPath: element.rfaPath,
                    rfaPaths: paths
                }, "mod");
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
                }, "mod");
            }
            if (element.kind === "rfaFolder") {
                return wrapVirtualChildren(element.vNode, element, element.meta, element.idPrefix || "mod");
            }
            return [];
        }
    };

    // --- Pane 2: Files (middle — focused view of the selected Level, Packed Archive, or Unpacked Folder) ---
    const activeLevelProvider = {
        onDidChangeTreeData: activeLevelEmitter.event,
        getParent(element) { return element ? (element.parent || null) : null; },
        getTreeItem(node) { return buildCommonTreeItem(node); },

        async getChildren(element) {
            const filterItems = (items) => {
                if (!filesShowOnlyIssues) return items;
                return items.filter((n) => n.kind === "parentStepUp" || nodeHasIssues(n));
            };
            const finishRoot = (items, stepUpNode = null) => {
                const filtered = filterItems(items);
                const out = stepUpNode ? [stepUpNode, ...filtered] : filtered;
                if (filesShowOnlyIssues && filtered.length === 0) {
                    const emptyNode = {
                        id: "actLvl::issuesOnlyEmpty",
                        kind: "issuesOnlyEmpty",
                        label: "No issues in this target",
                        description: "Click to show all files"
                    };
                    return stepUpNode ? [stepUpNode, emptyNode] : [emptyNode];
                }
                return out;
            };

            if (!element) {
                const target = getEffectiveTarget();
                if (!target) return [];
                if (target.kind === "level") {
                    if (target.levelDir && fs.existsSync(target.levelDir)) {
                        const name = target.levelName || path.basename(target.levelDir);
                        return finishRoot(readDiskChildren(target.levelDir, null, { levelName: name, levelDir: target.levelDir }, "actLvl"));
                    }
                    if (target.levelName) {
                        const tMod = target.modName || vfsCtrl.getActiveMod() || "bf1942";
                        const tree = await loadMergedLevelTree(tMod, target.levelName, target.levelRfa);
                        if (!tree) return [];
                        return finishRoot(wrapVirtualChildren(tree, null, {
                            scopeId: `packedLvl::${tMod.toLowerCase()}::${target.levelName.toLowerCase()}`,
                            isLevel: true,
                            levelName: target.levelName,
                            modName: tMod,
                            layer: "LEVEL",
                            defaultRfaPath: target.levelRfa || ""
                        }, "actLvl"));
                    }
                } else if (target.kind === "archive" && target.rfaPath) {
                    const paths = Array.isArray(target.rfaPaths) && target.rfaPaths.length > 0 ? target.rfaPaths : [target.rfaPath];
                    const isStack = paths.length > 1;
                    const tree = isStack
                        ? await loadMergedArchiveStackTree(paths)
                        : await loadSingleRfaTree(paths[0]);
                    if (!tree) return [];
                    const tMod = target.modName || "bf1942";
                    const layer = tMod.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${tMod}`;
                    const scopeKey = isStack
                        ? `packedArch::${target.stackKey || getArchiveStackKey(paths[0])}`
                        : `packedArch::${path.resolve(paths[0]).toLowerCase()}`;
                    return finishRoot(wrapVirtualChildren(tree, null, {
                        scopeId: scopeKey,
                        isLevel: false,
                        levelName: "",
                        modName: tMod,
                        layer,
                        defaultRfaPath: target.rfaPath,
                        rfaPaths: paths
                    }, "actLvl"));
                } else if (target.kind === "folder" && target.fsPath && fs.existsSync(target.fsPath)) {
                    let stepUpNode = null;
                    const { modRoot } = getDisplayMeta();
                    if (modRoot && fs.existsSync(modRoot)) {
                        const rootNorm = path.resolve(modRoot);
                        const curNorm = path.resolve(target.fsPath);
                        const parentNorm = path.dirname(curNorm);
                        const relParent = path.relative(rootNorm, parentNorm).replace(/\\/g, "/");
                        const parentLow = relParent.toLowerCase();
                        // Offer ".. (Up to ...)" whenever parent is still inside modRoot and not raw "bf1942"
                        if (relParent && !relParent.startsWith("..") && parentLow !== "bf1942") {
                            stepUpNode = {
                                id: `actLvl::stepUp::${parentNorm.toLowerCase()}`,
                                kind: "parentStepUp",
                                label: "..",
                                description: `Up to ${relParent}`,
                                parentLabel: relParent,
                                fsPath: parentNorm,
                                modName: target.modName || vfsCtrl.getActiveMod() || "bf1942"
                            };
                        }
                    }
                    return finishRoot(readDiskChildren(target.fsPath, null, null, "actLvl"), stepUpNode);
                }
                return [];
            }
            if (element.kind === "diskFolder") {
                return filterItems(readDiskChildren(element.fsPath, element, element.levelInfo, "actLvl"));
            }
            if (element.kind === "rfaFolder") {
                return filterItems(wrapVirtualChildren(element.vNode, element, element.meta, "actLvl"));
            }
            return [];
        }
    };

    // --- Pane 3: File Outline (bottom — live symbols of the active BF1942 script) ---
    function extractOutlineForDoc(doc) {
        if (!doc) return [];
        const lines = [];
        for (let i = 0; i < doc.lineCount; i++) lines.push(doc.lineAt(i).text);
        const lang = doc.languageId;
        const lowerPath = String(doc.uri.path || "").toLowerCase();
        if (lang === "bf1942" || lowerPath.endsWith(".con") || lowerPath.endsWith(".inc")) {
            return typeof outlineExtractors.extractConOutline === "function"
                ? outlineExtractors.extractConOutline(lines)
                : [];
        }
        if (lang === "bf1942-ssc" || lowerPath.endsWith(".ssc")) {
            return typeof outlineExtractors.extractSscOutline === "function"
                ? outlineExtractors.extractSscOutline(lines)
                : [];
        }
        if (lang === "bf1942-rs" || lowerPath.endsWith(".rs")) {
            return typeof outlineExtractors.extractRsOutline === "function"
                ? outlineExtractors.extractRsOutline(lines)
                : [];
        }
        return [];
    }

    const fileOutlineProvider = {
        onDidChangeTreeData: outlineEmitter.event,
        getParent(element) { return element ? (element.parent || null) : null; },
        getTreeItem(node) {
            const hasKids = Array.isArray(node.children) && node.children.length > 0;
            const item = new vscode.TreeItem(
                node.name,
                hasKids ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
            );
            item.description = node.detail ? `${node.detail}  :${(node.startLine || 0) + 1}` : `:${(node.startLine || 0) + 1}`;
            item.tooltip = `${node.name}${node.detail ? ` (${node.detail})` : ""} — Line ${(node.startLine || 0) + 1}`;
            item.iconPath = new vscode.ThemeIcon(outlineKindToThemeIcon(node.kindKey));
            item.command = {
                command: "bf1942.jumpToOutlineLine",
                title: "Go to Symbol",
                arguments: [node.startLine || 0]
            };
            return item;
        },
        getChildren(element) {
            if (element) {
                return (element.children || []).map((c) => Object.assign({ parent: element }, c));
            }
            const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
            if (!doc) return [];
            return extractOutlineForDoc(doc).map((e) => Object.assign({ parent: null }, e));
        }
    };

    const modBrowserView = vscode.window.createTreeView("bf1942.modExplorer", {
        treeDataProvider: modBrowserProvider,
        showCollapseAll: true
    });
    const activeLevelView = vscode.window.createTreeView("bf1942.activeLevel", {
        treeDataProvider: activeLevelProvider,
        showCollapseAll: true
    });
    const fileOutlineView = vscode.window.createTreeView("bf1942.fileOutline", {
        treeDataProvider: fileOutlineProvider,
        showCollapseAll: true
    });

    function syncHeaders() {
        const { modName, modRoot, cfg, problemsScope } = getDisplayMeta();
        modBrowserView.title = "Mod Browser";
        if (modRoot) {
            modBrowserView.description = `${modName} · Unpacked`;
        } else if (cfg.gameInstallPath) {
            modBrowserView.description = `${modName} · Installed`;
        } else {
            modBrowserView.description = "Not configured";
        }

        const target = getEffectiveTarget();
        const isLevel = Boolean(target && target.kind === "level");
        const isPacked = Boolean(target && (target.kind === "archive" || (target.kind === "level" && !target.levelDir)));
        const isDisk = Boolean(target && (target.kind === "folder" || (target.kind === "level" && target.levelDir)));
        vscode.commands.executeCommand("setContext", "bf1942.activeTargetIsLevel", isLevel);
        vscode.commands.executeCommand("setContext", "bf1942.activeTargetIsPacked", isPacked);
        vscode.commands.executeCommand("setContext", "bf1942.activeTargetIsDisk", isDisk);

        const issuesSuffix = filesShowOnlyIssues ? " · Issues Only" : "";
        if (target && target.kind === "level") {
            const lbl = target.levelName || (target.levelDir ? path.basename(target.levelDir) : "");
            activeLevelView.title = `Level: ${lbl}`;
            const scoped = Boolean(problemsScope && String(problemsScope.levelName || "").toLowerCase() === lbl.toLowerCase());
            activeLevelView.description = (scoped
                ? "Problems Filtered"
                : (target.levelDir ? "Unpacked" : `Packed · ${target.modName || modName}`)) + issuesSuffix;
        } else if (target && target.kind === "archive") {
            const layerCount = Array.isArray(target.rfaPaths) ? target.rfaPaths.length : 1;
            const modLbl = target.modName || "bf1942";
            activeLevelView.title = `Archive: ${target.name}`;
            activeLevelView.description = (layerCount > 1
                ? `${modLbl} · merged (${layerCount} .rfa)`
                : (target.isSingleLayer ? `${modLbl} · single layer` : modLbl)) + issuesSuffix;
        } else if (target && target.kind === "folder") {
            activeLevelView.title = `Folder: ${target.name}`;
            activeLevelView.description = (target.modName ? `${target.modName} · Unpacked` : "Unpacked") + issuesSuffix;
        } else {
            activeLevelView.title = "Files";
            activeLevelView.description = filesShowOnlyIssues ? "Issues Only" : "";
        }

        const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (activeDoc) {
            const rawName = activeDoc.uri.scheme === RFA_URI_SCHEME
                ? path.posix.basename(String((parseRfaUri(activeDoc.uri) || {}).rfaMember || ""))
                : path.basename(activeDoc.uri.fsPath || activeDoc.uri.path || "");
            fileOutlineView.title = rawName ? `File Outline — ${rawName}` : "File Outline";
        } else {
            fileOutlineView.title = "File Outline";
        }
    }
    syncHeaders();

    function refresh(clearCaches = false) {
        if (diagRefreshTimer) {
            clearTimeout(diagRefreshTimer);
            diagRefreshTimer = null;
        }
        if (clearCaches) rfaTreeCache.clear();
        rebuildDiagnosticRollups();
        syncHeaders();
        modChangeEmitter.fire();
        activeLevelEmitter.fire();
        outlineEmitter.fire();
        diagDecoEmitter.fire(undefined);
    }

    async function revealActiveFileCommand() {
        const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (!doc) {
            vscode.window.showInformationMessage("BF1942: Open a script or asset file first to reveal it in Mod Explorer.");
            return;
        }

        const walkActiveDisk = async (targetNorm, parentNode = undefined) => {
            const kids = await activeLevelProvider.getChildren(parentNode);
            for (const k of kids) {
                if (k.kind === "diskFile" && path.resolve(k.fsPath).toLowerCase() === targetNorm) return k;
                if (k.fsPath && targetNorm.startsWith(path.resolve(k.fsPath).toLowerCase() + path.sep)) {
                    const hit = await walkActiveDisk(targetNorm, k);
                    if (hit) return hit;
                }
            }
            return null;
        };

        const walkActiveVirtual = async (targetMemberLower, parentNode = undefined) => {
            const kids = await activeLevelProvider.getChildren(parentNode);
            for (const k of kids) {
                if (k.kind === "rfaFile" && String(k.rawPath || "").toLowerCase() === targetMemberLower) return k;
                if (k.kind === "rfaFolder" && k.vNode) {
                    const fp = String(k.vNode.fullPath || "").toLowerCase();
                    const stripped = k.meta && k.meta.isLevel
                        ? targetMemberLower.replace(/^bf1942\/levels\/[^/]+\//i, "")
                        : targetMemberLower;
                    if (stripped.startsWith(fp + "/")) {
                        const hit = await walkActiveVirtual(targetMemberLower, k);
                        if (hit) return hit;
                    }
                }
            }
            return null;
        };

        const curTarget = getEffectiveTarget();
        if (doc.uri.scheme === "file") {
            const targetNorm = path.resolve(doc.uri.fsPath).toLowerCase();
            // 1. Already inside the currently selected Files target (level or folder)?
            const activeDir = curTarget && (curTarget.levelDir || curTarget.fsPath);
            if (activeDir && targetNorm.startsWith(path.resolve(activeDir).toLowerCase() + path.sep)) {
                const hit = await walkActiveDisk(targetNorm);
                if (hit) {
                    await activeLevelView.reveal(hit, { select: true, focus: true, expand: true });
                    return;
                }
            }

            // 2. Find enclosing level or mod folder in Mod Browser, select it into Files view, and reveal!
            const roots = await modBrowserProvider.getChildren(undefined);
            for (const sec of roots.filter((r) => r.sectionType === "unpackedLevels")) {
                const lvls = await modBrowserProvider.getChildren(sec);
                const match = lvls.find((l) => l.fsPath && targetNorm.startsWith(path.resolve(l.fsPath).toLowerCase() + path.sep));
                if (match) {
                    await selectTargetCommand(match);
                    const hit = await walkActiveDisk(targetNorm);
                    if (hit) await activeLevelView.reveal(hit, { select: true, focus: true, expand: true });
                    return;
                }
            }
            for (const sec of roots.filter((r) => r.sectionType === "unpackedFolders")) {
                const items = await modBrowserProvider.getChildren(sec);
                const rootFile = items.find((i) => i.kind === "diskFile" && path.resolve(i.fsPath).toLowerCase() === targetNorm);
                if (rootFile) {
                    await modBrowserView.reveal(rootFile, { select: true, focus: true, expand: true });
                    return;
                }
                const matchDir = items.find((i) => i.kind === "unpackedModFolder" && i.fsPath && targetNorm.startsWith(path.resolve(i.fsPath).toLowerCase() + path.sep));
                if (matchDir) {
                    await selectTargetCommand(matchDir);
                    const hit = await walkActiveDisk(targetNorm);
                    if (hit) await activeLevelView.reveal(hit, { select: true, focus: true, expand: true });
                    return;
                }
            }
            vscode.window.showInformationMessage("BF1942: Active file is outside the current Mod Browser root.");
            return;
        }

        if (doc.uri.scheme === RFA_URI_SCHEME) {
            const parsed = parseRfaUri(doc.uri);
            if (!parsed || !parsed.rfaPath || !parsed.rfaMember) return;
            const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
            const targetMemberLower = String(parsed.rfaMember).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();

            // 1. Already inside the currently selected Files target (packed level or archive)?
            if (curTarget) {
                const inCurLvl = curTarget.kind === "level" && !curTarget.levelDir && rfaInfo && rfaInfo.isLevelRfa &&
                    stripRfaPatchSuffix(parsed.rfaPath).toLowerCase() === String(curTarget.levelName || "").toLowerCase();
                const parsedNorm = path.resolve(parsed.rfaPath).toLowerCase();
                const inCurArch = curTarget.kind === "archive" && (
                    (Array.isArray(curTarget.rfaPaths) && curTarget.rfaPaths.some((p) => path.resolve(p).toLowerCase() === parsedNorm)) ||
                    (curTarget.rfaPath && path.resolve(curTarget.rfaPath).toLowerCase() === parsedNorm)
                );
                if (inCurLvl || inCurArch) {
                    const hit = await walkActiveVirtual(targetMemberLower);
                    if (hit) {
                        await activeLevelView.reveal(hit, { select: true, focus: true, expand: true });
                        return;
                    }
                }
            }

            // 2. Locate enclosing packed level or archive in Mod Browser, select into Files view, and reveal!
            const roots = await modBrowserProvider.getChildren(undefined);
            const collectSections = async (list) => {
                const out = [];
                for (const s of list) {
                    if (s.sectionType === "installedGroup" || s.sectionType === "inheritedModsContainer") {
                        const sub = await modBrowserProvider.getChildren(s);
                        out.push(...(await collectSections(sub)));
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
                    const lvls = await modBrowserProvider.getChildren(sec);
                    const matchLvl = lvls.find((l) => l.levelName.toLowerCase() === lvlNameLower);
                    if (matchLvl) {
                        await selectTargetCommand(matchLvl);
                        const hit = await walkActiveVirtual(targetMemberLower);
                        if (hit) await activeLevelView.reveal(hit, { select: true, focus: true, expand: true });
                        return;
                    }
                }
            } else {
                const rfaNorm = path.resolve(parsed.rfaPath).toLowerCase();
                for (const sec of allSecs.filter((s) => s.sectionType === "packedArchives")) {
                    const archs = await modBrowserProvider.getChildren(sec);
                    const matchArch = archs.find((a) =>
                        (Array.isArray(a.rfaPaths) && a.rfaPaths.some((p) => path.resolve(p).toLowerCase() === rfaNorm)) ||
                        (a.rfaPath && path.resolve(a.rfaPath).toLowerCase() === rfaNorm)
                    );
                    if (matchArch) {
                        await selectTargetCommand(matchArch);
                        const hit = await walkActiveVirtual(targetMemberLower);
                        if (hit) await activeLevelView.reveal(hit, { select: true, focus: true, expand: true });
                        return;
                    }
                }
            }
            vscode.window.showInformationMessage("BF1942: Could not locate this packed file in the current Mod Browser view (try switching to its mod).");
        }
    }

    async function selectTargetCommand(node) {
        if (!node || typeof node !== "object") return;
        const activeModLow = String(vfsCtrl.getActiveMod() || "bf1942").toLowerCase();
        if (node.kind === "unpackedLevel" && node.fsPath) {
            selectedTarget = {
                kind: "level",
                levelName: node.levelName || path.basename(node.fsPath),
                levelDir: node.fsPath,
                levelRfa: null,
                modName: node.modName || vfsCtrl.getActiveMod() || "bf1942"
            };
            if (typeof vfsCtrl.setActiveLevel === "function" && String(selectedTarget.modName).toLowerCase() === activeModLow) {
                lastContextLevelKey = `${path.resolve(node.fsPath).toLowerCase()}::${selectedTarget.levelName.toLowerCase()}`;
                vfsCtrl.setActiveLevel({ levelName: selectedTarget.levelName, levelDir: node.fsPath, levelRfa: null });
            }
        } else if (node.kind === "packedLevel" && node.levelName) {
            selectedTarget = {
                kind: "level",
                levelName: node.levelName,
                levelDir: null,
                levelRfa: node.topRfaPath || "",
                modName: node.modName || vfsCtrl.getActiveMod() || "bf1942"
            };
            if (typeof vfsCtrl.setActiveLevel === "function" && String(selectedTarget.modName).toLowerCase() === activeModLow) {
                lastContextLevelKey = `::${selectedTarget.levelName.toLowerCase()}`;
                vfsCtrl.setActiveLevel({ levelName: selectedTarget.levelName, levelDir: null, levelRfa: node.topRfaPath || "" });
            }
        } else if (node.kind === "packedArchive" && node.rfaPath) {
            const rfaPaths = Array.isArray(node.rfaPaths) && node.rfaPaths.length > 0 ? node.rfaPaths : [node.rfaPath];
            selectedTarget = {
                kind: "archive",
                name: node.label || path.basename(node.rfaPath),
                rfaPath: node.rfaPath,
                rfaPaths,
                rfaNames: node.rfaNames || rfaPaths.map((p) => path.basename(p)),
                stackKey: node.stackKey || getArchiveStackKey(node.rfaPath),
                isSingleLayer: false,
                modName: node.modName || "bf1942"
            };
        } else if (node.kind === "unpackedModFolder" && node.fsPath) {
            selectedTarget = {
                kind: "folder",
                name: node.label || path.basename(node.fsPath),
                fsPath: node.fsPath,
                modName: node.modName || vfsCtrl.getActiveMod() || "bf1942"
            };
        } else {
            return;
        }
        syncHeaders();
        modChangeEmitter.fire();
        activeLevelEmitter.fire();
        if (node._focusFilesView) {
            try {
                await vscode.commands.executeCommand("bf1942.activeLevel.focus");
            } catch (_e) { /* view focus is best-effort */ }
        }
    }

    async function selectLevelQuickPickCommand() {
        const { cfg, modName, modRoot } = getDisplayMeta();
        const curTarget = getEffectiveTarget();
        const curLvlLow = (curTarget && curTarget.kind === "level" && curTarget.levelName) ? curTarget.levelName.toLowerCase() : "";
        const items = [];

        if (modRoot && fs.existsSync(modRoot)) {
            const bfDir = findDirCaseInsensitive(modRoot, "bf1942");
            const lvlsDir = bfDir ? findDirCaseInsensitive(bfDir, "levels") : null;
            const unpackedLvls = lvlsDir ? listUnpackedLevelsFast(lvlsDir) : [];
            for (const l of unpackedLvls) {
                const st = diskDirDiagStats.get(path.resolve(l.dir).toLowerCase());
                const diagTag = st && (st.errors || st.warnings)
                    ? ` · ${st.errors ? `${st.errors} err` : ""}${st.errors && st.warnings ? ", " : ""}${st.warnings ? `${st.warnings} warn` : ""}`
                    : "";
                const isCur = curLvlLow === l.name.toLowerCase();
                items.push({
                    label: `$(map) ${l.name}`,
                    description: `${isCur ? "● active · " : ""}unpacked${diagTag}`,
                    detail: l.dir,
                    node: { kind: "unpackedLevel", levelName: l.name, fsPath: l.dir, modName }
                });
            }
        } else if (cfg.gameInstallPath) {
            const lvlsDir = path.join(cfg.gameInstallPath, "Mods", modName, "Archives", "bf1942", "levels");
            const packedLvls = listLevelsInModFast(cfg.gameInstallPath, modName);
            for (const l of packedLvls) {
                const stack = findSiblingRfaStack(lvlsDir, l.name);
                const topRfa = stack.length > 0 ? stack[stack.length - 1] : path.join(lvlsDir, l.archives[0] || `${l.name}.rfa`);
                const st = rfaLevelDiagStats.get(`${modName.toLowerCase()}::${l.name.toLowerCase()}`);
                const diagTag = st && (st.errors || st.warnings)
                    ? ` · ${st.errors ? `${st.errors} err` : ""}${st.errors && st.warnings ? ", " : ""}${st.warnings ? `${st.warnings} warn` : ""}`
                    : "";
                const isCur = curLvlLow === l.name.toLowerCase();
                items.push({
                    label: `$(map) ${l.name}`,
                    description: `${isCur ? "● active · " : ""}${l.rfaCount > 1 ? `${l.rfaCount} .rfa(s)` : ".rfa"}${diagTag}`,
                    detail: l.archives.join(" -> "),
                    node: { kind: "packedLevel", levelName: l.name, modName, topRfaPath: topRfa }
                });
            }
        }

        if (items.length === 0) {
            vscode.window.showInformationMessage(`BF1942: No levels found in active mod '${modName}'.`);
            return;
        }
        const picked = await vscode.window.showQuickPick(items, {
            title: `BF1942: Select Level (${modName})`,
            placeHolder: "Type a level name to open it in the Files view..."
        });
        if (!picked || !picked.node) return;
        await selectTargetCommand(picked.node);
    }

    const subSelectTarget = vscode.commands.registerCommand("bf1942.selectTarget", selectTargetCommand);
    const subFilesToggleIssues = vscode.commands.registerCommand("bf1942.filesToggleIssuesOnly", () => {
        filesShowOnlyIssues = true;
        syncFilesIssuesOnlyContext();
        syncHeaders();
        activeLevelEmitter.fire();
    });
    const subFilesShowAll = vscode.commands.registerCommand("bf1942.filesShowAllItems", () => {
        filesShowOnlyIssues = false;
        syncFilesIssuesOnlyContext();
        syncHeaders();
        activeLevelEmitter.fire();
    });
    const subSelectLevel = vscode.commands.registerCommand("bf1942.selectLevel", selectLevelQuickPickCommand);
    const subRefresh = vscode.commands.registerCommand("bf1942.refreshModExplorer", () => refresh(true));
    const subReveal = vscode.commands.registerCommand("bf1942.revealInExplorer", revealActiveFileCommand);
    const subJumpOutline = vscode.commands.registerCommand("bf1942.jumpToOutlineLine", async (lineIdx) => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const ln = Math.max(0, Math.min(editor.document.lineCount - 1, Number(lineIdx) || 0));
        const pos = new vscode.Position(ln, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    });
    const subActiveLevelCheck = vscode.commands.registerCommand("bf1942.activeLevelCheck", async () => {
        const target = getEffectiveTarget();
        if (!target || target.kind !== "level") {
            await vscode.commands.executeCommand("bf1942.checkLevel");
            return;
        }
        if (target.levelDir && fs.existsSync(target.levelDir)) {
            const initCon = path.join(target.levelDir, "Init.con");
            if (fs.existsSync(initCon)) {
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(initCon));
                await vscode.window.showTextDocument(doc, { preview: false });
            }
            await vscode.commands.executeCommand("bf1942.checkLevel");
        } else if (target.levelRfa) {
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `BF1942: Checking level '${target.levelName}'...` },
                () => vfsCtrl.checkLevelRfa(target.levelRfa)
            );
        } else {
            await vscode.commands.executeCommand("bf1942.checkLevel");
        }
    });
    const subActiveLevelFilter = vscode.commands.registerCommand("bf1942.activeLevelFilterProblems", async () => {
        const target = getEffectiveTarget();
        if (target && target.kind === "level" && target.levelName) {
            await vfsCtrl.filterProblemsToLevel({
                levelName: target.levelName,
                levelDir: target.levelDir || null,
                levelRfa: target.levelRfa || null,
                modName: target.modName || vfsCtrl.getActiveMod() || "bf1942"
            });
            return;
        }
        await vscode.commands.executeCommand("bf1942.filterProblemsByLevel");
    });
    const subActiveLevelOpenVfs = vscode.commands.registerCommand("bf1942.activeLevelOpenVfs", async () => {
        const target = getEffectiveTarget();
        if (!target) return;
        if (target.kind === "archive" && target.rfaPath) {
            const rfaPaths = Array.isArray(target.rfaPaths) && target.rfaPaths.length > 0 ? target.rfaPaths : [target.rfaPath];
            if (rfaPaths.length > 1) {
                await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                    rawPath: target.name,
                    filterPrefix: "",
                    isLevelFolder: false,
                    levelName: target.name,
                    modName: target.modName || vfsCtrl.getActiveMod() || "bf1942",
                    explicitRfas: rfaPaths,
                    rfaPath: target.rfaPath,
                    absDir: ""
                });
            } else {
                await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(rfaPaths[0]), "bf1942.rfaInspector");
            }
            return;
        }
        if (target.kind === "level" && !target.levelDir && target.levelName) {
            await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                rawPath: target.levelName,
                filterPrefix: "",
                isLevelFolder: true,
                levelName: target.levelName,
                modName: target.modName || vfsCtrl.getActiveMod() || "bf1942",
                rfaPath: target.levelRfa || "",
                absDir: ""
            });
        }
    });
    const subActiveLevelRevealFolder = vscode.commands.registerCommand("bf1942.activeLevelRevealFolder", async () => {
        const target = getEffectiveTarget();
        const dir = target && (target.levelDir || target.fsPath);
        if (dir && fs.existsSync(dir)) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(dir));
        }
    });
    const subExplorerFilterLevel = vscode.commands.registerCommand("bf1942.explorerFilterLevelProblems", async (node) => {
        if (!node) return;
        if (node.kind === "unpackedLevel") {
            await vfsCtrl.filterProblemsToLevel({ levelName: node.levelName, levelDir: node.fsPath, modName: node.modName });
        } else if (node.kind === "packedLevel") {
            await vfsCtrl.filterProblemsToLevel({ levelName: node.levelName, levelRfa: node.topRfaPath, modName: node.modName });
        }
    });
    const subExplorerFilterTarget = vscode.commands.registerCommand("bf1942.explorerFilterTargetProblems", async (node) => {
        if (!node || typeof vfsCtrl.filterProblemsToTarget !== "function") return;
        const scope = resolveExplorerNodeScope(node);
        if (scope) {
            await vfsCtrl.filterProblemsToTarget(scope);
        }
    });
    function resolveExplorerNodeScope(node) {
        if (!node) return null;
        if (node.kind === "unpackedLevel") {
            return { kind: "level", label: node.levelName || node.label, levelName: node.levelName, levelDir: node.fsPath, modName: node.modName };
        }
        if (node.kind === "packedLevel") {
            return { kind: "level", label: node.levelName || node.label, levelName: node.levelName, levelRfa: node.topRfaPath, modName: node.modName };
        }
        if (node.kind === "diskFile" && node.fsPath) {
            return { kind: "file", label: node.label || path.basename(node.fsPath), absPath: node.fsPath };
        }
        if (node.kind === "rfaFile" && node.rfaPath && node.rawPath) {
            return { kind: "file", label: node.label || path.posix.basename(node.rawPath), rfaPath: node.rfaPath, rfaMember: node.rawPath };
        }
        if ((node.kind === "diskFolder" || node.kind === "unpackedModFolder") && node.fsPath) {
            return { kind: "folder", label: node.label || path.basename(node.fsPath), absPath: node.fsPath };
        }
        if (node.kind === "packedArchive" && (node.rfaPaths || node.rfaPath)) {
            const paths = Array.isArray(node.rfaPaths) && node.rfaPaths.length > 0 ? node.rfaPaths : [node.rfaPath];
            return { kind: "folder", label: node.label || path.basename(paths[0]), rfaPaths: paths, rfaPrefix: "" };
        }
        if (node.kind === "rfaFolder" && node.vNode && node.meta) {
            const rfaPaths = Array.isArray(node.meta.rfaPaths) && node.meta.rfaPaths.length > 0
                ? node.meta.rfaPaths
                : (node.meta.defaultRfaPath ? [node.meta.defaultRfaPath] : []);
            const rawPrefix = node.meta.isLevel && node.meta.levelName
                ? `bf1942/levels/${node.meta.levelName}/${node.vNode.fullPath || ""}`
                : (node.vNode.fullPath || "");
            if (rfaPaths.length > 0) {
                return { kind: "folder", label: node.label || node.vNode.fullPath, rfaPaths, rfaPrefix: rawPrefix };
            }
        }
        return null;
    }
    const subExplorerOpenAudit = vscode.commands.registerCommand("bf1942.explorerOpenAuditForTarget", async (node) => {
        if (typeof vfsCtrl.openAuditForTarget !== "function") return;
        const scope = resolveExplorerNodeScope(node);
        await vfsCtrl.openAuditForTarget(scope || null);
    });
    const subActiveLevelOpenAudit = vscode.commands.registerCommand("bf1942.activeLevelOpenAudit", async () => {
        if (typeof vfsCtrl.openAuditForTarget !== "function") return;
        const target = getEffectiveTarget();
        if (!target) {
            await vfsCtrl.openAuditForTarget(null);
            return;
        }
        if (target.kind === "level" && target.levelName) {
            await vfsCtrl.openAuditForTarget({
                kind: "level",
                label: target.levelName,
                levelName: target.levelName,
                levelDir: target.levelDir || null,
                levelRfa: target.levelRfa || null,
                modName: target.modName
            });
        } else if (target.kind === "folder" && target.fsPath) {
            await vfsCtrl.openAuditForTarget({
                kind: "folder",
                label: target.name || path.basename(target.fsPath),
                absPath: target.fsPath
            });
        } else if (target.kind === "archive") {
            const paths = Array.isArray(target.rfaPaths) && target.rfaPaths.length > 0
                ? target.rfaPaths
                : (target.rfaPath ? [target.rfaPath] : []);
            await vfsCtrl.openAuditForTarget(paths.length > 0
                ? { kind: "folder", label: target.name || path.basename(paths[0]), rfaPaths: paths, rfaPrefix: "" }
                : null);
        } else {
            await vfsCtrl.openAuditForTarget(null);
        }
    });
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
            const rfaPaths = Array.isArray(node.rfaPaths) && node.rfaPaths.length > 0 ? node.rfaPaths : [node.rfaPath];
            if (rfaPaths.length > 1) {
                await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                    rawPath: node.label || path.basename(node.rfaPath, ".rfa"),
                    filterPrefix: "",
                    isLevelFolder: false,
                    levelName: node.label || path.basename(node.rfaPath, ".rfa"),
                    modName: node.modName || vfsCtrl.getActiveMod() || "bf1942",
                    explicitRfas: rfaPaths,
                    rfaPath: node.rfaPath,
                    absDir: ""
                });
            } else {
                await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(rfaPaths[0]), "bf1942.rfaInspector");
            }
        }
    });
    const subInspectArchiveLayer = vscode.commands.registerCommand("bf1942.explorerInspectArchiveLayer", async (node) => {
        if (!node || node.kind !== "packedArchive") return;
        const rfaPaths = Array.isArray(node.rfaPaths) && node.rfaPaths.length > 0 ? node.rfaPaths : (node.rfaPath ? [node.rfaPath] : []);
        if (rfaPaths.length === 0) return;

        const picks = [];
        if (rfaPaths.length > 1) {
            picks.push({
                label: `$(layers) Merged VFS Stack (${rfaPaths.length} layers)`,
                description: (node.rfaNames || rfaPaths.map((p) => path.basename(p))).join(" -> "),
                detail: "Combined view showing winning overrides and patched files",
                isMerged: true
            });
        }
        rfaPaths.forEach((rp, idx) => {
            let sz = 0;
            try { sz = fs.statSync(rp).size; } catch (_e) { /* ignore */ }
            const role = idx === 0 ? "base layer" : `patch layer #${idx}`;
            picks.push({
                label: `$(package) ${path.basename(rp)}`,
                description: `${role} · ${formatByteSize(sz)}`,
                detail: rp,
                isMerged: false,
                rfaPath: rp
            });
        });

        const picked = await vscode.window.showQuickPick(picks, {
            title: `BF1942: Inspect Archive Layer — ${node.label}`,
            placeHolder: "Choose an individual raw .rfa layer or the merged VFS stack..."
        });
        if (!picked) return;

        if (picked.isMerged) {
            await selectTargetCommand(node);
            return;
        }

        selectedTarget = {
            kind: "archive",
            name: path.basename(picked.rfaPath),
            rfaPath: picked.rfaPath,
            rfaPaths: [picked.rfaPath],
            rfaNames: [path.basename(picked.rfaPath)],
            stackKey: node.stackKey || getArchiveStackKey(picked.rfaPath),
            isSingleLayer: true,
            modName: node.modName || "bf1942"
        };
        syncHeaders();
        modChangeEmitter.fire();
        activeLevelEmitter.fire();
        try {
            await vscode.commands.executeCommand("bf1942.activeLevel.focus");
        } catch (_e) { /* best-effort */ }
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
        const target = node && (node.fsPath || node.rfaPath || node.topRfaPath);
        if (target && fs.existsSync(target)) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(target));
        }
    });

    function resolveTargetDiskDirForCreate(node) {
        if (node && node.fsPath) {
            if (node.kind === "diskFile") return path.dirname(node.fsPath);
            if (node.kind === "diskFolder" || node.kind === "unpackedModFolder" || node.kind === "unpackedLevel") {
                return node.fsPath;
            }
            try {
                return fs.statSync(node.fsPath).isDirectory() ? node.fsPath : path.dirname(node.fsPath);
            } catch (_e) {
                return null;
            }
        }
        const target = getEffectiveTarget();
        if (target) {
            if (target.kind === "level" && target.levelDir && fs.existsSync(target.levelDir)) return target.levelDir;
            if (target.kind === "folder" && target.fsPath && fs.existsSync(target.fsPath)) return target.fsPath;
        }
        const modRoot = vfsCtrl.getCurrentModRoot();
        return (modRoot && fs.existsSync(modRoot)) ? modRoot : null;
    }

    const subNewFile = vscode.commands.registerCommand("bf1942.explorerNewFile", async (node) => {
        const baseDir = resolveTargetDiskDirForCreate(node);
        if (!baseDir) {
            vscode.window.showWarningMessage("BF1942: Select an unpacked mod or level folder to create a file.");
            return;
        }
        const relInput = await vscode.window.showInputBox({
            title: `BF1942: New File in ${path.basename(baseDir)}`,
            prompt: "Enter file name (subfolders allowed, e.g. Objects.con or Sounds/Engine.ssc)",
            placeHolder: "Objects.con",
            validateInput: (val) => {
                const check = resolveSafeChildPath(baseDir, val);
                if (!check.ok) return check.error;
                if (fs.existsSync(check.fullPath)) return `'${check.relPath}' already exists.`;
                return null;
            }
        });
        if (!relInput) return;
        const resolved = resolveSafeChildPath(baseDir, relInput);
        if (!resolved.ok) {
            vscode.window.showErrorMessage(`BF1942: ${resolved.error}`);
            return;
        }
        try {
            fs.mkdirSync(path.dirname(resolved.fullPath), { recursive: true });
            fs.writeFileSync(resolved.fullPath, "", "utf8");
            refresh(false);
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved.fullPath));
            await vscode.window.showTextDocument(doc, { preview: false });
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Failed to create file: ${err && err.message ? err.message : err}`);
        }
    });

    const subNewFolder = vscode.commands.registerCommand("bf1942.explorerNewFolder", async (node) => {
        const baseDir = resolveTargetDiskDirForCreate(node);
        if (!baseDir) {
            vscode.window.showWarningMessage("BF1942: Select an unpacked mod or level folder to create a folder.");
            return;
        }
        const relInput = await vscode.window.showInputBox({
            title: `BF1942: New Folder in ${path.basename(baseDir)}`,
            prompt: "Enter folder name (nested paths allowed, e.g. Vehicles/Land/MyTank)",
            placeHolder: "NewFolder",
            validateInput: (val) => {
                const check = resolveSafeChildPath(baseDir, val);
                if (!check.ok) return check.error;
                if (fs.existsSync(check.fullPath)) return `'${check.relPath}' already exists.`;
                return null;
            }
        });
        if (!relInput) return;
        const resolved = resolveSafeChildPath(baseDir, relInput);
        if (!resolved.ok) {
            vscode.window.showErrorMessage(`BF1942: ${resolved.error}`);
            return;
        }
        try {
            fs.mkdirSync(resolved.fullPath, { recursive: true });
            refresh(false);
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Failed to create folder: ${err && err.message ? err.message : err}`);
        }
    });

    const subNewTemplate = vscode.commands.registerCommand("bf1942.explorerNewTemplate", async (node) => {
        const baseDir = resolveTargetDiskDirForCreate(node);
        if (!baseDir) {
            vscode.window.showWarningMessage("BF1942: Select an unpacked mod or level folder to scaffold a template.");
            return;
        }
        const pick = await vscode.window.showQuickPick([
            { label: "$(symbol-class) ObjectTemplate (.con)", description: "Create a new ObjectTemplate.create starter file", kind: "object-con" },
            { label: "$(edit) ObjectTemplate Override Stub (.con)", description: "Create an ObjectTemplate.active override file (level/SSM safe)", kind: "override-con" },
            { label: "$(symbol-interface) GeometryTemplate (.con)", description: "Create a GeometryTemplate.create StandardMesh/TreeMesh file", kind: "geometry-con" },
            { label: "$(unmute) Sound Script (.ssc)", description: "Create a newPatch + Distance Volume .ssc sound script", kind: "sound-ssc" },
            { label: "$(paintcan) Shader Material (.rs)", description: "Create a StandardMesh/Default subshader .rs file", kind: "shader-rs" },
            { label: "Full Multi-File Wizards", kind: vscode.QuickPickItemKind.Separator },
            { label: "$(sparkle) Open Full BF1942 Scaffolding Wizard...", description: "Multi-file Vehicle, Static, Weapon, Effect, or 3-Tier Sound Set", kind: "wizard" }
        ], {
            title: `BF1942: New Template in ${path.basename(baseDir)}`,
            placeHolder: "Choose a Refractor 1 starter template..."
        });
        if (!pick) return;
        if (pick.kind === "wizard") {
            await vscode.commands.executeCommand("bf1942.scaffoldNew");
            return;
        }

        let objectType = "SimpleObject";
        let geometryType = "StandardMesh";
        if (pick.kind === "object-con") {
            const tp = await vscode.window.showQuickPick([
                { label: "SimpleObject", description: "Static/simple prop with collision" },
                { label: "Bundle", description: "Grouped multi-part object" },
                { label: "PlayerControlObject", description: "Controllable vehicle or turret" },
                { label: "FireArms", description: "Weapon / gun barrel" },
                { label: "GenericProjectile", description: "Shell, rocket, or bullet" },
                { label: "EffectBundle", description: "Visual particle / explosion effect" },
                { label: "RotationalBundle", description: "Rotating turret / wing / rudder" },
                { label: "Engine", description: "Vehicle propulsion engine" },
                { label: "Obstacle", description: "Static destructible/blocking obstacle" }
            ], { title: "Select ObjectTemplate Type", placeHolder: "Choose Refractor 1 ObjectTemplate type..." });
            if (!tp) return;
            objectType = tp.label;
        } else if (pick.kind === "geometry-con") {
            const gp = await vscode.window.showQuickPick([
                { label: "StandardMesh", description: "Standard 3D mesh (.sm)" },
                { label: "TreeMesh", description: "Foliage / tree mesh (.tm)" },
                { label: "AnimatedMesh", description: "Skinned/animated mesh" }
            ], { title: "Select GeometryTemplate Type" });
            if (!gp) return;
            geometryType = gp.label;
        }

        const tplName = await vscode.window.showInputBox({
            title: `Template Name (${pick.label.replace(/\$\([^)]+\)\s*/, "")})`,
            prompt: pick.kind === "override-con"
                ? "Enter the exact existing BF1942 template name to override with ObjectTemplate.active"
                : "Enter a Refractor 1 identifier (letters, digits, underscores, hyphens)",
            placeHolder: pick.kind === "override-con" ? "Willy" : path.basename(baseDir).replace(/[^A-Za-z0-9_-]/g, "_") || "MyObject",
            validateInput: (val) => {
                const t = String(val || "").trim();
                if (!t) return "Template name is required.";
                if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(t)) return "Start with a letter/underscore; use only letters, digits, '_' or '-'.";
                return null;
            }
        });
        if (!tplName) return;

        const defaultFile = pick.kind === "object-con"
            ? (fs.existsSync(path.join(baseDir, "Objects.con")) ? `${tplName}.con` : "Objects.con")
            : pick.kind === "geometry-con"
                ? (fs.existsSync(path.join(baseDir, "Geometries.con")) ? `${tplName}_Geometries.con` : "Geometries.con")
                : pick.kind === "override-con"
                    ? `${tplName}_Override.con`
                    : pick.kind === "sound-ssc"
                        ? `${tplName}.ssc`
                        : `${tplName}.rs`;

        const fileRel = await vscode.window.showInputBox({
            title: `File Name in ${path.basename(baseDir)}`,
            prompt: "Confirm or customize the output filename (subfolders allowed)",
            value: defaultFile,
            validateInput: (val) => {
                const check = resolveSafeChildPath(baseDir, val);
                if (!check.ok) return check.error;
                if (fs.existsSync(check.fullPath)) return `'${check.relPath}' already exists.`;
                return null;
            }
        });
        if (!fileRel) return;
        const resolved = resolveSafeChildPath(baseDir, fileRel);
        if (!resolved.ok) {
            vscode.window.showErrorMessage(`BF1942: ${resolved.error}`);
            return;
        }
        const content = buildStarterTemplateContent(pick.kind, {
            name: tplName.trim(),
            objectType,
            geometryType
        });
        try {
            fs.mkdirSync(path.dirname(resolved.fullPath), { recursive: true });
            fs.writeFileSync(resolved.fullPath, content, "utf8");
            refresh(false);
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved.fullPath));
            await vscode.window.showTextDocument(doc, { preview: false });
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Failed to create template: ${err && err.message ? err.message : err}`);
        }
    });

    const subDelete = vscode.commands.registerCommand("bf1942.explorerDelete", async (node) => {
        if (!node || !node.fsPath || !fs.existsSync(node.fsPath)) return;
        const targetPath = path.resolve(node.fsPath);
        const guardErr = isProtectedDeletePath(targetPath);
        if (guardErr) {
            vscode.window.showErrorMessage(`BF1942: ${guardErr}`);
            return;
        }
        const modRoot = vfsCtrl.getCurrentModRoot();
        if (modRoot && path.resolve(modRoot).toLowerCase() === targetPath.toLowerCase()) {
            vscode.window.showErrorMessage("BF1942: Refusing to delete the active mod root directory.");
            return;
        }
        let isDir = false;
        try { isDir = fs.statSync(targetPath).isDirectory(); } catch (_e) { /* ignore */ }
        const name = path.basename(targetPath);
        const confirm = await vscode.window.showWarningMessage(
            isDir
                ? `Move folder '${name}' and all its contents to the Recycle Bin?`
                : `Move file '${name}' to the Recycle Bin?`,
            { modal: true },
            "Move to Recycle Bin"
        );
        if (confirm !== "Move to Recycle Bin") return;
        try {
            await vscode.workspace.fs.delete(vscode.Uri.file(targetPath), { recursive: true, useTrash: true });
            const tLow = targetPath.toLowerCase();
            if (selectedTarget) {
                const stPath = selectedTarget.levelDir || selectedTarget.fsPath || "";
                if (stPath) {
                    const stLow = path.resolve(stPath).toLowerCase();
                    if (stLow === tLow || stLow.startsWith(tLow + path.sep)) {
                        selectedTarget = null;
                    }
                }
            }
            refresh(false);
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Delete failed: ${err && err.message ? err.message : err}`);
        }
    });

    const subRename = vscode.commands.registerCommand("bf1942.explorerRename", async (node) => {
        if (!node || !node.fsPath || !fs.existsSync(node.fsPath)) return;
        const oldPath = path.resolve(node.fsPath);
        const guardErr = isProtectedDeletePath(oldPath);
        if (guardErr) {
            vscode.window.showErrorMessage(`BF1942: ${guardErr}`);
            return;
        }
        const parentDir = path.dirname(oldPath);
        const oldName = path.basename(oldPath);
        const ext = path.extname(oldName);
        const newName = await vscode.window.showInputBox({
            title: `BF1942: Rename '${oldName}'`,
            prompt: "Enter the new name",
            value: oldName,
            valueSelection: ext && !fs.statSync(oldPath).isDirectory() ? [0, oldName.length - ext.length] : [0, oldName.length],
            validateInput: (val) => {
                if (String(val || "").includes("/") || String(val || "").includes("\\")) {
                    return "Enter a name without path separators.";
                }
                const check = resolveSafeChildPath(parentDir, val);
                if (!check.ok) return check.error;
                const sameIgnoreCase = check.fullPath.toLowerCase() === oldPath.toLowerCase();
                if (!sameIgnoreCase && fs.existsSync(check.fullPath)) {
                    return `'${check.relPath}' already exists.`;
                }
                return null;
            }
        });
        if (!newName || newName.trim() === oldName) return;
        const resolved = resolveSafeChildPath(parentDir, newName.trim());
        if (!resolved.ok) {
            vscode.window.showErrorMessage(`BF1942: ${resolved.error}`);
            return;
        }
        try {
            await vscode.workspace.fs.rename(vscode.Uri.file(oldPath), vscode.Uri.file(resolved.fullPath), { overwrite: false });
            if (selectedTarget) {
                const oldLow = oldPath.toLowerCase();
                if (selectedTarget.levelDir && path.resolve(selectedTarget.levelDir).toLowerCase() === oldLow) {
                    selectedTarget.levelDir = resolved.fullPath;
                    selectedTarget.levelName = path.basename(resolved.fullPath);
                } else if (selectedTarget.fsPath && path.resolve(selectedTarget.fsPath).toLowerCase() === oldLow) {
                    selectedTarget.fsPath = resolved.fullPath;
                    selectedTarget.name = path.basename(resolved.fullPath);
                }
            }
            refresh(false);
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Rename failed: ${err && err.message ? err.message : err}`);
        }
    });

    const subDuplicate = vscode.commands.registerCommand("bf1942.explorerDuplicate", async (node) => {
        if (!node || !node.fsPath || !fs.existsSync(node.fsPath)) return;
        const srcPath = path.resolve(node.fsPath);
        const parentDir = path.dirname(srcPath);
        const oldName = path.basename(srcPath);
        let isDir = false;
        try { isDir = fs.statSync(srcPath).isDirectory(); } catch (_e) { /* ignore */ }
        const suggested = suggestDuplicateName(parentDir, oldName, isDir);
        const newName = await vscode.window.showInputBox({
            title: `BF1942: Duplicate '${oldName}'`,
            prompt: isDir ? "Enter name for the duplicated folder" : "Enter name for the duplicated file",
            value: suggested,
            validateInput: (val) => {
                const check = resolveSafeChildPath(parentDir, val);
                if (!check.ok) return check.error;
                if (fs.existsSync(check.fullPath)) return `'${check.relPath}' already exists.`;
                return null;
            }
        });
        if (!newName) return;
        const resolved = resolveSafeChildPath(parentDir, newName.trim());
        if (!resolved.ok) {
            vscode.window.showErrorMessage(`BF1942: ${resolved.error}`);
            return;
        }
        try {
            await vscode.workspace.fs.copy(vscode.Uri.file(srcPath), vscode.Uri.file(resolved.fullPath), { overwrite: false });
            refresh(false);
            if (!isDir && isTextMemberPath(resolved.fullPath)) {
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved.fullPath));
                await vscode.window.showTextDocument(doc, { preview: false });
            }
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Duplicate failed: ${err && err.message ? err.message : err}`);
        }
    });

    const subOpenToSide = vscode.commands.registerCommand("bf1942.explorerOpenToSide", async (node) => {
        if (!node || typeof node !== "object") return;
        if (node.kind === "diskFile" && node.fsPath && fs.existsSync(node.fsPath)) {
            if (!isMeshPath(node.fsPath) && isPreviewableMedia(node.fsPath)) {
                await vscode.commands.executeCommand("bf1942.previewAsset", {
                    kind: isAudioPath(node.fsPath) ? "audio" : "image",
                    absPath: node.fsPath,
                    rfaPath: "",
                    rfaMember: "",
                    relPath: node.label || path.basename(node.fsPath),
                    layer: "DISK",
                    isLevelFolder: Boolean(node.levelInfo),
                    levelName: node.levelInfo ? node.levelInfo.levelName : "",
                    modName: vfsCtrl.getActiveMod() || "bf1942",
                    viewColumn: vscode.ViewColumn.Beside
                });
            } else {
                await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(node.fsPath), {
                    viewColumn: vscode.ViewColumn.Beside,
                    preview: false
                });
            }
            return;
        }
        if (node.kind === "rfaFile" && node.rfaPath && node.rawPath) {
            const rfaLayer = (node.meta && node.meta.isLevel) ? "LEVEL" : ((node.meta && node.meta.layer) || "RFA");
            if (isTextMemberPath(node.rawPath)) {
                await vscode.commands.executeCommand("bf1942.openRfaLink", {
                    rfaPath: node.rfaPath,
                    rfaMember: node.rawPath,
                    layer: rfaLayer,
                    line: 1,
                    viewColumn: vscode.ViewColumn.Beside
                });
            } else if (isPreviewableMedia(node.rawPath)) {
                await vscode.commands.executeCommand("bf1942.previewAsset", {
                    kind: isMeshPath(node.rawPath) ? "mesh" : (isAudioPath(node.rawPath) ? "audio" : "image"),
                    rfaPath: node.rfaPath,
                    rfaMember: node.rawPath,
                    relPath: node.rawPath,
                    layer: rfaLayer,
                    isLevelFolder: Boolean(node.meta && node.meta.isLevel),
                    levelName: (node.meta && node.meta.levelName) || "",
                    modName: vfsCtrl.getActiveMod() || "bf1942",
                    viewColumn: vscode.ViewColumn.Beside
                });
            }
        }
    });

    const subCopyVfsPath = vscode.commands.registerCommand("bf1942.explorerCopyVfsPath", async (node) => {
        if (!node || typeof node !== "object") return;
        const { modRoot, levelDir } = getDisplayMeta();
        let vfsPath = "";
        if (node.kind === "rfaFile" && node.rawPath) {
            vfsPath = formatBf1942VfsPath({ rfaMember: node.rawPath });
        } else if (node.kind === "rfaFolder" && node.vNode && node.vNode.fullPath) {
            vfsPath = formatBf1942VfsPath({ rfaMember: node.vNode.fullPath });
        } else if (node.fsPath) {
            vfsPath = formatBf1942VfsPath({ absPath: node.fsPath, modRoot, levelDir });
        }
        if (!vfsPath) return;
        await vscode.env.clipboard.writeText(vfsPath);
        vscode.window.setStatusBarMessage(`BF1942: Copied VFS path '${vfsPath}'`, 3500);
    });

    const subExtractToMod = vscode.commands.registerCommand("bf1942.explorerExtractToMod", async (node) => {
        if (!node || node.kind !== "rfaFile" || !node.rfaPath || !node.rawPath) return;
        if (typeof vfsCtrl.readAssetBytes !== "function") {
            vscode.window.showErrorMessage("BF1942: RFA reader is not available.");
            return;
        }
        const { modRoot, levelDir } = getDisplayMeta();
        let destBase = "";
        let targetIsLevel = false;
        if (modRoot && fs.existsSync(modRoot)) {
            destBase = modRoot;
            targetIsLevel = false;
        } else if (levelDir && fs.existsSync(levelDir)) {
            destBase = levelDir;
            targetIsLevel = true;
        } else {
            const picked = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Destination Unpacked Mod / Level Folder"
            });
            if (!picked || picked.length === 0) return;
            destBase = picked[0].fsPath;
        }
        const guardErr = isProtectedDeletePath(destBase);
        if (guardErr) {
            vscode.window.showErrorMessage(`BF1942: ${guardErr}`);
            return;
        }
        const defaultRel = computeExtractRelativePath({ rfaMember: node.rawPath, targetIsLevel });
        const relInput = await vscode.window.showInputBox({
            title: `BF1942: Extract '${path.posix.basename(node.rawPath.replace(/\\/g, "/"))}' to ${path.basename(destBase)}`,
            prompt: "Confirm relative destination path inside your unpacked folder",
            value: defaultRel,
            validateInput: (val) => {
                const check = resolveSafeChildPath(destBase, val);
                return check.ok ? null : check.error;
            }
        });
        if (!relInput) return;
        const resolved = resolveSafeChildPath(destBase, relInput);
        if (!resolved.ok) {
            vscode.window.showErrorMessage(`BF1942: ${resolved.error}`);
            return;
        }
        if (fs.existsSync(resolved.fullPath)) {
            const ow = await vscode.window.showWarningMessage(
                `'${resolved.relPath}' already exists in '${path.basename(destBase)}'. Overwrite it?`,
                { modal: true },
                "Overwrite"
            );
            if (ow !== "Overwrite") return;
        }
        try {
            const bytes = await vfsCtrl.readAssetBytes({ rfaPath: node.rfaPath, rfaMember: node.rawPath });
            if (!bytes || !Buffer.isBuffer(bytes)) {
                vscode.window.showErrorMessage("BF1942: Could not read file bytes from .rfa archive.");
                return;
            }
            fs.mkdirSync(path.dirname(resolved.fullPath), { recursive: true });
            fs.writeFileSync(resolved.fullPath, bytes);
            refresh(false);
            if (isTextMemberPath(resolved.fullPath)) {
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved.fullPath));
                await vscode.window.showTextDocument(doc, { preview: false });
            } else {
                vscode.window.showInformationMessage(`BF1942: Extracted '${resolved.relPath}' (${formatByteSize(bytes.length)}).`);
            }
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942: Extraction failed: ${err && err.message ? err.message : err}`);
        }
    });

    const subActiveEd = vscode.window.onDidChangeActiveTextEditor(() => {
        syncHeaders();
        outlineEmitter.fire();
    });
    const subTextEdit = vscode.workspace.onDidChangeTextDocument((ev) => {
        const active = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (!active || ev.document !== active) return;
        if (outlineRefreshTimer) clearTimeout(outlineRefreshTimer);
        outlineRefreshTimer = setTimeout(() => {
            outlineRefreshTimer = null;
            outlineEmitter.fire();
        }, 200);
    });

    const subCtx = typeof vfsCtrl.onDidChangeContext === "function"
        ? vfsCtrl.onDidChangeContext(() => {
            const { modName, modRoot, levelDir, levelName } = getDisplayMeta();
            const modKey = `${(modName || "").toLowerCase()}::${(modRoot || "").toLowerCase()}`;
            const lvlKey = `${(levelDir ? path.resolve(levelDir).toLowerCase() : "")}::${(levelName || "").toLowerCase()}`;
            if (lastContextModKey && modKey !== lastContextModKey) {
                selectedTarget = null;
            } else if (lvlKey !== "::" && lvlKey !== lastContextLevelKey) {
                selectedTarget = null;
            }
            lastContextModKey = modKey;
            lastContextLevelKey = lvlKey;
            refresh(false);
        })
        : { dispose: () => {} };

    const subModFiles = typeof vfsCtrl.onDidChangeModFiles === "function"
        ? vfsCtrl.onDidChangeModFiles(() => {
            refresh(false);
        })
        : { dispose: () => {} };

    const subAuditDiags = typeof vfsCtrl.onDidChangeAuditDiagnostics === "function"
        ? vfsCtrl.onDidChangeAuditDiagnostics(() => {
            rebuildDiagnosticRollups();
            diagDecoEmitter.fire(undefined);
            modChangeEmitter.fire();
            activeLevelEmitter.fire();
        })
        : { dispose: () => {} };

    context.subscriptions.push(
        modBrowserView, activeLevelView, fileOutlineView,
        modChangeEmitter, activeLevelEmitter, outlineEmitter, diagDecoEmitter,
        subExplorerDiagDeco, subDiagWatcher, subCtx, subModFiles, subAuditDiags, subActiveEd, subTextEdit,
        subSelectTarget, subFilesToggleIssues, subFilesShowAll, subSelectLevel, subRefresh, subReveal, subJumpOutline,
        subActiveLevelCheck, subActiveLevelFilter, subActiveLevelOpenVfs, subActiveLevelRevealFolder, subActiveLevelOpenAudit,
        subExplorerFilterLevel, subExplorerFilterTarget, subExplorerOpenAudit, subOpenNodeVfs, subInspectArchiveLayer, subCheckNode, subRevealFolder,
        subNewFile, subNewFolder, subNewTemplate,
        subDelete, subRename, subDuplicate, subOpenToSide, subCopyVfsPath, subExtractToMod
    );

    return { refresh, revealActiveFile: revealActiveFileCommand };
}

module.exports = {
    resolveSafeChildPath,
    isProtectedDeletePath,
    suggestDuplicateName,
    formatBf1942VfsPath,
    computeExtractRelativePath,
    buildStarterTemplateContent,
    buildVirtualFolderTree,
    listModRootArchives,
    discoverInheritedBaseMods,
    registerModExplorer
};
