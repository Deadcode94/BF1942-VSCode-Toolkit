"use strict";

const { Worker } = require("worker_threads");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { showAuditReportPanel, attachAuditReportPanel } = require("./audit_report");
const { buildUsagesWebviewHtml, formatUsagesMarkdownReport } = require("./usages_panel");
const {
    isIgnoredModWatchPath,
    buildSnapshotKey,
    computeModFingerprint,
    computeValidatorFingerprint,
    diffModFingerprints,
    saveAuditSnapshot,
    loadAuditSnapshot,
    deleteAuditSnapshot
} = require("./audit_snapshot");
const { createConfigPanelController } = require("./config_panel");
const { createMediaPreviewController } = require("./media_preview");
const { createSymbolsBrowserController } = require("./symbols_browser");
const { parseStandardMesh, parseRsMaterials, parseRcmCubemap, parseMaterialManagerDefine, patchRsSubshaderText, patchSmCollisionMatIds } = require("./sm_parser");
const { findParentPcosForAsset } = require("./viewer_3d");
const { parseMaterialManagerVfs, buildMaterialMatrixHtml } = require("./material_matrix");
const {
    KNOWN_GAMEMODE_DIRS,
    parseTerrainCon,
    parseLevelInitMeta,
    parseObjectPlacements,
    buildGamemodeData,
    decodeHeightmapRaw,
    decodeMaterialmapRaw,
    decodeMinimapImage,
    buildLevelMapHtml
} = require("./level_map_viewer");
const { decodeImageToPng } = require("./asset_decoder");
const rfaArchive = require("./rfa_archive");
const {
    mat4IdentityBf,
    mat4LocalBf,
    mat4MulColMajor,
    bfMatrixToWebGl,
    transformPointBf,
    patchConPartTransformText,
    patchConEntryRadiusText,
    buildAssembledEntityHtml
} = require("./entity_assembler_preview");
const backupMgr = require("./backup_manager");

const RFA_URI_SCHEME = "bf1942-rfa";
const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const MAX_REMEMBERED_LEVELS = 200;
const RE_MOD_PROP = /^game\.(?:set)?(customgamename|customgameversion|customgameinfo|addmodpath)\s+(.+)$/i;

// --- Pure Helper Functions (unit-testable without VS Code) ---

/**
 * Detect a numeric BF1942 MaterialManager ID under the cursor on a .con line.
 * Supports ObjectTemplate.setMaterial/setMaterial2/addWorkOnMaterial,
 * MaterialManager.material/materialAttGroup/materialDefGroup/attGroup/defGroup/setCell,
 * and SoldierSound.addMaterialToSound.
 */
function parseMaterialIdHoverToken(lineText, charIndex) {
    if (typeof lineText !== "string" || typeof charIndex !== "number") return null;
    if (/^\s*rem(?:\s|$)/i.test(lineText)) return null;
    const m = /^\s*(ObjectTemplate\.(?:set)?material2?|ObjectTemplate\.addWorkOnMaterial|MaterialManager\.(?:material(?:AttGroup|DefGroup)?|attGroup|defGroup|setCell)|SoldierSound\.addMaterialToSound)\s+(\d+)/i.exec(lineText);
    if (!m) return null;
    const cmdLow = m[1].toLowerCase();
    const numStr = m[2];
    const start = m[0].length - numStr.length;
    const end = m[0].length;
    if (charIndex < start || charIndex > end) return null;
    const matId = parseInt(numStr, 10);
    if (!Number.isInteger(matId) || matId < 0) return null;
    let role = "Material ID";
    if (cmdLow.endsWith("material2")) role = "Splash Damage Material";
    else if (cmdLow.endsWith("addworkonmaterial")) role = "Emitter Trigger Material";
    else if (cmdLow.startsWith("objecttemplate.")) role = "Object / Projectile Material";
    else if (cmdLow.endsWith("attgroup")) role = "Attacker Group ID";
    else if (cmdLow.endsWith("defgroup") || cmdLow.endsWith("setcell")) role = "Defender Group ID";
    else if (cmdLow.startsWith("soldiersound.")) role = "Footstep Sound Material";
    else role = "Material Definition";
    return { matId, start, end, role };
}

function findEntryCaseInsensitive(dirPath, targetName, wantDir) {
    if (!dirPath || !fs.existsSync(dirPath)) return null;
    const wanted = targetName.toLowerCase();
    try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const e of entries) {
            if (e.name.toLowerCase() !== wanted) continue;
            if (wantDir && e.isDirectory()) return path.join(dirPath, e.name);
            if (!wantDir && e.isFile()) return path.join(dirPath, e.name);
        }
    } catch (_err) {
        return null;
    }
    return null;
}


/**
 * Parse Mods/<ModName>/Init.con metadata and game.addModPath cascade in pure Node (~1 ms).
 */
function parseModInitFast(modDir) {
    const folder = path.basename(modDir);
    let name = folder;
    let version = "";
    let info = "";
    const rawModPaths = [];

    const initFile = findEntryCaseInsensitive(modDir, "Init.con", false);
    if (initFile) {
        try {
            const lines = fs.readFileSync(initFile, "utf8").split(/\r?\n/);
            for (const raw of lines) {
                const line = raw.trim();
                if (!line || /^rem\b/i.test(line)) continue;
                const m = RE_MOD_PROP.exec(line);
                if (!m) continue;
                const prop = m[1].toLowerCase();
                const val = m[2].trim().replace(/^"+|"+$/g, "").trim();
                if (prop === "customgamename" && val) {
                    name = val;
                } else if (prop === "customgameversion") {
                    version = val;
                } else if (prop === "customgameinfo") {
                    info = val;
                } else if (prop === "addmodpath" && val) {
                    const parts = val.replace(/\\/g, "/").split("/").filter(Boolean);
                    if (parts.length >= 2 && parts[0].toLowerCase() === "mods") {
                        rawModPaths.push(parts[1]);
                    } else if (parts.length >= 1) {
                        rawModPaths.push(parts[parts.length - 1]);
                    }
                }
            }
        } catch (_err) {
            // Ignore unreadable Init.con
        }
    }

    let archiveCount = 0;
    let levelRfaCount = 0;
    const archDir = findEntryCaseInsensitive(modDir, "Archives", true);
    if (archDir) {
        try {
            archiveCount = fs.readdirSync(archDir, { withFileTypes: true })
                .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".rfa")).length;
        } catch (_err) {
            // ignore
        }
        const bfSub = findEntryCaseInsensitive(archDir, "bf1942", true);
        const lvlDir = bfSub ? findEntryCaseInsensitive(bfSub, "levels", true) : null;
        if (lvlDir) {
            try {
                levelRfaCount = fs.readdirSync(lvlDir, { withFileTypes: true })
                    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".rfa")).length;
            } catch (_err) {
                // ignore
            }
        }
    }

    return { folder, name, version, info, rawModPaths, archiveCount, levelRfaCount };
}

/**
 * Instantly list all installed mods under <gameDir>/Mods/ without opening any .rfa files.
 */
function listInstalledModsFast(gameDir) {
    if (!gameDir) return [];
    const modsDir = findEntryCaseInsensitive(gameDir, "Mods", true);
    if (!modsDir) return [];

    let dirs;
    try {
        dirs = fs.readdirSync(modsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch (_err) {
        return [];
    }

    const actualNameByLower = new Map();
    for (const d of dirs) {
        actualNameByLower.set(d.name.toLowerCase(), d.name);
    }

    const mods = [];
    for (const d of dirs) {
        const modPath = path.join(modsDir, d.name);
        const hasArch = Boolean(findEntryCaseInsensitive(modPath, "Archives", true));
        const hasInit = Boolean(findEntryCaseInsensitive(modPath, "Init.con", false));
        if (!hasArch && !hasInit) continue;

        const meta = parseModInitFast(modPath);
        const cascade = [];
        if (d.name.toLowerCase() === "bf1942") {
            cascade.push(d.name);
        } else if (meta.rawModPaths.length > 0) {
            const seen = new Set();
            for (const mp of [...meta.rawModPaths].reverse()) {
                const k = mp.toLowerCase();
                if (!seen.has(k)) {
                    seen.add(k);
                    cascade.push(actualNameByLower.get(k) || mp);
                }
            }
            if (!seen.has(d.name.toLowerCase())) {
                cascade.push(d.name);
            }
        } else {
            cascade.push(actualNameByLower.get("bf1942") || "bf1942", d.name);
        }

        mods.push({
            folder: meta.folder,
            name: meta.name,
            version: meta.version,
            info: meta.info,
            archiveCount: meta.archiveCount,
            levelRfaCount: meta.levelRfaCount,
            cascade
        });
    }

    mods.sort((a, b) => {
        const aBase = a.folder.toLowerCase() === "bf1942" ? 0 : 1;
        const bBase = b.folder.toLowerCase() === "bf1942" ? 0 : 1;
        if (aBase !== bBase) return aBase - bBase;
        return a.folder.toLowerCase().localeCompare(b.folder.toLowerCase());
    });
    return mods;
}

/**
 * Instantly list grouped level names inside <gameDir>/Mods/<modFolder>/Archives/bf1942/levels/*.rfa
 * (merging base + _00x.rfa patches under one level entry, ~1 ms, zero Python spawn).
 */
function listLevelsInModFast(gameDir, modFolder) {
    if (!gameDir || !modFolder) return [];
    const modsDir = findEntryCaseInsensitive(gameDir, "Mods", true);
    const modDir = modsDir ? findEntryCaseInsensitive(modsDir, modFolder, true) : null;
    const archDir = modDir ? findEntryCaseInsensitive(modDir, "Archives", true) : null;
    const bfDir = archDir ? findEntryCaseInsensitive(archDir, "bf1942", true) : null;
    const lvlDir = bfDir ? findEntryCaseInsensitive(bfDir, "levels", true) : null;
    if (!lvlDir) return [];

    const byKey = new Map();
    const rePatch = /^(.*?)(?:_(\d{1,4}))?$/;
    try {
        for (const e of fs.readdirSync(lvlDir, { withFileTypes: true })) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
            const stem = e.name.slice(0, -4);
            const m = rePatch.exec(stem);
            const baseStem = (m && m[2] !== undefined && m[1]) ? m[1] : stem;
            const key = baseStem.toLowerCase();
            if (!byKey.has(key)) {
                byKey.set(key, { name: baseStem, archives: [] });
            }
            const rec = byKey.get(key);
            if (!(m && m[2] !== undefined && m[1])) {
                rec.name = baseStem; // prefer exact casing of base archive over _00x patch
            }
            rec.archives.push(e.name);
        }
    } catch (_err) {
        return [];
    }

    return Array.from(byKey.values())
        .map((r) => ({ name: r.name, rfaCount: r.archives.length, archives: r.archives.sort() }))
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/**
 * Instantly list unpacked level subfolders (each containing Init.con) inside a directory.
 */
const PARTIAL_LEVEL_DIRS = ["Conquest", "CTF", "TDM", "Coop", "SinglePlayer", "ObjectiveMode", "GameModes"];
const PARTIAL_LEVEL_FILES = [
    "StaticObjects.con",
    "Heightmap.raw",
    "Materialmap.raw",
    "Conquest.con",
    "CTF.con",
    "TDM.con",
    "Coop.con",
    "SinglePlayer.con",
    "ObjectiveMode.con"
];

/**
 * True when `dirPath` looks like an unpacked BF1942 level folder — either a full level
 * (Init.con) or a partial/SSM _001.rfa patch folder (e.g. only Conquest/ObjectSpawnTemplates.con,
 * StaticObjects.con, or Materialmap.raw without Init.con).
 */
function hasPartialLevelMarker(dirPath) {
    for (const d of PARTIAL_LEVEL_DIRS) {
        if (findEntryCaseInsensitive(dirPath, d, true)) return true;
    }
    for (const f of PARTIAL_LEVEL_FILES) {
        if (findEntryCaseInsensitive(dirPath, f, false)) return true;
    }
    return false;
}

function isUnpackedLevelDirFast(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return false;
    if (findEntryCaseInsensitive(dirPath, "Archives", true)) return false;
    if (findEntryCaseInsensitive(dirPath, "materialManagerSettings.con", false) ||
        findEntryCaseInsensitive(dirPath, "damage_system", true)) return false;
    if (findEntryCaseInsensitive(dirPath, "Init.con", false)) return true;
    return hasPartialLevelMarker(dirPath);
}

function listUnpackedLevelsFast(levelsDir) {
    if (!levelsDir || !fs.existsSync(levelsDir)) return [];
    const out = [];
    try {
        for (const e of fs.readdirSync(levelsDir, { withFileTypes: true })) {
            if (!e.isDirectory()) continue;
            const full = path.join(levelsDir, e.name);
            if (isUnpackedLevelDirFast(full)) {
                out.push({ name: e.name, dir: full });
            }
        }
    } catch (_err) {
        return [];
    }
    return out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/**
 * Walk up from a file path to detect an unpacked BF1942 level root directory.
 * Distinguishes level roots (Init.con + Init/GameModes/Objects/Conquest) from Mods/<Mod>/ folders (which have Archives/).
 */
function detectLevelRoot(filePath) {
    if (!filePath || typeof filePath !== "string") return null;
    let cur;
    try {
        const st = fs.statSync(filePath);
        cur = st.isDirectory() ? path.resolve(filePath) : path.dirname(path.resolve(filePath));
    } catch (_err) {
        cur = path.dirname(path.resolve(filePath));
    }

    for (let depth = 0; depth < 7; depth++) {
        // Never mistake Bf1942/Game/ (which contains Init.con + Init/Menu.con + materialManagerSettings.con) for a level!
        const baseLow = path.basename(cur).toLowerCase();
        const parentLow = path.basename(path.dirname(cur)).toLowerCase();
        const isGameRootDir = (baseLow === "game" && parentLow === "bf1942") ||
            Boolean(findEntryCaseInsensitive(cur, "materialManagerSettings.con", false)) ||
            Boolean(findEntryCaseInsensitive(cur, "damage_system", true));
        if (isGameRootDir) {
            const parent = path.dirname(cur);
            if (!parent || parent === cur) break;
            cur = parent;
            continue;
        }
        const hasInitCon = Boolean(findEntryCaseInsensitive(cur, "Init.con", false));
        const hasArchives = Boolean(findEntryCaseInsensitive(cur, "Archives", true));
        if (!hasArchives) {
            if (hasInitCon) {
                const hasLevelMarker = Boolean(
                    findEntryCaseInsensitive(cur, "Init", true) ||
                    findEntryCaseInsensitive(cur, "Objects", true) ||
                    hasPartialLevelMarker(cur)
                );
                if (hasLevelMarker) {
                    return { levelDir: cur, levelName: path.basename(cur) };
                }
            } else if (hasPartialLevelMarker(cur)) {
                // Partial / SSM level patch folder (e.g. only Conquest/ObjectSpawnTemplates.con or Materialmap.raw)
                return { levelDir: cur, levelName: path.basename(cur) };
            }
        }
        const parent = path.dirname(cur);
        if (!parent || parent === cur) break;
        cur = parent;
    }
    return null;
}

const UNPACKED_MOD_SIBLINGS = [
    "bf1942",
    "animations",
    "standardmesh",
    "texture",
    "sound",
    "menu",
    "mods",
    "ai",
    "treemesh"
];

/**
 * Walk up from a file or folder path (and inspect optional src/ child) to detect a canonical
 * unpacked/hybrid BF1942 mod dev root (e.g. GCMod src/ or ApacheThunder BFHeroes/).
 * Requires an 'objects/' directory plus at least one sibling canonical game folder.
 */
function detectUnpackedModRoot(fileOrDirPath) {
    if (!fileOrDirPath || typeof fileOrDirPath !== "string") return null;

    function checkDir(d) {
        if (!d || !fs.existsSync(d)) return null;
        if (!findEntryCaseInsensitive(d, "objects", true)) return null;
        const hasSibling = UNPACKED_MOD_SIBLINGS.some((sib) => Boolean(findEntryCaseInsensitive(d, sib, true)));
        if (!hasSibling) return null;
        // Distinguish from a level folder that merely has Init.con + Objects/ (levels don't have bf1942/ or Mods/ or animations/)
        const hasInitCon = Boolean(findEntryCaseInsensitive(d, "Init.con", false));
        const hasStrongModRoot = Boolean(
            findEntryCaseInsensitive(d, "bf1942", true) ||
            findEntryCaseInsensitive(d, "Mods", true) ||
            findEntryCaseInsensitive(d, "animations", true) ||
            findEntryCaseInsensitive(d, "standardmesh", true)
        );
        if (hasInitCon && !hasStrongModRoot) return null;

        let modName = "";
        let hasModManifest = false;
        const modsDir = findEntryCaseInsensitive(d, "Mods", true);
        if (modsDir) {
            try {
                const subDirs = fs.readdirSync(modsDir, { withFileTypes: true })
                    .filter((e) => e.isDirectory() && e.name.toLowerCase() !== "bf1942")
                    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
                if (subDirs.length > 0) {
                    modName = subDirs[0].name;
                    hasModManifest = true;
                }
            } catch (_err) {
                // ignore
            }
        }
        if (!modName) {
            const base = path.basename(d);
            modName = base.toLowerCase() === "src" ? path.basename(path.dirname(d)) : base;
        }
        return { modRoot: path.resolve(d), modName, hasModManifest };
    }

    let cur;
    try {
        const st = fs.statSync(fileOrDirPath);
        cur = st.isDirectory() ? path.resolve(fileOrDirPath) : path.dirname(path.resolve(fileOrDirPath));
    } catch (_err) {
        cur = path.dirname(path.resolve(fileOrDirPath));
    }

    // Check direct child src/ first if user opened a repo root like BF1942-Galactic-Conquest/
    const directHit = checkDir(cur);
    if (directHit) return directHit;
    const srcSub = findEntryCaseInsensitive(cur, "src", true);
    if (srcSub) {
        const srcHit = checkDir(srcSub);
        if (srcHit) return srcHit;
    }

    // Walk up up to 9 parent directories from an open file inside objects/ or bf1942/levels/...
    let walker = path.dirname(cur);
    for (let depth = 0; depth < 9; depth++) {
        if (!walker || walker === cur) break;
        const hit = checkDir(walker);
        if (hit) return hit;
        const parent = path.dirname(walker);
        if (!parent || parent === walker) break;
        walker = parent;
    }
    return null;
}

/**
 * Infer the owning mod folder (and whether the archive is a level .rfa) from an .rfa path
 * inside `<GameDir>/Mods/<ModName>/Archives/...`.
 */
function detectModFromRfaPath(rfaPath) {
    if (!rfaPath || typeof rfaPath !== "string") return null;
    const norm = rfaPath.replace(/\\/g, "/");
    const m = /(?:^|\/)Mods\/([^/]+)\/Archives\/(.+)$/i.exec(norm);
    if (!m) return null;
    const modName = m[1];
    const relAfterArchives = m[2];
    const isLevelRfa = /^bf1942\/levels\/[^/]+\.rfa$/i.test(relAfterArchives);
    return { modName, isLevelRfa };
}

/**
 * Read optional gitignored local-paths.json from the extension folder for local development convenience.
 */
function loadLocalPathsFallback(extensionPath) {
    if (!extensionPath) return {};
    const lp = path.join(extensionPath, "local-paths.json");
    if (!fs.existsSync(lp)) return {};
    try {
        const data = JSON.parse(fs.readFileSync(lp, "utf8"));
        return data && typeof data === "object" ? data : {};
    } catch (_err) {
        return {};
    }
}

const rfaVirtualRoots = new Map(); // "<layer>/<rfabase>" (lowercased) -> { layer, rfaBase, rfaPath }

function registerRfaVirtualRoot(displayLayer, rfaPath) {
    if (!rfaPath) return;
    const resolved = path.resolve(String(rfaPath));
    const rfaBase = path.basename(resolved);
    let layer = String(displayLayer || "").trim();
    if (!layer) {
        const info = detectModFromRfaPath(resolved);
        layer = info
            ? (info.isLevelRfa ? "LEVEL" : (info.modName.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${info.modName}`))
            : "RFA";
    }
    rfaVirtualRoots.set(`${layer}/${rfaBase}`.toLowerCase(), { layer, rfaBase, rfaPath: resolved });
}

/**
 * Parse the path portion of a bf1942-rfa:// URI:
 *   "/"                                 -> { depth: 0 }
 *   "/BF1942"                           -> { depth: 1, layer: "BF1942" }
 *   "/BF1942/Objects.rfa"               -> { depth: 2, layer: "BF1942", rfaBase: "Objects.rfa", memberPath: "" }
 *   "/BF1942/Objects.rfa/a/b/📦 f.con"  -> { depth: 5, layer: "BF1942", rfaBase: "Objects.rfa", memberPath: "a/b/f.con" }
 */
function parseRfaUriPath(uriPath) {
    const clean = String(uriPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!clean) return { depth: 0, layer: "", rfaBase: "", memberPath: "" };
    const segs = clean.split("/").filter(Boolean);
    if (segs.length === 1) {
        return { depth: 1, layer: segs[0], rfaBase: "", memberPath: "" };
    }
    const layer = segs[0];
    const rfaBase = segs[1];
    if (segs.length === 2) {
        return { depth: 2, layer, rfaBase, memberPath: "" };
    }
    const memberSegs = segs.slice(2);
    // Strip our visual "📦 " prefix if present on the leaf segment
    memberSegs[memberSegs.length - 1] = memberSegs[memberSegs.length - 1].replace(/^📦\s*/, "");
    return {
        depth: segs.length,
        layer,
        rfaBase,
        memberPath: memberSegs.join("/")
    };
}

/**
 * List immediate child directories and files under `dirPrefix` from a Map<lowerPath, rawPath>.
 * Returns sorted [name, isDir] pairs (directories first, then files, case-insensitive).
 */
function listRfaDirectoryFromMembers(membersMap, dirPrefix) {
    if (!membersMap || typeof membersMap.entries !== "function") return [];
    const prefLow = String(dirPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
    const prefSlash = prefLow ? `${prefLow}/` : "";
    const dirs = new Map();
    const files = new Map();

    for (const [normLow, rawPath] of membersMap.entries()) {
        if (prefSlash && !normLow.startsWith(prefSlash)) continue;
        const rawClean = String(rawPath || normLow).replace(/\\/g, "/").replace(/^\/+/, "");
        const rest = prefSlash ? rawClean.slice(prefSlash.length) : rawClean;
        if (!rest) continue;
        const slashIdx = rest.indexOf("/");
        if (slashIdx >= 0) {
            const dirName = rest.slice(0, slashIdx);
            const key = dirName.toLowerCase();
            if (dirName && !dirs.has(key)) dirs.set(key, dirName);
        } else {
            const key = rest.toLowerCase();
            if (!files.has(key)) files.set(key, rest);
        }
    }

    const sortedDirs = [...dirs.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const sortedFiles = [...files.values()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    return [
        ...sortedDirs.map((name) => [name, true]),
        ...sortedFiles.map((name) => [name, false])
    ];
}

/**
 * Encode a .rfa archive + internal member into a bf1942-rfa:// URI string whose path ends in the member filename
 * so VS Code assigns the right BF1942 language mode (.con/.ssc/.rs) automatically.
 */
function buildRfaUriComponents(rfaPath, rfaMember, layer) {
    const resolvedRfa = rfaPath ? path.resolve(String(rfaPath)) : "";
    const cleanMember = String(rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "");
    const rfaBase = path.basename(resolvedRfa);
    const rfaInfo = detectModFromRfaPath(resolvedRfa);
    let displayLayer = layer || "RFA";
    if (rfaInfo) {
        displayLayer = rfaInfo.isLevelRfa
            ? "LEVEL"
            : (rfaInfo.modName.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${rfaInfo.modName}`);
    }
    if (resolvedRfa) registerRfaVirtualRoot(displayLayer, resolvedRfa);
    const memberDir = path.posix.dirname(cleanMember);
    const memberBase = path.posix.basename(cleanMember);
    const taggedMember = memberDir && memberDir !== "."
        ? `${memberDir}/📦 ${memberBase}`
        : `📦 ${memberBase}`;
    const uriPath = `/${displayLayer}/${rfaBase}/${taggedMember}`;
    const params = new URLSearchParams();
    params.set("rfa", resolvedRfa);
    params.set("member", cleanMember);
    params.set("layer", displayLayer);
    return {
        scheme: RFA_URI_SCHEME,
        path: uriPath,
        query: params.toString()
    };
}

/**
 * Strip trailing BF1942 patch suffix (_001, _002, ...) from an .rfa path or filename.
 */
function stripRfaPatchSuffix(rfaPathOrName) {
    const stem = path.basename(String(rfaPathOrName || ""), path.extname(String(rfaPathOrName || "")));
    return stem.replace(/_\d{1,4}$/, "");
}

/**
 * Parse a bf1942-rfa:// URI's query string back into { rfaPath, rfaMember, layer }.
 */
function parseRfaUriQuery(queryString) {
    const params = new URLSearchParams(String(queryString || ""));
    const rfaPath = params.get("rfa") || "";
    const rfaMember = params.get("member") || "";
    const layer = params.get("layer") || "";
    if (rfaPath) registerRfaVirtualRoot(layer, rfaPath);
    if (!rfaPath || !rfaMember) return null;
    return { rfaPath, rfaMember, layer };
}

/**
 * Parse a bf1942-rfa:// vscode.Uri (supports both standard ?rfa=...&member=... URIs
 * and breadcrumb-derived URIs whose path changed to a sibling file without updating query).
 */
function parseRfaUri(uri) {
    if (!uri) return null;
    if (typeof uri === "string") return parseRfaUriQuery(uri);
    const params = new URLSearchParams(String(uri.query || ""));
    const qRfa = params.get("rfa") || "";
    const qMember = params.get("member") || "";
    const qLayer = params.get("layer") || "";
    const pathInfo = parseRfaUriPath(uri.path || "");

    if (qRfa) registerRfaVirtualRoot(qLayer || pathInfo.layer, qRfa);

    let rfaPath = qRfa;
    let layer = qLayer || pathInfo.layer || "";
    if (!rfaPath && pathInfo.layer && pathInfo.rfaBase) {
        const hit = rfaVirtualRoots.get(`${pathInfo.layer}/${pathInfo.rfaBase}`.toLowerCase());
        if (hit) {
            rfaPath = hit.rfaPath;
            layer = hit.layer;
        } else {
            const wantBase = pathInfo.rfaBase.toLowerCase();
            for (const entry of rfaVirtualRoots.values()) {
                if (entry.rfaBase.toLowerCase() === wantBase) {
                    rfaPath = entry.rfaPath;
                    layer = entry.layer;
                    break;
                }
            }
        }
    }

    // Prefer uri.path's member when VS Code breadcrumbs navigated to a sibling file
    let rfaMember = qMember;
    if (pathInfo.memberPath) {
        if (!qMember || qMember.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase() !== pathInfo.memberPath.toLowerCase()) {
            rfaMember = pathInfo.memberPath;
        }
    }
    if (!rfaPath || !rfaMember) return null;
    return { rfaPath, rfaMember, layer };
}

/**
 * Compute a canonical, case- and encoding-insensitive file key for a VS Code URI
 * (file:// or bf1942-rfa://) so audit and live diagnostics never duplicate the same file.
 */
function getCanonicalDiagnosticKey(uri) {
    if (!uri) return "";
    if (uri.scheme === RFA_URI_SCHEME) {
        const parsed = parseRfaUri(uri);
        if (parsed && parsed.rfaPath && parsed.rfaMember) {
            const normRfa = path.resolve(String(parsed.rfaPath)).toLowerCase();
            const normMem = String(parsed.rfaMember).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            return `rfa::${normRfa}::${normMem}`;
        }
    }
    if (uri.scheme === "file" && uri.fsPath) {
        return `file::${path.resolve(String(uri.fsPath)).toLowerCase()}`;
    }
    return `uri::${String(typeof uri.toString === "function" ? uri.toString() : uri).toLowerCase()}`;
}

/**
 * Merge pinned audit diagnostics and live check diagnostics into a single deduplicated
 * array of [uri, diagnostics[]] tuples keyed by canonical file identity.
 * Audit entries take precedence over live entries for the same canonical file; live
 * entries only populate files not currently owned by the pinned audit layer.
 */
function mergeDiagnosticLayers(auditByKey, liveByKey, openRfaUriMap) {
    const merged = new Map();
    if (auditByKey && typeof auditByKey.entries === "function") {
        for (const [canonKey, entry] of auditByKey.entries()) {
            if (!entry || !entry.uri || !Array.isArray(entry.list) || entry.list.length === 0) continue;
            const boundUri = (openRfaUriMap && openRfaUriMap.get(canonKey)) || entry.uri;
            merged.set(canonKey, [boundUri, entry.list]);
        }
    }
    if (liveByKey && typeof liveByKey.entries === "function") {
        for (const [canonKey, entry] of liveByKey.entries()) {
            if (merged.has(canonKey)) continue;
            if (!entry || !entry.uri || !Array.isArray(entry.list) || entry.list.length === 0) continue;
            const boundUri = (openRfaUriMap && openRfaUriMap.get(canonKey)) || entry.uri;
            merged.set(canonKey, [boundUri, entry.list]);
        }
    }
    return Array.from(merged.values());
}

/**
 * Determine whether focusing a bf1942-rfa:// tab from `rfaModName` is allowed to switch
 * the active mod/level context when a manual dev-environment override is pinned.
 * - No override (auto-detect): always allow.
 * - Pinned unpacked mod-root or unpacked level: never let a packed .rfa tab hijack it.
 * - Pinned installed-mod (packed browsing): allow switching cleanly between packed mods
 *   so clicking a bf1942 tab from a bfheroes tab immediately follows that tab's mod & errors.
 */
function shouldRfaTabSwitchContext(override, _rfaModName) {
    if (!override || typeof override !== "object") return true;
    if (override.mode === "mod-root" || override.mode === "level") return false;
    return true;
}

/**
 * Compute adaptive in-memory LRU cache limits based on system RAM so 4 GB / 8 GB
 * machines stay lean while 16 GB+ workstations keep more mods hot simultaneously.
 */
function computeMemoryCacheLimits(totalMemBytes = os.totalmem()) {
    const gib = (Number(totalMemBytes) || 0) / (1024 * 1024 * 1024);
    if (gib > 0 && gib <= 4.5) {
        return {
            tier: "low",
            maxSymbolsEntries: 3,
            maxAuditEntries: 1,
            maxAuditBytes: 6 * 1024 * 1024
        };
    }
    if (gib > 0 && gib <= 8.5) {
        return {
            tier: "medium",
            maxSymbolsEntries: 5,
            maxAuditEntries: 2,
            maxAuditBytes: 10 * 1024 * 1024
        };
    }
    return {
        tier: "high",
        maxSymbolsEntries: 10,
        maxAuditEntries: 4,
        maxAuditBytes: 20 * 1024 * 1024
    };
}

/**
 * Insert an entry into a Map-backed LRU cache constrained by both entry count and
 * cumulative byte budget. Entries larger than `maxTotalBytes` are skipped (not pinned
 * in RAM; they continue to load cleanly from disk when needed).
 */
function putByteBudgetedLru(map, key, entry, maxEntries, maxTotalBytes) {
    if (!map || !key || !entry) return false;
    const entryBytes = Math.max(0, Number(entry.byteSize) || 0);
    if (maxTotalBytes > 0 && entryBytes > maxTotalBytes) {
        map.delete(key);
        return false;
    }
    map.delete(key);
    map.set(key, entry);
    let totalBytes = 0;
    for (const v of map.values()) {
        totalBytes += Math.max(0, Number(v && v.byteSize) || 0);
    }
    while (map.size > Math.max(1, maxEntries) || (maxTotalBytes > 0 && totalBytes > maxTotalBytes && map.size > 0)) {
        const oldestKey = map.keys().next().value;
        const oldestVal = map.get(oldestKey);
        map.delete(oldestKey);
        totalBytes -= Math.max(0, Number(oldestVal && oldestVal.byteSize) || 0);
    }
    return map.has(key);
}

/**
 * Normalize, deduplicate, and LRU-prune a list of recent unpacked mod folders.
 */
function pruneRecentModRoots(rawList, maxEntries = 8) {
    const src = Array.isArray(rawList) ? rawList : [];
    const byKey = new Map();
    for (const item of src) {
        if (!item || typeof item !== "object" || !item.modRoot) continue;
        const resolved = path.resolve(String(item.modRoot));
        const key = resolved.toLowerCase();
        const ts = Number(item.ts) || 0;
        const modName = String(item.modName || path.basename(resolved));
        const prev = byKey.get(key);
        if (!prev || ts >= prev.ts) {
            byKey.set(key, { modRoot: resolved, modName, ts });
        }
    }
    return Array.from(byKey.values())
        .sort((a, b) => (b.ts - a.ts) || a.modName.toLowerCase().localeCompare(b.modName.toLowerCase()))
        .slice(0, Math.max(1, maxEntries));
}

/**
 * Filter merged [uri, Diagnostic[]] entries before publishing to VS Code's bottom Problems panel.
 * - "visibleEditors": keep only files currently visible in editor tabs (including side-by-side splits).
 * - "activeLevel": keep files matching activeLevelMatcher plus any currently visible editor files.
 * - "all": publish all entries.
 */
function filterPublishedDiagnostics(entries, opts = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const mode = String(opts.mode || "visibleEditors");
    if (mode === "all") return list;
    const visKeys = opts.visibleCanonicalKeys instanceof Set ? opts.visibleCanonicalKeys : new Set();
    const getKey = typeof opts.getKey === "function" ? opts.getKey : getCanonicalDiagnosticKey;
    const lvlMatch = typeof opts.activeLevelMatcher === "function" ? opts.activeLevelMatcher : null;
    const out = [];
    for (const pair of list) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [uri] = pair;
        const ck = getKey(uri);
        if (ck && visKeys.has(ck)) {
            out.push(pair);
            continue;
        }
        if (mode === "activeLevel" && lvlMatch && lvlMatch(uri)) {
            out.push(pair);
        }
    }
    return out;
}

/**
 * Determine which VS Code ViewColumn to open a referenced file, inspector jump, or inline preview in.
 * - "active": always open in ViewColumn.Active (never auto-splits).
 * - "beside": always open in ViewColumn.Beside (auto-splits if 1 group exists).
 * - "auto" (default): if 2+ editor groups already exist, reuse the other existing group so splits
 *   stay visible without spawning a 3rd column; if only 1 group exists, stay in ViewColumn.Active.
 */
function resolveOpenViewColumn(mode, tabGroupColumns, activeColumn, ViewColumn) {
    const m = String(mode || "auto").toLowerCase();
    const VC = ViewColumn || { Active: -1, Beside: -2 };
    if (m === "active") return VC.Active;
    if (m === "beside") return VC.Beside;
    const cols = Array.isArray(tabGroupColumns)
        ? tabGroupColumns.filter((c) => typeof c === "number" && c > 0)
        : [];
    if (cols.length >= 2) {
        const other = cols.find((c) => c !== activeColumn);
        if (typeof other === "number") return other;
        return VC.Beside;
    }
    return VC.Active;
}

/**
 * Build trusted hover Markdown for an external BF1942 symbol with directly clickable
 * definition links and a clickable "Referenced in N location(s)" action (no Ctrl+Click / Shift+F12 required).
 */
function buildSymbolHoverMarkdown(hit) {
    if (!hit || !Array.isArray(hit.locs) || hit.locs.length === 0) return null;
    const kindLabel = String(hit.kind || "symbol").replace(/_/g, " ");
    const header = hit.type
        ? `**${hit.name}** (\`${hit.type}\`)`
        : `**${hit.name}** (${kindLabel})`;
    const makeOpenArg = (loc) => encodeURIComponent(JSON.stringify({
        absPath: loc.absPath || "",
        rfaPath: loc.rfaPath || "",
        rfaMember: loc.rfaMember || "",
        layer: loc.layer || "RFA",
        line: loc.line || 1
    }));
    const lines = hit.locs.slice(0, 5).map((loc) => {
        const where = loc.rfaMember
            ? `${path.basename(loc.rfaPath)} :: ${loc.rfaMember}`
            : loc.absPath;
        return `- **[${loc.layer}]** [${where}:${loc.line}](command:bf1942.openRfaLink?${makeOpenArg(loc)}) (\`${loc.action}\`)`;
    });
    const actions = [];
    actions.push(`[$(go-to-file) Go to Definition](command:bf1942.openRfaLink?${makeOpenArg(hit.locs[0])})`);
    const refCount = Array.isArray(hit.refs) ? hit.refs.length : 0;
    if (refCount > 0) {
        const refsArg = encodeURIComponent(JSON.stringify({
            name: hit.name,
            kind: hit.kind || "object_templates"
        }));
        actions.push(`[$(references) Referenced in ${refCount} location${refCount === 1 ? "" : "s"}](command:bf1942.showSymbolRefs?${refsArg})`);
    }
    if (hit.kind === "object_templates") {
        const usagesArg = encodeURIComponent(JSON.stringify(hit.name));
        actions.push(`[$(search) Find All Usages Across Mod](command:bf1942.findTemplateUsages?${usagesArg})`);
    }
    return {
        markdown: `${header}\n\n${lines.join("\n")}\n\n${actions.join(" · ")}`,
        trusted: true
    };
}

/**
 * Map a normalized BF1942 VFS relative path (e.g. "objects/vehicles/land/willy/objects.con"
 * or "bf1942/levels/el_alamein/init.con") to the archive directory & stem where it lives
 * inside a mod's Archives/ folder.
 */
function inferArchiveFamilyFromVfsPath(relVfsPath) {
    const norm = String(relVfsPath || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    if (!norm) return null;
    const lvlMatch = norm.match(/^bf1942\/levels\/([^/]+)\/(.+)$/);
    if (lvlMatch) {
        return {
            kind: "level",
            subdir: path.join("bf1942", "levels"),
            stem: lvlMatch[1],
            memberPath: norm,
            localPath: lvlMatch[2]
        };
    }
    if (norm.startsWith("bf1942/game/") || norm.startsWith("game/")) {
        return {
            kind: "archive",
            subdir: "",
            stem: "game",
            memberPath: norm.startsWith("bf1942/") ? norm : `bf1942/${norm}`
        };
    }
    const seg = norm.split("/")[0];
    const known = new Set(["objects", "standardmesh", "treemesh", "texture", "sound", "menu", "fonts", "animations", "ai", "bf1942"]);
    if (known.has(seg)) {
        return {
            kind: "archive",
            subdir: "",
            stem: seg === "bf1942" ? "game" : seg,
            memberPath: norm
        };
    }
    return null;
}

/**
 * Filter and sort a directory's .rfa filenames for a given archive stem (e.g. "objects"
 * or "el_alamein") in descending Refractor 1 patch priority (_002 > _001 > base).
 */
function sortRfaStackDescending(fileNames, wantedStem) {
    const stemLow = String(wantedStem || "").toLowerCase();
    if (!stemLow || !Array.isArray(fileNames)) return [];
    const matched = [];
    for (const name of fileNames) {
        if (typeof name !== "string" || !name.toLowerCase().endsWith(".rfa")) continue;
        const base = name.slice(0, -4).toLowerCase();
        if (base === stemLow) {
            matched.push({ name, patchNum: -1 });
        } else if (base.startsWith(`${stemLow}_`)) {
            const suffix = base.slice(stemLow.length + 1);
            if (/^\d+$/.test(suffix)) {
                matched.push({ name, patchNum: parseInt(suffix, 10) });
            }
        }
    }
    matched.sort((a, b) => b.patchNum - a.patchNum);
    return matched.map((m) => m.name);
}

/**
 * True when runCheck() was invoked with an explicit mod/folder/level target in `options`
 * (e.g. switching mods in the Mod Selector) and must NOT fall back to the active editor tab.
 */
function hasExplicitRunCheckTarget(options) {
    return Boolean(
        options && (
            options.modRootPath ||
            options.levelDir ||
            options.forceSymbolsMod ||
            options.levelRfaPath ||
            options.levelName
        )
    );
}

/**
 * Build a case- and path-normalized symbols cache key shared identically across
 * runCheck(), handleActiveDocument(), initializeWorkspaceContext(), and ensureSymbolsForDocument().
 */
function buildNormalizedSymbolsKey({
    modRoot = "",
    modName = "bf1942",
    levelName = "",
    levelRfa = "",
    rfaMember = null,
    levelDir = "",
    standaloneFile = ""
} = {}) {
    const rootTag = modRoot
        ? `MODROOT::${path.resolve(String(modRoot)).toLowerCase()}`
        : String(modName || "bf1942").toLowerCase();
    if (levelName) return `${rootTag}::LEVEL_RFA::${String(levelName).toLowerCase()}`;
    if (levelRfa) return `${rootTag}::RFA::${path.resolve(String(levelRfa)).toLowerCase()}`;
    if (rfaMember && rfaMember.rfaPath && rfaMember.rfaMember) {
        const normRfa = path.resolve(String(rfaMember.rfaPath)).toLowerCase();
        const normMem = String(rfaMember.rfaMember).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
        return `${rootTag}::RFA_MEM::${normRfa}::${normMem}`;
    }
    if (levelDir) return `${rootTag}::${path.resolve(String(levelDir)).toLowerCase()}`;
    if (standaloneFile) return `${rootTag}::FILE::${path.resolve(String(standaloneFile)).toLowerCase()}`;
    return `${rootTag}::`;
}

/**
 * Find Markdown RFA references on a single line so our Markdown DocumentLinkProvider
 * can open them via bf1942.openRfaLink without colliding with VS Code's built-in Markdown link handler.
 * Supports both:
 *  1. Clean format: `path/file.con:12` ... <!-- bf1942-rfa:?rfa=...&member=...&layer=...#L12 -->
 *  2. Legacy format: [path/file.con:12](bf1942-rfa:...)
 */
function findRfaMarkdownLinks(lineText) {
    const text = String(lineText || "");
    const results = [];

    // 1. Clean comment-backed format (zero collision with VS Code's built-in Markdown link provider)
    const commentMatch = /<!--\s*bf1942-rfa:\?([^\s#]+)(?:#L(\d+))?\s*-->/i.exec(text);
    if (commentMatch) {
        const parsed = parseRfaUriQuery(commentMatch[1]);
        if (parsed) {
            const line = commentMatch[2] ? Math.max(1, parseInt(commentMatch[2], 10)) : 1;
            // Attach clickable range to the backticked `file:line` token (e.g. `objects/.../Objects.con:12`)
            const reCodeLoc = /`([^`\r\n]+:\d+)`/g;
            let cm;
            while ((cm = reCodeLoc.exec(text)) !== null) {
                if (cm.index >= commentMatch.index) break;
                results.push({
                    labelStart: cm.index + 1,
                    labelEnd: cm.index + 1 + cm[1].length,
                    rfaPath: parsed.rfaPath,
                    rfaMember: parsed.rfaMember,
                    layer: parsed.layer || "LEVEL",
                    line
                });
                break;
            }
        }
    }

    // 2. Legacy Markdown link format: [label](bf1942-rfa:...)
    const reLegacy = /\[([^\]]+)\]\((bf1942-rfa:[^)\s]+)\)/gi;
    let m;
    while ((m = reLegacy.exec(text)) !== null) {
        const rawUrl = m[2];
        const hashIdx = rawUrl.indexOf("#");
        const beforeHash = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
        const fragment = hashIdx >= 0 ? rawUrl.slice(hashIdx + 1) : "";
        const qIdx = beforeHash.indexOf("?");
        if (qIdx < 0) continue;
        const parsed = parseRfaUriQuery(beforeHash.slice(qIdx + 1));
        if (!parsed) continue;
        const lineMatch = /^L(\d+)/i.exec(fragment);
        const line = lineMatch ? Math.max(1, parseInt(lineMatch[1], 10)) : 1;
        const labelStart = m.index + 1;
        const labelEnd = labelStart + m[1].length;
        results.push({
            labelStart,
            labelEnd,
            rfaPath: parsed.rfaPath,
            rfaMember: parsed.rfaMember,
            layer: parsed.layer || "LEVEL",
            line
        });
    }
    return results;
}

/**
 * Unpack a compact location tuple [layer, line, action, absPath, rfaIdx, rfaMember] using symbols.rfa_table.
 */
function parseConTextIntoSymbolOverlay(text, absPath, layer, objOut, geomOut) {
    const lines = String(text || "").split(/\r?\n/);
    let inBlockRem = false;
    let curObj = null;
    let curGeom = null;
    let lastAddEntry = null;
    const parseVec3 = (s) => {
        const parts = String(s || "").trim().split("/").map((v) => parseFloat(v));
        if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) return parts;
        return null;
    };
    const ensureObj = (name, typeName, lineNo, action) => {
        const k = name.toLowerCase();
        if (!objOut[k]) {
            objOut[k] = { n: name, t: typeName || "ObjectTemplate", g: [], c: [], l: [], er: 0 };
        } else {
            objOut[k] = {
                n: objOut[k].n || name,
                t: (typeName && (!objOut[k].t || objOut[k].t === "ObjectTemplate")) ? typeName : (objOut[k].t || typeName || "ObjectTemplate"),
                g: Array.isArray(objOut[k].g) ? objOut[k].g.slice() : [],
                c: Array.isArray(objOut[k].c) ? objOut[k].c.map((x) => Array.isArray(x) ? x.slice() : x) : [],
                l: Array.isArray(objOut[k].l) ? objOut[k].l.slice() : [],
                er: Number(objOut[k].er) || 0
            };
        }
        if (absPath) {
            objOut[k].l.push([layer || "LEVEL", lineNo, action, absPath, -1, ""]);
        }
        return objOut[k];
    };
    const ensureGeom = (name, typeName, lineNo, action) => {
        const k = name.toLowerCase();
        if (!geomOut[k]) {
            geomOut[k] = { n: name, t: typeName || "StandardMesh", m: [], l: [] };
        } else {
            geomOut[k] = {
                n: geomOut[k].n || name,
                t: typeName || geomOut[k].t || "StandardMesh",
                m: Array.isArray(geomOut[k].m) ? geomOut[k].m.slice() : [],
                l: Array.isArray(geomOut[k].l) ? geomOut[k].l.slice() : []
            };
        }
        if (absPath) {
            geomOut[k].l.push([layer || "LEVEL", lineNo, action, absPath, -1, ""]);
        }
        return geomOut[k];
    };

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        if (inBlockRem) {
            if (/^endrem\b/i.test(raw)) inBlockRem = false;
            continue;
        }
        if (/^beginrem\b/i.test(raw)) { inBlockRem = true; continue; }
        if (/^rem(?:\s|$)/i.test(raw)) continue;

        let m;
        if ((m = /^ObjectTemplate\.create\s+(\S+)\s+(\S+)/i.exec(raw))) {
            curGeom = null;
            lastAddEntry = null;
            curObj = ensureObj(m[2], m[1], i + 1, "create");
            continue;
        }
        if ((m = /^ObjectTemplate\.active\s+(\S+)/i.exec(raw))) {
            curGeom = null;
            lastAddEntry = null;
            curObj = ensureObj(m[1], "", i + 1, "active");
            continue;
        }
        if ((m = /^GeometryTemplate\.create\s+(\S+)\s+(\S+)/i.exec(raw))) {
            curObj = null;
            lastAddEntry = null;
            curGeom = ensureGeom(m[2], m[1], i + 1, "create");
            continue;
        }
        if ((m = /^GeometryTemplate\.(?:active|setActive)\s+(\S+)/i.exec(raw))) {
            curObj = null;
            lastAddEntry = null;
            curGeom = ensureGeom(m[1], "", i + 1, "active");
            continue;
        }
        if (curObj) {
            if ((m = /^ObjectTemplate\.(?:set)?geometry\s+(\S+)/i.exec(raw))) {
                const gk = m[1].replace(/^["']+|["']+$/g, "").toLowerCase();
                if (gk && !curObj.g.includes(gk)) curObj.g.push(gk);
                continue;
            }
            if ((m = /^ObjectTemplate\.addTemplate\s+(\S+)/i.exec(raw))) {
                const ck = m[1].replace(/^["']+|["']+$/g, "").toLowerCase();
                if (ck) {
                    lastAddEntry = [ck, "addTemplate", [0, 0, 0], [0, 0, 0]];
                    curObj.c.push(lastAddEntry);
                }
                continue;
            }
            if ((m = /^ObjectTemplate\.addArmorEffect\s+\S+\s+(\S+)(?:\s+(\S+))?/i.exec(raw))) {
                const ck = m[1].replace(/^["']+|["']+$/g, "").toLowerCase();
                const pos = m[2] ? (parseVec3(m[2]) || [0, 0, 0]) : [0, 0, 0];
                if (ck) {
                    curObj.c.push([ck, "addArmorEffect", pos, [0, 0, 0]]);
                }
                continue;
            }
            if (lastAddEntry && (m = /^ObjectTemplate\.setPosition\s+(\S+)/i.exec(raw))) {
                const v = parseVec3(m[1]);
                if (v) lastAddEntry[2] = v;
                continue;
            }
            if (lastAddEntry && (m = /^ObjectTemplate\.setRotation\s+(\S+)/i.exec(raw))) {
                const v = parseVec3(m[1]);
                if (v) lastAddEntry[3] = v;
                continue;
            }
            if ((m = /^ObjectTemplate\.setEntryRadius\s+(\S+)/i.exec(raw))) {
                const r = parseFloat(m[1]);
                if (Number.isFinite(r) && r > 0) curObj.er = r;
                continue;
            }
        }
        if (curGeom) {
            if ((m = /^GeometryTemplate\.(?:set)?file\s+(.+)$/i.exec(raw))) {
                const mf = m[1].trim().replace(/^["']+|["']+$/g, "").split(/\s+/)[0];
                if (mf && !curGeom.m.includes(mf)) curGeom.m.push(mf);
                continue;
            }
        }
    }
}

/**
 * Build a non-mutating symbol overlay by scanning the active script and sibling .con/.inc files
 * in the same folder. Allows 3D Assembly & Entity Inspection to work even on unreferenced or
 * work-in-progress entity folders (e.g. orphaned level Objects/<Entity>/ folders).
 */
function buildLocalFolderSymbolsOverlay(doc, baseSymbols) {
    if (!baseSymbols || !doc) return baseSymbols;
    const objOut = Object.assign({}, baseSymbols.object_templates || {});
    const geomOut = Object.assign({}, baseSymbols.geometry_templates || {});
    let addedAny = false;
    const parsedPaths = new Set();

    const scanText = (text, absPath, layer) => {
        if (!text) return;
        parseConTextIntoSymbolOverlay(text, absPath, layer, objOut, geomOut);
        addedAny = true;
    };

    if (doc.uri && doc.uri.scheme === "file" && doc.uri.fsPath) {
        const docPath = path.resolve(doc.uri.fsPath);
        parsedPaths.add(docPath.toLowerCase());
        scanText(typeof doc.getText === "function" ? doc.getText() : "", docPath, "LEVEL");
        const dir = path.dirname(docPath);
        try {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            let scanned = 0;
            for (const e of entries) {
                if (scanned >= 24) break;
                if (!e.isFile() || !/\.(?:con|inc)$/i.test(e.name)) continue;
                const full = path.resolve(dir, e.name);
                if (parsedPaths.has(full.toLowerCase())) continue;
                parsedPaths.add(full.toLowerCase());
                try {
                    const st = fs.statSync(full);
                    if (st.size > 262144) continue;
                    scanText(fs.readFileSync(full, "utf8"), full, "LEVEL");
                    scanned++;
                } catch (_err) { /* ignore unreadable sibling */ }
            }
        } catch (_err) { /* ignore unreadable dir */ }
    } else if (typeof doc.getText === "function") {
        scanText(doc.getText(), "", "LEVEL");
    }

    if (!addedAny) return baseSymbols;
    return Object.assign({}, baseSymbols, {
        object_templates: objOut,
        geometry_templates: geomOut
    });
}

function unpackSymbolLocation(symbols, tuple) {
    if (!Array.isArray(tuple) || tuple.length < 6) return null;
    const [layer, line, action, absPath, rfaIdx, rfaMember] = tuple;
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];
    const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
    return {
        layer: layer || "",
        line: typeof line === "number" ? line : 1,
        action: action || "create",
        absPath: absPath || "",
        rfaPath,
        rfaMember: rfaMember || ""
    };
}

/**
 * Instant O(1) lookup of an external ObjectTemplate or GeometryTemplate type from loaded VFS symbols.
 */
function lookupExternalTemplateType(symbols, templateKind, templateName) {
    if (!symbols || !templateName) return null;
    const key = String(templateName).toLowerCase();
    const kindLower = String(templateKind || "").toLowerCase();
    if (kindLower === "objecttemplate" && symbols.object_templates && symbols.object_templates[key]) {
        return symbols.object_templates[key].t || null;
    }
    if (kindLower === "geometrytemplate" && symbols.geometry_templates && symbols.geometry_templates[key]) {
        return symbols.geometry_templates[key].t || null;
    }
    return null;
}


/**
 * Unpack a compact reference tuple [line, absPath, rfaIdx, rfaMember] using symbols.rfa_table.
 */
function unpackSymbolReference(symbols, tuple) {
    if (!Array.isArray(tuple) || tuple.length < 4) return null;
    const [line, absPath, rfaIdx, rfaMember] = tuple;
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];
    const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
    return {
        layer: rfaPath ? "RFA" : "LEVEL",
        line: typeof line === "number" ? line : 1,
        action: "ref",
        absPath: absPath || "",
        rfaPath,
        rfaMember: rfaMember || ""
    };
}

/**
 * Given a .con/.inc line and cursor position, find external VFS symbol definitions and references
 * for Ctrl+Click / F12 / Shift+F12 (works on both create definitions and usages).
 */
function findExternalSymbolLocations(symbols, lineText, charIndex) {
    if (!symbols || !lineText || /^\s*rem\b/i.test(lineText)) return null;

    const rules = [
        { re: /^\s*ObjectTemplate\.create\s+\S+\s+(\S+)/i, reg: "object_templates", group: 1, isCreate: true },
        { re: /^\s*ObjectTemplate\.(?:active|addTemplate|(?:set)?Template|(?:set)?ProjectileTemplate)\s+(\S+)/i, reg: "object_templates", group: 1 },
        { re: /^\s*ObjectTemplate\.(?:setObjectTemplate|addArmorEffect)\s+\S+\s+(\S+)/i, reg: "object_templates", group: 1 },
        { re: /^\s*MaterialManager\.setEffectTemplate\s+(\S+)/i, reg: "object_templates", group: 1 },
        { re: /^\s*MaterialManager\.setCell\s+\S+\s+\S+\s+(\S+)/i, reg: "object_templates", group: 1 },
        { re: /^\s*game\.setKit\s+\S+\s+\S+\s+(\S+)/i, reg: "object_templates", group: 1 },
        { re: /^\s*Object\.create\s+(\S+)/i, reg: "object_templates", group: 1 },
        { re: /^\s*GeometryTemplate\.create\s+\S+\s+(\S+)/i, reg: "geometry_templates", group: 1, isCreate: true },
        { re: /^\s*GeometryTemplate\.active\s+(\S+)/i, reg: "geometry_templates", group: 1 },
        { re: /^\s*ObjectTemplate\.(?:set)?Geometry\s+(\S+)/i, reg: "geometry_templates", group: 1 },
        { re: /^\s*ObjectTemplate\.setTeamGeometry\s+\S+\s+(\S+)/i, reg: "geometry_templates", group: 1 },
        { re: /^\s*NetworkableInfo\.createNewInfo\s+(\S+)/i, reg: "networkable_infos", group: 1, isCreate: true },
        { re: /^\s*ObjectTemplate\.(?:set)?NetworkableInfo\s+(\S+)/i, reg: "networkable_infos", group: 1 },
        { re: /^\s*LodSelectorTemplate\.create\s+\S+\s+(\S+)/i, reg: "lod_selectors", group: 1, isCreate: true },
        { re: /^\s*ObjectTemplate\.(?:set)?LodSelector\s+(\S+)/i, reg: "lod_selectors", group: 1 },
        { re: /^\s*aiTemplate\.create\s+(\S+)/i, reg: "ai_templates", group: 1, isCreate: true },
        { re: /^\s*ObjectTemplate\.(?:set)?AiTemplate\s+(\S+)/i, reg: "ai_templates", group: 1 },
        { re: /^\s*aiTemplatePlugIn\.create\s+\S+\s+(\S+)/i, reg: "ai_plugins", group: 1, isCreate: true },
        { re: /^\s*aiTemplate\.addPlugIn\s+(\S+)/i, reg: "ai_plugins", group: 1 },
        { re: /^\s*aiStrategy\.create(?:Constant|Homogenous|Heterogeneous|Area)Condition\s+(\S+)/i, reg: "ai_strategies", group: 1, isCreate: true },
        { re: /^\s*aiStrategy\.create(?:Prerequisite|Strategy)\s+(\S+)/i, reg: "ai_strategies", group: 1, isCreate: true },
        { re: /^\s*aiSettings\.createBehaviourModifiers\s+(\S+)/i, reg: "ai_strategies", group: 1, isCreate: true },
        { re: /^\s*aiStrategy\.(?:addCondition|setPrerequisite|setActiveCondition|setActivePrerequisite|setActiveStrategy|addRequiredPrecedingStrategy|addProhibitedPrecedingStrategy|forceStrategy)\s+(\S+)/i, reg: "ai_strategies", group: 1 },
        { re: /^\s*ai\.addSAIStrategy\s+\S+\s+(\S+)/i, reg: "ai_strategies", group: 1 },
        { re: /^\s*aiSettings\.(?:setBasicBotWeights|activeBehaviourModifiers)\s+(\S+)/i, reg: "ai_strategies", group: 1 }
    ];

    for (const rule of rules) {
        const m = rule.re.exec(lineText);
        if (!m) continue;
        const tok = m[rule.group];
        if (!tok) continue;
        const start = lineText.lastIndexOf(tok, m.index + m[0].length);
        if (charIndex < start || charIndex > start + tok.length) continue;

        const registry = symbols[rule.reg];
        const keyLower = tok.toLowerCase();
        const rec = registry && registry[keyLower];
        if (!rec) {
            // Support ObjectTemplate.addTemplate <Base> + setRandomGeometries <N> -> <Base>1..<Base>N
            if (rule.reg === "object_templates" && registry && registry[`${keyLower}1`]) {
                const locs = [];
                const refs = [];
                let firstType = null;
                for (let i = 1; i <= 64; i++) {
                    const variant = registry[`${keyLower}${i}`];
                    if (!variant) break;
                    if (!firstType && variant.t) firstType = variant.t;
                    if (Array.isArray(variant.l)) {
                        for (const t of variant.l) {
                            const u = unpackSymbolLocation(symbols, t);
                            if (u) locs.push(u);
                        }
                    }
                    if (Array.isArray(variant.r)) {
                        for (const t of variant.r) {
                            const u = unpackSymbolReference(symbols, t);
                            if (u) refs.push(u);
                        }
                    }
                }
                if (locs.length > 0) {
                    return {
                        kind: rule.reg,
                        name: `${tok}1..${locs.length}`,
                        type: firstType,
                        isCreate: false,
                        start,
                        end: start + tok.length,
                        locs,
                        refs
                    };
                }
            }
            return null;
        }
        const locs = Array.isArray(rec.l) ? rec.l.map((t) => unpackSymbolLocation(symbols, t)).filter(Boolean) : [];
        const refs = Array.isArray(rec.r) ? rec.r.map((t) => unpackSymbolReference(symbols, t)).filter(Boolean) : [];
        if (locs.length === 0 && refs.length === 0) return null;
        return {
            kind: rule.reg,
            name: rec.n,
            type: rec.t || null,
            isCreate: Boolean(rule.isCreate),
            start,
            end: start + tok.length,
            locs,
            refs
        };
    }

    return null;
}


/**
 * Resolve a binary BF1942 asset reference on a .con line (mesh, skeleton, texture, icon, audio)
 * against symbols.vfs_assets / symbols.vfs_files so Hover can show its exact VFS layer & path
 * plus a one-click "Reveal in File Explorer" or "Open Archive in RFA Inspector" action.
 */
/**
 * Resolve a loose Bink (.bik) video texture on disk relative to the BF1942 install root.
 * Verified in BF1942_r.exe (TextureHandlerBink / FUN_00700ba0): Bink textures bypass the
 * .rfa VFS and call BinkOpen(path, 0) directly on the OS filesystem relative to the game root,
 * with extensionless paths automatically probing ".bik" via TextureManager::loadTexture.
 */
function resolveLooseBinkTexturePath(normPath, ctxInfo = {}) {
    if (!normPath) return null;
    const cleaned = String(normPath).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleaned) return null;
    const gameInstallPath = ctxInfo.gameInstallPath || "";
    const currentModRoot = ctxInfo.currentModRoot || "";
    const activeMod = ctxInfo.activeMod || "";
    if (!gameInstallPath && !currentModRoot) return null;

    const candidates = [];
    if (/\.bik$/i.test(cleaned)) {
        candidates.push(cleaned);
    } else {
        const noExt = cleaned.replace(/\.(?:dds|tga|rcm|bmp|rtx)$/i, "");
        candidates.push(`${noExt}.bik`);
    }

    const resolveSegments = (baseDir, relPath) => {
        const parts = relPath.split("/").filter(Boolean);
        let cur = baseDir;
        for (let i = 0; i < parts.length; i++) {
            const hit = findEntryCaseInsensitive(cur, parts[i], i < parts.length - 1);
            if (!hit) return null;
            cur = hit;
        }
        return cur;
    };

    for (const cand of candidates) {
        const lowCand = cand.toLowerCase();
        // Check active unpacked dev mod root first when path targets Mods/<activeMod>/...
        if (currentModRoot && activeMod) {
            const modPrefix = `mods/${activeMod.toLowerCase()}/`;
            if (lowCand.startsWith(modPrefix)) {
                const sub = cand.slice(modPrefix.length);
                const hit = resolveSegments(currentModRoot, sub);
                if (hit) {
                    return {
                        relPath: lowCand,
                        layer: `MOD_DEV:${activeMod}`,
                        absPath: hit,
                        isBinkVideo: true,
                        isMusicPathBlocked: /(?:^|\/)music\//i.test(lowCand)
                    };
                }
            }
        }
        // Check BF1942 game install root directly (exact BinkOpen working-directory behavior)
        if (gameInstallPath) {
            const hit = resolveSegments(gameInstallPath, cand);
            if (hit) {
                const relFromGame = path.relative(gameInstallPath, hit).replace(/\\/g, "/");
                const mMod = /^mods\/([^/]+)\//i.exec(relFromGame);
                let layer = "GAME";
                if (mMod) {
                    layer = mMod[1].toLowerCase() === "bf1942" ? "BF1942" : `MOD:${mMod[1]}`;
                }
                return {
                    relPath: lowCand,
                    layer,
                    absPath: hit,
                    isBinkVideo: true,
                    isMusicPathBlocked: /(?:^|\/)music\//i.test(lowCand)
                };
            }
        }
    }
    return null;
}

function findExternalAssetLocation(symbols, lineText, charIndex, ctxInfo = {}) {
    if (!lineText || /^\s*rem\b/i.test(lineText)) return null;
    const assets = (symbols && symbols.vfs_assets) || {};
    const textFiles = (symbols && symbols.vfs_files) || {};
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];

    const rules = [
        { re: /^(\s*GeometryTemplate\.(?:set)?file\s+)("[^"]+"|\S+)/i, kind: "mesh" },
        { re: /^(\s*GeometryTemplate\.(?:set)?materialMap\s+)("[^"]+"|\S+)/i, kind: "raw" },
        { re: /^(\s*GeometryTemplate\.setSkin\s+)("[^"]+"|\S+)/i, kind: "skin" },
        { re: /^(\s*ObjectTemplate\.createSkeleton\s+)("[^"]+"|\S+)/i, kind: "skeleton" },
        { re: /^(\s*AnimationStateMachine\.addAnimation\s+)("[^"]+"|\S+)/i, kind: "animation" },
        { re: /^(\s*ObjectTemplate\.setKitIcon\s+\S+\s+)("[^"]+"|\S+)/i, kind: "menuTexture" },
        { re: /^(\s*ObjectTemplate\.addWeaponIcon\s+)("[^"]+"|\S+)/i, kind: "menuTexture" },
        {
            re: /^(\s*ObjectTemplate\.(?:set)?(?:VehicleIcon|MiniMapIcon|AmmoBar|AmmoBarFill|AmmoIcon|PrimaryAmmoIcon|SecondaryAmmoIcon|HealthBarIcon|HealthBarFullIcon|ControlPointIcon|TicketIcon|TeamFlagIcon|ScopeIcon|SightIcon|CrossHairIcon|SoldierStandingIcon|SoldierCrouchIcon|SoldierProneIcon)\s+)("[^"]+"|\S+)/i,
            kind: "menuTexture"
        },
        { re: /^(\s*SpawnPointManager\.groupIcon\s+)("[^"]+"|\S+)/i, kind: "menuTexture" },
        { re: /^(\s*game\.(?:(?:set)?(?:LoadPicture|ServerInfoIcon)|addModServerInfoIcon)\s+)("[^"]+"|\S+)/i, kind: "menuTexture" },
        { re: /^(\s*game\.(?:set)?(?:BackgroundMusic|MenuMusicFilename|LoadMusicFilename|WinMusicFilename|LoseMusicFilename|CampaignLoseMusicFilename|DebriefingMusicFilename)\s+)("[^"]+"|\S+)/i, kind: "music" },
        { re: /^(\s*menu\.setIntroMoviePath\s+\S+\s+)("[^"]+"|\S+)/i, kind: "movie" },
        { re: /^(\s*renderer\.playBink\s+)("[^"]+"|\S+)/i, kind: "movie" },
        { re: /^(\s*ObjectTemplate\.(?:set)?Texture\s+)("[^"]+"|\S+)/i, kind: "texture" },
        { re: /^(\s*ObjectTemplate\.set(?:CoronaTexture|FlareTexture)\s+)("[^"]+"|\S+)/i, kind: "texture" },
        { re: /^(\s*ShaderManager\.setTextureParam\s+\S+\s+)("[^"]+"|\S+)/i, kind: "texture" },
        { re: /^(\s*GeometryTemplate\.(?:set)?(?:detailTexName|waterTexName|texture)\s+)("[^"]+"|\S+)/i, kind: "texture" },
        { re: /^(\s*water\.(?:set)?(?:texLayer1|texLayer2|normalMap)\s+)("[^"]+"|\S+)/i, kind: "texture" },
        { re: /^(\s*(?:cloud|sky)\.setTexture\s+)("[^"]+"|\S+)/i, kind: "texture" },
        { re: /^(\s*skidMark\.set(?:Texture|BumpTexture)\s+)("[^"]+"|\S+)/i, kind: "texture" }
    ];

    for (const rule of rules) {
        const m = rule.re.exec(lineText);
        if (!m) continue;
        const rawTok = m[2];
        const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
        const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
        if (charIndex != null && (charIndex < start || charIndex > end)) continue;

        const cleaned = rawTok.replace(/^"|"$/g, "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
        if (!cleaned) return null;
        const strippedLevel = cleaned.replace(/^(?:\.\.\/)*bf1942\/levels\/[^/]+\//i, "");
        const candidates = [cleaned, strippedLevel];
        if (rule.kind === "mesh") {
            const noExt = cleaned.replace(/\.(?:sm|tm|raw|rs)$/i, "");
            const noExtStripped = strippedLevel.replace(/\.(?:sm|tm|raw|rs)$/i, "");
            candidates.push(
                `${noExtStripped}.sm`,
                `${noExtStripped}.tm`,
                `standardmesh/${noExtStripped}.sm`,
                `treemesh/${noExtStripped}.tm`,
                `aimeshes/${noExtStripped}.sm`,
                `standardmesh/${noExt}.sm`,
                `treemesh/${noExt}.tm`,
                `aimeshes/${noExt}.sm`,
                `${noExt}.sm`,
                `${noExt}.tm`,
                `${noExt}.raw`,
                `${noExtStripped}.raw`,
                `${noExtStripped}.rs`,
                `standardmesh/${noExtStripped}.rs`,
                `standardmesh/${noExt}.rs`,
                `${noExt}.rs`
            );
        } else if (rule.kind === "raw") {
            const noExt = cleaned.replace(/\.raw$/i, "");
            const noExtStripped = strippedLevel.replace(/\.raw$/i, "");
            candidates.push(`${noExt}.raw`, `${noExtStripped}.raw`);
        } else if (rule.kind === "skin") {
            const noExt = cleaned.replace(/\.skn$/i, "");
            const noExtStripped = strippedLevel.replace(/\.skn$/i, "");
            candidates.push(`${noExt}.skn`, `animations/${noExt}.skn`, `${noExtStripped}.skn`, `animations/${noExtStripped}.skn`);
        } else if (rule.kind === "skeleton") {
            const noExt = cleaned.replace(/\.ske$/i, "");
            const noExtStripped = strippedLevel.replace(/\.ske$/i, "");
            candidates.push(`${noExt}.ske`, `animations/${noExt}.ske`, `${noExtStripped}.ske`, `animations/${noExtStripped}.ske`);
        } else if (rule.kind === "animation") {
            const noExt = cleaned.replace(/\.baf$/i, "");
            const noExtStripped = strippedLevel.replace(/\.baf$/i, "");
            candidates.push(`${noExt}.baf`, `animations/${noExt}.baf`, `${noExtStripped}.baf`, `animations/${noExtStripped}.baf`);
        } else if (rule.kind === "music") {
            const noExt = cleaned.replace(/\.(?:bik|wav)$/i, "");
            const musicSub = noExt.startsWith("music/") ? noExt : `music/${noExt}`;
            candidates.push(`${musicSub}.bik`, `${musicSub}.wav`, `${noExt}.bik`, `${noExt}.wav`);
        } else if (rule.kind === "movie") {
            const noExt = cleaned.replace(/\.bik$/i, "");
            candidates.push(`${noExt}.bik`);
        } else if (rule.kind === "menuTexture") {
            // BF1942 resolves menu/HUD icons and load pictures relative to Menu/Texture/,
            // and maps .tga references onto baked .dds textures in Menu.rfa (and vice versa).
            const normMenu = path.posix.normalize(`menu/texture/${cleaned}`).replace(/^\/+/, "").toLowerCase();
            const strippedMenu = normMenu.replace(/^bf1942\/levels\/[^/]+\//i, "");
            const menuBase = strippedMenu !== normMenu ? [normMenu, strippedMenu] : [normMenu];
            candidates.length = 0;
            for (const c of menuBase) {
                candidates.push(c);
                if (c.endsWith(".tga")) {
                    candidates.push(c.slice(0, -4) + ".dds");
                } else if (c.endsWith(".dds")) {
                    candidates.push(c.slice(0, -4) + ".tga");
                } else if (!/\.(?:bmp|rtx)$/i.test(c)) {
                    candidates.push(`${c}.dds`, `${c}.tga`);
                }
            }
        } else if (rule.kind === "texture") {
            const bases = strippedLevel !== cleaned ? [strippedLevel, cleaned] : [cleaned];
            for (const b of bases) {
                const noExt = b.replace(/\.(?:dds|tga|rcm)$/i, "");
                if (b.endsWith(".tga")) {
                    candidates.push(`${noExt}.dds`);
                } else if (b.endsWith(".dds")) {
                    candidates.push(`${noExt}.tga`);
                }
                candidates.push(
                    `${noExt}.dds`,
                    `${noExt}.tga`,
                    `texture/${b}`,
                    `texture/${noExt}.dds`,
                    `texture/${noExt}.tga`,
                    `textures/${b}`,
                    `textures/${noExt}.dds`,
                    `textures/${noExt}.tga`,
                    `menu/texture/${b}`,
                    `menu/texture/${noExt}.dds`,
                    `menu/texture/${noExt}.tga`
                );
            }
        }

        for (const cand of candidates) {
            const rec = assets[cand] || textFiles[cand];
            if (!rec || !Array.isArray(rec) || rec.length < 4) continue;
            const [layer, absPath, rfaIdx, rfaMember] = rec;
            const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
            let companionRs = null;
            if (rule.kind === "mesh" && !/\.rs$/i.test(cand)) {
                const noExt = cleaned.replace(/\.(?:sm|tm|raw|rs)$/i, "");
                const noExtStripped = strippedLevel.replace(/\.(?:sm|tm|raw|rs)$/i, "");
                const rsCands = [];
                if (/\.(?:sm|tm)$/i.test(cand)) {
                    rsCands.push(cand.replace(/\.(?:sm|tm)$/i, ".rs"));
                }
                rsCands.push(`standardmesh/${noExtStripped}.rs`, `${noExtStripped}.rs`, `standardmesh/${noExt}.rs`, `${noExt}.rs`);
                for (const rc of rsCands) {
                    const rsRec = textFiles[rc];
                    if (rsRec && Array.isArray(rsRec) && rsRec.length >= 4) {
                        const [rsLayer, rsAbs, rsRfaIdx, rsRfaMem] = rsRec;
                        const rsRfaPath = (typeof rsRfaIdx === "number" && rsRfaIdx >= 0 && rsRfaIdx < rfaTable.length) ? rfaTable[rsRfaIdx] : "";
                        companionRs = {
                            relPath: rc,
                            layer: rsLayer || "",
                            absPath: rsAbs || "",
                            rfaPath: rsRfaPath,
                            rfaMember: rsRfaMem || ""
                        };
                        break;
                    }
                }
            }
            return {
                kind: rule.kind === "menuTexture" ? "texture" : rule.kind,
                relPath: cand,
                layer: layer || "",
                absPath: absPath || "",
                rfaPath,
                rfaMember: rfaMember || "",
                companionRs,
                start,
                end
            };
        }

        // Fallback to loose Bink (.bik) video textures on disk (TextureHandlerBink)
        if (rule.kind === "menuTexture" || rule.kind === "texture") {
            const bikTarget = rule.kind === "menuTexture"
                ? path.posix.normalize(`menu/texture/${cleaned}`).replace(/^\/+/, "")
                : cleaned;
            const bikHit = resolveLooseBinkTexturePath(bikTarget, ctxInfo);
            if (bikHit) {
                return {
                    kind: "bink",
                    isBinkVideo: true,
                    isMusicPathBlocked: bikHit.isMusicPathBlocked,
                    relPath: bikHit.relPath,
                    layer: bikHit.layer,
                    absPath: bikHit.absPath,
                    rfaPath: "",
                    rfaMember: "",
                    start,
                    end
                };
            }
        }
        return null;
    }
    return null;
}

/**
 * Resolve loose disk Music/*.bik and Movies/*.bik files referenced by:
 * - game.setBackgroundMusic / setMenuMusicFilename / setLoadMusicFilename / setWinMusicFilename /
 *   setLoseMusicFilename / setCampaignLoseMusicFilename / setDebriefingMusicFilename
 * - menu.setIntroMoviePath <modName> <Mods/Mod/Movies/Intro.bik>
 * (BF1942 stores Music/*.bik and Movies/*.bik loose under Mods/<Mod>/ rather than inside .rfa archives.)
 */
function findLooseMusicAsset(lineText, charIndex, gameInstallPath, activeMod, currentModRoot) {
    if (!lineText || /^\s*rem\b/i.test(lineText)) return null;

    let kind = "music";
    let m = /^(\s*game\.(?:set)?(?:BackgroundMusic|MenuMusicFilename|LoadMusicFilename|WinMusicFilename|LoseMusicFilename|CampaignLoseMusicFilename|DebriefingMusicFilename)\s+)("[^"]+"|\S+)/i.exec(lineText);
    if (!m) {
        m = /^(\s*menu\.setIntroMoviePath\s+\S+\s+)("[^"]+"|\S+)/i.exec(lineText);
        if (m) kind = "movie";
    }
    if (!m) return null;

    const rawTok = m[2];
    const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
    const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
    if (charIndex != null && (charIndex < start || charIndex > end)) return null;

    const cleaned = rawTok.replace(/^"|"$/g, "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleaned) return null;

    const resolveSegments = (baseDir, relPath) => {
        const parts = relPath.split("/").filter(Boolean);
        let cur = baseDir;
        for (let i = 0; i < parts.length; i++) {
            const hit = findEntryCaseInsensitive(cur, parts[i], i < parts.length - 1);
            if (!hit) return null;
            cur = hit;
        }
        return cur;
    };

    if (kind === "movie") {
        const relVariants = [cleaned];
        if (!/\.bik$/i.test(cleaned)) relVariants.push(`${cleaned}.bik`);
        const searchRoots = [];
        if (gameInstallPath) searchRoots.push({ layer: "GAME", dir: gameInstallPath });
        if (currentModRoot) searchRoots.push({ layer: `MOD_DEV:${activeMod || "mod"}`, dir: currentModRoot });
        for (const r of searchRoots) {
            for (const v of relVariants) {
                const hit = resolveSegments(r.dir, v);
                if (hit) {
                    return {
                        kind: "movie",
                        relPath: v.toLowerCase(),
                        layer: r.layer,
                        absPath: hit,
                        rfaPath: "",
                        rfaMember: "",
                        start,
                        end
                    };
                }
            }
        }
        return null;
    }

    const stripped = cleaned.replace(/^music\//i, "");
    const relVariants = [stripped];
    if (!/\.(?:bik|wav)$/i.test(stripped)) {
        relVariants.push(`${stripped}.bik`, `${stripped}.wav`);
    }

    const roots = [];
    if (currentModRoot) roots.push({ layer: `MOD_DEV:${activeMod || "mod"}`, dir: currentModRoot });
    if (gameInstallPath) {
        const mod = activeMod || "bf1942";
        if (mod.toLowerCase() !== "bf1942") {
            roots.push({ layer: `MOD:${mod}`, dir: path.join(gameInstallPath, "Mods", mod) });
        }
        roots.push({ layer: "BF1942", dir: path.join(gameInstallPath, "Mods", "bf1942") });
    }

    for (const r of roots) {
        const musicDir = findEntryCaseInsensitive(r.dir, "Music", true);
        if (!musicDir) continue;
        for (const v of relVariants) {
            const hit = resolveSegments(musicDir, v);
            if (hit) {
                return {
                    kind: "music",
                    relPath: `music/${v.toLowerCase()}`,
                    layer: r.layer,
                    absPath: hit,
                    rfaPath: "",
                    rfaMember: "",
                    start,
                    end
                };
            }
        }
    }
    return null;
}

const KNOWN_THEATER_TEXTURE_PATHS = new Set([
    "texture/europe", "texture/africa", "texture/pacific", "texture/russia",
    "texture/italy", "texture/french", "texture/canadian", "texture/british",
    "texture/winter", "texture/italybritish", "texture/italybritts"
]);

/**
 * Inspect folder/prefix references in BF1942 .con scripts against the active VFS and game install:
 * - textureManager.(set|add)?alternativePath <dir>
 * - GeometryTemplate.(set)?texBaseName <prefix> (terrain tiles Tx00x00.dds..Tx07x07.dds)
 * - treeRenderer.(set)?billboardPath <dir>
 * - game.addModPath <Mods/ModName/>
 * - sound.addRuntimeDirectory <key> <dir>
 * - fileManager.addMergeDirectory / addPathOverload <dir>
 *
 * If charIndex is null/undefined, matches the path token anywhere on the line (for DocumentLinkProvider).
 */
function findVfsFolderOrPrefix(symbols, lineText, charIndex, ctxInfo = {}) {
    if (!lineText || /^\s*rem\b/i.test(lineText)) return null;

    const folderRules = [
        { re: /^(\s*textureManager\.(?:set|add)?alternativePath\s+)("[^"]+"|\S+)/i, kind: "textureFolder", label: "BF1942 Texture Folder", unit: "texture", isPrefix: false },
        { re: /^(\s*GeometryTemplate\.(?:set)?texBaseName\s+)("[^"]+"|\S+)/i, kind: "terrainPrefix", label: "BF1942 Terrain Tile Prefix", unit: "tile", isPrefix: true },
        { re: /^(\s*treeRenderer\.(?:set)?billboardPath\s+)("[^"]+"|\S+)/i, kind: "textureFolder", label: "BF1942 Billboard Texture Folder", unit: "texture", isPrefix: false },
        { re: /^(\s*game\.addModPath\s+)("[^"]+"|\S+)/i, kind: "modFolder", label: "BF1942 Mod Folder", unit: "archive", isPrefix: false },
        { re: /^(\s*sound\.addRuntimeDirectory\s+\S+\s+)("[^"]+"|\S+)/i, kind: "vfsFolder", label: "BF1942 Sound Directory", unit: "file", isPrefix: false },
        { re: /^(\s*fileManager\.(?:addMergeDirectory|addPathOverload)\s+)("[^"]+"|\S+)/i, kind: "vfsFolder", label: "BF1942 VFS Directory", unit: "file", isPrefix: false }
    ];

    let matchedRule = null;
    let m = null;
    for (const r of folderRules) {
        const hit = r.re.exec(lineText);
        if (hit) {
            matchedRule = r;
            m = hit;
            break;
        }
    }
    if (!m || !matchedRule) return null;

    const rawTok = m[2];
    const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
    const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
    if (typeof charIndex === "number" && (charIndex < start || charIndex > end)) return null;

    const rawPath = rawTok.replace(/^"|"$/g, "").trim();
    const normDir = rawPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const low = normDir.toLowerCase();
    if (!low) return null;

    // Special case: game.addModPath Mods/<ModName>/ -> resolve directly against gameInstallPath
    if (matchedRule.kind === "modFolder") {
        const gameDir = ctxInfo.gameInstallPath || "";
        let modFsDir = "";
        let archiveCount = 0;
        let levelRfaCount = 0;
        let modLabel = path.posix.basename(normDir);
        if (gameDir) {
            const parts = normDir.split("/").filter(Boolean);
            let cur = gameDir;
            let ok = true;
            for (const p of parts) {
                const hit = findEntryCaseInsensitive(cur, p, true);
                if (!hit) { ok = false; break; }
                cur = hit;
            }
            if (ok && cur) {
                modFsDir = cur;
                const info = parseModInitFast(cur);
                archiveCount = info.archiveCount;
                levelRfaCount = info.levelRfaCount;
                modLabel = info.name || modLabel;
            }
        }
        const total = archiveCount + levelRfaCount;
        return {
            kind: "modFolder",
            label: matchedRule.label,
            unit: "archive",
            rawPath,
            normDir,
            filterPrefix: "",
            count: total,
            archiveCount,
            levelRfaCount,
            modLabel,
            isKnownTheater: false,
            isLevelFolder: false,
            targetLevelName: "",
            isSameLevel: false,
            sources: modFsDir ? [{ layer: `MOD:${path.basename(modFsDir)}`, rfaPath: "", absDir: modFsDir, count: total }] : [],
            primaryRfaPath: "",
            primaryAbsDir: modFsDir,
            start,
            end
        };
    }

    const curLevelName = String(ctxInfo.currentLevelName || "").toLowerCase();
    const mLvl = /^(?:\.\.\/)*bf1942\/levels\/([^/]+)(?:\/(.*))?$/i.exec(low);
    const isLevelFolder = Boolean(mLvl);
    const targetLevelName = mLvl ? (rawPath.replace(/\\/g, "/").replace(/^\/+/, "").split("/")[2] || mLvl[1]) : "";
    const subDir = mLvl ? String(mLvl[2] || "").replace(/^\/+|\/+$/g, "") : "";
    const isSameLevel = Boolean(mLvl && (!curLevelName || mLvl[1].toLowerCase() === curLevelName));

    // Prefix used for filtering inside RFA Inspector / Merged Level VFS
    const trailing = matchedRule.isPrefix ? "" : "/";
    const filterPrefix = isLevelFolder
        ? (subDir ? `${subDir}${trailing}` : "")
        : `${low}${trailing}`;

    const assets = (symbols && symbols.vfs_assets) || {};
    const textFiles = (symbols && symbols.vfs_files) || {};
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];

    const sourceMap = new Map();
    let totalCount = 0;

    function checkDict(dict) {
        const keys = Object.keys(dict);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (matchedRule.kind === "textureFolder" && !/\.(?:dds|tga|rcm)$/i.test(k)) continue;
            if (matchedRule.kind === "terrainPrefix" && !/\.(?:dds|tga)$/i.test(k)) continue;
            const rec = dict[k];
            if (!Array.isArray(rec) || rec.length < 4) continue;
            const [layer, absPath, rfaIdx, rfaMember] = rec;
            let matched = false;
            const fullPrefix = `${low}${trailing}`;
            if (isLevelFolder) {
                if (isSameLevel) {
                    const subPrefix = subDir ? `${subDir}${trailing}` : "";
                    if ((layer === "LEVEL" && subPrefix && k.startsWith(subPrefix)) || k.startsWith(fullPrefix)) {
                        matched = true;
                    }
                } else if (k.startsWith(fullPrefix)) {
                    matched = true;
                }
            } else if (k.startsWith(fullPrefix)) {
                matched = true;
            }
            if (!matched) continue;
            const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
            const absDir = absPath ? path.dirname(absPath) : "";
            const srcKey = `${layer}||${rfaPath}||${absDir}`;
            if (!sourceMap.has(srcKey)) {
                sourceMap.set(srcKey, { layer: layer || "", rfaPath, absDir, sampleMember: rfaMember || "", count: 0 });
            }
            sourceMap.get(srcKey).count++;
            totalCount++;
        }
    }

    if (symbols) {
        checkDict(assets);
        checkDict(textFiles);
    }

    // Fallback check for an unpacked folder on disk if not already counted via symbols
    let diskFallbackDir = "";
    if (totalCount === 0 && isLevelFolder && isSameLevel && ctxInfo.currentLevelDir && subDir) {
        const relDir = matchedRule.isPrefix ? path.posix.dirname(subDir) : subDir;
        if (relDir && relDir !== ".") {
            const cand = path.join(ctxInfo.currentLevelDir, ...relDir.split("/"));
            if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
                diskFallbackDir = cand;
            }
        }
    } else if (totalCount === 0 && matchedRule.kind === "vfsFolder" && ctxInfo.gameInstallPath) {
        const cand = path.join(ctxInfo.gameInstallPath, ...normDir.split("/"));
        if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
            diskFallbackDir = cand;
        }
    }

    const sources = Array.from(sourceMap.values()).sort((a, b) => b.count - a.count);
    const primary = sources[0] || null;

    return {
        kind: matchedRule.kind,
        label: matchedRule.label,
        unit: matchedRule.unit,
        rawPath,
        normDir,
        filterPrefix,
        count: totalCount,
        isKnownTheater: matchedRule.kind === "textureFolder" && KNOWN_THEATER_TEXTURE_PATHS.has(low),
        isLevelFolder,
        targetLevelName,
        isSameLevel,
        sources,
        primaryRfaPath: primary ? primary.rfaPath : "",
        primaryAbsDir: (primary && primary.absDir) || diskFallbackDir,
        start,
        end
    };
}

// Backwards-compatible alias
function findAlternativePathFolder(symbols, lineText, charIndex, ctxInfo = {}) {
    return findVfsFolderOrPrefix(symbols, lineText, charIndex, ctxInfo);
}

/**
 * Resolve a .wav audio reference on a .ssc `load <path>` line (supporting @ROOT, @RTD -> 44khz/22khz/11khz,
 * @LANG, and relative paths) against symbols.vfs_assets.
 */
function findSscWavAsset(symbols, lineText, charIndex, currentRelOrFsPath = "", levelDir = "") {
    if (!lineText || /^\s*(?:rem\b|##|\*{2,}|;)/i.test(lineText)) return null;
    const m = /^(\s*load\s+)("[^"]+"|\S+)/i.exec(lineText);
    if (!m) return null;
    const rawTok = m[2];
    const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
    const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
    if (charIndex != null && (charIndex < start || charIndex > end)) return null;

    const rawPath = rawTok.replace(/^"|"$/g, "").trim();
    if (!rawPath) return null;
    const assets = (symbols && symbols.vfs_assets) || {};
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];

    const cleaned = rawPath.replace(/\\/g, "/");
    const hasRtd = /@rtd\b/i.test(cleaned);
    const hasLang = /@lang(?:uage)?\b/i.test(cleaned);
    const rtdRates = hasRtd ? ["44khz", "22khz", "11khz", ""] : [""];
    const langs = hasLang
        ? ["english", "usenglish", "german", "russian", "japanese", "canadian", "italian", "french", ""]
        : [""];

    // Dynamically discover any additional @Language faction subfolders in custom mods (e.g. Imperial, Rebel, British)
    if (hasLang) {
        const afterLangMatch = /@lang(?:uage)?\/(.+)$/i.exec(cleaned);
        if (afterLangMatch) {
            let tail = afterLangMatch[1].replace(/^\/+/, "").toLowerCase();
            if (!tail.endsWith(".wav")) tail += ".wav";
            const tailSuffix = "/" + tail;
            const knownLangs = new Set(langs);
            for (const key of Object.keys(assets)) {
                if (!key.endsWith(tailSuffix)) continue;
                const mDyn = /^(?:sound\/)?(?:44khz|22khz|11khz)\/([^/]+)\//i.exec(key);
                if (mDyn) {
                    const folder = mDyn[1].toLowerCase();
                    if (!knownLangs.has(folder)) {
                        knownLangs.add(folder);
                        langs.splice(langs.length - 1, 0, folder);
                    }
                }
            }
        }
    }

    // Compute parent directory of the .ssc file for relative `load` paths
    let parentDir = "";
    if (currentRelOrFsPath) {
        const normCur = String(currentRelOrFsPath).replace(/\\/g, "/");
        if (levelDir) {
            const normLvl = String(levelDir).replace(/\\/g, "/").replace(/\/+$/, "");
            if (normCur.toLowerCase().startsWith(normLvl.toLowerCase() + "/")) {
                parentDir = path.posix.dirname(normCur.slice(normLvl.length + 1)).toLowerCase();
            }
        } else {
            parentDir = path.posix.dirname(normCur.replace(/^\/+/, "")).toLowerCase();
            parentDir = parentDir.replace(/^bf1942\/levels\/[^/]+(?:\/|$)/i, "");
        }
        if (parentDir === ".") parentDir = "";
    }

    const candidates = [];
    const seenCands = new Set();
    const pushCand = (p) => {
        const norm = path.posix.normalize(p.replace(/\/+/g, "/")).replace(/^\/+/, "").replace(/^\.\//, "").toLowerCase();
        if (!norm || seenCands.has(norm)) return;
        seenCands.add(norm);
        candidates.push(norm);
        if (!norm.endsWith(".wav")) {
            const w = `${norm}.wav`;
            if (!seenCands.has(w)) {
                seenCands.add(w);
                candidates.push(w);
            }
        }
    };

    for (const rate of rtdRates) {
        for (const lang of langs) {
            let expanded = cleaned
                .replace(/^@root\/?/i, "")
                .replace(/@rtd\/?/gi, rate ? `${rate}/` : "")
                .replace(/@lang(?:uage)?\/?/gi, lang ? `${lang}/` : "");
            const lowExp = expanded.replace(/^\/+/, "").toLowerCase();
            pushCand(lowExp);
            const strippedLvl = lowExp.replace(/^(?:\.\.\/)*bf1942\/levels\/[^/]+\//i, "");
            if (strippedLvl !== lowExp) pushCand(strippedLvl);
            if (!cleaned.startsWith("@") && parentDir) {
                pushCand(`${parentDir}/${lowExp}`);
            }
            if (!lowExp.startsWith("sound/")) {
                pushCand(`sound/${lowExp}`);
                if (!hasRtd) {
                    pushCand(`sound/44khz/${lowExp}`);
                    pushCand(`sound/22khz/${lowExp}`);
                    pushCand(`sound/11khz/${lowExp}`);
                }
            }
        }
    }

    const matches = [];
    const seenMembers = new Set();
    const seenLangVariant = new Set();
    for (const cand of candidates) {
        const rec = assets[cand];
        if (!rec || !Array.isArray(rec) || rec.length < 4) continue;
        const [layer, absPath, rfaIdx, rfaMember] = rec;
        const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
        const dedupKey = `${layer}|${absPath}|${rfaPath}|${rfaMember || cand}`;
        if (seenMembers.has(dedupKey)) continue;
        seenMembers.add(dedupKey);
        const origPath = String(rfaMember || absPath || cand).replace(/\\/g, "/");
        let langLabel = "";
        if (hasLang) {
            const mLang = /(?:^|\/)(?:44khz|22khz|11khz)\/([^/]+)\/[^/]+$/i.exec(origPath);
            if (mLang) langLabel = mLang[1];
        }
        // Keep highest-quality rate (44khz > 22khz > 11khz) per (language, fileName) variant
        const variantKey = `${langLabel.toLowerCase()}|${path.posix.basename(cand).toLowerCase()}`;
        if (seenLangVariant.has(variantKey)) continue;
        seenLangVariant.add(variantKey);
        matches.push({
            relPath: cand,
            layer: layer || "",
            absPath: absPath || "",
            rfaPath,
            rfaMember: rfaMember || "",
            lang: langLabel
        });
    }

    return {
        rawPath,
        fileName: path.posix.basename(cleaned),
        matches,
        hasSymbols: Boolean(symbols && Object.keys(assets).length > 0),
        start,
        end
    };
}

/**
 * Resolve a texture path in a .rs shader line (`texture "texture/1p_Bofors_I";`) against
 * symbols.vfs_assets and loose disk Bink (.bik) video textures (TextureHandlerBink).
 */
function findRsTextureAsset(symbols, lineText, charIndex, currentLevelName = "", ctxInfo = {}) {
    if (!lineText || /^\s*\/\//.test(lineText)) return null;
    const m = /^(\s*texture\s+)("[^"]+"|[^\s;]+)/i.exec(lineText);
    if (!m) return null;
    const rawTok = m[2];
    const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
    const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
    if (charIndex != null && (charIndex < start || charIndex > end)) return null;

    const rawPath = rawTok.replace(/^"|"$/g, "").trim();
    if (!rawPath) return null;
    const cleaned = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    if (cleaned === "envmap") {
        return {
            rawPath,
            isDynamicParam: true,
            isBinkVideo: false,
            asset: null,
            hasSymbols: Boolean(symbols),
            start,
            end
        };
    }

    const assets = (symbols && symbols.vfs_assets) || {};
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];
    const curLvl = String(currentLevelName || "").toLowerCase();

    const bases = [cleaned];
    const mLvl = /^(?:\.\.\/)*bf1942\/levels\/([^/]+)\/(.+)$/i.exec(cleaned);
    if (mLvl && (!curLvl || mLvl[1].toLowerCase() === curLvl)) {
        bases.push(mLvl[2].replace(/^\/+/, ""));
    }

    const candidates = [];
    for (const b of bases) {
        const noExt = b.replace(/\.(?:dds|tga|rcm)$/i, "");
        candidates.push(b);
        if (b.endsWith(".tga")) candidates.push(`${noExt}.dds`);
        else if (b.endsWith(".dds")) candidates.push(`${noExt}.tga`);
        else candidates.push(`${noExt}.dds`, `${noExt}.tga`);
        if (!b.startsWith("texture/")) {
            candidates.push(`texture/${b}`, `texture/${noExt}.dds`, `texture/${noExt}.tga`);
        }
        if (!b.startsWith("textures/")) {
            candidates.push(`textures/${b}`, `textures/${noExt}.dds`, `textures/${noExt}.tga`);
        }
    }

    for (const cand of candidates) {
        const rec = assets[cand];
        if (!rec || !Array.isArray(rec) || rec.length < 4) continue;
        const [layer, absPath, rfaIdx, rfaMember] = rec;
        const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
        return {
            rawPath,
            isDynamicParam: false,
            isBinkVideo: false,
            asset: { relPath: cand, layer: layer || "", absPath: absPath || "", rfaPath, rfaMember: rfaMember || "" },
            hasSymbols: true,
            start,
            end
        };
    }

    // Fallback to loose Bink (.bik) video texture on disk (e.g. texture "Mods/interstate/movies/neons";)
    const bikHit = resolveLooseBinkTexturePath(cleaned, ctxInfo);
    if (bikHit) {
        return {
            rawPath,
            isDynamicParam: false,
            isBinkVideo: true,
            isMusicPathBlocked: bikHit.isMusicPathBlocked,
            asset: {
                relPath: bikHit.relPath,
                layer: bikHit.layer,
                absPath: bikHit.absPath,
                rfaPath: "",
                rfaMember: ""
            },
            hasSymbols: true,
            start,
            end
        };
    }

    return {
        rawPath,
        isDynamicParam: false,
        isBinkVideo: false,
        looksLikeBinkPath: /\.bik$/i.test(cleaned) || /^(?:mods|movies)\//i.test(cleaned),
        asset: null,
        hasSymbols: Boolean(symbols && Object.keys(assets).length > 0),
        start,
        end
    };
}

/**
 * Resolve a cubemap face texture path in an .rcm file (`PositiveX = bf1942\levels\...\env_04.dds`).
 */
function findRcmFaceAsset(symbols, lineText, charIndex, ctxInfo = {}) {
    if (!lineText || /^\s*(?:;|#|\/\/|\[)/.test(lineText)) return null;
    const m = /^(\s*(Positive|Negative)([XYZ])\s*=\s*)("[^"]+"|\S+)/i.exec(lineText);
    if (!m) return null;
    const faceLabel = `${m[2]}${m[3].toUpperCase()}`;
    const rawTok = m[4];
    const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
    const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
    if (charIndex != null && (charIndex < start || charIndex > end)) return null;

    const rawPath = rawTok.replace(/^"|"$/g, "").trim();
    if (!rawPath) return null;
    const cleaned = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    const curLvl = String(ctxInfo.currentLevelName || "").toLowerCase();
    const assets = (symbols && symbols.vfs_assets) || {};
    const rfaTable = (symbols && Array.isArray(symbols.rfa_table)) ? symbols.rfa_table : [];

    const mLvl = /^(?:\.\.\/)*bf1942\/levels\/([^/]+)\/(.+)$/i.exec(cleaned);
    const isForeignLevel = Boolean(mLvl && curLvl && mLvl[1].toLowerCase() !== curLvl);

    if (isForeignLevel) {
        const targetLvl = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").split("/")[2] || mLvl[1];
        const targetSub = mLvl[2].replace(/^\/+/, "");
        let foreignRfaPath = "";
        let foreignMod = "";
        const gameDir = ctxInfo.gameInstallPath || "";
        if (gameDir) {
            const mods = [];
            const activeMod = ctxInfo.activeMod || "bf1942";
            if (activeMod.toLowerCase() !== "bf1942") mods.push(activeMod);
            mods.push("bf1942");
            const want = targetLvl.toLowerCase();
            for (const mf of mods) {
                const lvlsDir = path.join(gameDir, "Mods", mf, "Archives", "bf1942", "levels");
                if (!fs.existsSync(lvlsDir)) continue;
                try {
                    for (const e of fs.readdirSync(lvlsDir, { withFileTypes: true })) {
                        if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
                        if (e.name.slice(0, -4).toLowerCase() === want) {
                            foreignRfaPath = path.join(lvlsDir, e.name);
                            foreignMod = mf;
                            break;
                        }
                    }
                } catch (_err) {
                    // ignore
                }
                if (foreignRfaPath) break;
            }
        }
        return {
            faceLabel,
            rawPath,
            fileName: path.posix.basename(cleaned),
            isForeignLevel: true,
            targetLevelName: targetLvl,
            foreignMod,
            foreignRfaPath,
            targetSub,
            asset: null,
            hasSymbols: Boolean(symbols && Object.keys(assets).length > 0),
            start,
            end
        };
    }

    const candidates = [cleaned];
    if (mLvl) {
        candidates.push(mLvl[2].replace(/^\/+/, ""));
    }
    const noExt = cleaned.replace(/\.(?:dds|tga)$/i, "");
    if (cleaned.endsWith(".tga")) candidates.push(`${noExt}.dds`);
    else if (cleaned.endsWith(".dds")) candidates.push(`${noExt}.tga`);
    else candidates.push(`${noExt}.dds`, `${noExt}.tga`);

    for (const cand of candidates) {
        const rec = assets[cand];
        if (!rec || !Array.isArray(rec) || rec.length < 4) continue;
        const [layer, absPath, rfaIdx, rfaMember] = rec;
        const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
        return {
            faceLabel,
            rawPath,
            fileName: path.posix.basename(cleaned),
            isForeignLevel: false,
            targetLevelName: "",
            foreignMod: "",
            foreignRfaPath: "",
            targetSub: "",
            asset: { relPath: cand, layer: layer || "", absPath: absPath || "", rfaPath, rfaMember: rfaMember || "" },
            hasSymbols: true,
            start,
            end
        };
    }

    return {
        faceLabel,
        rawPath,
        fileName: path.posix.basename(cleaned),
        isForeignLevel: false,
        targetLevelName: "",
        foreignMod: "",
        foreignRfaPath: "",
        targetSub: "",
        asset: null,
        hasSymbols: Boolean(symbols && Object.keys(assets).length > 0),
        start,
        end
    };
}

/**
 * Resolve a script/sound relative path against symbols.vfs_files when a local disk file is not present.
 */
function resolveVfsScriptEntry(symbols, currentRelOrFsPath, rawTarget, levelDir, allowConSuffix) {
    if (!symbols || !symbols.vfs_files || !rawTarget) return null;
    const vfsFiles = symbols.vfs_files;
    const rfaTable = Array.isArray(symbols.rfa_table) ? symbols.rfa_table : [];

    const cleaned = String(rawTarget).trim().replace(/^["']+|["']+$/g, "").replace(/\\/g, "/");
    if (!cleaned || cleaned.startsWith("@")) return null;

    const lower = cleaned.toLowerCase();
    const candidates = [lower];
    if (allowConSuffix && !/\.(?:con|inc|ssc|rs|rcm)$/i.test(lower)) {
        candidates.push(`${lower}.con`);
    }

    function unpackFile(key) {
        const entry = vfsFiles[key];
        if (!entry) return null;
        const [layer, absPath, rfaIdx, rfaMember] = entry;
        const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
        return { layer, absPath: absPath || "", rfaPath, rfaMember: rfaMember || "", relKey: key };
    }

    // Compute parent relative directory & active level name if known
    let parentRel = "";
    let currentLevelName = "";
    if (levelDir) {
        currentLevelName = path.basename(levelDir).toLowerCase();
    }
    if (currentRelOrFsPath) {
        const normCur = String(currentRelOrFsPath).replace(/\\/g, "/");
        if (!currentLevelName) {
            const mCurLvl = /(?:^|\/)bf1942\/levels\/([^/]+)\//i.exec(normCur);
            if (mCurLvl) currentLevelName = mCurLvl[1].toLowerCase();
        }
        if (levelDir) {
            const normLvl = String(levelDir).replace(/\\/g, "/").replace(/\/+$/, "");
            if (normCur.toLowerCase().startsWith(normLvl.toLowerCase() + "/")) {
                parentRel = path.posix.dirname(normCur.slice(normLvl.length + 1)).toLowerCase();
            } else {
                parentRel = path.posix.dirname(normCur.replace(/^\/+/, "")).toLowerCase();
            }
        } else {
            parentRel = path.posix.dirname(normCur.replace(/^\/+/, "")).toLowerCase();
        }
        if (parentRel && /^[a-z]:\//i.test(parentRel)) {
            const mAnchor = /(?:^|\/)((?:objects|bf1942|sound|sounds|standardmesh|texture|animations|menu|ai)(?:\/.*)?)$/i.exec(parentRel);
            if (mAnchor) parentRel = mAnchor[1].toLowerCase();
        }
        if (parentRel === ".") parentRel = "";
    }

    // 1. Relative to current file's directory in VFS (try both raw parentRel and level-prefix-stripped parentRel)
    if (parentRel) {
        const parentCandidates = [parentRel];
        const strippedParent = parentRel.replace(/^bf1942\/levels\/[^/]+(?:\/|$)/i, "");
        if (strippedParent !== parentRel) parentCandidates.push(strippedParent);
        for (const pDir of parentCandidates) {
            for (const cand of candidates) {
                if (/^(?:\.\.\/)*bf1942\/levels\//i.test(cand)) continue;
                const joined = path.posix.normalize(pDir ? `${pDir}/${cand}` : cand).replace(/^\.\//, "").toLowerCase();
                const hit = unpackFile(joined);
                if (hit) return hit;
            }
        }
    }

    // 2. Direct VFS root lookup & common BF1942 anchors
    for (const cand of candidates) {
        const norm = path.posix.normalize(cand).replace(/^\/+/, "").replace(/^\.\//, "").toLowerCase();
        const mTargetLvl = /^(?:\.\.\/)*bf1942\/levels\/([^/]+)\/(.+)$/i.exec(norm);
        if (mTargetLvl) {
            const targetLvl = mTargetLvl[1].toLowerCase();
            const subRel = mTargetLvl[2].replace(/^\/+/, "");
            // NEVER strip a foreign level prefix to match the current level!
            if (currentLevelName && targetLvl !== currentLevelName) {
                return null;
            }
            const hit = unpackFile(subRel) || unpackFile(norm);
            if (hit) return hit;
            continue;
        }
        let hit = unpackFile(norm);
        if (hit) return hit;

        for (const anchor of ["objects/", "sound/", "sounds/"]) {
            const idx = norm.indexOf(anchor);
            if (idx >= 0) {
                hit = unpackFile(norm.slice(idx));
                if (hit) return hit;
            }
        }

        const csIdx = norm.indexOf("common/sounds/");
        if (csIdx >= 0) {
            const suffix = "/" + norm.slice(csIdx);
            for (const key of Object.keys(vfsFiles)) {
                if (key.endsWith(suffix)) {
                    return unpackFile(key);
                }
            }
        }
    }

    return null;
}


/**
 * Scan the currently open document lines (including unsaved edits) for template definitions
 * so `[THIS FILE]` entries always appear first in `.active` / `addTemplate` / `geometry` autocomplete.
 */
function scanCurrentFileSymbols(lines) {
    const out = {
        object_templates: new Map(),
        geometry_templates: new Map(),
        networkable_infos: new Map(),
        lod_selectors: new Map(),
        ai_templates: new Map()
    };
    if (!Array.isArray(lines) || lines.length === 0) return out;

    let inBlockRem = false;
    for (let i = 0; i < lines.length; i++) {
        const raw = String(lines[i] || "").trim();
        if (!raw) continue;
        if (/^beginrem\b/i.test(raw)) { inBlockRem = true; continue; }
        if (inBlockRem) { if (/^endrem\b/i.test(raw)) inBlockRem = false; continue; }
        if (/^rem\b/i.test(raw)) continue;

        let m;
        if ((m = /^ObjectTemplate\.create\s+(\S+)\s+(\S+)/i.exec(raw))) {
            const k = m[2].toLowerCase();
            if (!out.object_templates.has(k)) out.object_templates.set(k, { n: m[2], t: m[1], line: i + 1 });
        } else if ((m = /^GeometryTemplate\.create\s+(\S+)\s+(\S+)/i.exec(raw))) {
            const k = m[2].toLowerCase();
            if (!out.geometry_templates.has(k)) out.geometry_templates.set(k, { n: m[2], t: m[1], line: i + 1 });
        } else if ((m = /^NetworkableInfo\.createNewInfo\s+(\S+)/i.exec(raw))) {
            const k = m[1].toLowerCase();
            if (!out.networkable_infos.has(k)) out.networkable_infos.set(k, { n: m[1], t: "NetworkableInfo", line: i + 1 });
        } else if ((m = /^LodSelectorTemplate\.create\s+(\S+)\s+(\S+)/i.exec(raw))) {
            const k = m[2].toLowerCase();
            if (!out.lod_selectors.has(k)) out.lod_selectors.set(k, { n: m[2], t: m[1], line: i + 1 });
        } else if ((m = /^aiTemplate\.create\s+(\S+)/i.exec(raw))) {
            const k = m[1].toLowerCase();
            if (!out.ai_templates.has(k)) out.ai_templates.set(k, { n: m[1], t: "aiTemplate", line: i + 1 });
        }
    }
    return out;
}

function getLayerSortRank(layer) {
    const up = String(layer || "").toUpperCase();
    if (up === "THIS FILE") return 0;
    if (up === "LEVEL" || up === "FILE") return 1;
    if (up.startsWith("MOD") || up.startsWith("BASE")) return 2;
    return 3; // BF1942 / RFA base
}

/**
 * Provide layered autocomplete items for template/geometry/networkable names.
 * Priority: [THIS FILE] -> [LEVEL] -> [MOD] -> [BF1942], prefix matches ahead of substring matches.
 * Returns `{ items, isIncomplete }` so VS Code dynamically re-queries across all 3,500+ templates.
 */
function resolveExternalSymbolCompletions(symbols, linePrefix, maxItems = 120, currentDocLines = null) {
    if (!linePrefix || /^\s*rem\b/i.test(linePrefix)) return { items: [], isIncomplete: false };

    let regKey = null;
    let partial = "";
    let kind = "Reference";
    let m;

    if ((m = /^\s*ObjectTemplate\.(?:active|addTemplate|(?:set)?Template|(?:set)?ProjectileTemplate)\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "object_templates";
        partial = m[1] || "";
        kind = "Class";
    } else if ((m = /^\s*game\.setKit\s+\S+\s+\S+\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "object_templates";
        partial = m[1] || "";
        kind = "Class";
    } else if ((m = /^\s*Object\.create\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "object_templates";
        partial = m[1] || "";
        kind = "Class";
    } else if ((m = /^\s*(?:ObjectTemplate\.(?:set)?Geometry|GeometryTemplate\.active)\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "geometry_templates";
        partial = m[1] || "";
        kind = "Struct";
    } else if ((m = /^\s*ObjectTemplate\.(?:set)?NetworkableInfo\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "networkable_infos";
        partial = m[1] || "";
        kind = "Event";
    } else if ((m = /^\s*ObjectTemplate\.(?:set)?LodSelector\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "lod_selectors";
        partial = m[1] || "";
        kind = "Interface";
    } else if ((m = /^\s*ObjectTemplate\.(?:set)?AiTemplate\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "ai_templates";
        partial = m[1] || "";
        kind = "Reference";
    } else if ((m = /^\s*aiTemplate\.addPlugIn\s+([A-Za-z0-9_.-]*)$/i.exec(linePrefix))) {
        regKey = "ai_plugins";
        partial = m[1] || "";
        kind = "Interface";
    } else {
        return { items: [], isIncomplete: false };
    }

    const needle = partial.toLowerCase();
    const candidates = [];
    const seenKeys = new Set();

    // 1. Live [THIS FILE] definitions first (includes unsaved edits)
    if (Array.isArray(currentDocLines) && currentDocLines.length > 0) {
        const localSyms = scanCurrentFileSymbols(currentDocLines)[regKey];
        if (localSyms) {
            for (const [key, localRec] of localSyms.entries()) {
                const isPrefix = !needle || key.startsWith(needle);
                const isContains = !isPrefix && key.includes(needle);
                if (!isPrefix && !isContains) continue;
                seenKeys.add(key);
                const extRec = symbols && symbols[regKey] ? symbols[regKey][key] : null;
                candidates.push({
                    key,
                    name: localRec.n,
                    type: localRec.t || (extRec && extRec.t) || "",
                    layer: "THIS FILE",
                    rank: 0,
                    matchRank: isPrefix ? 0 : 1,
                    localLine: localRec.line,
                    extRec
                });
            }
        }
    }

    // 2. Indexed VFS symbols ([LEVEL] -> [MOD] -> [BF1942])
    const registry = symbols && symbols[regKey] ? symbols[regKey] : null;
    if (registry) {
        for (const key of Object.keys(registry)) {
            if (seenKeys.has(key)) continue;
            const isPrefix = !needle || key.startsWith(needle);
            const isContains = !isPrefix && key.includes(needle);
            if (!isPrefix && !isContains) continue;
            const rec = registry[key];
            const firstLoc = Array.isArray(rec.l) && rec.l.length > 0 ? rec.l[0] : null;
            const layer = firstLoc ? firstLoc[0] : "BF1942";
            candidates.push({
                key,
                name: rec.n,
                type: rec.t || "",
                layer,
                rank: getLayerSortRank(layer),
                matchRank: isPrefix ? 0 : 1,
                localLine: 0,
                extRec: rec
            });
        }
    }

    candidates.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.matchRank !== b.matchRank) return a.matchRank - b.matchRank;
        return a.key.localeCompare(b.key);
    });

    const isIncomplete = candidates.length > maxItems;
    const sliced = candidates.slice(0, maxItems);

    const items = sliced.map((c) => {
        const typeStr = c.type || regKey.replace(/_/g, " ");
        const detail = `${typeStr} [${c.layer}]`;
        const docParts = [`**${c.name}** (${typeStr})`];
        const locLines = [];
        if (c.localLine > 0) {
            locLines.push(`- \`[THIS FILE]\` line ${c.localLine} (create)`);
        }
        if (c.extRec && Array.isArray(c.extRec.l) && c.extRec.l.length > 0) {
            for (const t of c.extRec.l.slice(0, 4)) {
                const u = unpackSymbolLocation(symbols, t);
                if (!u) continue;
                const where = u.rfaMember ? `${path.basename(u.rfaPath)}::${u.rfaMember}` : path.basename(u.absPath || "");
                locLines.push(`- \`[${u.layer}]\` ${where}:${u.line} (${u.action})`);
            }
        }
        if (locLines.length > 0) {
            docParts.push(locLines.join("\n"));
        }
        return {
            label: c.name,
            labelDescription: c.type ? `${c.type} [${c.layer}]` : `[${c.layer}]`,
            insertText: c.name,
            kind,
            detail,
            documentation: docParts.join("\n\n"),
            sortText: `${c.rank}_${c.matchRank}_${c.key}`
        };
    });

    return { items, isIncomplete };
}

/**
 * Prune remembered per-level mod overrides:
 * - Drops default 'bf1942' entries (never need storage)
 * - Drops folders that no longer exist on disk
 * - Caps at maxEntries (default 200) keeping most-recently-used levels
 */
function pruneLevelModMap(rawMap, maxEntries = MAX_REMEMBERED_LEVELS, existsFn = fs.existsSync) {
    const entries = [];
    let changed = false;
    const now = Date.now();

    if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
        for (const [dirKey, val] of Object.entries(rawMap)) {
            let mod = "";
            let ts = now;
            if (typeof val === "string") {
                mod = val.trim();
                changed = true;
            } else if (val && typeof val === "object" && typeof val.mod === "string") {
                mod = val.mod.trim();
                ts = typeof val.ts === "number" ? val.ts : now;
            } else {
                changed = true;
                continue;
            }
            if (!mod || mod.toLowerCase() === "bf1942") {
                changed = true;
                continue;
            }
            let exists = false;
            try { exists = Boolean(existsFn(dirKey)); } catch (_e) { exists = false; }
            if (!exists) {
                changed = true;
                continue;
            }
            entries.push([dirKey, { mod, ts }]);
        }
    }

    if (entries.length > maxEntries) {
        entries.sort((a, b) => b[1].ts - a[1].ts);
        entries.length = maxEntries;
        changed = true;
    }

    const map = {};
    for (const [k, v] of entries) map[k] = v;
    return { map, changed };
}

/**
 * Prune the set of levels that already showed their one-time mod prompt (drops deleted folders, LRU cap).
 */
function prunePromptedLevelsMap(rawData, maxEntries = MAX_REMEMBERED_LEVELS, existsFn = fs.existsSync) {
    const entries = [];
    let changed = false;
    const now = Date.now();

    if (Array.isArray(rawData)) {
        changed = true;
        for (const dirKey of rawData) {
            if (typeof dirKey !== "string") continue;
            let exists = false;
            try { exists = Boolean(existsFn(dirKey)); } catch (_e) { exists = false; }
            if (exists) entries.push([dirKey, now]);
        }
    } else if (rawData && typeof rawData === "object") {
        for (const [dirKey, ts] of Object.entries(rawData)) {
            let exists = false;
            try { exists = Boolean(existsFn(dirKey)); } catch (_e) { exists = false; }
            if (!exists) {
                changed = true;
                continue;
            }
            entries.push([dirKey, typeof ts === "number" ? ts : now]);
        }
    }

    if (entries.length > maxEntries) {
        entries.sort((a, b) => b[1] - a[1]);
        entries.length = maxEntries;
        changed = true;
    }

    const map = {};
    for (const [k, v] of entries) map[k] = v;
    return { map, changed };
}

/**
 * Format an audit-levels JSON report from bf42_tool.py into a clean Markdown document
 * with a Cross-Level Dependency Matrix and clickable bf1942-rfa:// / file:/// links.
 */
function formatAuditMarkdownReport(report) {
    const lines = [];
    const kind = report && report.audit_kind;
    const isMod = kind === "mod";
    const isFullMod = kind === "full-mod";
    const modeLabels = {
        deps: "Cross-Level Dependencies Only",
        errors: isMod ? "Errors Only" : "Errors & Cross-Level Dependencies",
        all: "Full Check (Errors & Warnings)"
    };
    const modeLabel = modeLabels[report.mode] || report.mode || "deps";

    const titlePrefix = isFullMod
        ? "BF1942 Full Mod Audit (Objects, Scripts & Levels)"
        : (isMod ? "BF1942 Mod Audit (Objects & Scripts)" : "BF1942 Mod Level Audit");
    lines.push(`# ${titlePrefix} — \`${report.mod || "bf1942"}\``);
    lines.push("");
    lines.push(`- **Source:** \`${report.source || ""}\``);
    lines.push(`- **Mode:** ${modeLabel}`);
    if (isFullMod) {
        lines.push(`- **Scope:** ${report.scripts_scanned || 0} mod script(s) + ${report.total_levels || 0} level(s) (${report.levels_with_issues || 0} sections with findings, ${report.overrides_count || 0} vanilla overrides)`);
    } else if (isMod) {
        lines.push(`- **Scripts scanned:** ${report.scripts_scanned || 0} (${report.levels_with_issues || 0} categories with findings, ${report.overrides_count || 0} vanilla overrides)`);
    } else {
        lines.push(`- **Levels scanned:** ${report.total_levels || 0} (${report.levels_with_issues || 0} with findings, ${report.levels_with_cross_deps || 0} with cross-level dependencies)`);
    }
    lines.push(`- **Totals:** ${report.total_errors || 0} error(s), ${report.total_warnings || 0} warning(s)`);
    lines.push("");

    const depGraph = Array.isArray(report.dependency_graph) ? report.dependency_graph : [];
    if (depGraph.length > 0) {
        lines.push("## Cross-Level Dependency Matrix");
        lines.push("");
        lines.push("| Level | Depends On | Status | Refs |");
        lines.push("|---|---|---|---|");
        for (const item of depGraph) {
            for (const dep of item.depends_on || []) {
                const status = dep.installed ? "Installed" : "**MISSING**";
                lines.push(`| \`${item.level}\` | \`${dep.target}\` | ${status} | ${dep.count} |`);
            }
        }
        lines.push("");
    } else if (report.mode === "deps") {
        lines.push("No cross-level dependencies found across any scanned level.");
        lines.push("");
    }

    const results = Array.isArray(report.results) ? report.results : [];
    if (results.length > 0) {
        lines.push(isMod ? "## Findings by Category" : "## Findings by Level");
        lines.push("");
        const MAX_PER_LEVEL = 60;

        for (const lvl of results) {
            const archList = Array.isArray(lvl.archives) ? lvl.archives.join(", ") : "";
            const badge = `${lvl.errors || 0} error(s), ${lvl.warnings || 0} warning(s)`;
            lines.push(`### \`${lvl.level}\` — ${badge}`);
            if (archList) {
                lines.push(`*Archives / Path:* \`${archList}\``);
                lines.push("");
            }

            const diags = Array.isArray(lvl.diagnostics) ? lvl.diagnostics : [];
            const shown = diags.slice(0, MAX_PER_LEVEL);
            for (const d of shown) {
                const ln = d.line || 1;
                const shortFile = String(d.file || "").replace(/^\[[^\]]+\]\//i, "");
                let linkStr = `\`${shortFile}:${ln}\``;
                let rfaComment = "";
                if (d.rfa_path && d.rfa_member) {
                    const parts = buildRfaUriComponents(d.rfa_path, d.rfa_member, isMod ? "MOD" : "LEVEL");
                    linkStr = `\`${shortFile}:${ln}\` (${path.basename(d.rfa_path)})`;
                    rfaComment = ` <!-- bf1942-rfa:?${parts.query}#L${ln} -->`;
                } else if (d.abs_path) {
                    const fileUri = "file:///" + encodeURI(String(d.abs_path).replace(/\\/g, "/"));
                    linkStr = `[${shortFile}:${ln}](${fileUri}#L${ln})`;
                }
                const sev = d.severity === "ERROR" ? "**ERROR**" : "WARN";
                lines.push(`- ${sev} \`${d.code}\` ${linkStr} — ${d.message}${rfaComment}`);
            }
            if (diags.length > MAX_PER_LEVEL) {
                lines.push(`- *... and ${diags.length - MAX_PER_LEVEL} more finding(s) in \`${lvl.level}\`.*`);
            }
            lines.push("");
        }
    }

    return lines.join("\n");
}

/**
 * Format a `bf42_tool.py trace <Template> --json` tree into a readable Markdown report
 * with both an indented overview tree and clickable `file:///` / `bf1942-rfa://` source links.
 */
function formatTraceMarkdownReport(traceData, meta = {}) {
    if (!traceData || !traceData.found || !traceData.root) {
        const q = (traceData && traceData.query) || meta.template || "(unknown)";
        const sugg = (traceData && Array.isArray(traceData.suggestions) && traceData.suggestions.length > 0)
            ? `\n\n**Did you mean:** ${traceData.suggestions.map((s) => `\`${s}\``).join(", ")}`
            : "";
        return `# BF1942 Template Trace — Not Found\n\nTemplate \`${q}\` was not found in the active VFS.${sugg}\n`;
    }

    const root = traceData.root;
    const stats = {
        templates: 0,
        geometries: new Set(),
        networkables: new Set(),
        lodSelectors: new Set(),
        soundScripts: new Set(),
        missingCount: 0
    };
    const treeLines = [];
    const sourceLinks = [];

    function walk(node, depth) {
        const indent = "  ".repeat(depth);
        const rel = node.relation || "child";
        if (node.missing) {
            stats.missingCount++;
            treeLines.push(`${indent}- ${rel} -> [MISSING] ${node.name}`);
            return;
        }
        const layersTag = Array.isArray(node.layers) ? node.layers.join("+") : "";
        const cycleTag = node.already_shown ? " (already shown)" : "";
        treeLines.push(`${indent}- ${rel} [${layersTag}] ${node.name} (${node.type || "Unknown"})${cycleTag}`);
        if (node.already_shown) return;

        stats.templates++;
        const seenSrc = new Set();
        for (const s of (node.sources || [])) {
            const ln = s.line || 1;
            const shortFile = String(s.file || "").replace(/^\[[^\]]+\]\//i, "");
            const dedup = `${s.layer}|${shortFile}|${ln}|${s.action}`;
            if (seenSrc.has(dedup)) continue;
            seenSrc.add(dedup);
            let linkMd = `\`${shortFile}:${ln}\``;
            let rfaComment = "";
            if (s.rfa_path && s.rfa_member) {
                const parts = buildRfaUriComponents(s.rfa_path, s.rfa_member, s.layer || "RFA");
                linkMd = `\`${shortFile}:${ln}\` (${path.basename(s.rfa_path)})`;
                rfaComment = ` <!-- bf1942-rfa:?${parts.query}#L${ln} -->`;
            } else if (s.abs_path) {
                const fileUri = "file:///" + encodeURI(String(s.abs_path).replace(/\\/g, "/"));
                linkMd = `[${shortFile}:${ln}](${fileUri}#L${ln})`;
            }
            sourceLinks.push(`- **\`${node.name}\`** (\`${node.type || "?"}\`, \`${s.action || "def"}\`) [${s.layer || "?"}] — ${linkMd}${rfaComment}`);
        }

        const sub = "  ".repeat(depth + 1);
        for (const g of (node.geometries || [])) {
            if (g.missing) {
                stats.missingCount++;
                treeLines.push(`${sub}* Geometry [MISSING] ${g.name}`);
            } else {
                stats.geometries.add(String(g.name || "").toLowerCase());
                const meshes = (g.meshes || []).map((m) => {
                    if (!m.ok) stats.missingCount++;
                    return `${m.file} (${m.ok ? "OK" : "MISSING"})`;
                });
                const mStr = meshes.length > 0 ? ` -> ${meshes.join(", ")}` : "";
                treeLines.push(`${sub}* Geometry [${(g.layers || []).join("+")}] ${g.name}${mStr}`);
            }
        }
        for (const n of (node.networkables || [])) {
            stats.networkables.add(String(n.name || "").toLowerCase());
            if (n.missing) stats.missingCount++;
            treeLines.push(`${sub}* NetworkableInfo ${n.name} (${n.missing ? "MISSING" : "OK"})`);
        }
        for (const ls of (node.lod_selectors || [])) {
            stats.lodSelectors.add(String(ls.name || "").toLowerCase());
            if (ls.missing) stats.missingCount++;
            treeLines.push(`${sub}* LodSelector ${ls.name} (${ls.missing ? "MISSING" : "OK"})`);
        }
        for (const sc of (node.sound_scripts || [])) {
            stats.soundScripts.add(String(sc.path || "").toLowerCase());
            if (!sc.ok) stats.missingCount++;
            treeLines.push(`${sub}* SoundScript ${sc.path} (${sc.ok ? "OK" : "MISSING"})`);
        }
        for (const ch of (node.children || [])) {
            walk(ch, depth + 1);
        }
    }

    walk(root, 0);

    const out = [];
    out.push(`# BF1942 Template Trace — \`${root.name}\` (\`${root.type || "Unknown"}\`)`);
    out.push("");
    if (meta.modName) out.push(`- **Mod:** \`${meta.modName}\``);
    if (meta.levelName) out.push(`- **Active Level:** \`${meta.levelName}\``);
    out.push(
        `- **Resolved Totals:** ${stats.templates} ObjectTemplate(s), ${stats.geometries.size} GeometryTemplate(s), ` +
        `${stats.networkables.size} NetworkableInfo(s), ${stats.lodSelectors.size} LodSelector(s), ` +
        `${stats.soundScripts.size} SoundScript(s)` +
        (stats.missingCount > 0 ? ` — **${stats.missingCount} MISSING**` : " — all references OK")
    );
    out.push("");
    out.push("## Dependency Tree");
    out.push("");
    out.push("```text");
    out.push(...treeLines);
    out.push("```");
    out.push("");
    if (sourceLinks.length > 0) {
        out.push("## Clickable Definitions & Overrides");
        out.push("");
        out.push(...sourceLinks);
        out.push("");
    }
    return out.join("\n");
}

// --- VS Code Runtime Controller ---

function createVfsController(vscode, context) {
    // Single canonical DiagnosticCollection backed by two in-memory layers (auditByKey + liveByKey)
    // keyed by getCanonicalDiagnosticKey() so audit and live checks can never duplicate each other
    // on hover or in the Problems panel regardless of URI casing, query encoding, or open-tab timing.
    const diagnosticCollection = vscode.languages.createDiagnosticCollection("bf1942");
    const auditByKey = new Map();
    const liveByKey = new Map();
    const publishedByUriStr = new Map();
    const outputChannel = vscode.window.createOutputChannel("BF1942 Toolkit");
    const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    statusBarItem.command = "bf1942.selectMod";

    const cacheDir = path.join(context.globalStorageUri.fsPath, "cache");
    const auditSnapshotDir = path.join(context.globalStorageUri.fsPath, "audit-snapshots");
    const validatorFingerprint = computeValidatorFingerprint(context.extensionPath);
    const memCacheLimits = computeMemoryCacheLimits(os.totalmem());
    const modFilesChangeEmitter = new vscode.EventEmitter();
    const auditDiagnosticsChangeEmitter = new vscode.EventEmitter();
    const validatorWorkerPath = path.join(context.extensionPath, "src", "validator", "worker.js");
    const localFallback = loadLocalPathsFallback(context.extensionPath);
    let packerHooks = null;
    const referenceDumpRootNorm = localFallback["bf-dev"]
        ? path.resolve(String(localFallback["bf-dev"])).toLowerCase()
        : "";

    const state = {
        activeMod: context.globalState.get("bf1942.defaultMod", "bf1942"),
        currentModRoot: null,
        currentLevelDir: null,
        currentLevelName: null,
        currentLevelRfa: null,
        devEnvMode: "auto", // "auto" | "mod-root" | "level"
        symbols: null,
        symbolsKey: "",
        inFlightSymbolsKey: "",
        symbolsMemoryCache: new Map(), // normalized symbolsKey -> { symbols, summary, diagnostics, scopeTag }
        auditSnapshotMemoryCache: new Map(), // snapshot sig -> { saved, allDiags }
        lastSummary: null,
        hasAuditProblems: false,
        allModDiagnostics: null,
        lastModAuditPayload: null,
        activeAuditPanel: null,
        activeAuditScope: null,
        auditSnapshotKey: "",
        auditSnapshotSavedAt: 0,
        auditSnapshotFingerprint: null,
        modStaleFilesMap: new Map(), // lowRelPath -> displayString
        modWatcher: null,
        modWatcherRoot: "",
        modWatchStructTimer: null,
        modWatchStaleTimer: null,
        problemsScope: null, // null = all mod problems | { levelName, levelDir, modName }
        modValidationStale: false,
        notifiedStaleSnapshotSigs: new Set(),
        isBusy: false,
        busyText: "",
        activeChild: null,
        rfaContentCache: new Map(),
        inspectedRfaFiles: new Map(),
        saveTimer: null,
        pendingCheckPromise: null,
        runSeq: 0
    };

    function getWorkspaceDevEnvOverride() {
        const raw = context.workspaceState ? context.workspaceState.get("bf1942.devEnvOverride", null) : null;
        if (!raw || typeof raw !== "object") return null;
        if (raw.mode === "mod-root" && raw.modRoot && fs.existsSync(raw.modRoot)) return raw;
        if (raw.mode === "level" && raw.levelDir && fs.existsSync(raw.levelDir)) return raw;
        if (raw.mode === "installed-mod" && raw.modName) return raw;
        return null;
    }

    async function setWorkspaceDevEnvOverride(overrideObj) {
        if (context.workspaceState) {
            await context.workspaceState.update("bf1942.devEnvOverride", overrideObj || null);
        }
    }

    function getRecentModRoots() {
        const raw = context.globalState ? context.globalState.get("bf1942.recentModRoots", []) : [];
        return pruneRecentModRoots(raw, 8).filter((e) => fs.existsSync(e.modRoot));
    }

    async function rememberRecentModRoot(modRoot, modName) {
        if (!modRoot || !context.globalState) return;
        const resolved = path.resolve(String(modRoot));
        const raw = context.globalState.get("bf1942.recentModRoots", []);
        const next = pruneRecentModRoots(
            [{ modRoot: resolved, modName: String(modName || path.basename(resolved)), ts: Date.now() }, ...(Array.isArray(raw) ? raw : [])],
            8
        );
        await context.globalState.update("bf1942.recentModRoots", next);
    }

    function resolveDevContextForDoc(doc) {
        const override = getWorkspaceDevEnvOverride();
        let modRootInfo = null;
        let levelInfo = null;
        let standaloneFile = null;
        let mode = "auto";
        const isCheckableDoc = (d) => Boolean(
            d && (d.languageId === "bf1942" || d.languageId === "bf1942-ssc" || d.languageId === "bf1942-rs")
        );
        const isAuxScriptDoc = (d) => Boolean(
            d && (d.languageId === "bf1942-ssc" || d.languageId === "bf1942-rs")
        );

        if (override && override.mode === "installed-mod") {
            return {
                mode: "installed-mod",
                isManual: true,
                modRootInfo: null,
                levelInfo: null,
                standaloneFile: null,
                installedModName: String(override.modName || "bf1942")
            };
        }

        if (override && override.mode === "mod-root") {
            modRootInfo = detectUnpackedModRoot(override.modRoot) || {
                modRoot: path.resolve(override.modRoot),
                modName: override.modName || path.basename(override.modRoot)
            };
            mode = "mod-root";
            if (doc && doc.uri.scheme === "file") {
                const detLvl = detectLevelRoot(doc.uri.fsPath);
                if (detLvl) {
                    levelInfo = detLvl;
                    if (isAuxScriptDoc(doc)) standaloneFile = doc.uri.fsPath;
                } else if (isCheckableDoc(doc)) {
                    standaloneFile = doc.uri.fsPath;
                }
            }
            return { mode, isManual: true, modRootInfo, levelInfo, standaloneFile };
        }

        if (override && override.mode === "level") {
            levelInfo = { levelDir: path.resolve(override.levelDir), levelName: path.basename(override.levelDir) };
            mode = "level";
            if (doc && doc.uri.scheme === "file" && isAuxScriptDoc(doc)) {
                standaloneFile = doc.uri.fsPath;
            }
            return { mode, isManual: true, modRootInfo: null, levelInfo, standaloneFile };
        }

        // Auto-detect from active file first, then workspace folder.
        // Prevent loose reference dumps outside the workspace (e.g. C:\Games\bfdev or any unpacked
        // vanilla dump with no Mods/<Mod>/ folder) from silently hijacking the active mod.
        const isRefDumpRoot = (hit) =>
            Boolean(hit && referenceDumpRootNorm && path.resolve(hit.modRoot).toLowerCase() === referenceDumpRootNorm);
        const isInsideOpenWorkspace = (fsPath) => {
            if (!fsPath || !Array.isArray(vscode.workspace.workspaceFolders)) return false;
            const normTarget = path.resolve(fsPath).toLowerCase();
            return vscode.workspace.workspaceFolders.some((wf) => {
                const wfNorm = path.resolve(wf.uri.fsPath).toLowerCase();
                return normTarget === wfNorm || normTarget.startsWith(wfNorm + path.sep);
            });
        };

        if (doc && doc.uri.scheme === "file") {
            const fileModHit = detectUnpackedModRoot(doc.uri.fsPath);
            if (fileModHit && !isRefDumpRoot(fileModHit) && (fileModHit.hasModManifest || isInsideOpenWorkspace(doc.uri.fsPath))) {
                modRootInfo = fileModHit;
            }
            levelInfo = detectLevelRoot(doc.uri.fsPath);
            if ((!levelInfo && isCheckableDoc(doc)) || (levelInfo && isAuxScriptDoc(doc))) {
                standaloneFile = doc.uri.fsPath;
            }
        }
        if (!modRootInfo && Array.isArray(vscode.workspace.workspaceFolders)) {
            for (const wf of vscode.workspace.workspaceFolders) {
                const hit = detectUnpackedModRoot(wf.uri.fsPath);
                if (hit && !isRefDumpRoot(hit)) {
                    modRootInfo = hit;
                    break;
                }
            }
        }
        if (!modRootInfo && !levelInfo && Array.isArray(vscode.workspace.workspaceFolders)) {
            for (const wf of vscode.workspace.workspaceFolders) {
                const lvlHit = detectLevelRoot(wf.uri.fsPath);
                if (lvlHit) {
                    levelInfo = lvlHit;
                    break;
                }
            }
        }
        if (modRootInfo) mode = "mod-root";
        else if (levelInfo) mode = "level";
        return { mode, isManual: false, modRootInfo, levelInfo, standaloneFile };
    }

    function getEffectiveConfig() {
        const cfg = vscode.workspace.getConfiguration("bf1942");
        const gameInstallPath = (cfg.get("gameInstallPath") || "").trim() || (localFallback["BF1942-Game-Install"] || "").trim();
        const readoutScriptsPath = (cfg.get("readoutScriptsPath") || "").trim() || (localFallback["BF1942-Extraction-Readout-Scripts"] || "").trim();
        const pythonPath = (cfg.get("pythonPath") || "").trim() || (localFallback["rfa-python"] || "").trim() || "python";
        return { gameInstallPath, readoutScriptsPath, pythonPath };
    }

    function getPrunedLevelModMap() {
        const raw = context.globalState.get("bf1942.levelMods", {});
        const { map, changed } = pruneLevelModMap(raw, MAX_REMEMBERED_LEVELS);
        if (changed) {
            context.globalState.update("bf1942.levelMods", map);
        }
        return map;
    }

    function getModForLevel(levelDir) {
        if (!levelDir) return state.activeMod || "bf1942";
        const map = getPrunedLevelModMap();
        const key = path.resolve(levelDir).toLowerCase();
        const entry = map[key];
        if (entry && entry.mod) {
            // Touch LRU timestamp quietly
            entry.ts = Date.now();
            context.globalState.update("bf1942.levelMods", map);
            return entry.mod;
        }
        return "bf1942";
    }

    async function setModForLevel(levelDir, modName) {
        state.activeMod = modName || "bf1942";
        if (levelDir) {
            const map = getPrunedLevelModMap();
            const key = path.resolve(levelDir).toLowerCase();
            if (!modName || modName.toLowerCase() === "bf1942") {
                delete map[key];
            } else {
                map[key] = { mod: modName, ts: Date.now() };
            }
            const { map: finalMap } = pruneLevelModMap(map, MAX_REMEMBERED_LEVELS);
            await context.globalState.update("bf1942.levelMods", finalMap);
        } else {
            await context.globalState.update("bf1942.defaultMod", state.activeMod);
        }
    }

    function getPromptedLevelsMap() {
        const raw = context.globalState.get("bf1942.promptedLevels", {});
        const { map, changed } = prunePromptedLevelsMap(raw, MAX_REMEMBERED_LEVELS);
        if (changed) {
            context.globalState.update("bf1942.promptedLevels", map);
        }
        return map;
    }

    async function markLevelPrompted(levelDir) {
        if (!levelDir) return;
        const map = getPromptedLevelsMap();
        map[path.resolve(levelDir).toLowerCase()] = Date.now();
        const { map: finalMap } = prunePromptedLevelsMap(map, MAX_REMEMBERED_LEVELS);
        await context.globalState.update("bf1942.promptedLevels", finalMap);
    }

    function isBfDocument(doc) {
        if (!doc) return false;
        if (doc.uri && doc.uri.scheme === RFA_URI_SCHEME) return true;
        return doc.languageId === "bf1942" || doc.languageId === "bf1942-ssc" || doc.languageId === "bf1942-rs";
    }

    function isBfWorkspaceActive() {
        return Boolean(state.currentModRoot || state.currentLevelDir || getWorkspaceDevEnvOverride());
    }

    const contextChangeEmitter = new vscode.EventEmitter();
    let lastEmittedContextSig = "";

    function loadLastSession() {
        const raw = (context.workspaceState && context.workspaceState.get("bf1942.lastSession", null))
            || context.globalState.get("bf1942.lastSession", null);
        if (!raw || typeof raw !== "object") return null;
        const activeMod = raw.activeMod ? String(raw.activeMod) : "";
        const currentModRoot = (raw.currentModRoot && fs.existsSync(raw.currentModRoot)) ? path.resolve(raw.currentModRoot) : null;
        const currentLevelDir = (raw.currentLevelDir && fs.existsSync(raw.currentLevelDir)) ? path.resolve(raw.currentLevelDir) : null;
        const currentLevelRfa = (raw.currentLevelRfa && fs.existsSync(raw.currentLevelRfa)) ? path.resolve(raw.currentLevelRfa) : null;
        const currentLevelName = raw.currentLevelName
            ? String(raw.currentLevelName)
            : (currentLevelDir ? path.basename(currentLevelDir) : (currentLevelRfa ? stripRfaPatchSuffix(currentLevelRfa) : null));
        if (!activeMod && !currentModRoot && !currentLevelDir && !currentLevelName) return null;
        return { activeMod: activeMod || "bf1942", currentModRoot, currentLevelDir, currentLevelName, currentLevelRfa };
    }

    function persistLastSession() {
        const snapshot = {
            activeMod: state.activeMod || "bf1942",
            currentModRoot: state.currentModRoot || null,
            currentLevelDir: state.currentLevelDir || null,
            currentLevelName: state.currentLevelName || null,
            currentLevelRfa: state.currentLevelRfa || null,
            savedAt: Date.now()
        };
        if (context.workspaceState) {
            Promise.resolve(context.workspaceState.update("bf1942.lastSession", snapshot)).catch(() => {});
        }
        Promise.resolve(context.globalState.update("bf1942.lastSession", snapshot)).catch(() => {});
    }

    function getCurrentSnapshotKeyObj() {
        const cfg = getEffectiveConfig();
        return buildSnapshotKey({
            modName: state.activeMod || "bf1942",
            modRoot: state.currentModRoot || null,
            gameInstallPath: cfg.gameInstallPath || ""
        });
    }

    function getAuditFreshnessSummary() {
        if (!state.lastModAuditPayload) return null;
        const samples = Array.from(state.modStaleFilesMap.values());
        return {
            isStale: Boolean(state.modValidationStale),
            changedCount: samples.length,
            samplePaths: samples.slice(0, 20),
            savedAt: state.auditSnapshotSavedAt || 0
        };
    }

    function pushFreshnessToOpenAuditPanel() {
        if (!state.activeAuditPanel) return;
        try {
            state.activeAuditPanel.webview.postMessage({
                type: "freshnessUpdate",
                freshness: getAuditFreshnessSummary()
            });
        } catch (_e) {
            // panel may be disposed
        }
    }

    function markModFileChanged(absOrRelPath, prefix = "") {
        if (!state.lastModAuditPayload) return;
        let rel = String(absOrRelPath || "");
        if (state.currentModRoot && path.isAbsolute(rel)) {
            rel = path.relative(state.currentModRoot, rel);
        }
        rel = rel.replace(/\\/g, "/").replace(/^\/+/, "");
        if (!rel || isIgnoredModWatchPath(rel)) return;
        const key = rel.toLowerCase();
        if (key.includes("bf1942/game/")) {
            materialHoverCache = null;
        }
        state.modStaleFilesMap.set(key, prefix ? `${prefix}${rel}` : rel);
        state.modValidationStale = true;
        if (state.modWatchStaleTimer) clearTimeout(state.modWatchStaleTimer);
        state.modWatchStaleTimer = setTimeout(() => {
            state.modWatchStaleTimer = null;
            pushFreshnessToOpenAuditPanel();
            updateStatusBar();
        }, 120);
    }

    function disposeModFileWatcher() {
        if (state.modWatcher) {
            try { state.modWatcher.dispose(); } catch (_e) { /* ignore */ }
            state.modWatcher = null;
        }
        state.modWatcherRoot = "";
    }

    function syncModFileWatcher() {
        const wantedRoot = (state.currentModRoot && fs.existsSync(state.currentModRoot))
            ? path.resolve(state.currentModRoot)
            : "";
        if (wantedRoot.toLowerCase() === String(state.modWatcherRoot || "").toLowerCase()) {
            return;
        }
        disposeModFileWatcher();
        if (!wantedRoot || !vscode.workspace || typeof vscode.workspace.createFileSystemWatcher !== "function") {
            return;
        }
        try {
            const pattern = new vscode.RelativePattern(wantedRoot, "**/*");
            const watcher = vscode.workspace.createFileSystemWatcher(pattern);
            const scheduleStructRefresh = () => {
                if (state.modWatchStructTimer) clearTimeout(state.modWatchStructTimer);
                state.modWatchStructTimer = setTimeout(() => {
                    state.modWatchStructTimer = null;
                    modFilesChangeEmitter.fire({ kind: "structure" });
                }, 250);
            };
            const handleEvent = (uri, kind) => {
                if (!uri || uri.scheme !== "file" || !uri.fsPath) return;
                const rel = path.relative(wantedRoot, uri.fsPath).replace(/\\/g, "/");
                if (!rel || rel.startsWith("..") || isIgnoredModWatchPath(rel)) return;
                state.symbolsMemoryCache.clear();
                state.auditSnapshotMemoryCache.clear();
                if (kind === "create") {
                    markModFileChanged(rel, "+ ");
                    scheduleStructRefresh();
                } else if (kind === "delete") {
                    markModFileChanged(rel, "- ");
                    // Clean up any stale diagnostics pointing directly at the deleted file URI
                    try {
                        const delKey = getCanonicalDiagnosticKey(uri);
                        if (delKey) {
                            const removedLive = liveByKey.delete(delKey);
                            const removedAudit = auditByKey.delete(delKey);
                            if (removedLive || removedAudit) flushDiagnostics();
                        }
                    } catch (_e) { /* ignore */ }
                    scheduleStructRefresh();
                } else if (kind === "change") {
                    markModFileChanged(rel, "");
                }
            };
            watcher.onDidCreate((u) => handleEvent(u, "create"));
            watcher.onDidDelete((u) => handleEvent(u, "delete"));
            watcher.onDidChange((u) => handleEvent(u, "change"));
            state.modWatcher = watcher;
            state.modWatcherRoot = wantedRoot;
        } catch (_err) {
            // ignore watcher setup error on unsupported roots
        }
    }

    function areHelpfulNotificationsEnabled() {
        try {
            return Boolean(vscode.workspace.getConfiguration("bf1942").get("showHelpfulNotifications", true));
        } catch (_e) {
            return true;
        }
    }

    async function disableHelpfulNotifications() {
        try {
            await vscode.workspace.getConfiguration("bf1942").update(
                "showHelpfulNotifications",
                false,
                vscode.ConfigurationTarget.Global
            );
            vscode.window.showInformationMessage("BF1942: Helpful tips muted. You can re-enable them anytime via 'bf1942.showHelpfulNotifications'.");
        } catch (_e) { /* ignore */ }
    }

    function maybeNotifyStaleSnapshot(modName, sig, staleReason) {
        if (!areHelpfulNotificationsEnabled()) return;
        if (!sig || state.notifiedStaleSnapshotSigs.has(sig)) return;
        state.notifiedStaleSnapshotSigs.add(sig);
        Promise.resolve(
            vscode.window.showInformationMessage(
                `BF1942: Cached Audit Snapshot for '${modName}' is out of date (${staleReason}).`,
                "Re-validate Mod",
                "Open Cached Report",
                "Mute Tips"
            )
        ).then((pick) => {
            if (pick === "Re-validate Mod") {
                validateModCommand({ autoOpenAudit: true });
            } else if (pick === "Open Cached Report") {
                openAuditReportForTargetCommand(null);
            } else if (pick === "Mute Tips") {
                disableHelpfulNotifications();
            }
        }).catch(() => {});
    }

    function maybeShowFirstScriptTip() {
        if (!areHelpfulNotificationsEnabled()) return;
        if (context.globalState.get("bf1942.tip.scriptNavigationShown", false)) return;
        const cfg = getEffectiveConfig();
        if (!cfg.gameInstallPath && !state.currentModRoot) return;
        Promise.resolve(context.globalState.update("bf1942.tip.scriptNavigationShown", true)).catch(() => {});
        Promise.resolve(
            vscode.window.showInformationMessage(
                "BF1942 Tip: Ctrl+Click templates, meshes, or sounds to jump inside .rfa archives, use inline CodeLens (3D Assemble / Find Usages), and press Ctrl+. for Quick Fixes.",
                "Getting Started Guide",
                "Got it",
                "Mute Tips"
            )
        ).then((pick) => {
            if (pick === "Getting Started Guide") {
                vscode.commands.executeCommand("bf1942.openWalkthrough");
            } else if (pick === "Mute Tips") {
                disableHelpfulNotifications();
            }
        }).catch(() => {});
    }

    function showModSwitchedNotification(modName, isUnpacked, templateCount) {
        const modeText = isUnpacked ? "Unpacked" : "Installed";
        const tplPart = typeof templateCount === "number" ? ` · ${templateCount.toLocaleString()} template(s) indexed` : "";
        let auditPart = "";
        let buttons = [];
        if (state.lastModAuditPayload) {
            const errs = Number(state.lastModAuditPayload.total_errors) || 0;
            const warns = Number(state.lastModAuditPayload.total_warnings) || 0;
            if (state.modValidationStale) {
                auditPart = ` · Audit out of date`;
                buttons = ["Re-validate Mod", "Open Audit Report", "Browse Symbols"];
            } else {
                auditPart = ` · Audit: ${errs} err, ${warns} warn`;
                buttons = ["Open Audit Report", "Browse Symbols", "Material Matrix"];
            }
        } else {
            buttons = ["Validate Entire Mod", "Browse Symbols", "Getting Started"];
        }
        Promise.resolve(
            vscode.window.showInformationMessage(
                `BF1942: Active mod set to '${modName}' (${modeText})${tplPart}${auditPart}.`,
                ...buttons
            )
        ).then((pick) => {
            if (pick === "Re-validate Mod" || pick === "Validate Entire Mod") {
                validateModCommand({ autoOpenAudit: true });
            } else if (pick === "Open Audit Report") {
                openAuditReportForTargetCommand(null);
            } else if (pick === "Browse Symbols") {
                browseSymbolsCommand();
            } else if (pick === "Material Matrix") {
                vscode.commands.executeCommand("bf1942.openMaterialMatrix");
            } else if (pick === "Getting Started") {
                vscode.commands.executeCommand("bf1942.openWalkthrough");
            }
        }).catch(() => {});
    }

    function getToolbarState() {
        const cfg = getEffectiveConfig();
        const rawCfg = vscode.workspace.getConfiguration("bf1942");
        const debuggerExePath = String(rawCfg.get("debuggerExePath", "") || "").trim();
        const isUnpacked = Boolean(state.currentModRoot);
        const hasUnpackedTarget = Boolean(state.currentModRoot || state.currentLevelDir);
        const isConfigured = Boolean(cfg.gameInstallPath || state.currentModRoot || state.currentLevelDir);
        const hasAudit = Boolean(state.lastModAuditPayload);
        let retailExeFound = false;
        let debuggerExeFound = false;
        let debuggerNeedsSeparate = false;
        try {
            const dbgRunner = require("./debug_runner");
            retailExeFound = Boolean(dbgRunner.resolveRetailExe(cfg.gameInstallPath));
            const dbgHit = dbgRunner.resolveDebuggerExe({
                debuggerExePath,
                currentModRoot: state.currentModRoot || "",
                gameInstallPath: cfg.gameInstallPath || "",
                preferSeparate: hasUnpackedTarget
            });
            debuggerExeFound = Boolean(dbgHit);
            if (hasUnpackedTarget && !debuggerExeFound) {
                debuggerNeedsSeparate = Boolean(dbgRunner.resolveDebuggerExe({
                    debuggerExePath,
                    currentModRoot: state.currentModRoot || "",
                    gameInstallPath: cfg.gameInstallPath || "",
                    preferSeparate: false
                }));
            }
        } catch (_err) {
            // non-fatal
        }
        return {
            modName: state.activeMod || "bf1942",
            modRoot: state.currentModRoot || "",
            levelName: state.currentLevelName || "",
            isUnpacked,
            hasUnpackedTarget,
            retailExeFound,
            debuggerExeFound,
            debuggerNeedsSeparate,
            modeLabel: !isConfigured ? "Setup" : (isUnpacked ? "Unpacked" : "Installed"),
            isConfigured,
            isBusy: Boolean(state.isBusy),
            busyText: state.busyText || "",
            hasAudit,
            isStale: Boolean(state.modValidationStale),
            staleCount: state.modStaleFilesMap ? state.modStaleFilesMap.size : 0,
            auditErrors: hasAudit ? (Number(state.lastModAuditPayload.total_errors) || 0) : 0,
            auditWarnings: hasAudit ? (Number(state.lastModAuditPayload.total_warnings) || 0) : 0
        };
    }

    function restoreSavedAuditSnapshotForActiveMod() {
        if (!state.initialized) return;
        const keyObj = getCurrentSnapshotKeyObj();
        if (state.auditSnapshotKey === keyObj.sig) return;

        let cachedSnap = state.auditSnapshotMemoryCache.get(keyObj.sig) || null;
        let saved = cachedSnap ? cachedSnap.saved : null;
        if (!saved) {
            saved = loadAuditSnapshot(auditSnapshotDir, keyObj);
            if (saved && saved.payload) {
                const flatDiags = [];
                for (const r of (saved.payload.results || [])) {
                    if (Array.isArray(r.diagnostics)) {
                        for (const d of r.diagnostics) flatDiags.push(d);
                    }
                }
                cachedSnap = { saved, allDiags: flatDiags, byteSize: Number(saved._rawBytes) || 0 };
                putByteBudgetedLru(
                    state.auditSnapshotMemoryCache,
                    keyObj.sig,
                    cachedSnap,
                    memCacheLimits.maxAuditEntries,
                    memCacheLimits.maxAuditBytes
                );
            }
        } else {
            // Touch LRU order
            state.auditSnapshotMemoryCache.delete(keyObj.sig);
            state.auditSnapshotMemoryCache.set(keyObj.sig, cachedSnap);
        }
        if (saved && saved.payload) {
            const currentFp = computeModFingerprint(keyObj);
            const diff = diffModFingerprints(saved.fingerprint, currentFp);
            const validatorChanged = Boolean(validatorFingerprint && saved.validatorFingerprint !== validatorFingerprint);
            const allDiags = cachedSnap ? cachedSnap.allDiags : [];
            state.lastModAuditPayload = saved.payload;
            state.auditSnapshotKey = keyObj.sig;
            state.auditSnapshotSavedAt = Number(saved.savedAt) || 0;
            state.auditSnapshotFingerprint = saved.fingerprint || null;
            state.modStaleFilesMap = new Map();
            if (validatorChanged) {
                state.modStaleFilesMap.set("__validator__", "Validator / rules updated — re-validate to apply new checks");
            }
            for (const p of diff.samplePaths) {
                const cleanKey = p.replace(/^[+-]\s+/, "").toLowerCase();
                state.modStaleFilesMap.set(cleanKey, p);
            }
            const isStale = diff.isStale || validatorChanged;
            state.modValidationStale = isStale;
            applyAuditDiagnosticList(allDiags, { preserveStale: true });
            const staleReason = isStale
                ? [
                    validatorChanged ? "validator/rules updated" : "",
                    diff.isStale ? `${diff.changedCount} mod file(s) changed` : ""
                ].filter(Boolean).join(", ")
                : "up to date";
            outputChannel.appendLine(
                `[BF1942] Restored AuditSnapshot for '${keyObj.modName}' (${allDiags.length} finding(s), ${isStale ? `out of date: ${staleReason}` : staleReason})`
            );
            pushFreshnessToOpenAuditPanel();
            if (isStale) {
                maybeNotifyStaleSnapshot(keyObj.modName, keyObj.sig, staleReason);
            }
            return;
        }

        // Switched to another mod with no saved snapshot: clear in-memory pinned problems
        // without deleting the previous mod's persisted snapshot on disk.
        if (state.auditSnapshotKey && state.auditSnapshotKey !== keyObj.sig) {
            auditByKey.clear();
            flushDiagnostics();
            state.allModDiagnostics = null;
            state.lastModAuditPayload = null;
            state.activeAuditScope = null;
            state.problemsScope = null;
            state.hasAuditProblems = false;
            state.modValidationStale = false;
            state.modStaleFilesMap = new Map();
            state.auditSnapshotSavedAt = 0;
            state.auditSnapshotFingerprint = null;
            state.auditSnapshotKey = keyObj.sig;
            auditDiagnosticsChangeEmitter.fire();
            syncAuditProblemsContext();
        }
    }

    function notifyContextIfChanged() {
        const cfg = getEffectiveConfig();
        const scopeTag = state.problemsScope ? `${state.problemsScope.key || state.problemsScope.levelName || ""}` : "";
        const staleCount = state.modStaleFilesMap ? state.modStaleFilesMap.size : 0;
        const auditSig = state.lastModAuditPayload
            ? `${Number(state.lastModAuditPayload.total_errors) || 0}:${Number(state.lastModAuditPayload.total_warnings) || 0}`
            : "none";
        const busySig = state.isBusy ? `1:${state.busyText || ""}` : "0";
        const sig = `${state.activeMod || ""}::${state.currentModRoot || ""}::${state.currentLevelDir || ""}::${state.currentLevelName || ""}::${state.currentLevelRfa || ""}::${cfg.gameInstallPath || ""}::${state.modValidationStale ? `1:${staleCount}` : "0"}::${scopeTag}::${auditSig}::${busySig}`;
        if (sig !== lastEmittedContextSig) {
            lastEmittedContextSig = sig;
            if (state.initialized) {
                persistLastSession();
                syncModFileWatcher();
                restoreSavedAuditSnapshotForActiveMod();
            }
            contextChangeEmitter.fire();
        }
    }

    function updateStatusBar(editor) {
        notifyContextIfChanged();
        const doc = editor ? editor.document : (vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null);
        if (!isBfDocument(doc) && !isBfWorkspaceActive()) {
            statusBarItem.hide();
            return;
        }

        const cfg = getEffectiveConfig();
        if (state.isBusy) {
            statusBarItem.text = `$(sync~spin) BF1942: ${state.busyText || state.activeMod}`;
            statusBarItem.tooltip = "BF1942 Toolkit is indexing/checking scripts...";
            statusBarItem.show();
            return;
        }

        if (!cfg.gameInstallPath && !state.currentModRoot) {
            statusBarItem.text = "$(gear) BF1942: Setup...";
            statusBarItem.command = "bf1942.configurePaths";
            statusBarItem.tooltip = "Click to configure BF1942 game folder & RFA reader (optional — Tier 1 editing already active).";
            statusBarItem.show();
            return;
        }

        statusBarItem.command = "bf1942.selectMod";
        let badge = "";
        if (state.lastSummary) {
            const e = state.lastSummary.errors || 0;
            const w = state.lastSummary.warnings || 0;
            badge = (e > 0 || w > 0) ? ` ($(error)${e} $(warning)${w})` : " $(check)";
        }
        let envLabel = state.activeMod;
        if (state.currentModRoot) {
            envLabel = state.currentLevelName
                ? `${state.activeMod} (Unpacked · ${state.currentLevelName})`
                : `${state.activeMod} (Unpacked Mod)`;
        } else if (state.currentLevelName) {
            envLabel = `${state.activeMod} · ${state.currentLevelName}`;
        }
        const staleTag = (state.lastModAuditPayload && state.modValidationStale)
            ? ` · stale${state.modStaleFilesMap.size > 0 ? ` (${state.modStaleFilesMap.size})` : ""}`
            : "";
        statusBarItem.text = `$(layers) BF1942: ${envLabel}${badge}${staleTag}${state.problemsScope ? ` $(filter)${state.problemsScope.label || state.problemsScope.levelName || ""}` : ""}`;
        const storageSum = packerHooks && typeof packerHooks.getStorageStatusSummary === "function"
            ? packerHooks.getStorageStatusSummary()
            : null;
        const backupTip = storageSum
            ? (storageSum.backupsMode === "disabled"
                ? "Backups: Disabled"
                : (storageSum.backupRoot ? `Backups: ${storageSum.backupTotalLabel} (${storageSum.backupRoot})` : "Backups: Ask on first overwrite"))
            : null;
        const summaryTip = state.lastSummary
            ? `Last Check: ${state.lastSummary.errors || 0} error(s), ${state.lastSummary.warnings || 0} warning(s)${state.lastSummary.infos ? `, ${state.lastSummary.infos} info` : ""}`
            : null;
        const staleSamples = Array.from(state.modStaleFilesMap.values());
        const stalePreview = staleSamples.length > 0
            ? ` (${staleSamples.slice(0, 4).join(", ")}${staleSamples.length > 4 ? ` +${staleSamples.length - 4} more` : ""})`
            : "";
        const auditTip = state.lastModAuditPayload
            ? (state.modValidationStale
                ? `Audit Snapshot: Out of date — ${staleSamples.length || "mod"} file(s) changed${stalePreview}. Click to Re-validate Mod.`
                : `Audit Snapshot: Up to date (${state.allModDiagnostics ? state.allModDiagnostics.length : 0} finding(s))`)
            : (state.hasAuditProblems
                ? "Pinned Mod / Audit Problems: Active (run 'BF1942: Clear Audit Problems' to dismiss)"
                : null);
        const tipLines = [
            `Active Mod: ${state.activeMod}`,
            state.currentModRoot ? `Unpacked Mod Root: ${state.currentModRoot}` : null,
            state.currentLevelName ? `Active Level: ${state.currentLevelName}` : (state.currentModRoot ? "Editing Mod Objects / Game Scripts" : "Standalone Script Mode"),
            summaryTip,
            auditTip,
            backupTip,
            getWorkspaceDevEnvOverride() ? "Dev Environment: Manual Override" : "Dev Environment: Auto-Detected",
            "Click to switch active BF1942 mod or dev folder"
        ].filter(Boolean);
        statusBarItem.tooltip = tipLines.join("\n");
        statusBarItem.show();
    }

    let warmValidatorWorker = null;
    let warmWorkerBusy = false;
    let workerReqSeq = 0;
    const liveOneShotWorkers = new Set();

    function terminateWarmValidatorWorker() {
        const w = warmValidatorWorker;
        warmValidatorWorker = null;
        warmWorkerBusy = false;
        if (w) {
            w.on("error", () => {});
            try { Promise.resolve(w.terminate()).catch(() => {}); } catch (_e) { /* ignore */ }
        }
    }

    function disposeValidatorWorkers() {
        if (typeof state.cancelActiveChild === "function") {
            try { state.cancelActiveChild("Extension deactivated"); } catch (_e) { /* ignore */ }
        }
        terminateWarmValidatorWorker();
        for (const w of Array.from(liveOneShotWorkers)) {
            liveOneShotWorkers.delete(w);
            w.on("error", () => {});
            try { Promise.resolve(w.terminate()).catch(() => {}); } catch (_e) { /* ignore */ }
        }
    }

    function runValidatorWorker(args, opts = {}) {
        return new Promise((resolve, reject) => {
            if (!fs.existsSync(validatorWorkerPath)) {
                reject(new Error(`Bundled pure-JS validator worker not found at ${validatorWorkerPath}`));
                return;
            }

            if (opts.trackChild && typeof state.cancelActiveChild === "function") {
                try { state.cancelActiveChild("Superseded by newer check"); } catch (_e) { /* ignore */ }
            }

            const useDedicated = Boolean(opts.dedicated) || warmWorkerBusy;
            let worker = null;
            if (useDedicated) {
                worker = new Worker(validatorWorkerPath);
                liveOneShotWorkers.add(worker);
            } else {
                if (!warmValidatorWorker) {
                    const w = new Worker(validatorWorkerPath);
                    w.on("error", () => {
                        if (warmValidatorWorker === w && !warmWorkerBusy) warmValidatorWorker = null;
                    });
                    w.on("exit", () => {
                        if (warmValidatorWorker === w && !warmWorkerBusy) warmValidatorWorker = null;
                    });
                    w.unref();
                    warmValidatorWorker = w;
                }
                worker = warmValidatorWorker;
                warmWorkerBusy = true;
                try { worker.ref(); } catch (_e) { /* ignore */ }
            }

            const reqId = ++workerReqSeq;
            let settled = false;
            let cancelDisp = null;
            let timeoutHandle = null;

            const detachListeners = () => {
                if (!worker) return;
                worker.off("message", onMessage);
                worker.off("error", onError);
                worker.off("exit", onExit);
            };

            const releaseWorker = (terminateIt) => {
                detachListeners();
                if (useDedicated) {
                    liveOneShotWorkers.delete(worker);
                    worker.on("error", () => {});
                    try { Promise.resolve(worker.terminate()).catch(() => {}); } catch (_e) { /* ignore */ }
                } else if (worker === warmValidatorWorker) {
                    if (terminateIt) {
                        terminateWarmValidatorWorker();
                    } else {
                        warmWorkerBusy = false;
                        try { worker.unref(); } catch (_e) { /* ignore */ }
                    }
                }
            };

            const cleanup = (terminateIt) => {
                if (cancelDisp) {
                    try { cancelDisp.dispose(); } catch (_e) { /* ignore */ }
                    cancelDisp = null;
                }
                if (timeoutHandle) {
                    clearTimeout(timeoutHandle);
                    timeoutHandle = null;
                }
                if (opts.trackChild && state.activeChild === worker) {
                    state.activeChild = null;
                    state.cancelActiveChild = null;
                }
                releaseWorker(terminateIt);
            };

            const finish = (result, terminateIt = false) => {
                if (settled) return;
                settled = true;
                cleanup(terminateIt);
                resolve(result);
            };

            const onMessage = (msg) => {
                if (!msg || msg.id !== reqId) return;
                if (msg.type === "progress") {
                    if (typeof opts.onProgress === "function") {
                        try { opts.onProgress(String(msg.line || "")); } catch (_e) { /* ignore */ }
                    }
                    return;
                }
                if (msg.type === "result") {
                    finish({
                        exitCode: typeof msg.exitCode === "number" ? msg.exitCode : 0,
                        stdout: msg.stdout || "",
                        stderr: msg.stderr || "",
                        err: null,
                        cancelled: Boolean(opts.token && opts.token.isCancellationRequested)
                    }, false);
                    return;
                }
                if (msg.type === "error") {
                    const errObj = new Error(msg.error || "Validator worker error");
                    finish({
                        exitCode: -1,
                        stdout: "",
                        stderr: msg.stack || msg.error || "Validator worker error",
                        err: errObj,
                        cancelled: false
                    }, false);
                }
            };

            const onError = (err) => {
                finish({
                    exitCode: -1,
                    stdout: "",
                    stderr: (err && err.message) || String(err),
                    err,
                    cancelled: false
                }, true);
            };

            const onExit = (code) => {
                if (!settled) {
                    finish({
                        exitCode: typeof code === "number" ? code : -1,
                        stdout: "",
                        stderr: `Validator worker exited unexpectedly (code ${code})`,
                        err: new Error(`Validator worker exited unexpectedly (code ${code})`),
                        cancelled: Boolean(opts.token && opts.token.isCancellationRequested)
                    }, true);
                }
            };

            worker.on("message", onMessage);
            worker.on("error", onError);
            worker.on("exit", onExit);

            const abortThisJob = (reason) => {
                finish({
                    exitCode: -1,
                    stdout: "",
                    stderr: reason || "",
                    err: null,
                    cancelled: true
                }, true);
            };

            const timeoutMs = typeof opts.timeoutMs === "number" ? opts.timeoutMs : 90000;
            if (timeoutMs > 0) {
                timeoutHandle = setTimeout(() => {
                    if (!settled) {
                        outputChannel.appendLine(`[BF1942] Command timed out after ${Math.round(timeoutMs / 1000)}s: ${args.join(" ")}`);
                        abortThisJob(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
                    }
                }, timeoutMs);
            }

            if (opts.token) {
                if (opts.token.isCancellationRequested) {
                    abortThisJob("Cancelled by user");
                    return;
                }
                if (typeof opts.token.onCancellationRequested === "function") {
                    cancelDisp = opts.token.onCancellationRequested(() => abortThisJob("Cancelled by user"));
                }
            }
            if (opts.trackChild) {
                state.activeChild = worker;
                state.cancelActiveChild = abortThisJob;
            }

            worker.postMessage({ id: reqId, args: Array.from(args, (a) => String(a)) });
        });
    }

    function execTool(args, opts = {}) {
        return runValidatorWorker(args, opts);
    }

    function runAuditWithProgress(auditArgs, progress, token) {
        const isMultiPhase = auditArgs.includes("audit-mod") && auditArgs.includes("--include-levels");
        let lastPct = 0;
        let lastCur = 0;
        let lastTot = 0;
        let phase = 0;

        return runValidatorWorker(auditArgs, {
            dedicated: true,
            timeoutMs: 0,
            token,
            onProgress: (ln) => {
                const pm = /^PROGRESS\s+(\d+)\/(\d+)\s+(.*)$/.exec(String(ln || "").trim());
                if (!pm) return;
                const cur = parseInt(pm[1], 10);
                const tot = Math.max(1, parseInt(pm[2], 10));
                if (isMultiPhase && phase === 0 && lastTot > 0 && (tot !== lastTot || cur < lastCur)) {
                    phase = 1;
                }
                lastCur = cur;
                lastTot = tot;
                let pct;
                let phaseLabel = "";
                if (isMultiPhase) {
                    if (phase === 0) {
                        pct = Math.min(25, Math.round((cur / tot) * 25));
                        phaseLabel = "Mod scripts ";
                    } else {
                        pct = Math.min(100, 25 + Math.round((cur / tot) * 75));
                        phaseLabel = "Levels ";
                    }
                } else {
                    pct = Math.min(100, Math.round((cur / tot) * 100));
                }
                const inc = Math.max(0, pct - lastPct);
                lastPct = pct;
                if (progress && typeof progress.report === "function") {
                    progress.report({ increment: inc, message: `${phaseLabel}(${cur}/${tot}) ${pm[3]}` });
                }
            }
        });
    }

    function buildCommonCliArgs(cfg, modName, modRootPath = null) {
        const args = [];
        if (modRootPath) {
            args.push("--mod-root", modRootPath);
        }
        if (cfg.gameInstallPath) {
            args.push("--game-dir", cfg.gameInstallPath);
            if (!modRootPath && modName && modName.toLowerCase() !== "bf1942") {
                args.push("--mod", modName);
            }
        }
        if (modRootPath && modName && modName.toLowerCase() !== "bf1942") {
            args.push("--mod", modName);
        }
        args.push("--cache-dir", cacheDir);
        return args;
    }

    function buildOpenRfaUriMap() {
        const map = new Map();
        for (const td of (vscode.workspace.textDocuments || [])) {
            if (!td || !td.uri || td.uri.scheme !== RFA_URI_SCHEME) continue;
            const ck = getCanonicalDiagnosticKey(td.uri);
            if (ck && ck.startsWith("rfa::")) {
                map.set(ck, td.uri);
            }
        }
        return map;
    }

    function buildDiagnosticsByUri(diags, sourceLabel = "BF1942") {
        const byKey = new Map();
        const items = Array.isArray(diags) ? diags : [];

        // Index open bf1942-rfa:// documents by canonical (rfaPath, rfaMember) key so diagnostics
        // bind to the exact open tab URI even if layer labels, query encoding, or casing differ.
        const openRfaUriMap = buildOpenRfaUriMap();

        for (const d of items) {
            let fileUri = null;
            const absPath = d.abs_path || d.absPath || "";
            const rfaPath = d.rfa_path || d.rfaPath || "";
            const rfaMember = d.rfa_member || d.rfaMember || "";
            if (rfaPath && rfaMember) {
                const rk = `rfa::${path.resolve(rfaPath).toLowerCase()}::${rfaMember.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`;
                fileUri = openRfaUriMap.get(rk) || vscode.Uri.from(buildRfaUriComponents(rfaPath, rfaMember, d.layer || "LEVEL"));
            } else if (absPath) {
                fileUri = vscode.Uri.file(absPath);
            }
            if (!fileUri) continue;

            const canonKey = getCanonicalDiagnosticKey(fileUri);
            if (!canonKey) continue;
            if (!byKey.has(canonKey)) byKey.set(canonKey, { uri: fileUri, list: [], seen: new Set() });

            const lineIdx = Math.max(0, (d.line || 1) - 1);
            const range = new vscode.Range(lineIdx, 0, lineIdx, 200);
            let sev = vscode.DiagnosticSeverity.Warning;
            if (d.severity === "ERROR") sev = vscode.DiagnosticSeverity.Error;
            else if (d.severity === "INFO") sev = vscode.DiagnosticSeverity.Information;

            const msg = d.message || d.code || "BF1942 issue";
            const code = d.code || "BF42";
            const dedupKey = `${lineIdx}::${sev}::${code}::${msg}`;
            const bucket = byKey.get(canonKey);
            if (bucket.seen.has(dedupKey)) continue;
            bucket.seen.add(dedupKey);

            const diag = new vscode.Diagnostic(range, msg, sev);
            diag.source = sourceLabel;
            diag.code = code;
            bucket.list.push(diag);
        }
        return byKey;
    }

    function getConfiguredProblemsPanelScope() {
        const raw = String(vscode.workspace.getConfiguration("bf1942").get("problemsPanelScope", "visibleEditors") || "visibleEditors");
        return (raw === "activeLevel" || raw === "all") ? raw : "visibleEditors";
    }

    function getVisibleEditorCanonicalKeys() {
        const keys = new Set();
        const editors = Array.isArray(vscode.window.visibleTextEditors) ? vscode.window.visibleTextEditors : [];
        for (const ed of editors) {
            if (!ed || !ed.document || !ed.document.uri) continue;
            const ck = getCanonicalDiagnosticKey(ed.document.uri);
            if (ck) keys.add(ck);
        }
        const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (activeDoc && activeDoc.uri) {
            const ck = getCanonicalDiagnosticKey(activeDoc.uri);
            if (ck) keys.add(ck);
        }
        return keys;
    }

    function uriToScopeProbe(uri) {
        if (!uri) return {};
        if (uri.scheme === "file") return { abs_path: uri.fsPath };
        if (uri.scheme === RFA_URI_SCHEME) {
            const p = parseRfaUri(uri) || {};
            return { rfa_path: p.rfaPath || "", rfa_member: p.rfaMember || "" };
        }
        return {};
    }

    function flushDiagnostics() {
        const openRfaUriMap = buildOpenRfaUriMap();
        // Keep stored entry URIs synced with any open bf1942-rfa:// tabs so rebind checks stay O(1)
        for (const [ck, openUri] of openRfaUriMap.entries()) {
            const ae = auditByKey.get(ck);
            if (ae) ae.uri = openUri;
            const le = liveByKey.get(ck);
            if (le) le.uri = openUri;
        }
        const mergedEntries = mergeDiagnosticLayers(auditByKey, liveByKey, openRfaUriMap);
        let publishMode = getConfiguredProblemsPanelScope();
        if (state.problemsScope) {
            if (state.problemsScope.kind === "visibleEditors") {
                publishMode = "visibleEditors";
            } else {
                // Explicit level, folder, file, or "all" override: auditByKey is already scoped to it
                publishMode = "all";
            }
        }
        const visibleKeys = publishMode === "all" ? null : getVisibleEditorCanonicalKeys();
        const activeLvlScope = (publishMode === "activeLevel" && (state.currentLevelName || state.currentLevelDir))
            ? { levelName: state.currentLevelName || "", levelDir: state.currentLevelDir || null }
            : null;
        const entries = filterPublishedDiagnostics(mergedEntries, {
            mode: publishMode,
            visibleCanonicalKeys: visibleKeys,
            activeLevelMatcher: activeLvlScope
                ? (uri) => diagnosticMatchesLevelScope(uriToScopeProbe(uri), activeLvlScope)
                : null
        });
        if (entries.length === 0) {
            if (publishedByUriStr.size > 0) {
                diagnosticCollection.clear();
                publishedByUriStr.clear();
            }
            return;
        }
        // Diff against previously published URIs and publish per-URI via set(uri, list).
        // IMPORTANT: Never use the bulk set(entries) array overload on large audits — VS Code's
        // ExtHostDiagnostics enforces _maxDiagnosticsTotal (~1,100) per set(entries) call and
        // silently drops all remaining files!
        const nextByUriStr = new Map();
        for (const [uri, list] of entries) {
            nextByUriStr.set(uri.toString(), { uri, list });
        }
        // If narrowing to a small filter scope from a large audit, clear once instead of thousands of deletes
        if (publishedByUriStr.size > 50 && nextByUriStr.size * 2 < publishedByUriStr.size) {
            diagnosticCollection.clear();
            publishedByUriStr.clear();
        } else {
            for (const [uriStr, prev] of publishedByUriStr.entries()) {
                if (!nextByUriStr.has(uriStr)) {
                    diagnosticCollection.delete(prev.uri);
                    publishedByUriStr.delete(uriStr);
                }
            }
        }
        for (const [uriStr, next] of nextByUriStr.entries()) {
            const prev = publishedByUriStr.get(uriStr);
            if (prev && prev.list === next.list) continue;
            diagnosticCollection.set(next.uri, next.list);
            publishedByUriStr.set(uriStr, next);
        }
    }

    function hasAuditDiagnosticsForUri(uri) {
        const ck = getCanonicalDiagnosticKey(uri);
        if (!ck) return false;
        const entry = auditByKey.get(ck);
        return Boolean(entry && Array.isArray(entry.list) && entry.list.length > 0);
    }

    function hasAnyDiagnosticsForUri(uri) {
        const ck = getCanonicalDiagnosticKey(uri);
        if (!ck) return false;
        const ae = auditByKey.get(ck);
        if (ae && Array.isArray(ae.list) && ae.list.length > 0) return true;
        const le = liveByKey.get(ck);
        return Boolean(le && Array.isArray(le.list) && le.list.length > 0);
    }

    function clearLiveDiagnostics() {
        if (liveByKey.size === 0) return;
        liveByKey.clear();
        flushDiagnostics();
    }

    function rebindOpenRfaUriIfNeeded(uri) {
        if (!uri || uri.scheme !== RFA_URI_SCHEME) return;
        const ck = getCanonicalDiagnosticKey(uri);
        if (!ck) return;
        const targetStr = uri.toString();
        const ae = auditByKey.get(ck);
        const le = liveByKey.get(ck);
        const needsAuditRebind = Boolean(ae && ae.uri && ae.uri.toString() !== targetStr);
        const needsLiveRebind = Boolean(le && le.uri && le.uri.toString() !== targetStr);
        if (needsAuditRebind || needsLiveRebind) {
            if (needsAuditRebind) ae.uri = uri;
            if (needsLiveRebind) le.uri = uri;
            flushDiagnostics();
        }
    }

    function diagnosticMatchesLevelScope(d, scope) {
        if (!d || !scope) return true;
        const abs = String(d.abs_path || d.absPath || "");
        const rfa = String(d.rfa_path || d.rfaPath || "");
        const mem = String(d.rfa_member || d.rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();

        if (scope.kind === "file") {
            if (scope.absPath && abs) {
                return path.resolve(abs).toLowerCase() === path.resolve(scope.absPath).toLowerCase();
            }
            if (scope.rfaPath && scope.rfaMember && rfa && mem) {
                const wantRfa = path.resolve(scope.rfaPath).toLowerCase();
                const wantMem = String(scope.rfaMember).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
                return path.resolve(rfa).toLowerCase() === wantRfa && mem === wantMem;
            }
            return false;
        }

        if (scope.kind === "folder") {
            if (scope.absPath && abs) {
                const dirLow = path.resolve(scope.absPath).toLowerCase();
                const absLow = path.resolve(abs).toLowerCase();
                return absLow === dirLow || absLow.startsWith(dirLow + path.sep);
            }
            if (Array.isArray(scope.rfaPaths) && scope.rfaPaths.length > 0 && rfa) {
                const rfaLow = path.resolve(rfa).toLowerCase();
                const inRfa = scope.rfaPaths.some((p) => path.resolve(p).toLowerCase() === rfaLow);
                if (!inRfa) return false;
                if (scope.rfaPrefix) {
                    const pref = String(scope.rfaPrefix).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
                    if (pref && !(mem === pref || mem.startsWith(pref + "/"))) return false;
                }
                return true;
            }
            return false;
        }

        const lvlLow = String(scope.levelName || "").toLowerCase();
        const dirNorm = scope.levelDir ? (path.resolve(scope.levelDir).toLowerCase() + path.sep) : "";

        if (dirNorm && abs) {
            const absLow = path.resolve(abs).toLowerCase();
            if (absLow === path.resolve(scope.levelDir).toLowerCase() || absLow.startsWith(dirNorm)) {
                return true;
            }
        }
        if (lvlLow && rfa) {
            const rfaInfo = detectModFromRfaPath(rfa);
            if (rfaInfo && rfaInfo.isLevelRfa && stripRfaPatchSuffix(rfa).toLowerCase() === lvlLow) {
                return true;
            }
        }
        if (lvlLow && mem.startsWith(`bf1942/levels/${lvlLow}/`)) {
            return true;
        }
        if (lvlLow && abs) {
            const normAbs = abs.replace(/\\/g, "/").toLowerCase();
            if (normAbs.includes(`/levels/${lvlLow}/`) || normAbs.endsWith(`/levels/${lvlLow}`)) {
                return true;
            }
        }
        return false;
    }

    function applyDiagnosticList(diags, options = {}) {
        const bypassScope = Boolean(options.bypassScope);
        const byKey = buildDiagnosticsByUri(diags, "BF1942");
        const hadLive = liveByKey.size > 0;
        // Active-level scoping: replace live diagnostics without touching pinned auditByKey
        // and without ever duplicating any canonical file already owned by auditByKey.
        liveByKey.clear();
        for (const [canonKey, entry] of byKey.entries()) {
            if (auditByKey.has(canonKey)) {
                continue;
            }
            // When Problems panel is explicitly scoped to a single level, don't leak other files into Problems
            // (unless the user explicitly triggered a single-file check on the active tab).
            if (state.problemsScope && !bypassScope) {
                const uri = entry.uri;
                const probe = uri.scheme === "file"
                    ? { abs_path: uri.fsPath }
                    : (uri.scheme === RFA_URI_SCHEME ? (() => {
                        const p = parseRfaUri(uri) || {};
                        return { rfa_path: p.rfaPath || "", rfa_member: p.rfaMember || "" };
                    })() : {});
                if (!diagnosticMatchesLevelScope(probe, state.problemsScope)) {
                    continue;
                }
            }
            liveByKey.set(canonKey, entry);
        }
        if (hadLive || liveByKey.size > 0 || options.forceFlush) {
            flushDiagnostics();
        }
        return byKey.size;
    }

    function syncAuditProblemsContext() {
        if (vscode.commands && typeof vscode.commands.executeCommand === "function") {
            Promise.resolve(
                vscode.commands.executeCommand("setContext", "bf1942.hasAuditProblems", Boolean(state.hasAuditProblems))
            ).catch(() => {});
            Promise.resolve(
                vscode.commands.executeCommand("setContext", "bf1942.hasProblemsScope", Boolean(state.problemsScope))
            ).catch(() => {});
        }
    }

    function renderAuditCollectionFromState() {
        const source = Array.isArray(state.allModDiagnostics) ? state.allModDiagnostics : [];
        const hasNarrowingScope = Boolean(
            state.problemsScope &&
            state.problemsScope.kind !== "all" &&
            state.problemsScope.kind !== "visibleEditors"
        );
        const visible = hasNarrowingScope
            ? source.filter((d) => diagnosticMatchesLevelScope(d, state.problemsScope))
            : source;
        const byKey = buildDiagnosticsByUri(visible, "BF1942 Audit");
        liveByKey.clear();
        auditByKey.clear();
        for (const [canonKey, entry] of byKey.entries()) {
            auditByKey.set(canonKey, entry);
        }
        state.hasAuditProblems = source.length > 0;
        flushDiagnostics();
        auditDiagnosticsChangeEmitter.fire();
        syncAuditProblemsContext();
        updateStatusBar();
        return { fileCount: byKey.size, diagCount: visible.length };
    }

    function applyAuditDiagnosticList(diags, options = {}) {
        const items = Array.isArray(diags) ? diags.slice() : [];
        state.allModDiagnostics = items;
        if (!options.keepScope) {
            state.problemsScope = null;
        }
        if (!options.preserveStale) {
            state.modValidationStale = false;
            state.modStaleFilesMap = new Map();
        }
        const res = renderAuditCollectionFromState();
        return res.fileCount;
    }

    function clearAuditProblemsCommand() {
        const keyObj = getCurrentSnapshotKeyObj();
        deleteAuditSnapshot(auditSnapshotDir, keyObj);
        state.auditSnapshotMemoryCache.delete(keyObj.sig);
        auditByKey.clear();
        flushDiagnostics();
        state.allModDiagnostics = null;
        state.lastModAuditPayload = null;
        state.activeAuditScope = null;
        state.auditSnapshotKey = "";
        state.auditSnapshotSavedAt = 0;
        state.auditSnapshotFingerprint = null;
        state.modStaleFilesMap = new Map();
        state.problemsScope = null;
        state.hasAuditProblems = false;
        state.modValidationStale = false;
        auditDiagnosticsChangeEmitter.fire();
        syncAuditProblemsContext();
        updateStatusBar();
        pushFreshnessToOpenAuditPanel();
        vscode.window.showInformationMessage("BF1942: Cleared pinned Audit Problems and saved Audit Snapshot.");
    }

    function clearProblemsScopeCommand() {
        if (!state.problemsScope) return;
        state.problemsScope = null;
        renderAuditCollectionFromState();
        const defMode = getConfiguredProblemsPanelScope();
        const label = defMode === "visibleEditors"
            ? "visible editor file(s) only"
            : (defMode === "activeLevel" ? "active level" : "all mod findings");
        vscode.window.showInformationMessage(`BF1942 Problems: Scope reset to default (${label}).`);
    }

    async function filterProblemsToTargetCommand(target = null) {
        let resolved = target;
        if (!resolved || typeof resolved !== "object") {
            const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
            if (!activeDoc) {
                vscode.window.showInformationMessage("BF1942: Open a file or right-click a file/folder in the BF1942 Files view to filter Problems.");
                return;
            }
            if (activeDoc.uri.scheme === "file") {
                resolved = { kind: "file", label: path.basename(activeDoc.uri.fsPath), absPath: activeDoc.uri.fsPath };
            } else if (activeDoc.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(activeDoc.uri);
                if (parsed && parsed.rfaPath && parsed.rfaMember) {
                    resolved = {
                        kind: "file",
                        label: path.posix.basename(String(parsed.rfaMember).replace(/\\/g, "/")),
                        rfaPath: parsed.rfaPath,
                        rfaMember: parsed.rfaMember
                    };
                }
            }
        }
        if (!resolved) return;

        const key = resolved.kind === "file"
            ? (resolved.absPath ? `file::${path.resolve(resolved.absPath).toLowerCase()}` : `rfafile::${path.resolve(resolved.rfaPath || "").toLowerCase()}::${String(resolved.rfaMember || "").toLowerCase()}`)
            : (resolved.absPath ? `dir::${path.resolve(resolved.absPath).toLowerCase()}` : `rfadir::${(resolved.rfaPaths || []).map((p) => path.resolve(p).toLowerCase()).join("|")}::${String(resolved.rfaPrefix || "").toLowerCase()}`);

        if (!Array.isArray(state.allModDiagnostics) || state.allModDiagnostics.length === 0) {
            if (resolved.kind === "file" && resolved.absPath && /\.(?:con|inc|ssc|rs)$/i.test(resolved.absPath)) {
                try {
                    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved.absPath));
                    await runCheck(doc, { silent: false });
                    await vscode.commands.executeCommand("workbench.actions.view.problems");
                    return;
                } catch (_e) { /* fall through */ }
            }
            const pick = await vscode.window.showInformationMessage(
                `BF1942: No mod-wide findings are loaded yet to filter for '${resolved.label || "target"}'. Run 'Validate Entire Mod' first?`,
                "Validate Entire Mod"
            );
            if (pick === "Validate Entire Mod") {
                await validateModCommand();
            }
            return;
        }

        // Toggle off if already filtered to this exact target
        if (state.problemsScope && state.problemsScope.key === key) {
            clearProblemsScopeCommand();
            return;
        }

        state.problemsScope = Object.assign({}, resolved, { key });
        const res = renderAuditCollectionFromState();
        await vscode.commands.executeCommand("workbench.actions.view.problems");
        vscode.window.showInformationMessage(
            `BF1942 Problems: Filtered to '${resolved.label}' (${res.diagCount} finding(s) in ${res.fileCount} file(s)). Use 'Clear Problems Filter' to show all.`
        );
    }

    function buildFallbackAuditPayloadFromState() {
        if (!Array.isArray(state.allModDiagnostics) || state.allModDiagnostics.length === 0) {
            return null;
        }
        let errs = 0;
        let warns = 0;
        for (const d of state.allModDiagnostics) {
            const sev = String((d && d.severity) || "WARN").toUpperCase();
            if (sev === "ERROR") errs++;
            else if (sev === "WARN") warns++;
        }
        return {
            ok: true,
            audit_kind: "full-mod",
            mod: state.activeMod || "bf1942",
            source: state.currentModRoot || state.currentLevelDir || "",
            mode: "all",
            scripts_scanned: 0,
            overrides_count: 0,
            total_levels: 0,
            levels_with_issues: 1,
            levels_with_cross_deps: 0,
            total_errors: errs,
            total_warnings: warns,
            dependency_graph: [],
            results: [
                {
                    level: state.activeMod || "bf1942",
                    archives: [],
                    errors: errs,
                    warnings: warns,
                    diagnostics: state.allModDiagnostics.slice()
                }
            ]
        };
    }

    function normalizeAuditSourceDir(rawSource) {
        const s = String(rawSource || "").trim();
        if (!s) return "";
        const cleaned = s.replace(/\s+\((?:Unpacked\s+)?Mod:\s*[^)]+\)\s*$/i, "").trim();
        if (cleaned && fs.existsSync(cleaned)) {
            try {
                if (fs.statSync(cleaned).isDirectory()) return path.resolve(cleaned);
            } catch (_e) { /* ignore */ }
        }
        return "";
    }

    function buildAuditBreadcrumbs(basePayload, targetScope) {
        const modName = String((basePayload && basePayload.mod) || state.activeMod || "bf1942");
        const crumbs = [{ label: `${modName} (Full Mod)`, scope: null }];
        if (!targetScope || typeof targetScope !== "object") return crumbs;

        if (targetScope.kind === "level") {
            const lvlName = String(targetScope.levelName || targetScope.label || "Level");
            crumbs.push({ label: `Level: ${lvlName}`, scope: targetScope });
            return crumbs;
        }
        if (targetScope.kind === "group") {
            crumbs.push({ label: String(targetScope.label || targetScope.groupName || "Area"), scope: targetScope });
            return crumbs;
        }

        if (targetScope.absPath) {
            const absResolved = path.resolve(targetScope.absPath);
            const absLow = absResolved.toLowerCase();
            let modRoot = null;
            for (const cand of [state.currentModRoot, normalizeAuditSourceDir(basePayload && basePayload.source)]) {
                if (!cand || !fs.existsSync(cand)) continue;
                const rootRes = path.resolve(cand);
                const rootLow = rootRes.toLowerCase();
                if (absLow === rootLow || absLow.startsWith(rootLow + path.sep)) {
                    modRoot = rootRes;
                    break;
                }
            }

            if (modRoot) {
                const rel = path.relative(modRoot, absResolved).replace(/\\/g, "/");
                const segs = rel ? rel.split("/").filter(Boolean) : [];
                let startIdx = 0;
                let curPath = modRoot;

                if (segs.length >= 3 && segs[0].toLowerCase() === "bf1942" && segs[1].toLowerCase() === "levels") {
                    curPath = path.join(modRoot, segs[0], segs[1], segs[2]);
                    const lvlName = segs[2];
                    crumbs.push({
                        label: `Level: ${lvlName}`,
                        scope: segs.length === 3
                            ? targetScope
                            : { kind: "level", label: lvlName, levelName: lvlName, levelDir: curPath, modName }
                    });
                    startIdx = 3;
                } else if (segs.length >= 2 && segs[0].toLowerCase() === "bf1942" && segs[1].toLowerCase() === "game") {
                    curPath = path.join(modRoot, segs[0], segs[1]);
                    crumbs.push({
                        label: "bf1942/game",
                        scope: segs.length === 2
                            ? targetScope
                            : { kind: "folder", label: "bf1942/game", absPath: curPath }
                    });
                    startIdx = 2;
                }

                for (let i = startIdx; i < segs.length; i++) {
                    curPath = path.join(curPath, segs[i]);
                    const isLast = i === segs.length - 1;
                    crumbs.push({
                        label: segs[i],
                        scope: isLast ? targetScope : { kind: "folder", label: segs[i], absPath: curPath }
                    });
                }
                return crumbs;
            }

            const lvlHit = detectLevelRoot(absResolved);
            if (lvlHit && lvlHit.levelDir) {
                const lvlRes = path.resolve(lvlHit.levelDir);
                const rel = path.relative(lvlRes, absResolved).replace(/\\/g, "/");
                const segs = rel ? rel.split("/").filter(Boolean) : [];
                crumbs.push({
                    label: `Level: ${lvlHit.levelName}`,
                    scope: segs.length === 0
                        ? targetScope
                        : { kind: "level", label: lvlHit.levelName, levelName: lvlHit.levelName, levelDir: lvlRes, modName }
                });
                let curPath = lvlRes;
                for (let i = 0; i < segs.length; i++) {
                    curPath = path.join(curPath, segs[i]);
                    const isLast = i === segs.length - 1;
                    crumbs.push({
                        label: segs[i],
                        scope: isLast ? targetScope : { kind: "folder", label: segs[i], absPath: curPath }
                    });
                }
                return crumbs;
            }

            crumbs.push({ label: String(targetScope.label || path.basename(absResolved)), scope: targetScope });
            return crumbs;
        }

        const rfaPaths = Array.isArray(targetScope.rfaPaths) && targetScope.rfaPaths.length > 0
            ? targetScope.rfaPaths
            : (targetScope.rfaPath ? [targetScope.rfaPath] : []);
        if (rfaPaths.length > 0) {
            const primaryRfa = rfaPaths[0];
            const rfaInfo = detectModFromRfaPath(primaryRfa);
            const rawMember = String(targetScope.rfaMember || targetScope.rfaPrefix || "")
                .replace(/\\/g, "/")
                .replace(/^\/+|\/+$/g, "");
            let segs = rawMember ? rawMember.split("/").filter(Boolean) : [];

            if (rfaInfo && rfaInfo.isLevelRfa) {
                const lvlName = stripRfaPatchSuffix(primaryRfa);
                let basePrefix = "";
                if (segs.length >= 3 && segs[0].toLowerCase() === "bf1942" && segs[1].toLowerCase() === "levels") {
                    basePrefix = `${segs[0]}/${segs[1]}/${segs[2]}`;
                    segs = segs.slice(3);
                }
                crumbs.push({
                    label: `Level: ${lvlName}`,
                    scope: segs.length === 0
                        ? targetScope
                        : { kind: "level", label: lvlName, levelName: lvlName, levelRfa: primaryRfa, modName: rfaInfo.modName || modName }
                });
                let pref = basePrefix;
                for (let i = 0; i < segs.length; i++) {
                    pref = pref ? `${pref}/${segs[i]}` : segs[i];
                    const isLast = i === segs.length - 1;
                    crumbs.push({
                        label: segs[i],
                        scope: isLast ? targetScope : { kind: "folder", label: segs[i], rfaPaths, rfaPrefix: pref }
                    });
                }
                return crumbs;
            }

            const archLabel = path.basename(primaryRfa);
            crumbs.push({
                label: archLabel,
                scope: segs.length === 0
                    ? targetScope
                    : { kind: "folder", label: archLabel, rfaPaths, rfaPrefix: "" }
            });
            let pref = "";
            for (let i = 0; i < segs.length; i++) {
                pref = pref ? `${pref}/${segs[i]}` : segs[i];
                const isLast = i === segs.length - 1;
                crumbs.push({
                    label: segs[i],
                    scope: isLast ? targetScope : { kind: "folder", label: segs[i], rfaPaths, rfaPrefix: pref }
                });
            }
            return crumbs;
        }

        crumbs.push({ label: String(targetScope.label || "Target"), scope: targetScope });
        return crumbs;
    }

    function buildScopedAuditPayload(basePayload, targetScope) {
        if (!basePayload || !targetScope) return basePayload;
        const rawResults = Array.isArray(basePayload.results) ? basePayload.results : [];
        const scopedResults = [];
        let totalErr = 0;
        let totalWarn = 0;
        const isGroupScope = targetScope.kind === "group" && targetScope.groupName;
        const wantGroupLow = isGroupScope ? String(targetScope.groupName).toLowerCase() : "";
        for (const r of rawResults) {
            const diags = Array.isArray(r.diagnostics) ? r.diagnostics : [];
            const matched = isGroupScope
                ? (String(r.level || "").toLowerCase() === wantGroupLow ? diags.slice() : [])
                : diags.filter((d) => diagnosticMatchesLevelScope(d, targetScope));
            if (matched.length === 0) continue;
            let rErr = 0;
            let rWarn = 0;
            for (const d of matched) {
                const sev = String((d && d.severity) || "WARN").toUpperCase();
                if (sev === "ERROR") rErr++;
                else if (sev === "WARN") rWarn++;
            }
            totalErr += rErr;
            totalWarn += rWarn;
            scopedResults.push(Object.assign({}, r, {
                errors: rErr,
                warnings: rWarn,
                diagnostics: matched
            }));
        }
        const rawDeps = Array.isArray(basePayload.dependency_graph) ? basePayload.dependency_graph : [];
        const scopedDeps = (targetScope.kind === "level" && targetScope.levelName)
            ? rawDeps.filter((g) => String((g && g.level) || "").toLowerCase() === String(targetScope.levelName).toLowerCase())
            : [];
        const fullErr = Number(basePayload.total_errors) || 0;
        const fullWarn = Number(basePayload.total_warnings) || 0;
        const totalMatched = totalErr + totalWarn;
        const detail = `${totalMatched} finding(s) in scope · Full mod: ${fullErr} err, ${fullWarn} warn`;
        const breadcrumbs = buildAuditBreadcrumbs(basePayload, targetScope);
        return Object.assign({}, basePayload, {
            results: scopedResults,
            dependency_graph: scopedDeps,
            levels_with_issues: scopedResults.length,
            total_errors: totalErr,
            total_warnings: totalWarn,
            scope: {
                kind: targetScope.kind || "level",
                label: targetScope.label || targetScope.levelName || "Target",
                detail,
                fullTotalErrors: fullErr,
                fullTotalWarnings: fullWarn,
                breadcrumbs
            }
        });
    }

    function presentAuditReport(payload, explicitPanel = null, scopeObj = null) {
        const payloadWithFreshness = Object.assign({}, payload, {
            freshness: getAuditFreshnessSummary()
        });
        state.activeAuditScope = scopeObj || (payload && payload.scope ? state.activeAuditScope : null);
        const targetPanel = explicitPanel || state.activeAuditPanel;
        if (targetPanel) {
            try {
                attachAuditReportPanel(vscode, targetPanel, payloadWithFreshness, makeAuditReportCallbacks(payloadWithFreshness, targetPanel));
                targetPanel.reveal(vscode.ViewColumn.Active);
                return targetPanel;
            } catch (err) {
                outputChannel.appendLine(`[BF1942] Failed to reuse Audit Report panel: ${err && err.message ? err.message : String(err)}`);
                if (state.activeAuditPanel === targetPanel) {
                    state.activeAuditPanel = null;
                }
            }
        }
        const panel = showAuditReportPanel(vscode, payloadWithFreshness, (p) => makeAuditReportCallbacks(payloadWithFreshness, p));
        state.activeAuditPanel = panel;
        panel.onDidDispose(() => {
            if (state.activeAuditPanel === panel) {
                state.activeAuditPanel = null;
            }
        });
        return panel;
    }

    async function openAuditReportForTargetCommand(target = null) {
        let resolved = target;
        if (resolved === "activeFile") {
            const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
            if (!activeDoc) {
                vscode.window.showInformationMessage("BF1942: Open a file first to view its Audit Report findings.");
                return;
            }
            if (activeDoc.uri.scheme === "file") {
                resolved = { kind: "file", label: path.basename(activeDoc.uri.fsPath), absPath: activeDoc.uri.fsPath };
            } else if (activeDoc.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(activeDoc.uri);
                if (parsed && parsed.rfaPath && parsed.rfaMember) {
                    resolved = {
                        kind: "file",
                        label: path.posix.basename(String(parsed.rfaMember).replace(/\\/g, "/")),
                        rfaPath: parsed.rfaPath,
                        rfaMember: parsed.rfaMember
                    };
                }
            }
            if (!resolved || resolved === "activeFile") {
                vscode.window.showInformationMessage("BF1942: Active editor is not a local or .rfa BF1942 file.");
                return;
            }
        }

        const basePayload = state.lastModAuditPayload || buildFallbackAuditPayloadFromState();
        if (!basePayload) {
            await validateModCommand({
                autoOpenAudit: true,
                initialTarget: resolved && typeof resolved === "object" ? resolved : null
            });
            return;
        }

        const isScopedTarget = Boolean(resolved && typeof resolved === "object");
        const reportToShow = isScopedTarget
            ? buildScopedAuditPayload(basePayload, resolved)
            : basePayload;
        presentAuditReport(reportToShow, null, isScopedTarget ? resolved : null);
    }

    async function filterProblemsToLevelCommand(explicitScope = null) {
        // Explicit scope (from Active Level toolbar or Mod Browser inline button): toggle or switch
        if (explicitScope && typeof explicitScope === "object" && explicitScope.levelName) {
            const targetLow = String(explicitScope.levelName).toLowerCase();
            if (!Array.isArray(state.allModDiagnostics) || state.allModDiagnostics.length === 0) {
                // No full-mod validation pinned yet: run a check on that level directly and open Problems!
                if (explicitScope.levelRfa) {
                    await runCheck(null, { silent: false, levelRfaPath: explicitScope.levelRfa, levelName: explicitScope.levelName });
                } else {
                    await runCheck(null, { silent: false });
                }
                await vscode.commands.executeCommand("workbench.actions.view.problems");
                return;
            }
            if (state.problemsScope && String(state.problemsScope.levelName || "").toLowerCase() === targetLow) {
                state.problemsScope = null;
                const res = renderAuditCollectionFromState();
                vscode.window.showInformationMessage(`BF1942 Problems: Showing all mod findings (${res.diagCount} across ${res.fileCount} file(s)).`);
            } else {
                state.problemsScope = {
                    levelName: explicitScope.levelName,
                    levelDir: explicitScope.levelDir || null,
                    modName: explicitScope.modName || state.activeMod || "bf1942"
                };
                const res = renderAuditCollectionFromState();
                await vscode.commands.executeCommand("workbench.actions.view.problems");
                vscode.window.showInformationMessage(
                    `BF1942 Problems: Filtered to level '${explicitScope.levelName}' (${res.diagCount} finding(s) in ${res.fileCount} file(s)). Click Filter again to show all.`
                );
            }
            return;
        }

        // Command Palette / picker mode: let user pick any level with findings or "All Mod Problems"
        if (!Array.isArray(state.allModDiagnostics) || state.allModDiagnostics.length === 0) {
            const pick = await vscode.window.showInformationMessage(
                "BF1942: No full-mod validation findings loaded yet. Run 'Validate Entire Mod' first to filter Problems by level.",
                "Validate Entire Mod"
            );
            if (pick === "Validate Entire Mod") {
                await validateModCommand();
            }
            return;
        }

        // Group cached mod diagnostics by level name
        const byLevel = new Map();
        let totalErr = 0;
        let totalWarn = 0;
        for (const d of state.allModDiagnostics) {
            const isErr = d.severity === "ERROR";
            const isWarn = d.severity === "WARN";
            if (isErr) totalErr++;
            else if (isWarn) totalWarn++;

            let lvlName = "";
            const rfa = String(d.rfa_path || d.rfaPath || "");
            const abs = String(d.abs_path || d.absPath || "");
            if (rfa) {
                const info = detectModFromRfaPath(rfa);
                if (info && info.isLevelRfa) lvlName = stripRfaPatchSuffix(rfa);
            }
            if (!lvlName && abs) {
                const m = /[\\/]levels[\\/]([^\\/]+)/i.exec(abs);
                if (m) lvlName = m[1];
            }
            if (!lvlName) continue;
            const key = lvlName.toLowerCase();
            let rec = byLevel.get(key);
            if (!rec) {
                rec = { levelName: lvlName, errors: 0, warnings: 0, total: 0 };
                byLevel.set(key, rec);
            }
            if (isErr) rec.errors++;
            else if (isWarn) rec.warnings++;
            rec.total++;
        }

        const defaultScope = getConfiguredProblemsPanelScope();
        const isVisActive = (!state.problemsScope && defaultScope === "visibleEditors")
            || (state.problemsScope && state.problemsScope.kind === "visibleEditors");
        const isAllActive = (!state.problemsScope && defaultScope === "all")
            || (state.problemsScope && state.problemsScope.kind === "all");

        const items = [
            { label: "Problems Panel Scope", kind: vscode.QuickPickItemKind.Separator },
            {
                label: `${isVisActive ? "$(check) " : "$(eye) "}Visible Editors Only`,
                description: "Show only active & side-by-side split files (cleanest, avoids VS Code overflow)",
                modeAction: "visibleEditors"
            },
            {
                label: `${isAllActive ? "$(check) " : "$(layers) "}Entire Mod (All Findings)`,
                description: `${totalErr} error(s), ${totalWarn} warning(s) across entire mod`,
                modeAction: "all"
            }
        ];
        const sortedLevels = Array.from(byLevel.values()).sort((a, b) =>
            (b.errors - a.errors) || (b.warnings - a.warnings) || a.levelName.localeCompare(b.levelName)
        );
        if (sortedLevels.length > 0) {
            items.push({ label: "Filter to a Specific Level", kind: vscode.QuickPickItemKind.Separator });
        }
        for (const r of sortedLevels) {
            const active = state.problemsScope && String(state.problemsScope.levelName || "").toLowerCase() === r.levelName.toLowerCase();
            items.push({
                label: `${active ? "$(check) " : "$(map) "}${r.levelName}`,
                description: `${r.errors} error(s), ${r.warnings} warning(s)`,
                levelName: r.levelName
            });
        }

        const picked = await vscode.window.showQuickPick(items, {
            title: "BF1942: Problems Panel Scope",
            placeHolder: "Choose which findings appear in VS Code's bottom Problems panel (0ms)"
        });
        if (!picked) return;
        if (picked.modeAction === "visibleEditors") {
            state.problemsScope = defaultScope === "visibleEditors" ? null : { kind: "visibleEditors", label: "Visible Files" };
            renderAuditCollectionFromState();
        } else if (picked.modeAction === "all") {
            state.problemsScope = defaultScope === "all" ? null : { kind: "all", label: "All Mod" };
            renderAuditCollectionFromState();
            await vscode.commands.executeCommand("workbench.actions.view.problems");
        } else if (picked.levelName) {
            state.problemsScope = { levelName: picked.levelName, levelDir: null, modName: state.activeMod || "bf1942" };
            renderAuditCollectionFromState();
            await vscode.commands.executeCommand("workbench.actions.view.problems");
        }
    }

    function applyDiagnosticsFromPayload(payload, options = {}) {
        const diags = Array.isArray(payload.diagnostics) ? payload.diagnostics : [];
        if (options.fromSave && state.hasAuditProblems) {
            // Keep the canonical mod AuditSnapshot intact (no silent drift between Problems and Audit Report).
            // Clear stale pinned audit squigglies only on the actively edited/saved file so live diagnostics
            // take over cleanly, and mark the mod snapshot out-of-date for deterministic Re-validation.
            const savedUri = options.savedDocUri || null;
            let removedAudit = false;
            if (savedUri && savedUri.scheme === "file") {
                const ck = getCanonicalDiagnosticKey(savedUri);
                if (ck) removedAudit = auditByKey.delete(ck);
                markModFileChanged(savedUri.fsPath, "");
            }
            applyDiagnosticList(diags, { bypassScope: true, forceFlush: removedAudit });
            return;
        }
        applyDiagnosticList(diags, { bypassScope: Boolean(options.bypassScope) });
    }

    async function runCheck(docOrNull, options = {}) {
        const silent = Boolean(options.silent);
        const hasExplicitTarget = hasExplicitRunCheckTarget(options);
        const doc = docOrNull || (hasExplicitTarget ? null : (vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null));
        const cfg = getEffectiveConfig();

        let explicitLevelRfa = options.levelRfaPath ? path.resolve(options.levelRfaPath) : null;
        let explicitLevelName = options.levelName ? String(options.levelName).trim() : null;
        let explicitRfaMember = null;
        let explicitMod = options.forceSymbolsMod
            ? String(options.forceSymbolsMod)
            : (explicitLevelRfa ? ((detectModFromRfaPath(explicitLevelRfa) || {}).modName || null) : null);

        // If user invokes "Check Level" while focused on a bf1942-rfa:// tab, derive its mod/level/member stack
        // (never override an explicit modRootPath / levelDir / forceSymbolsMod target from the Mod Selector!).
        if (!hasExplicitTarget && !explicitLevelRfa && !explicitLevelName && doc && doc.uri.scheme === RFA_URI_SCHEME) {
            const parsedDoc = parseRfaUri(doc.uri);
            if (parsedDoc && parsedDoc.rfaPath) {
                const rfaInfo = detectModFromRfaPath(parsedDoc.rfaPath);
                if (rfaInfo) {
                    if (!explicitMod) explicitMod = rfaInfo.modName;
                    if (rfaInfo.isLevelRfa) {
                        explicitLevelRfa = path.resolve(parsedDoc.rfaPath);
                        explicitLevelName = stripRfaPatchSuffix(explicitLevelRfa);
                    }
                }
                if (parsedDoc.rfaMember) {
                    const isLevelAuxScript = Boolean((explicitLevelRfa || explicitLevelName) && /\.(?:ssc|rs)$/i.test(parsedDoc.rfaMember));
                    const isStandaloneMember = Boolean(!explicitLevelRfa && !explicitLevelName && /\.(?:con|inc|ssc|rs)$/i.test(parsedDoc.rfaMember));
                    if (isStandaloneMember || isLevelAuxScript) {
                        explicitRfaMember = {
                            rfaPath: path.resolve(parsedDoc.rfaPath),
                            rfaMember: parsedDoc.rfaMember.replace(/\\/g, "/").replace(/^\/+/, "")
                        };
                    }
                }
            }
        }
        if (explicitLevelRfa && !explicitLevelName) {
            const rfaInfo = detectModFromRfaPath(explicitLevelRfa);
            if (rfaInfo && rfaInfo.isLevelRfa) {
                explicitLevelName = stripRfaPatchSuffix(explicitLevelRfa);
            }
        }

        let devCtx = null;
        if (explicitLevelRfa || explicitLevelName) {
            devCtx = { mode: "level-rfa", isManual: false, modRootInfo: null, levelInfo: null, standaloneFile: null };
        } else if (options.modRootPath && fs.existsSync(options.modRootPath)) {
            const resolvedModRoot = path.resolve(options.modRootPath);
            const detMod = detectUnpackedModRoot(resolvedModRoot);
            devCtx = {
                mode: "mod-root",
                isManual: true,
                modRootInfo: {
                    modRoot: resolvedModRoot,
                    modName: options.modName || (detMod ? detMod.modName : "") || state.activeMod || path.basename(resolvedModRoot)
                },
                levelInfo: (options.levelDir && fs.existsSync(options.levelDir))
                    ? { levelDir: path.resolve(options.levelDir), levelName: path.basename(options.levelDir) }
                    : null,
                standaloneFile: null
            };
        } else if (options.levelDir && fs.existsSync(options.levelDir)) {
            const resolvedLvl = path.resolve(options.levelDir);
            devCtx = {
                mode: "level",
                isManual: true,
                modRootInfo: null,
                levelInfo: { levelDir: resolvedLvl, levelName: path.basename(resolvedLvl) },
                standaloneFile: null
            };
        } else if (explicitMod) {
            devCtx = { mode: "rfa-inspect", isManual: false, modRootInfo: null, levelInfo: null, standaloneFile: null };
        } else {
            devCtx = resolveDevContextForDoc(doc);
        }

        // Preserve restored / active session modRoot or levelDir when no editor doc overrides it
        // (never override an explicit installed-mod workspace pin!)
        if (!explicitLevelRfa && !explicitLevelName && !explicitMod && devCtx.mode !== "installed-mod" && !devCtx.modRootInfo && !devCtx.levelInfo && !devCtx.standaloneFile) {
            const fallbackModRoot = options.modRootPath || state.currentModRoot;
            const fallbackLevelDir = options.levelDir || state.currentLevelDir;
            if (fallbackModRoot && fs.existsSync(fallbackModRoot)) {
                devCtx = {
                    mode: "mod-root",
                    isManual: false,
                    modRootInfo: { modRoot: fallbackModRoot, modName: options.modName || state.activeMod || path.basename(fallbackModRoot) },
                    levelInfo: (fallbackLevelDir && fs.existsSync(fallbackLevelDir))
                        ? { levelDir: fallbackLevelDir, levelName: path.basename(fallbackLevelDir) }
                        : null,
                    standaloneFile: null
                };
            } else if (fallbackLevelDir && fs.existsSync(fallbackLevelDir)) {
                devCtx = {
                    mode: "level",
                    isManual: false,
                    modRootInfo: null,
                    levelInfo: { levelDir: fallbackLevelDir, levelName: path.basename(fallbackLevelDir) },
                    standaloneFile: null
                };
            }
        }

        const modRootInfo = devCtx.modRootInfo;
        const levelInfo = devCtx.levelInfo;
        const standaloneFile = devCtx.standaloneFile;

        if (!explicitLevelRfa && !explicitLevelName && !explicitMod && !modRootInfo && !levelInfo && !standaloneFile && !cfg.gameInstallPath) {
            if (!silent) {
                vscode.window.showInformationMessage("Open a BF1942 .con, .ssc, or .rs file or configure your BF1942 game folder first.");
            }
            return null;
        }

        const modName = explicitMod
            ? explicitMod
            : (devCtx.installedModName
                ? devCtx.installedModName
                : (modRootInfo
                    ? modRootInfo.modName
                    : (levelInfo ? getModForLevel(levelInfo.levelDir) : (state.activeMod || "bf1942"))));
        state.activeMod = modName;
        state.currentModRoot = modRootInfo ? modRootInfo.modRoot : null;
        state.currentLevelDir = levelInfo ? levelInfo.levelDir : null;
        state.currentLevelName = explicitLevelName
            ? explicitLevelName
            : (explicitLevelRfa
                ? stripRfaPatchSuffix(explicitLevelRfa)
                : (levelInfo ? levelInfo.levelName : null));
        state.currentLevelRfa = explicitLevelRfa;
        state.devEnvMode = devCtx.mode;

        const targetSymbolsKey = buildNormalizedSymbolsKey({
            modRoot: modRootInfo ? modRootInfo.modRoot : "",
            modName,
            levelName: explicitLevelName || "",
            levelRfa: explicitLevelRfa || "",
            rfaMember: explicitRfaMember,
            levelDir: levelInfo ? levelInfo.levelDir : "",
            standaloneFile: standaloneFile || ""
        });

        // Deduplicate concurrent silent checks for the exact same target (e.g. tab focus bouncing)
        if (silent && !options.fromSave && state.inFlightSymbolsKey === targetSymbolsKey && state.pendingCheckPromise) {
            return state.pendingCheckPromise;
        }
        // Short-circuit silent re-checks when this exact target is already indexed in memory
        if (silent && !options.fromSave && state.symbols && state.symbolsKey === targetSymbolsKey) {
            updateStatusBar();
            return { symbols: state.symbols, summary: state.lastSummary };
        }
        // Instant 0ms restore from in-memory LRU cache when switching back to an unchanged target (e.g. read-only .rfa tab)
        if (silent && !options.fromSave && state.symbolsMemoryCache.has(targetSymbolsKey)) {
            const cached = state.symbolsMemoryCache.get(targetSymbolsKey);
            // Touch LRU order
            state.symbolsMemoryCache.delete(targetSymbolsKey);
            state.symbolsMemoryCache.set(targetSymbolsKey, cached);
            const prevScopeTag = state.symbolsScopeTag || "";
            state.symbols = cached.symbols;
            state.symbolsKey = targetSymbolsKey;
            state.symbolsScopeTag = cached.scopeTag || "";
            state.lastSummary = cached.summary || null;
            codeLensChangeEmitter.fire();
            if (symbolsBrowser && symbolsBrowser.isOpen() && prevScopeTag && prevScopeTag !== state.symbolsScopeTag) {
                symbolsBrowser.populate(state.symbols, buildSymbolsMeta());
            }
            if (Array.isArray(cached.diagnostics)) {
                applyDiagnosticList(cached.diagnostics, { bypassScope: Boolean(options.bypassScope) });
            }
            updateStatusBar();
            return { symbols: cached.symbols, summary: cached.summary || null, diagnostics: cached.diagnostics || [] };
        }

        const seq = ++state.runSeq;
        state.isBusy = true;
        state.inFlightSymbolsKey = targetSymbolsKey;
        state.busyText = state.currentLevelName ? `${modName} (${state.currentLevelName})` : modName;
        updateStatusBar();

        const args = buildCommonCliArgs(cfg, modName, modRootInfo ? modRootInfo.modRoot : null);
        if (explicitLevelName && cfg.gameInstallPath) {
            args.push("--level-name", explicitLevelName);
            if (explicitRfaMember) {
                args.push("--rfa-member", `${explicitRfaMember.rfaPath}::${explicitRfaMember.rfaMember}`);
            }
            args.push("check", "--json", "--include-symbols");
        } else if (explicitLevelRfa) {
            args.push("--level-rfa", explicitLevelRfa);
            if (explicitRfaMember) {
                args.push("--rfa-member", `${explicitRfaMember.rfaPath}::${explicitRfaMember.rfaMember}`);
            }
            args.push("check", "--json", "--include-symbols");
        } else if (explicitRfaMember) {
            args.push("--rfa-member", `${explicitRfaMember.rfaPath}::${explicitRfaMember.rfaMember}`);
            args.push("check", "--json", "--include-symbols");
        } else if (levelInfo) {
            args.push("--level", levelInfo.levelDir);
            if (standaloneFile) {
                args.push("--file", standaloneFile);
            }
            args.push("check", "--json", "--include-symbols");
        } else if (standaloneFile) {
            args.push("--file", standaloneFile);
            args.push("check", "--json", "--include-symbols");
        } else {
            args.push("symbols", "--json");
        }

        const checkTargetLabel = explicitLevelName
            ? (explicitRfaMember ? `Level '${explicitLevelName}' + ${path.posix.basename(explicitRfaMember.rfaMember)}` : `Level '${explicitLevelName}'`)
            : (explicitLevelRfa
                ? (explicitRfaMember ? `Level '${path.basename(explicitLevelRfa, path.extname(explicitLevelRfa))}' + ${path.posix.basename(explicitRfaMember.rfaMember)}` : `Level '${path.basename(explicitLevelRfa, path.extname(explicitLevelRfa))}'`)
                : (explicitRfaMember
                    ? path.posix.basename(explicitRfaMember.rfaMember)
                    : (levelInfo
                        ? (standaloneFile ? `Level '${levelInfo.levelName}' + ${path.basename(standaloneFile)}` : `Level '${levelInfo.levelName}'`)
                        : (standaloneFile ? path.basename(standaloneFile) : `${modName} symbols`))));

        const clearBusyIfCurrent = () => {
            if (seq === state.runSeq) {
                state.isBusy = false;
                state.inFlightSymbolsKey = "";
                state.busyText = "";
                state.pendingCheckPromise = null;
                updateStatusBar();
            }
        };

        const runPromise = (async () => {
        try {
            fs.mkdirSync(cacheDir, { recursive: true });
            const res = silent
                ? await execTool(args, { trackChild: true })
                : await vscode.window.withProgress(
                    {
                        location: vscode.ProgressLocation.Notification,
                        title: `BF1942 (${modName}): Checking ${checkTargetLabel}...`,
                        cancellable: true
                    },
                    async (_progress, token) => execTool(args, { trackChild: true, token })
                );
            if (res.cancelled) return null;
            if (seq !== state.runSeq) return null; // superseded by newer save/switch

            let payload = null;
            try {
                payload = JSON.parse(res.stdout);
            } catch (_parseErr) {
                outputChannel.appendLine(`[BF1942] Tool error (exit ${res.exitCode}): ${res.stderr || res.stdout.slice(0, 400)}`);
                clearBusyIfCurrent();
                if (!silent) {
                    const pick = await vscode.window.showWarningMessage(
                        `BF1942 checker could not run (${res.stderr ? res.stderr.trim().slice(0, 140) : "check game path / VFS setup"}).`,
                        "Configure Paths",
                        "Show Output"
                    );
                    if (pick === "Configure Paths") await configurePathsWizard(false);
                    else if (pick === "Show Output") outputChannel.show(true);
                }
                return null;
            }

            if (payload.ok === false && payload.code) {
                outputChannel.appendLine(`[BF1942] ${payload.code}: ${payload.error}`);
                clearBusyIfCurrent();
                if (!silent) {
                    const pick = await vscode.window.showWarningMessage(
                        `BF1942 RFA Engine: ${payload.error}`,
                        "Configure Paths"
                    );
                    if (pick === "Configure Paths") await configurePathsWizard(false);
                }
                return null;
            }

            if (payload.symbols) {
                const prevScopeTag = state.symbolsScopeTag || "";
                state.symbols = payload.symbols;
                const rootTag = modRootInfo
                    ? `MODROOT::${path.resolve(modRootInfo.modRoot).toLowerCase()}`
                    : String(modName || "bf1942").toLowerCase();
                const scopeTag = `${rootTag}::${(explicitLevelName || (levelInfo ? levelInfo.levelName : "") || state.currentLevelName || "").toLowerCase()}`;
                state.symbolsScopeTag = scopeTag;
                state.symbolsKey = targetSymbolsKey;
                state.symbolsMemoryCache.delete(targetSymbolsKey);
                state.symbolsMemoryCache.set(targetSymbolsKey, {
                    symbols: payload.symbols,
                    summary: payload.summary || null,
                    diagnostics: Array.isArray(payload.diagnostics) ? payload.diagnostics : null,
                    scopeTag
                });
                while (state.symbolsMemoryCache.size > memCacheLimits.maxSymbolsEntries) {
                    const oldestKey = state.symbolsMemoryCache.keys().next().value;
                    state.symbolsMemoryCache.delete(oldestKey);
                }
                codeLensChangeEmitter.fire();
                // Only reload an open Symbols Browser if the active mod/level scope actually changed
                // (never wipe inspector state when simply opening a .con file in the same mod/level!)
                if (symbolsBrowser && symbolsBrowser.isOpen() && prevScopeTag && prevScopeTag !== scopeTag) {
                    symbolsBrowser.populate(state.symbols, buildSymbolsMeta());
                }
                // Live-refresh an open 3D Assembly panel when saving .con edits (preserves camera & focus!)
                if (options.fromSave && assemblyPanel && !assemblyDisposed && assemblyCurrentKey) {
                    openAssembledEntityPreview(assemblyCurrentKey, { preserveFocus: true, skipLoadingScreen: true }).catch(() => {});
                }
            }

            if (payload.summary) {
                state.lastSummary = payload.summary;
                applyDiagnosticsFromPayload(payload, {
                    fromSave: Boolean(options.fromSave),
                    savedDocUri: doc ? doc.uri : null,
                    bypassScope: Boolean(!silent && (explicitRfaMember || standaloneFile))
                });
                const cacheSummary = (payload.cache || [])
                    .map((c) => `${c.layer}:${c.cache_hit ? "cache" : "built"}`)
                    .join(", ");
                const checkedName = explicitLevelRfa
                    ? path.basename(explicitLevelRfa)
                    : (explicitRfaMember
                        ? explicitRfaMember.rfaMember
                        : (levelInfo ? levelInfo.levelName : path.basename(standaloneFile || "")));
                outputChannel.appendLine(
                    `[BF1942] Checked ${checkedName} ` +
                    `[mod=${modName}${cacheSummary ? `, ${cacheSummary}` : ""}] -> ` +
                    `${payload.summary.errors} error(s), ${payload.summary.warnings} warning(s)`
                );
                clearBusyIfCurrent();
                if (!silent && !options.suppressToast) {
                    const label = explicitLevelRfa
                        ? `Level '${path.basename(explicitLevelRfa, path.extname(explicitLevelRfa))}'`
                        : (explicitRfaMember
                            ? path.posix.basename(explicitRfaMember.rfaMember)
                            : (levelInfo ? `Level '${levelInfo.levelName}'` : path.basename(standaloneFile || "script")));
                    const errCnt = Number(payload.summary.errors) || 0;
                    const warnCnt = Number(payload.summary.warnings) || 0;
                    const btns = (errCnt + warnCnt > 0)
                        ? ["Open Problems", "Open Audit Report"]
                        : (areHelpfulNotificationsEnabled() ? ["Browse Symbols", "Open Audit Report"] : []);
                    Promise.resolve(
                        vscode.window.showInformationMessage(
                            `BF1942 (${modName}): ${label} — ${errCnt} error(s), ${warnCnt} warning(s).`,
                            ...btns
                        )
                    ).then((pick) => {
                        if (pick === "Open Problems") vscode.commands.executeCommand("workbench.actions.view.problems");
                        else if (pick === "Open Audit Report") openAuditReportForTargetCommand(null);
                        else if (pick === "Browse Symbols") browseSymbolsCommand();
                    }).catch(() => {});
                }
            } else if (!silent && !options.suppressToast && payload.symbols) {
                clearBusyIfCurrent();
                const tplCount = Object.keys(payload.symbols.object_templates || {}).length;
                const isPackedNonLevelRfa = Boolean(doc && doc.uri.scheme === RFA_URI_SCHEME && !explicitLevelRfa && !explicitLevelName);
                if (isPackedNonLevelRfa) {
                    const pick = await vscode.window.showInformationMessage(
                        `BF1942 (${modName}): Indexed ${tplCount} template(s). Run Validate Entire Mod to check all archives & levels.`,
                        "Validate Entire Mod",
                        "Browse Symbols"
                    );
                    if (pick === "Validate Entire Mod") {
                        await validateModCommand({ autoOpenAudit: true });
                    } else if (pick === "Browse Symbols") {
                        await browseSymbolsCommand();
                    }
                } else {
                    const pick = await vscode.window.showInformationMessage(
                        `BF1942 (${modName}): Indexed ${tplCount} template(s).`,
                        "Validate Entire Mod",
                        "Browse Symbols",
                        "Material Matrix"
                    );
                    if (pick === "Validate Entire Mod") {
                        await validateModCommand({ autoOpenAudit: true });
                    } else if (pick === "Browse Symbols") {
                        await browseSymbolsCommand();
                    } else if (pick === "Material Matrix") {
                        await vscode.commands.executeCommand("bf1942.openMaterialMatrix");
                    }
                }
            }
            return payload;
        } finally {
            clearBusyIfCurrent();
        }
        })();
        state.pendingCheckPromise = runPromise;
        return runPromise;
    }

    async function selectModCommand() {
        const cfg = getEffectiveConfig();
        const activeEditor = vscode.window.activeTextEditor;
        const devCtx = resolveDevContextForDoc(activeEditor ? activeEditor.document : null);
        const override = getWorkspaceDevEnvOverride();
        const levelInfo = devCtx.levelInfo;
        const currentMod = state.activeMod
            || (devCtx.modRootInfo
                ? devCtx.modRootInfo.modName
                : (levelInfo ? getModForLevel(levelInfo.levelDir) : "bf1942"));

        const items = [];

        // 1. Unpacked Mods (Active, Workspace, and Recent) — compact 1-line rows
        const unpackedItems = [];
        const seenUnpackedRoots = new Set();
        const pushUnpackedModItem = (modRoot, modName, sourceTag) => {
            if (!modRoot || !fs.existsSync(modRoot)) return;
            const resolved = path.resolve(modRoot);
            const key = resolved.toLowerCase();
            if (seenUnpackedRoots.has(key)) return;
            seenUnpackedRoots.add(key);
            const isActive = Boolean(state.currentModRoot && path.resolve(state.currentModRoot).toLowerCase() === key);
            unpackedItems.push({
                label: `${isActive ? "$(check) " : "$(folder-opened) "}${modName} (Unpacked)`,
                description: [isActive ? "Active" : "", sourceTag, resolved].filter(Boolean).join(" · "),
                action: "select-workspace-mod-root",
                modRoot: resolved,
                modName
            });
        };
        if (state.currentModRoot) {
            pushUnpackedModItem(state.currentModRoot, state.activeMod || path.basename(state.currentModRoot), "Current");
        }
        if (Array.isArray(vscode.workspace.workspaceFolders)) {
            for (const wf of vscode.workspace.workspaceFolders) {
                const wsHit = detectUnpackedModRoot(wf.uri.fsPath);
                const isRefDump = Boolean(wsHit && referenceDumpRootNorm && path.resolve(wsHit.modRoot).toLowerCase() === referenceDumpRootNorm);
                if (wsHit && !isRefDump) {
                    pushUnpackedModItem(wsHit.modRoot, wsHit.modName, "Workspace");
                }
            }
        }
        for (const rec of getRecentModRoots()) {
            const isRefDump = Boolean(referenceDumpRootNorm && path.resolve(rec.modRoot).toLowerCase() === referenceDumpRootNorm);
            if (!isRefDump) {
                pushUnpackedModItem(rec.modRoot, rec.modName, "Recent");
            }
        }
        if (unpackedItems.length > 0) {
            items.push({ label: "Unpacked Mods", kind: vscode.QuickPickItemKind.Separator });
            items.push(...unpackedItems);
        }

        // 2. Installed Mods (Packed .rfa) — compact 1-line rows
        const mods = cfg.gameInstallPath ? listInstalledModsFast(cfg.gameInstallPath) : [];
        if (mods.length > 0) {
            items.push({ label: "Installed Mods (Packed .rfa)", kind: vscode.QuickPickItemKind.Separator });
            for (const m of mods) {
                const isCurrent = !state.currentModRoot && m.folder.toLowerCase() === String(currentMod || "bf1942").toLowerCase();
                const ver = m.version ? `v${m.version}` : "";
                const cascade = m.cascade.length > 1 ? m.cascade.join(" -> ") : "";
                items.push({
                    label: `${isCurrent ? "$(check) " : "$(layers) "}${m.folder}`,
                    description: [isCurrent ? "Active" : "", ver, `${m.archiveCount} rfa`, `${m.levelRfaCount} levels`, cascade].filter(Boolean).join(" · "),
                    action: "select-installed-mod",
                    modFolder: m.folder
                });
            }
        }

        // 3. Minimal folder / override footer (all tools live in the Quick Actions sidebar bar)
        items.push({ label: "More", kind: vscode.QuickPickItemKind.Separator });
        items.push({
            label: "$(folder-opened) Browse Unpacked Mod Folder...",
            description: "Pin a local unpacked mod root",
            action: "pick-mod-root"
        });
        items.push({
            label: "$(map) Browse Unpacked Level Folder...",
            description: state.currentLevelDir ? `Active: ${path.basename(state.currentLevelDir)}` : "Pin a standalone unpacked map",
            action: "pick-level-dir"
        });
        if (override) {
            const ovSummary = override.mode === "mod-root"
                ? `Pinned: ${override.modName || path.basename(override.modRoot)}`
                : (override.mode === "installed-mod"
                    ? `Pinned: ${override.modName}`
                    : `Pinned: ${path.basename(override.levelDir)}`);
            items.push({
                label: "$(sparkle) Reset to Auto-Detect",
                description: ovSummary,
                action: "reset-auto"
            });
        }
        if (!cfg.gameInstallPath) {
            items.push({
                label: "$(gear) Configure BF1942 Paths...",
                description: "Set BF1942 install folder to list installed mods",
                action: "configure-paths"
            });
        }

        const title = state.currentModRoot
            ? `BF1942 Active Mod — ${currentMod} (Unpacked)`
            : (levelInfo ? `BF1942 Active Mod — ${currentMod} (Level: ${levelInfo.levelName})` : `BF1942 Active Mod — ${currentMod}`);
        const chosen = await vscode.window.showQuickPick(items, {
            title,
            placeHolder: "Type to filter unpacked or installed BF1942 mods..."
        });
        if (!chosen) return;

        if (chosen.action === "configure-paths") {
            await configurePathsWizard(false);
            return;
        }
        if (chosen.action === "reset-auto") {
            await setWorkspaceDevEnvOverride(null);
            state.currentModRoot = null;
            state.symbolsKey = "";
            state.lastSummary = null;
            updateStatusBar();
            const res = await runCheck(activeEditor ? activeEditor.document : null, { silent: false, suppressToast: true });
            const count = res && res.symbols ? Object.keys(res.symbols.object_templates || {}).length : undefined;
            showModSwitchedNotification(state.activeMod || "bf1942", Boolean(state.currentModRoot), count);
            return;
        }
        if (chosen.action === "pick-mod-root") {
            const res = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Unpacked Mod Dev Folder"
            });
            if (!res || res.length === 0) return;
            const picked = res[0].fsPath;
            const det = detectUnpackedModRoot(picked) || { modRoot: path.resolve(picked), modName: path.basename(picked) };
            await setWorkspaceDevEnvOverride({ mode: "mod-root", modRoot: det.modRoot, modName: det.modName });
            await rememberRecentModRoot(det.modRoot, det.modName);
            state.activeMod = det.modName;
            state.currentModRoot = det.modRoot;
            state.currentLevelDir = null;
            state.currentLevelName = null;
            state.currentLevelRfa = null;
            state.symbolsKey = "";
            state.lastSummary = null;
            persistLastSession();
            updateStatusBar();
            const payload = await runCheck(null, { silent: false, suppressToast: true, modRootPath: det.modRoot, modName: det.modName });
            const count = payload && payload.symbols ? Object.keys(payload.symbols.object_templates || {}).length : undefined;
            showModSwitchedNotification(det.modName, true, count);
            return;
        }
        if (chosen.action === "pick-level-dir") {
            const res = await vscode.window.showOpenDialog({
                canSelectFiles: false,
                canSelectFolders: true,
                canSelectMany: false,
                openLabel: "Select Unpacked Level Folder"
            });
            if (!res || res.length === 0) return;
            const picked = res[0].fsPath;
            await setWorkspaceDevEnvOverride({ mode: "level", levelDir: path.resolve(picked) });
            state.symbolsKey = "";
            state.lastSummary = null;
            updateStatusBar();
            await runCheck(null, { silent: false, levelDir: path.resolve(picked) });
            return;
        }
        if (chosen.action === "select-workspace-mod-root" && chosen.modRoot) {
            const chosenName = chosen.modName || path.basename(chosen.modRoot);
            // Pin this unpacked workspace mod so an already-open .rfa tab from another mod cannot snap back
            await setWorkspaceDevEnvOverride({ mode: "mod-root", modRoot: chosen.modRoot, modName: chosenName });
            await rememberRecentModRoot(chosen.modRoot, chosenName);
            state.activeMod = chosenName;
            state.currentModRoot = chosen.modRoot;
            state.currentLevelDir = null;
            state.currentLevelName = null;
            state.currentLevelRfa = null;
            state.symbolsKey = "";
            state.lastSummary = null;
            persistLastSession();
            updateStatusBar();
            const payload = await runCheck(null, { silent: false, suppressToast: true, modRootPath: chosen.modRoot, modName: state.activeMod });
            const count = payload && payload.symbols ? Object.keys(payload.symbols.object_templates || {}).length : undefined;
            showModSwitchedNotification(state.activeMod, true, count);
            return;
        }
        if (chosen.action === "select-installed-mod") {
            // If currently editing a standalone unpacked map (outside any unpacked mod root),
            // remember this mod choice for that map folder and keep the map active!
            const isStandaloneUnpackedLevel = Boolean(
                !state.currentModRoot &&
                levelInfo &&
                levelInfo.levelDir &&
                !(override && override.mode === "installed-mod")
            );
            if (isStandaloneUnpackedLevel) {
                await setModForLevel(levelInfo.levelDir, chosen.modFolder);
                state.activeMod = chosen.modFolder;
                state.currentLevelDir = levelInfo.levelDir;
                state.currentLevelName = levelInfo.levelName;
                state.currentLevelRfa = null;
                state.symbolsKey = "";
                state.lastSummary = null;
                persistLastSession();
                updateStatusBar();
                await runCheck(activeEditor ? activeEditor.document : null, {
                    silent: false,
                    levelDir: levelInfo.levelDir,
                    forceSymbolsMod: chosen.modFolder
                });
                return;
            }
            // Pin this installed packed mod so an open unpacked workspace folder never snaps back automatically
            await setWorkspaceDevEnvOverride({ mode: "installed-mod", modName: chosen.modFolder });
            await context.globalState.update("bf1942.defaultMod", chosen.modFolder);
            state.activeMod = chosen.modFolder;
            state.currentModRoot = null;
            state.currentLevelDir = null;
            state.currentLevelName = null;
            state.currentLevelRfa = null;
            state.symbolsKey = "";
            state.lastSummary = null;
            persistLastSession();
            updateStatusBar();
            const payload = await runCheck(null, { silent: false, suppressToast: true, forceSymbolsMod: chosen.modFolder });
            const count = payload && payload.symbols ? Object.keys(payload.symbols.object_templates || {}).length : undefined;
            showModSwitchedNotification(chosen.modFolder, false, count);
        }
    }

    function buildSymbolsMeta() {
        return {
            mod: state.activeMod || "bf1942",
            modRoot: state.currentModRoot || "",
            levelDir: state.currentLevelDir || "",
            levelName: state.currentLevelName || ""
        };
    }

    async function inspectEntityAssets(regKind, symKey) {
        let syms = state.symbols;
        if (!syms) return { ok: false, error: "No symbols loaded." };
        const regMap = {
            obj: "object_templates",
            geom: "geometry_templates",
            net: "networkable_infos",
            lod: "lod_selectors",
            ai: "ai_templates",
            aip: "ai_plugins"
        };
        const regName = regMap[regKind] || "object_templates";
        let reg = syms[regName] || {};
        const keyLow = String(symKey || "").toLowerCase();
        let rootRec = reg[keyLow];
        if (!rootRec && (regName === "object_templates" || regName === "geometry_templates")) {
            const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
            const overlaid = buildLocalFolderSymbolsOverlay(activeDoc, syms);
            if (overlaid && overlaid[regName] && overlaid[regName][keyLow]) {
                syms = overlaid;
                reg = syms[regName];
                rootRec = reg[keyLow];
            }
        }
        if (!rootRec) return { ok: false, error: `Symbol '${symKey}' not found in current index.` };

        const objReg = syms.object_templates || {};
        const geomReg = syms.geometry_templates || {};
        const netReg = syms.networkable_infos || {};
        const lodReg = syms.lod_selectors || {};
        const aiReg = syms.ai_templates || {};
        const curLvlName = state.currentLevelName || "";
        const ctxInfo = {
            currentLevelName: curLvlName,
            levelDir: state.currentLevelDir || "",
            modRoot: state.currentModRoot || ""
        };

        const splitPathMeta = (absPath, rfaPath, rfaMember, fallbackRaw) => {
            let cleanRel = "";
            let source = "Unpacked";
            if (rfaPath && rfaMember) {
                cleanRel = String(rfaMember).replace(/\\/g, "/").replace(/^\/+/, "");
                source = path.basename(rfaPath);
            } else if (absPath) {
                const normAbs = path.resolve(absPath);
                if (state.currentModRoot && normAbs.toLowerCase().startsWith(path.resolve(state.currentModRoot).toLowerCase() + path.sep)) {
                    cleanRel = path.relative(state.currentModRoot, normAbs).replace(/\\/g, "/");
                } else if (state.currentLevelDir && normAbs.toLowerCase().startsWith(path.resolve(state.currentLevelDir).toLowerCase() + path.sep)) {
                    cleanRel = `level/${path.relative(state.currentLevelDir, normAbs).replace(/\\/g, "/")}`;
                } else {
                    cleanRel = normAbs.replace(/\\/g, "/");
                }
            } else {
                cleanRel = String(fallbackRaw || "(unknown)").replace(/\\/g, "/").replace(/^\/+/, "");
                source = "";
            }
            const dir = path.posix.dirname(cleanRel);
            const fileName = path.posix.basename(cleanRel);
            return {
                relPath: cleanRel,
                folder: (!dir || dir === ".") ? "(root)" : dir,
                fileName,
                source
            };
        };

        // Group script references by unique file -> array of { line, action, templateName }
        const scriptFileMap = new Map();
        const geomOwners = new Map(); // geomKey -> Set<ownerTemplateName>
        const soundScriptMap = new Map();
        const netKeys = new Set();
        const lodKeys = new Set();
        const aiKeys = new Set();

        const recordBlocks = (rec, tplLabel) => {
            if (!rec || !Array.isArray(rec.l)) return;
            for (const tup of rec.l) {
                const loc = unpackSymbolLocation(syms, tup);
                if (!loc) continue;
                const fileKey = loc.rfaPath && loc.rfaMember
                    ? `rfa::${loc.rfaPath.toLowerCase()}::${loc.rfaMember.toLowerCase()}`
                    : (loc.absPath ? `disk::${path.resolve(loc.absPath).toLowerCase()}` : "");
                if (!fileKey) continue;
                let fRec = scriptFileMap.get(fileKey);
                if (!fRec) {
                    const pm = splitPathMeta(loc.absPath, loc.rfaPath, loc.rfaMember, "");
                    fRec = {
                        fileKey,
                        folder: pm.folder,
                        fileName: pm.fileName,
                        relPath: pm.relPath,
                        source: pm.source,
                        layer: loc.layer || "BASE",
                        absPath: loc.absPath || "",
                        rfaPath: loc.rfaPath || "",
                        rfaMember: loc.rfaMember || "",
                        blocks: [],
                        _seenBlk: new Set()
                    };
                    scriptFileMap.set(fileKey, fRec);
                }
                const bSig = `${loc.line}::${tplLabel || rec.n || ""}`;
                if (!fRec._seenBlk.has(bSig)) {
                    fRec._seenBlk.add(bSig);
                    fRec.blocks.push({
                        line: loc.line || 1,
                        action: loc.action || "create",
                        templateName: tplLabel || rec.n || ""
                    });
                }
            }
        };

        const addGeomOwner = (gKey, ownerName) => {
            const gk = String(gKey || "").toLowerCase();
            if (!gk) return;
            if (!geomOwners.has(gk)) geomOwners.set(gk, new Set());
            if (ownerName) geomOwners.get(gk).add(ownerName);
        };

        // 1. Recursive ObjectTemplate hierarchy walk (cycle-safe, capped)
        const visitedObjs = new Set();
        let nodeBudget = 220;

        function walkObj(k, relation) {
            const lk = String(k || "").toLowerCase();
            const rec = objReg[lk];
            if (!rec) {
                return { key: lk, name: k, type: "", relation, missing: true, children: [] };
            }
            const firstLoc = Array.isArray(rec.l) && rec.l.length > 0 ? unpackSymbolLocation(syms, rec.l[0]) : null;
            if (visitedObjs.has(lk) || nodeBudget <= 0) {
                return {
                    key: lk, name: rec.n || k, type: rec.t || "ObjectTemplate",
                    relation, cycle: visitedObjs.has(lk), loc: firstLoc, children: []
                };
            }
            visitedObjs.add(lk);
            nodeBudget--;
            const dispName = rec.n || k;
            recordBlocks(rec, dispName);
            for (const g of (rec.g || [])) addGeomOwner(g, dispName);
            for (const n of (rec.nt || [])) netKeys.add(String(n).toLowerCase());
            for (const l of (rec.ld || [])) lodKeys.add(String(l).toLowerCase());
            for (const a of (rec.ai || [])) aiKeys.add(String(a).toLowerCase());
            for (const sc of (rec.s || [])) {
                if (Array.isArray(sc) && sc[0]) {
                    const sk = `${String(sc[0]).toLowerCase()}::${String(sc[1] || "").toLowerCase()}`;
                    if (!soundScriptMap.has(sk)) {
                        soundScriptMap.set(sk, { raw: String(sc[0]), srcRel: String(sc[1] || ""), owners: new Set() });
                    }
                    soundScriptMap.get(sk).owners.add(dispName);
                }
            }

            const kids = [];
            for (const ch of (rec.c || [])) {
                if (!Array.isArray(ch) || !ch[0]) continue;
                kids.push(walkObj(ch[0], ch[1] || "addTemplate"));
            }
            return {
                key: lk,
                name: dispName,
                type: rec.t || "ObjectTemplate",
                relation,
                layer: firstLoc ? firstLoc.layer : "",
                loc: firstLoc,
                children: kids
            };
        }

        let hierarchy = null;
        if (regKind === "obj") {
            hierarchy = walkObj(keyLow, "root");
        } else {
            recordBlocks(rootRec, rootRec.n || keyLow);
            if (regKind === "geom") addGeomOwner(keyLow, rootRec.n || keyLow);
        }

        // Collect blocks of referenced GeometryTemplates, Networkables, LodSelectors, aiTemplates
        const meshRefs = [];
        const seenMeshNames = new Set();
        for (const [gk, ownersSet] of geomOwners.entries()) {
            const gRec = geomReg[gk];
            if (!gRec) continue;
            recordBlocks(gRec, gRec.n || gk);
            const owners = Array.from(ownersSet);
            for (const mf of (gRec.m || [])) {
                const ml = String(mf || "").toLowerCase();
                if (ml && !seenMeshNames.has(ml)) {
                    seenMeshNames.add(ml);
                    meshRefs.push({
                        name: String(mf),
                        geomName: gRec.n || gk,
                        geomType: gRec.t || "GeometryTemplate",
                        owners
                    });
                }
            }
        }
        for (const nk of netKeys) { if (netReg[nk]) recordBlocks(netReg[nk], netReg[nk].n || nk); }
        for (const lk of lodKeys) { if (lodReg[lk]) recordBlocks(lodReg[lk], lodReg[lk].n || lk); }
        for (const ak of aiKeys) { if (aiReg[ak]) recordBlocks(aiReg[ak], aiReg[ak].n || ak); }

        // 2. Resolve 3D Meshes, companion .rs Shaders, Skeletons/Skins, and .rs Textures
        const meshes = [];
        const animations = [];
        const textureMap = new Map();
        const seenAssetKeys = new Set();

        const addTextureRec = (rawTex, assetObj, usedByLabel) => {
            const clean = String(rawTex || "").trim();
            if (!clean) return;
            const tk = clean.toLowerCase();
            let rec = textureMap.get(tk);
            if (!rec) {
                const pm = splitPathMeta(
                    assetObj && assetObj.absPath,
                    assetObj && assetObj.rfaPath,
                    assetObj && assetObj.rfaMember,
                    clean
                );
                rec = {
                    name: pm.fileName,
                    relPath: pm.relPath,
                    folder: pm.folder,
                    source: pm.source,
                    rawPath: clean,
                    layer: (assetObj && assetObj.layer) || "",
                    absPath: (assetObj && assetObj.absPath) || "",
                    rfaPath: (assetObj && assetObj.rfaPath) || "",
                    rfaMember: (assetObj && assetObj.rfaMember) || "",
                    missing: !assetObj,
                    kind: "image",
                    usedBy: []
                };
                textureMap.set(tk, rec);
            }
            if (usedByLabel && !rec.usedBy.includes(usedByLabel)) {
                rec.usedBy.push(usedByLabel);
            }
        };

        const rsToParse = [];
        for (const mr of meshRefs) {
            // Note: findExternalAssetLocation returns fields directly at top level (absPath, rfaPath, rfaMember, companionRs)!
            const hit = findExternalAssetLocation(syms, `GeometryTemplate.file ${mr.name}`, null, ctxInfo);
            const hasHit = Boolean(hit && (hit.absPath || (hit.rfaPath && hit.rfaMember)));
            const targetPath = hasHit ? (hit.rfaMember || hit.absPath || hit.relPath) : mr.name;
            const lowTarget = String(targetPath).toLowerCase();
            const aKey = `mesh::${lowTarget}`;
            if (seenAssetKeys.has(aKey)) continue;
            seenAssetKeys.add(aKey);

            const pm = splitPathMeta(
                hasHit ? hit.absPath : "",
                hasHit ? hit.rfaPath : "",
                hasHit ? hit.rfaMember : "",
                mr.name
            );
            let rsObj = null;
            if (hasHit && hit.companionRs) {
                const cr = hit.companionRs;
                const rpm = splitPathMeta(cr.absPath, cr.rfaPath, cr.rfaMember, `${mr.name}.rs`);
                rsObj = {
                    name: rpm.fileName,
                    relPath: rpm.relPath,
                    folder: rpm.folder,
                    source: rpm.source,
                    layer: cr.layer || hit.layer || "",
                    absPath: cr.absPath || "",
                    rfaPath: cr.rfaPath || "",
                    rfaMember: cr.rfaMember || "",
                    line: 1
                };
            }

            const rec = {
                name: pm.fileName,
                relPath: pm.relPath,
                folder: pm.folder,
                source: pm.source,
                rawPath: mr.name,
                geomName: mr.geomName,
                geomType: mr.geomType,
                owners: mr.owners || [],
                layer: (hasHit && hit.layer) || "",
                absPath: (hasHit && hit.absPath) || "",
                rfaPath: (hasHit && hit.rfaPath) || "",
                rfaMember: (hasHit && hit.rfaMember) || "",
                missing: !hasHit,
                isSm: lowTarget.endsWith(".sm"),
                rs: rsObj
            };
            if (/\.(?:ske|skn|baf)$/i.test(lowTarget)) {
                animations.push(rec);
            } else {
                meshes.push(rec);
                if (hasHit && (lowTarget.endsWith(".sm") || rsObj)) {
                    rsToParse.push(rec);
                }
            }
        }

        // Read companion .rs shaders (bounded concurrency 4) and extract their texture references
        let rsIdx = 0;
        const rsWorkers = Array.from({ length: Math.min(4, rsToParse.length) }, async () => {
            while (rsIdx < rsToParse.length) {
                const mRec = rsToParse[rsIdx++];
                try {
                    let rsText = "";
                    if (mRec.rs && (mRec.rs.absPath || (mRec.rs.rfaPath && mRec.rs.rfaMember))) {
                        const buf = await readAssetBinaryBytes(mRec.rs);
                        if (buf && buf.length > 0) rsText = buf.toString("utf8");
                    } else if (mRec.isSm) {
                        const rsRes = await resolveRsForMesh({
                            absPath: mRec.absPath,
                            rfaPath: mRec.rfaPath,
                            rfaMember: mRec.rfaMember,
                            relPath: mRec.rfaMember || mRec.rawPath,
                            layer: mRec.layer
                        });
                        if (rsRes && rsRes.text) {
                            rsText = rsRes.text;
                            const rp = rsRes.rsPayload || {};
                            const rpm = splitPathMeta(rp.absPath, rp.rfaPath, rp.rfaMember, `${mRec.rawPath}.rs`);
                            mRec.rs = {
                                name: rpm.fileName,
                                relPath: rpm.relPath,
                                folder: rpm.folder,
                                source: rpm.source,
                                layer: rp.layer || mRec.layer || "",
                                absPath: rp.absPath || "",
                                rfaPath: rp.rfaPath || "",
                                rfaMember: rp.rfaMember || "",
                                line: 1
                            };
                        }
                    }
                    if (!rsText) continue;
                    const rsName = (mRec.rs && mRec.rs.name) || `${mRec.name}.rs`;
                    const mats = parseRsMaterials(rsText);
                    for (const mat of Object.values(mats)) {
                        const rawTex = String(mat.texture || "").trim();
                        if (!rawTex) continue;
                        const thit = findRsTextureAsset(syms, `texture "${rawTex}"`, 10, curLvlName, ctxInfo);
                        const tAsset = thit && !thit.isBinkVideo ? thit.asset : null;
                        addTextureRec(rawTex, tAsset, rsName);
                    }
                } catch (_e) { /* skip broken .rs */ }
            }
        });
        await Promise.all(rsWorkers);

        // 3. Resolve Sound Scripts (.ssc) and nest their .wav files directly underneath each .ssc
        const soundScripts = [];
        const scList = Array.from(soundScriptMap.values()).slice(0, 24);
        let scIdx = 0;
        const scWorkers = Array.from({ length: Math.min(4, scList.length) }, async () => {
            while (scIdx < scList.length) {
                const item = scList[scIdx++];
                const entry = resolveVfsScriptEntry(syms, item.srcRel, item.raw, state.currentLevelDir || "", false);
                const pm = splitPathMeta(
                    entry && entry.absPath,
                    entry && entry.rfaPath,
                    entry && entry.rfaMember,
                    item.raw
                );
                const sscRec = {
                    name: pm.fileName,
                    relPath: pm.relPath,
                    folder: pm.folder,
                    source: pm.source,
                    rawPath: item.raw,
                    owners: Array.from(item.owners || []),
                    layer: (entry && entry.layer) || "",
                    absPath: (entry && entry.absPath) || "",
                    rfaPath: (entry && entry.rfaPath) || "",
                    rfaMember: (entry && entry.rfaMember) || "",
                    line: 1,
                    missing: !entry,
                    wavs: []
                };
                soundScripts.push(sscRec);
                if (!entry) continue;
                try {
                    const seenLocalWav = new Set();
                    const seenSscFiles = new Set();
                    const MAX_WAVS_PER_SSC = 64;
                    const collectSscRecursive = async (curEntry, curFallbackRel, depth) => {
                        if (!curEntry || depth > 4 || sscRec.wavs.length >= MAX_WAVS_PER_SSC) return;
                        const visitKey = (curEntry.rfaPath ? `${curEntry.rfaPath}::${curEntry.rfaMember}` : curEntry.absPath || curFallbackRel).toLowerCase();
                        if (seenSscFiles.has(visitKey)) return;
                        seenSscFiles.add(visitKey);
                        const buf = await readAssetBinaryBytes(curEntry);
                        if (!buf || buf.length === 0) return;
                        const text = buf.toString("utf8");
                        const sscRel = curEntry.rfaMember || curEntry.relKey || curEntry.absPath || curFallbackRel;
                        const hasHighTier = /^\s*#templateLevel\s+HIGH\b/im.test(text);
                        let currentTier = "";
                        for (const line of text.split(/\r?\n/)) {
                            if (sscRec.wavs.length >= MAX_WAVS_PER_SSC) break;
                            const mTier = /^\s*#templateLevel\s+(\S+)/i.exec(line);
                            if (mTier) {
                                currentTier = mTier[1].toUpperCase();
                                continue;
                            }
                            const mInc = /^\s*#include\s+("[^"]+"|[^\s;#]+)/i.exec(line);
                            if (mInc) {
                                // When a wrapper .ssc dispatches HIGH/MEDIUM/LOW, avoid duplicating LOW/MEDIUM if HIGH exists
                                if (hasHighTier && (currentTier === "MEDIUM" || currentTier === "LOW")) continue;
                                const incRaw = mInc[1].replace(/^"|"$/g, "").trim();
                                const incEntry = resolveVfsScriptEntry(syms, sscRel, incRaw, state.currentLevelDir || "", false);
                                if (incEntry) {
                                    await collectSscRecursive(incEntry, incRaw, depth + 1);
                                }
                                continue;
                            }
                            if (!/^\s*load\s+/i.test(line)) continue;
                            const mLoad = /^(\s*load\s+)("[^"]+"|\S+)/i.exec(line);
                            if (!mLoad) continue;
                            const rawWav = mLoad[2].replace(/^"|"$/g, "");
                            const wk = rawWav.toLowerCase();
                            if (seenLocalWav.has(wk)) continue;
                            seenLocalWav.add(wk);
                            // findSscWavAsset returns { rawPath, fileName, matches: [...] }
                            const wavHit = findSscWavAsset(syms, line, mLoad[1].length + 1, sscRel, state.currentLevelDir || "");
                            const wAsset = wavHit && Array.isArray(wavHit.matches) && wavHit.matches.length > 0 ? wavHit.matches[0] : null;
                            const wpm = splitPathMeta(
                                wAsset && wAsset.absPath,
                                wAsset && wAsset.rfaPath,
                                wAsset && wAsset.rfaMember,
                                rawWav
                            );
                            sscRec.wavs.push({
                                name: wpm.fileName,
                                relPath: wpm.relPath,
                                folder: wpm.folder,
                                source: wpm.source,
                                rawPath: rawWav,
                                layer: (wAsset && wAsset.layer) || "",
                                absPath: (wAsset && wAsset.absPath) || "",
                                rfaPath: (wAsset && wAsset.rfaPath) || "",
                                rfaMember: (wAsset && wAsset.rfaMember) || "",
                                missing: !wAsset,
                                kind: "audio"
                            });
                        }
                    };
                    await collectSscRecursive(entry, item.srcRel, 0);
                } catch (_e) { /* skip unreadable .ssc */ }
            }
        });
        await Promise.all(scWorkers);

        // 4. Scan unique defining .con files (up to 12) for skeletons, skins, animations, HUD/particle icons & textures
        const uniqueConFiles = Array.from(scriptFileMap.values()).slice(0, 12);
        let cfIdx = 0;
        const cfWorkers = Array.from({ length: Math.min(4, uniqueConFiles.length) }, async () => {
            while (cfIdx < uniqueConFiles.length) {
                const sf = uniqueConFiles[cfIdx++];
                try {
                    const buf = await readAssetBinaryBytes(sf);
                    if (!buf || buf.length === 0) continue;
                    const text = buf.toString("utf8");
                    for (const line of text.split(/\r?\n/)) {
                        if (!/(?:createSkeleton|setSkin|addAnimation|Icon\b|Texture\b|AmmoBar|HealthBar|CrossHair|ScopeIcon|SightIcon)/i.test(line)) continue;
                        const hit = findExternalAssetLocation(syms, line, null, ctxInfo);
                        if (!hit || (!hit.absPath && !(hit.rfaPath && hit.rfaMember))) continue;
                        const targetPath = hit.rfaMember || hit.absPath || hit.relPath || "";
                        const lowP = String(targetPath).toLowerCase();
                        if (/\.(?:ske|skn|baf)$/i.test(lowP)) {
                            const ak = `anim::${lowP}`;
                            if (!seenAssetKeys.has(ak)) {
                                seenAssetKeys.add(ak);
                                const apm = splitPathMeta(hit.absPath, hit.rfaPath, hit.rfaMember, targetPath);
                                animations.push({
                                    name: apm.fileName,
                                    relPath: apm.relPath,
                                    folder: apm.folder,
                                    source: apm.source,
                                    rawPath: targetPath,
                                    geomName: sf.fileName,
                                    geomType: hit.kind || "animation",
                                    owners: [sf.fileName],
                                    layer: hit.layer || "",
                                    absPath: hit.absPath || "",
                                    rfaPath: hit.rfaPath || "",
                                    rfaMember: hit.rfaMember || "",
                                    missing: false
                                });
                            }
                        } else if (/\.(?:dds|tga|bmp|png)$/i.test(lowP)) {
                            addTextureRec(targetPath, hit, sf.fileName);
                        }
                    }
                } catch (_e) { /* skip unreadable .con */ }
            }
        });
        await Promise.all(cfWorkers);

        // 5. Used By (reverse references grouped by file!)
        const rfaTable = Array.isArray(syms.rfa_table) ? syms.rfa_table : [];
        const usedByMap = new Map();
        for (const rt of (rootRec.r || [])) {
            if (!Array.isArray(rt) || rt.length < 4) continue;
            const [ln, absStr, rid, rfaMem] = rt;
            const rfaPath = (typeof rid === "number" && rid >= 0 && rid < rfaTable.length) ? rfaTable[rid] : "";
            const fKey = rfaPath && rfaMem
                ? `rfa::${rfaPath.toLowerCase()}::${rfaMem.toLowerCase()}`
                : `disk::${String(absStr || "").toLowerCase()}`;
            let uRec = usedByMap.get(fKey);
            if (!uRec) {
                const upm = splitPathMeta(absStr, rfaPath, rfaMem, "");
                uRec = {
                    fileKey: fKey,
                    folder: upm.folder,
                    fileName: upm.fileName,
                    relPath: upm.relPath,
                    source: upm.source,
                    absPath: absStr || "",
                    rfaPath: rfaPath || "",
                    rfaMember: rfaMem || "",
                    layer: rfaPath ? "RFA" : "DISK",
                    lines: []
                };
                usedByMap.set(fKey, uRec);
            }
            const lineNum = Number(ln) || 1;
            if (!uRec.lines.includes(lineNum)) uRec.lines.push(lineNum);
        }

        const scripts = Array.from(scriptFileMap.values())
            .map((f) => {
                f.blocks.sort((a, b) => a.line - b.line);
                const copy = Object.assign({}, f);
                delete copy._seenBlk;
                return copy;
            })
            .sort((a, b) => a.folder.toLowerCase().localeCompare(b.folder.toLowerCase()) || a.fileName.toLowerCase().localeCompare(b.fileName.toLowerCase()));

        const totalWavs = soundScripts.reduce((acc, sc) => acc + sc.wavs.length, 0);
        const firstRootLoc = Array.isArray(rootRec.l) && rootRec.l.length > 0 ? unpackSymbolLocation(syms, rootRec.l[0]) : null;
        return {
            ok: true,
            entity: {
                key: keyLow,
                kind: regKind,
                name: rootRec.n || symKey,
                type: rootRec.t || regKind,
                layer: firstRootLoc ? firstRootLoc.layer : "",
                loc: firstRootLoc
            },
            hierarchy,
            scripts,
            meshes,
            textures: Array.from(textureMap.values()).sort((a, b) => a.folder.toLowerCase().localeCompare(b.folder.toLowerCase()) || a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
            soundScripts: soundScripts.sort((a, b) => a.relPath.toLowerCase().localeCompare(b.relPath.toLowerCase())),
            totalWavs,
            animations,
            usedBy: Array.from(usedByMap.values()).sort((a, b) => a.relPath.toLowerCase().localeCompare(b.relPath.toLowerCase()))
        };
    }

    let assemblyPanel = null;
    let assemblyDisposed = true;
    let assemblySeq = 0;
    let assemblyCurrentKey = "";
    let assemblyFallbackDocPath = "";

    async function openAssembledEntityPreview(symKey, options = {}) {
        let syms = state.symbols;
        if (!syms || !syms.object_templates) {
            vscode.window.showInformationMessage("BF1942: No symbols loaded yet. Open a BF1942 mod/level first.");
            return;
        }
        const keyLow = String(symKey || "").toLowerCase();
        let objReg = syms.object_templates;
        let geomReg = syms.geometry_templates || {};
        let rootRec = objReg[keyLow];
        if (!rootRec) {
            // Fallback for unreferenced / orphaned entity folders (e.g. level Objects/<Entity>/ not run by Init.con)
            let overlayDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
            if (!overlayDoc && assemblyFallbackDocPath && fs.existsSync(assemblyFallbackDocPath)) {
                const p = assemblyFallbackDocPath;
                overlayDoc = {
                    uri: { scheme: "file", fsPath: p },
                    getText: () => fs.readFileSync(p, "utf8")
                };
            }
            const overlaid = buildLocalFolderSymbolsOverlay(overlayDoc, syms);
            if (overlaid && overlaid.object_templates && overlaid.object_templates[keyLow]) {
                syms = overlaid;
                objReg = syms.object_templates;
                geomReg = syms.geometry_templates || {};
                rootRec = objReg[keyLow];
                if (overlayDoc && overlayDoc.uri && overlayDoc.uri.scheme === "file" && overlayDoc.uri.fsPath) {
                    assemblyFallbackDocPath = overlayDoc.uri.fsPath;
                }
            }
        } else {
            assemblyFallbackDocPath = "";
        }
        if (!rootRec) {
            if (!options.preserveFocus) {
                vscode.window.showWarningMessage(`BF1942: ObjectTemplate '${symKey}' not found in current index.`);
            }
            return;
        }

        const mySeq = ++assemblySeq;
        assemblyCurrentKey = keyLow;
        const title = `3D Assembly: ${rootRec.n || symKey}`;
        const iconUri = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "lang-sm.svg"));
        if (assemblyPanel && !assemblyDisposed) {
            try {
                assemblyPanel.title = title;
                if (!options.preserveFocus) {
                    assemblyPanel.reveal(assemblyPanel.viewColumn || vscode.ViewColumn.Active, false);
                }
            } catch (_e) {
                assemblyPanel = null;
                assemblyDisposed = true;
            }
        }
        if (!assemblyPanel || assemblyDisposed) {
            assemblyPanel = vscode.window.createWebviewPanel(
                "bf1942.entityAssembly",
                title,
                { viewColumn: vscode.ViewColumn.Active, preserveFocus: Boolean(options.preserveFocus) },
                { enableScripts: true, retainContextWhenHidden: true }
            );
            assemblyDisposed = false;
            assemblyPanel.iconPath = iconUri;
            assemblyPanel.onDidDispose(() => {
                assemblyDisposed = true;
                assemblyPanel = null;
                assemblyCurrentKey = "";
                assemblySeq++;
            });
            assemblyPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openSymbol") {
                    await openAuditLocation(msg, getSmartOpenViewColumn(assemblyPanel ? assemblyPanel.viewColumn : undefined));
                } else if (msg.type === "openRs" && msg.rsPayload) {
                    await openAuditLocation(msg.rsPayload, getSmartOpenViewColumn(assemblyPanel ? assemblyPanel.viewColumn : undefined));
                } else if (msg.type === "assembleEntity" && msg.key) {
                    await openAssembledEntityPreview(msg.key);
                } else if (msg.type === "loadEnvmap") {
                    const reqId = String(msg.envId || "studio");
                    const res = await loadEnvmapCubemap(reqId);
                    if (assemblyPanel && !assemblyDisposed) {
                        assemblyPanel.webview.postMessage(Object.assign({ type: "envmapLoaded" }, res));
                    }
                } else if (msg.type === "openMaterialMatrix") {
                    await openMaterialMatrixCommand({ matId: msg.matId });
                } else if (msg.type === "saveRsMaterial") {
                    const postResult = (res) => {
                        if (assemblyPanel && !assemblyDisposed) assemblyPanel.webview.postMessage(res);
                    };
                    const rp = msg.rsPayload;
                    if (!rp || !rp.absPath || rp.rfaPath) {
                        postResult({ type: "saveRsResult", ok: false, subshaderName: msg.subshaderName, error: "Companion .rs file is inside a packed .rfa (read-only)." });
                    } else {
                        try {
                            const uri = vscode.Uri.file(rp.absPath);
                            const doc = await vscode.workspace.openTextDocument(uri);
                            const r = patchRsSubshaderText(doc.getText(), msg.subshaderName, msg.updates);
                            if (!r.ok) {
                                postResult({ type: "saveRsResult", ok: false, subshaderName: msg.subshaderName, error: r.error || "Failed to patch .rs." });
                            } else {
                                const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
                                const edit = new vscode.WorkspaceEdit();
                                edit.replace(uri, fullRange, r.text);
                                if (await vscode.workspace.applyEdit(edit)) {
                                    await doc.save();
                                    postResult({ type: "saveRsResult", ok: true, subshaderName: msg.subshaderName });
                                } else {
                                    postResult({ type: "saveRsResult", ok: false, subshaderName: msg.subshaderName, error: "VS Code rejected workspace edit." });
                                }
                            }
                        } catch (err) {
                            postResult({ type: "saveRsResult", ok: false, subshaderName: msg.subshaderName, error: err && err.message ? err.message : String(err) });
                        }
                    }
                } else if (msg.type === "saveSmColMatIds") {
                    const postResult = (res) => {
                        if (assemblyPanel && !assemblyDisposed) assemblyPanel.webview.postMessage(res);
                    };
                    const smPath = msg.smAbsPath || "";
                    if (!smPath || !fs.existsSync(smPath)) {
                        postResult({ type: "saveSmResult", ok: false, error: "Only unpacked .sm files on disk can be edited." });
                    } else {
                        try {
                            const raw = await fs.promises.readFile(smPath);
                            const patched = patchSmCollisionMatIds(raw, msg.edits);
                            if (!patched.ok) {
                                postResult({ type: "saveSmResult", ok: false, error: patched.error || "Patch failed." });
                            } else {
                                await fs.promises.writeFile(smPath, patched.buffer);
                                postResult({ type: "saveSmResult", ok: true, patchedFaces: patched.patchedFaces });
                            }
                        } catch (err) {
                            postResult({ type: "saveSmResult", ok: false, error: err && err.message ? err.message : String(err) });
                        }
                    }
                } else if (msg.type === "applyConTransform") {
                    const postResult = (res) => {
                        if (assemblyPanel && !assemblyDisposed) assemblyPanel.webview.postMessage(res);
                    };
                    try {
                        const savedFiles = [];
                        if (msg.canEditTransform && Array.isArray(msg.parentAbsPaths) && msg.parentAbsPaths.length > 0 && msg.parentName && msg.childName) {
                            let remainingOcc = Math.max(0, Number(msg.occurrenceIdx) || 0);
                            let patched = false;
                            for (const fPath of msg.parentAbsPaths) {
                                if (!fPath || !fs.existsSync(fPath)) continue;
                                const uri = vscode.Uri.file(fPath);
                                const doc = await vscode.workspace.openTextDocument(uri);
                                const curText = doc.getText();
                                const r = patchConPartTransformText(curText, msg.parentName, msg.childName, remainingOcc, msg.pos, msg.rot);
                                if (r.matched && r.ok) {
                                    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(curText.length));
                                    const edit = new vscode.WorkspaceEdit();
                                    edit.replace(uri, fullRange, r.text);
                                    if (await vscode.workspace.applyEdit(edit)) {
                                        await doc.save();
                                        savedFiles.push(path.basename(fPath));
                                        patched = true;
                                    }
                                    break;
                                }
                                remainingOcc = Math.max(0, remainingOcc - (r.seenCount || 0));
                            }
                            if (!patched && !msg.canEditEntryRadius) {
                                postResult({ type: "applyConResult", ok: false, partIdx: msg.partIdx, error: `Could not locate addTemplate ${msg.childName} in unpacked parent .con.` });
                                return;
                            }
                        }
                        if (msg.canEditEntryRadius && msg.selfAbsPath && fs.existsSync(msg.selfAbsPath) && msg.entryRadius > 0) {
                            const uri = vscode.Uri.file(msg.selfAbsPath);
                            const doc = await vscode.workspace.openTextDocument(uri);
                            const curText = doc.getText();
                            const r = patchConEntryRadiusText(curText, msg.childName, msg.entryRadius);
                            if (r.ok) {
                                const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(curText.length));
                                const edit = new vscode.WorkspaceEdit();
                                edit.replace(uri, fullRange, r.text);
                                if (await vscode.workspace.applyEdit(edit)) {
                                    await doc.save();
                                    if (!savedFiles.includes(path.basename(msg.selfAbsPath))) {
                                        savedFiles.push(path.basename(msg.selfAbsPath));
                                    }
                                }
                            }
                        }
                        if (savedFiles.length > 0) {
                            postResult({ type: "applyConResult", ok: true, partIdx: msg.partIdx, message: `Saved to ${savedFiles.join(", ")}!` });
                        } else {
                            postResult({ type: "applyConResult", ok: false, partIdx: msg.partIdx, error: "No unpacked .con file updated." });
                        }
                    } catch (err) {
                        postResult({ type: "applyConResult", ok: false, partIdx: msg.partIdx, error: err && err.message ? err.message : String(err) });
                    }
                } else if (msg.type === "refresh" && assemblyCurrentKey) {
                    const activeEd = vscode.window.activeTextEditor;
                    const activeDoc = activeEd ? activeEd.document : null;
                    await vscode.window.withProgress(
                        { location: vscode.ProgressLocation.Notification, title: `BF1942: Refreshing 3D assembly (${assemblyCurrentKey})...` },
                        () => runCheck(activeDoc, { silent: true })
                    );
                    if (assemblyPanel && !assemblyDisposed && assemblyCurrentKey) {
                        await openAssembledEntityPreview(assemblyCurrentKey, { preserveFocus: true, skipLoadingScreen: true });
                    }
                }
            });
        }
        const panel = assemblyPanel;
        const isAlive = () => Boolean(panel && !assemblyDisposed && panel === assemblyPanel && mySeq === assemblySeq);
        const setHtml = (html) => {
            if (!isAlive()) return;
            try { panel.webview.html = html; } catch (_e) { /* disposed */ }
        };
        if (!options.skipLoadingScreen) {
            setHtml(`<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
            html,body{height:100%;margin:0;background:var(--vscode-editor-background,#1e1e1e);color:var(--vscode-foreground,#ccc);font-family:var(--vscode-font-family,sans-serif);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;}
            .spin{width:24px;height:24px;border-radius:50%;border:2.5px solid rgba(128,128,128,.28);border-top-color:var(--vscode-progressBar-background,#0e70c0);animation:s .8s linear infinite;}
            @keyframes s{to{transform:rotate(360deg)}}
        </style></head><body><div class="spin"></div><div><b>Assembling ${String(rootRec.n || symKey).replace(/</g, "&lt;")}...</b></div><div style="font-size:11.5px;opacity:.75">Loading child .sm meshes, .rs shaders &amp; textures...</div></body></html>`);
        }

        const curLvlName = state.currentLevelName || "";
        const ctxInfo = {
            currentLevelName: curLvlName,
            levelDir: state.currentLevelDir || "",
            modRoot: state.currentModRoot || ""
        };

        const classifyHelper = (typeStr) => {
            const t = String(typeStr || "").toLowerCase();
            if (t === "entrypoint") return "entrypoint";
            if (t === "camera" || t === "overheadcamera" || t === "freecamera") return "camera";
            if (t === "seatobject") return "seat";
            if (t === "firearms" || t === "handfirearms") return "weapon";
            if (t === "engine") return "engine";
            return "";
        };

        // 1. Hierarchical transform traversal (proper 4x4 BF1942 left-handed matrix composition)
        const parts = [];
        const uniqueSmTargets = new Map(); // meshId -> { hit, rawName }
        let partBudget = 240;

        function getUnpackedDiskPaths(rec) {
            const seen = new Set();
            const out = [];
            for (const tup of (rec && Array.isArray(rec.l) ? rec.l : [])) {
                const loc = unpackSymbolLocation(syms, tup);
                if (loc && loc.absPath && !loc.rfaPath && fs.existsSync(loc.absPath)) {
                    const norm = path.resolve(loc.absPath).toLowerCase();
                    if (!seen.has(norm)) {
                        seen.add(norm);
                        out.push(loc.absPath);
                    }
                }
            }
            return out;
        }

        function walkAssembly(k, parentWorldBf, depth, localPos, localRot, relLbl, parentIsExtra, ancestorStack, parentName, parentAbsPaths, occurrenceIdx) {
            if (partBudget <= 0) return;
            const lk = String(k || "").toLowerCase();
            const rec = objReg[lk];
            if (!rec) return;
            if (ancestorStack.has(lk)) return; // cycle guard

            const localBf = mat4LocalBf(localPos, localRot);
            const worldBf = mat4MulColMajor(parentWorldBf, localBf);
            const dispName = rec.n || k;
            const typeStr = rec.t || "ObjectTemplate";
            const isExtra = parentIsExtra ||
                /(?:wreck|simple)$/i.test(dispName) ||
                /^(?:addArmorEffect|projectile|template\(Emitter\))/i.test(String(relLbl || ""));

            // Resolve first .sm geometry on this template (if any)
            let meshId = "";
            let meshName = "";
            for (const gKey of (rec.g || [])) {
                const gRec = geomReg[String(gKey).toLowerCase()];
                if (!gRec || !Array.isArray(gRec.m) || gRec.m.length === 0) continue;
                for (const mf of gRec.m) {
                    const hit = findExternalAssetLocation(syms, `GeometryTemplate.file ${mf}`, null, ctxInfo);
                    if (!hit || (!hit.absPath && !(hit.rfaPath && hit.rfaMember))) continue;
                    const pStr = String(hit.rfaMember || hit.absPath || hit.relPath || "").toLowerCase();
                    if (!pStr.endsWith(".sm")) continue;
                    meshId = hit.rfaPath ? `rfa::${hit.rfaPath.toLowerCase()}::${hit.rfaMember.toLowerCase()}` : `disk::${path.resolve(hit.absPath).toLowerCase()}`;
                    meshName = path.posix.basename(pStr.replace(/\\/g, "/"));
                    if (!uniqueSmTargets.has(meshId)) {
                        uniqueSmTargets.set(meshId, { hit, rawName: mf, name: meshName });
                    }
                    break;
                }
                if (meshId) break;
            }

            const firstLoc = Array.isArray(rec.l) && rec.l.length > 0 ? unpackSymbolLocation(syms, rec.l[0]) : null;
            const selfDiskPaths = getUnpackedDiskPaths(rec);
            const helperKind = classifyHelper(typeStr);
            const entryRadius = (helperKind === "entrypoint") ? (Number(rec.er) || 1.5) : 0;
            const canEditTransform = Boolean(depth > 0 && parentName && Array.isArray(parentAbsPaths) && parentAbsPaths.length > 0 && String(relLbl || "").startsWith("addTemplate"));
            const canEditEntryRadius = Boolean(helperKind === "entrypoint" && selfDiskPaths.length > 0);

            partBudget--;
            parts.push({
                name: dispName,
                key: lk,
                type: typeStr,
                depth,
                pos: localPos,
                rot: localRot,
                worldBf,
                worldMatrixGl: bfMatrixToWebGl(worldBf),
                meshId,
                meshName,
                helperKind,
                entryRadius,
                isExtra,
                parentName: parentName || "",
                parentAbsPaths: canEditTransform ? parentAbsPaths : [],
                occurrenceIdx: Number(occurrenceIdx) || 0,
                selfAbsPath: canEditEntryRadius ? selfDiskPaths[0] : "",
                canEditTransform,
                canEditEntryRadius,
                loc: firstLoc
            });

            // Only traverse physical child attachments (addTemplate + random variants)
            const nextStack = new Set(ancestorStack);
            nextStack.add(lk);
            const childOccCounts = new Map();
            for (const ch of (rec.c || [])) {
                if (!Array.isArray(ch) || !ch[0]) continue;
                const cKey = ch[0];
                const cRel = ch[1] || "addTemplate";
                if (!String(cRel).startsWith("addTemplate") && !String(cRel).startsWith("addArmorEffect")) continue;
                const cPos = (Array.isArray(ch[2]) && ch[2].length === 3) ? ch[2] : [0, 0, 0];
                const cRot = (Array.isArray(ch[3]) && ch[3].length === 3) ? ch[3] : [0, 0, 0];
                const cLow = String(cKey).toLowerCase();
                const occ = String(cRel).startsWith("addTemplate") ? (childOccCounts.get(cLow) || 0) : 0;
                if (String(cRel).startsWith("addTemplate")) childOccCounts.set(cLow, occ + 1);
                walkAssembly(cKey, worldBf, depth + 1, cPos, cRot, cRel, isExtra, nextStack, dispName, selfDiskPaths, occ);
            }
        }

        walkAssembly(keyLow, mat4IdentityBf(), 0, [0, 0, 0], [0, 0, 0], "root", false, new Set(), "", [], 0);

        // 2. Load & parse unique .sm meshes + companion .rs + unique textures (bounded concurrency 4)
        const loadedMeshes = {};
        const textureQueue = new Map(); // texKey -> { rawTex, samplePayload, mats: [] }
        const smEntries = Array.from(uniqueSmTargets.entries());
        let smIdx = 0;
        const smWorkers = Array.from({ length: Math.min(4, smEntries.length) }, async () => {
            while (smIdx < smEntries.length) {
                if (!isAlive()) return;
                const [meshId, info] = smEntries[smIdx++];
                try {
                    const raw = await readAssetBinaryBytes(info.hit);
                    if (!isAlive() || !raw || raw.length === 0) continue;
                    const parsed = parseStandardMesh(raw);
                    if (!parsed.ok) continue;
                    let rsMaterials = {};
                    const meshPayload = {
                        absPath: info.hit.absPath || "",
                        rfaPath: info.hit.rfaPath || "",
                        rfaMember: info.hit.rfaMember || "",
                        relPath: info.hit.rfaMember || info.hit.relPath || info.rawName,
                        layer: info.hit.layer || ""
                    };
                    let rsText = "";
                    let rsPayload = null;
                    if (info.hit.companionRs) {
                        const rBuf = await readAssetBinaryBytes(info.hit.companionRs);
                        if (rBuf && rBuf.length > 0) {
                            rsText = rBuf.toString("utf8");
                            rsPayload = info.hit.companionRs;
                        }
                    } else {
                        const rsRes = await resolveRsForMesh(meshPayload);
                        if (rsRes && rsRes.text) {
                            rsText = rsRes.text;
                            rsPayload = rsRes.rsPayload || null;
                        }
                    }
                    if (!isAlive()) return;
                    if (rsText) {
                        rsMaterials = parseRsMaterials(rsText);
                        for (const mat of Object.values(rsMaterials)) {
                            const rawTex = String(mat.texture || "").trim();
                            if (!rawTex) continue;
                            const texKey = rawTex.toLowerCase();
                            if (!textureQueue.has(texKey)) {
                                textureQueue.set(texKey, { rawTex, samplePayload: meshPayload, mats: [] });
                            }
                            textureQueue.get(texKey).mats.push(mat);
                        }
                    }
                    loadedMeshes[meshId] = {
                        name: info.name,
                        meshData: parsed,
                        rsMaterials,
                        smAbsPath: (info.hit.absPath && !info.hit.rfaPath) ? info.hit.absPath : "",
                        rsPayload,
                        smPayload: meshPayload
                    };
                } catch (_e) { /* skip unreadable .sm */ }
            }
        });
        await Promise.all(smWorkers);
        if (!isAlive()) return;

        // 3. Decode unique textures (bounded concurrency 4, maxDim 512)
        const decodedTextures = {};
        const texList = Array.from(textureQueue.entries());
        let tIdx = 0;
        const texWorkers = Array.from({ length: Math.min(4, texList.length) }, async () => {
            while (tIdx < texList.length) {
                if (!isAlive()) return;
                const [texKey, entry] = texList[tIdx++];
                try {
                    const texRes = await resolveTextureForRs(entry.rawTex, entry.samplePayload);
                    if (!isAlive()) return;
                    if (texRes && Buffer.isBuffer(texRes.buf) && texRes.buf.length > 0 && texRes.buf.length <= 16 * 1024 * 1024) {
                        const dec = decodeImageToPng(texRes.buf, texRes.name || entry.rawTex, { maxDim: 512 });
                        if (dec && dec.ok && dec.pngBase64) {
                            decodedTextures[texKey] = `data:image/png;base64,${dec.pngBase64}`;
                            for (const m of entry.mats) m.textureKey = texKey;
                        }
                    }
                } catch (_e) { /* skip unreadable texture */ }
            }
        });
        await Promise.all(texWorkers);
        if (!isAlive()) return;

        // 4. Compute exact assembled world bounding box across mesh parts first (don't let large
        //    EntryPoint spheres inflate the vehicle's BBox or push the initial camera too far out!)
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        const accumulateBounds = (includeExtras, includeHelpers) => {
            for (const p of parts) {
                if (!includeExtras && p.isExtra) continue;
                const lm = p.meshId ? loadedMeshes[p.meshId] : null;
                if (lm && lm.meshData && Array.isArray(lm.meshData.boundingBox)) {
                    const b = lm.meshData.boundingBox;
                    for (const cx of [b[0], b[3]]) {
                        for (const cy of [b[1], b[4]]) {
                            for (const cz of [b[2], b[5]]) {
                                const wp = transformPointBf(p.worldBf, [cx, cy, cz]);
                                if (wp[0] < minX) minX = wp[0]; if (wp[0] > maxX) maxX = wp[0];
                                if (wp[1] < minY) minY = wp[1]; if (wp[1] > maxY) maxY = wp[1];
                                if (wp[2] < minZ) minZ = wp[2]; if (wp[2] > maxZ) maxZ = wp[2];
                            }
                        }
                    }
                } else if (includeHelpers && p.helperKind) {
                    const wp = transformPointBf(p.worldBf, [0, 0, 0]);
                    const r = p.entryRadius > 0 ? p.entryRadius : 0.4;
                    if (wp[0] - r < minX) minX = wp[0] - r; if (wp[0] + r > maxX) maxX = wp[0] + r;
                    if (wp[1] - r < minY) minY = wp[1] - r; if (wp[1] + r > maxY) maxY = wp[1] + r;
                    if (wp[2] - r < minZ) minZ = wp[2] - r; if (wp[2] + r > maxZ) maxZ = wp[2] + r;
                }
            }
        };
        accumulateBounds(false, false);
        if (!Number.isFinite(minX)) accumulateBounds(true, false);
        if (!Number.isFinite(minX)) accumulateBounds(true, true);
        if (!Number.isFinite(minX)) { minX = -2; minY = 0; minZ = -2; maxX = 2; maxY = 2; maxZ = 2; }

        const center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
        const radius = Math.max(0.5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);
        const cleanParts = parts.map((p) => {
            const copy = Object.assign({}, p);
            const lm = p.meshId ? loadedMeshes[p.meshId] : null;
            if (lm && lm.meshData && Array.isArray(lm.meshData.center)) {
                const wc = transformPointBf(p.worldBf, lm.meshData.center);
                copy.worldCenterGl = [wc[0], wc[1], -wc[2]];
                copy.partRadius = Math.max(0.35, Number(lm.meshData.radius) || 1.0);
            } else {
                const wc = transformPointBf(p.worldBf, [0, 0, 0]);
                copy.worldCenterGl = [wc[0], wc[1], -wc[2]];
                copy.partRadius = p.entryRadius > 0 ? Math.max(0.6, p.entryRadius) : 0.7;
            }
            delete copy.worldBf;
            return copy;
        });

        const collisionMaterials = await resolveCollisionMaterials();
        if (!isAlive()) return;
        const parentPcos = findParentPcosForAsset(syms, { templateKey: keyLow });
        const envInfo = listAvailableEnvmaps(curLvlName);
        const initialEnvmap = envInfo.defaultId !== "studio" ? await loadEnvmapCubemap(envInfo.defaultId) : null;
        if (!isAlive()) return;

        setHtml(buildAssembledEntityHtml({
            rootName: rootRec.n || symKey,
            rootType: rootRec.t || "ObjectTemplate",
            modName: state.activeMod || "bf1942",
            boundingBox: [minX, minY, minZ, maxX, maxY, maxZ],
            center,
            radius,
            meshes: loadedMeshes,
            textures: decodedTextures,
            collisionMaterials,
            parentPcos,
            envmapOptions: envInfo.options,
            defaultEnvmapId: (initialEnvmap && initialEnvmap.ok && initialEnvmap.faces) ? initialEnvmap.id : "studio",
            initialEnvmap: (initialEnvmap && initialEnvmap.ok && initialEnvmap.faces) ? initialEnvmap : null,
            parts: cleanParts
        }));
    }

    const symbolsBrowser = createSymbolsBrowserController(vscode, {
        openSymbol: async (msg) => {
            await openAuditLocation(msg, getSmartOpenViewColumn());
        },
        assembleEntity: async (msg) => {
            if (msg && msg.key) await openAssembledEntityPreview(msg.key);
        },
        previewAsset: async (msg) => {
            if (!msg || typeof msg !== "object") return;
            await mediaPreview.openPreview({
                kind: msg.kind || (String(msg.name || "").toLowerCase().endsWith(".sm") ? "mesh" : "image"),
                absPath: msg.absPath || "",
                rfaPath: msg.rfaPath || "",
                rfaMember: msg.rfaMember || "",
                relPath: msg.rfaMember || msg.rawPath || msg.name || "",
                layer: msg.layer || (msg.rfaPath ? "RFA" : "DISK"),
                levelName: state.currentLevelName || "",
                modName: state.activeMod || "bf1942"
            });
        },
        inspectEntity: async (msg) => {
            if (!msg || !msg.key) return { ok: false, error: "Missing symbol key." };
            return await inspectEntityAssets(msg.kind || "obj", msg.key);
        },
        refresh: async () => {
            const activeEditor = vscode.window.activeTextEditor;
            const activeDoc = activeEditor ? activeEditor.document : null;
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `BF1942: Refreshing symbols (${state.activeMod})...` },
                () => runCheck(activeDoc, { silent: true })
            );
            if (state.symbols && symbolsBrowser.isOpen()) {
                symbolsBrowser.populate(state.symbols, buildSymbolsMeta());
            }
        }
    });

    async function ensureSymbolsLoadedForUi() {
        const activeEditor = vscode.window.activeTextEditor;
        const activeDoc = activeEditor ? activeEditor.document : null;
        const devCtx = resolveDevContextForDoc(activeDoc);
        const expectedRoot = devCtx.modRootInfo ? devCtx.modRootInfo.modRoot : null;
        const contextStale =
            !state.symbols ||
            (expectedRoot && state.currentModRoot !== expectedRoot) ||
            (!expectedRoot && state.currentModRoot !== null && !(activeDoc && activeDoc.uri.scheme === RFA_URI_SCHEME));

        if (contextStale) {
            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: `BF1942: Indexing symbols (${devCtx.modRootInfo ? devCtx.modRootInfo.modName : state.activeMod})...` },
                () => runCheck(activeDoc, { silent: true })
            );
        }
        return Boolean(state.symbols);
    }

    async function browseSymbolsCommand() {
        if (!(await ensureSymbolsLoadedForUi())) {
            vscode.window.showInformationMessage("No BF1942 symbols loaded yet. Configure your BF1942 folder or select a mod first.");
            return;
        }
        symbolsBrowser.open(state.symbols, buildSymbolsMeta());
    }

    async function inspectEntityCommand(explicitArg) {
        const activeEditor = vscode.window.activeTextEditor;
        const activeDoc = activeEditor ? activeEditor.document : null;
        if (!(await ensureSymbolsLoadedForUi())) {
            vscode.window.showInformationMessage("No BF1942 symbols loaded yet. Configure your BF1942 folder or select a mod first.");
            return;
        }

        let targetKind = "";
        let targetKey = "";
        if (explicitArg && typeof explicitArg === "object" && explicitArg.key) {
            targetKind = explicitArg.kind || "obj";
            targetKey = String(explicitArg.key).toLowerCase();
        } else if (typeof explicitArg === "string" && explicitArg.trim()) {
            targetKind = "obj";
            targetKey = explicitArg.trim().toLowerCase();
        } else if (activeEditor && activeDoc && isBfDocument(activeDoc)) {
            const pos = activeEditor.selection.active;
            const wordRange = activeDoc.getWordRangeAtPosition(pos, /[A-Za-z0-9_.-]+/);
            const word = wordRange ? activeDoc.getText(wordRange).toLowerCase() : "";
            if (word && state.symbols.object_templates && state.symbols.object_templates[word]) {
                targetKind = "obj";
                targetKey = word;
            } else if (word && state.symbols.geometry_templates && state.symbols.geometry_templates[word]) {
                targetKind = "geom";
                targetKey = word;
            } else {
                // Walk upward to find the enclosing ObjectTemplate.create / .active or GeometryTemplate.create / .active
                for (let ln = pos.line; ln >= 0; ln--) {
                    const txt = activeDoc.lineAt(ln).text.trim();
                    let m;
                    if ((m = /^ObjectTemplate\.(?:create\s+\S+\s+|active\s+)(\S+)/i.exec(txt))) {
                        const k = m[1].toLowerCase();
                        if (state.symbols.object_templates && state.symbols.object_templates[k]) {
                            targetKind = "obj";
                            targetKey = k;
                            break;
                        }
                    } else if ((m = /^GeometryTemplate\.(?:create\s+\S+\s+|active\s+)(\S+)/i.exec(txt))) {
                        const k = m[1].toLowerCase();
                        if (state.symbols.geometry_templates && state.symbols.geometry_templates[k]) {
                            targetKind = "geom";
                            targetKey = k;
                            break;
                        }
                    }
                }
            }
        }

        symbolsBrowser.open(state.symbols, buildSymbolsMeta(), targetKey ? { kind: targetKind, key: targetKey } : null);
    }

    async function resolveObjectTemplateForAction(explicitArg, pickerTitle) {
        const activeEditor = vscode.window.activeTextEditor;
        const activeDoc = activeEditor ? activeEditor.document : null;
        if (!(await ensureSymbolsLoadedForUi())) {
            vscode.window.showInformationMessage("No BF1942 symbols loaded yet. Configure your BF1942 folder or select a mod first.");
            return null;
        }
        const objReg = (state.symbols && state.symbols.object_templates) || {};

        let targetKey = "";
        if (typeof explicitArg === "string" && explicitArg.trim()) {
            targetKey = explicitArg.trim().toLowerCase();
        } else if (explicitArg && typeof explicitArg === "object" && explicitArg.key) {
            targetKey = String(explicitArg.key).toLowerCase();
        } else if (activeEditor && activeDoc && isBfDocument(activeDoc)) {
            const pos = activeEditor.selection.active;
            const wordRange = activeDoc.getWordRangeAtPosition(pos, /[A-Za-z0-9_.-]+/);
            const word = wordRange ? activeDoc.getText(wordRange).toLowerCase() : "";
            if (word && objReg[word]) {
                targetKey = word;
            } else {
                for (let ln = pos.line; ln >= 0; ln--) {
                    const txt = activeDoc.lineAt(ln).text.trim();
                    const m = /^ObjectTemplate\.(?:create\s+\S+\s+|active\s+)(\S+)/i.exec(txt);
                    if (m) {
                        const k = m[1].toLowerCase();
                        if (objReg[k]) {
                            targetKey = k;
                            break;
                        }
                    }
                }
            }
        }

        if (!targetKey) {
            const items = Object.entries(objReg).map(([k, rec]) => {
                const layers = Array.isArray(rec.layers) ? rec.layers : [];
                const topLayer = layers[0] || "BF1942";
                const rank = getLayerSortRank(topLayer);
                return {
                    label: rec.name || k,
                    description: `${rec.type || "ObjectTemplate"} · [${layers.join("+") || topLayer}]`,
                    key: k,
                    rank
                };
            });
            items.sort((a, b) => (a.rank - b.rank) || a.label.localeCompare(b.label));
            const picked = await vscode.window.showQuickPick(items, {
                title: pickerTitle,
                placeHolder: "Search any indexed ObjectTemplate (e.g. Sherman, Willy, Colt, B17)..."
            });
            if (!picked) return null;
            targetKey = picked.key;
        }

        const rec = objReg[targetKey];
        return (rec && rec.name) ? rec.name : targetKey;
    }

    function buildActiveTemplateCliArgs(cfg) {
        const modName = state.activeMod || "bf1942";
        const args = buildCommonCliArgs(cfg, modName, state.currentModRoot || null);
        if (state.currentLevelDir && fs.existsSync(state.currentLevelDir)) {
            args.push("--level", state.currentLevelDir);
        } else if (state.currentLevelRfa && fs.existsSync(state.currentLevelRfa)) {
            args.push("--level-rfa", state.currentLevelRfa);
        } else if (state.currentLevelName && cfg.gameInstallPath) {
            args.push("--level-name", state.currentLevelName);
        }
        return args;
    }

    async function traceTemplateCommand(explicitArg) {
        const tplName = await resolveObjectTemplateForAction(
            explicitArg,
            `BF1942 (${state.activeMod || "bf1942"}): Trace Template Tree`
        );
        if (!tplName) return;

        const cfg = getEffectiveConfig();
        const args = buildActiveTemplateCliArgs(cfg);
        args.push("trace", tplName, "--json");

        const res = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `BF1942: Tracing dependency tree for '${tplName}'...`,
                cancellable: true
            },
            (_progress, token) => execTool(args, { token })
        );
        if (res.cancelled) return;

        let traceData = null;
        try {
            traceData = JSON.parse(res.stdout);
        } catch (_err) {
            vscode.window.showErrorMessage(
                `BF1942 Trace failed for '${tplName}': ${res.stderr ? res.stderr.trim().slice(0, 180) : "invalid JSON output"}`
            );
            return;
        }

        const md = formatTraceMarkdownReport(traceData, {
            template: tplName,
            modName: state.activeMod || "bf1942",
            levelName: state.currentLevelName || ""
        });
        const doc = await vscode.workspace.openTextDocument({ content: md, language: "markdown" });
        await vscode.window.showTextDocument(doc, { viewColumn: getSmartOpenViewColumn(), preview: false });
    }

    async function exportBundleCommand(explicitArg) {
        const tplName = await resolveObjectTemplateForAction(
            explicitArg,
            `BF1942 (${state.activeMod || "bf1942"}): Export Resolved Template Bundle (.con)`
        );
        if (!tplName) return;

        const cfg = getEffectiveConfig();
        const args = buildActiveTemplateCliArgs(cfg);
        args.push("bundle", tplName);

        const res = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `BF1942: Exporting resolved .con bundle for '${tplName}'...`,
                cancellable: true
            },
            (_progress, token) => execTool(args, { token })
        );
        if (res.cancelled) return;
        if (res.exitCode !== 0 || !res.stdout || !res.stdout.trim()) {
            vscode.window.showErrorMessage(
                `BF1942 Bundle failed for '${tplName}': ${(res.stderr || res.stdout || "template not found").trim().slice(0, 180)}`
            );
            return;
        }

        const bundleText = res.stdout.replace(/\r\n/g, "\n");
        const doc = await vscode.workspace.openTextDocument({ content: bundleText, language: "bf1942" });
        await vscode.window.showTextDocument(doc, { preview: false });

        const pick = await vscode.window.showInformationMessage(
            `BF1942: Exported resolved .con bundle for '${tplName}' (${bundleText.split("\n").length} lines).`,
            "Save Bundle As..."
        );
        if (pick === "Save Bundle As...") {
            const wsDir = (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0])
                ? vscode.workspace.workspaceFolders[0].uri.fsPath
                : undefined;
            const saveUri = await vscode.window.showSaveDialog({
                defaultUri: wsDir ? vscode.Uri.file(path.join(wsDir, `${tplName}_bundle.con`)) : undefined,
                filters: { "BF1942 Script": ["con", "txt"] },
                saveLabel: "Save Resolved Bundle"
            });
            if (saveUri) {
                fs.writeFileSync(saveUri.fsPath, bundleText, "utf8");
                vscode.window.showInformationMessage(`Saved bundle to ${saveUri.fsPath}`);
            }
        }
    }

    async function assembleEntity3DCommand(explicitKey) {
        const activeEditor = vscode.window.activeTextEditor;
        const activeDoc = activeEditor ? activeEditor.document : null;
        if (!(await ensureSymbolsLoadedForUi())) {
            vscode.window.showInformationMessage("No BF1942 symbols loaded yet. Configure your BF1942 folder or select a mod first.");
            return;
        }
        let targetKey = "";
        if (typeof explicitKey === "string" && explicitKey.trim()) {
            targetKey = explicitKey.trim().toLowerCase();
        } else if (explicitKey && typeof explicitKey === "object" && explicitKey.key) {
            targetKey = String(explicitKey.key).toLowerCase();
        } else if (activeEditor && activeDoc && isBfDocument(activeDoc)) {
            const pos = activeEditor.selection.active;
            const wordRange = activeDoc.getWordRangeAtPosition(pos, /[A-Za-z0-9_.-]+/);
            const word = wordRange ? activeDoc.getText(wordRange).toLowerCase() : "";
            const checkObjReg = (k) => Boolean(state.symbols.object_templates && state.symbols.object_templates[k]);
            let localOverlay = null;
            const checkWithOverlay = (k) => {
                if (checkObjReg(k)) return true;
                if (!localOverlay) localOverlay = buildLocalFolderSymbolsOverlay(activeDoc, state.symbols);
                return Boolean(localOverlay && localOverlay.object_templates && localOverlay.object_templates[k]);
            };
            if (word && checkWithOverlay(word)) {
                targetKey = word;
            } else {
                for (let ln = pos.line; ln >= 0; ln--) {
                    const txt = activeDoc.lineAt(ln).text.trim();
                    const m = /^ObjectTemplate\.(?:create\s+\S+\s+|active\s+)(\S+)/i.exec(txt);
                    if (m) {
                        const k = m[1].toLowerCase();
                        if (checkWithOverlay(k)) {
                            targetKey = k;
                            break;
                        }
                    }
                }
            }
        }
        if (!targetKey) {
            const items = Object.entries(state.symbols.object_templates || {})
                .filter(([, r]) => r && (r.t === "PlayerControlObject" || (Array.isArray(r.c) && r.c.length > 0)))
                .map(([k, r]) => ({ label: r.n || k, description: r.t || "ObjectTemplate", key: k }))
                .sort((a, b) => (a.description === "PlayerControlObject" ? 0 : 1) - (b.description === "PlayerControlObject" ? 0 : 1) || a.label.localeCompare(b.label));
            const picked = await vscode.window.showQuickPick(items, {
                title: "BF1942: 3D Assemble Vehicle / Entity",
                placeHolder: "Pick a PlayerControlObject or multi-part ObjectTemplate to assemble in 3D..."
            });
            if (!picked) return;
            targetKey = picked.key;
        }
        await openAssembledEntityPreview(targetKey);
    }

    async function pickAndSaveGameDir() {
        const res = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: "Select BF1942 Install Folder"
        });
        if (!res || res.length === 0) return null;
        const chosen = res[0].fsPath;
        const modsDir = findEntryCaseInsensitive(chosen, "Mods", true);
        if (!modsDir) {
            vscode.window.showWarningMessage(
                `Selected folder '${chosen}' does not contain a 'Mods' subfolder. Please choose the main Battlefield 1942 install directory.`
            );
            return null;
        }
        await vscode.workspace.getConfiguration("bf1942").update("gameInstallPath", chosen, vscode.ConfigurationTarget.Global);
        return chosen;
    }

    async function pickAndSaveReadoutDir() {
        const res = await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: "Select BF1942-Extraction-Readout-Scripts Folder"
        });
        if (!res || res.length === 0) return null;
        const chosen = res[0].fsPath;
        if (!fs.existsSync(path.join(chosen, "refractor_flat_archive.py"))) {
            vscode.window.showWarningMessage(
                `Selected folder '${chosen}' does not contain 'refractor_flat_archive.py'.`
            );
            return null;
        }
        await vscode.workspace.getConfiguration("bf1942").update("readoutScriptsPath", chosen, vscode.ConfigurationTarget.Global);
        return chosen;
    }

    async function pickAndSavePythonExe() {
        const choice = await vscode.window.showQuickPick([
            { label: "$(file-binary) Browse for Python executable...", detail: "e.g. miniforge3/envs/lzo_env/python.exe or venv/Scripts/python.exe", action: "browse" },
            { label: "$(terminal) Enter Python command / path manually...", detail: "e.g. python, python3, or a full path", action: "input" }
        ], { title: "Configure Python Interpreter (for python-lzo & validator)" });
        if (!choice) return null;

        let chosen = "";
        if (choice.action === "browse") {
            const res = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                openLabel: "Select Python Executable"
            });
            if (!res || res.length === 0) return null;
            chosen = res[0].fsPath;
        } else {
            const cur = getEffectiveConfig().pythonPath;
            const input = await vscode.window.showInputBox({
                title: "Python Executable Path",
                value: cur || "python",
                prompt: "Enter 'python' or the full path to the Python environment with python-lzo installed"
            });
            if (!input) return null;
            chosen = input.trim();
        }
        await vscode.workspace.getConfiguration("bf1942").update("pythonPath", chosen, vscode.ConfigurationTarget.Global);
        return chosen;
    }

    function verifyBuiltInRfaCodec() {
        const probeInput = Buffer.from("BF1942 Pure-JS LZO1X-1 Self-Test ".repeat(8), "utf8");
        const comp = rfaArchive.lzo1xCompress(probeInput);
        const decomp = rfaArchive.lzo1xDecompress(comp, probeInput.length);
        if (!decomp.equals(probeInput)) {
            throw new Error("Built-in LZO1X-1 self-test round-trip mismatch.");
        }
        return true;
    }

    async function probeRfaEngine(showResult = true) {
        try {
            verifyBuiltInRfaCodec();
        } catch (err) {
            if (showResult) {
                vscode.window.showErrorMessage(`Built-in RFA Engine check failed: ${err && err.message ? err.message : String(err)}`);
            }
            return false;
        }
        const cfg = getEffectiveConfig();
        if (showResult) {
            const modCount = cfg.gameInstallPath && fs.existsSync(cfg.gameInstallPath)
                ? listInstalledModsFast(cfg.gameInstallPath).length
                : 0;
            vscode.window.showInformationMessage(
                `BF1942 Built-in Pure-JS RFA & LZO1X-1 Engine is ready! (${modCount} mod(s) detected, zero external dependencies)`
            );
        }
        return true;
    }

    let configPanelCtrl = null;

    function ensureConfigPanel() {
        if (configPanelCtrl) return configPanelCtrl;
        configPanelCtrl = createConfigPanelController(vscode, context, {
            getSnapshot() {
                const rawCfg = vscode.workspace.getConfiguration("bf1942");
                const cfg = getEffectiveConfig();
                const gameSetting = String(rawCfg.get("gameInstallPath") || "").trim();
                const readoutSetting = String(rawCfg.get("readoutScriptsPath") || "").trim();
                const pySetting = String(rawCfg.get("pythonPath") || "").trim();

                const gameOk = Boolean(cfg.gameInstallPath && fs.existsSync(cfg.gameInstallPath));
                const readoutOk = Boolean(cfg.readoutScriptsPath && fs.existsSync(path.join(cfg.readoutScriptsPath, "refractor_flat_archive.py")));
                const pythonExplicit = Boolean(cfg.pythonPath && cfg.pythonPath.toLowerCase() !== "python" && cfg.pythonPath.toLowerCase() !== "python3");
                const pythonExists = !pythonExplicit || fs.existsSync(cfg.pythonPath);
                const installedModsCount = gameOk ? listInstalledModsFast(cfg.gameInstallPath).length : 0;

                const st = packerHooks && typeof packerHooks.getStorageStatusSummary === "function"
                    ? packerHooks.getStorageStatusSummary()
                    : {
                        backupsMode: String(rawCfg.get("backupsMode", "ask") || "ask"),
                        maxRollingBackups: Number(rawCfg.get("maxRollingBackups", 3)) || 0,
                        backupRoot: "",
                        backupTotalLabel: "0 B",
                        backupTargetCount: 0,
                        operationLogMode: String(rawCfg.get("operationLogMode", "ask") || "ask"),
                        logFilePath: ""
                    };

                const wsRoot = state.currentModRoot
                    || (Array.isArray(vscode.workspace.workspaceFolders) && vscode.workspace.workspaceFolders.length > 0
                        ? vscode.workspace.workspaceFolders[0].uri.fsPath
                        : "");
                const gitDetected = Boolean(wsRoot && backupMgr.findGitRepoRoot(wsRoot));

                return {
                    activeMod: state.activeMod || "bf1942",
                    currentModRoot: state.currentModRoot || "",
                    gitDetected,
                    gameInstallPath: cfg.gameInstallPath,
                    gameOk,
                    gameSettingExplicit: Boolean(gameSetting),
                    gameSource: !gameSetting && cfg.gameInstallPath ? "local-paths" : "settings",
                    installedModsCount,
                    readoutScriptsPath: cfg.readoutScriptsPath,
                    readoutOk,
                    readoutSettingExplicit: Boolean(readoutSetting),
                    readoutSource: !readoutSetting && cfg.readoutScriptsPath ? "local-paths" : "settings",
                    pythonPath: cfg.pythonPath,
                    pythonExplicit,
                    pythonExists,
                    pythonSettingExplicit: Boolean(pySetting),
                    pythonSource: !pySetting && pythonExplicit ? "local-paths" : "settings",
                    backupsMode: st.backupsMode,
                    maxRollingBackups: st.maxRollingBackups,
                    backupRoot: st.backupRoot,
                    backupTotalLabel: st.backupTotalLabel,
                    backupTargetCount: st.backupTargetCount,
                    operationLogMode: st.operationLogMode,
                    logFilePath: st.logFilePath,
                    openTargetColumn: String(rawCfg.get("openTargetColumn", "auto") || "auto"),
                    problemsPanelScope: getConfiguredProblemsPanelScope()
                };
            },
            async browseGame() {
                await pickAndSaveGameDir();
                updateStatusBar();
            },
            async browseReadout() {
                await pickAndSaveReadoutDir();
                updateStatusBar();
            },
            async browsePython() {
                await pickAndSavePythonExe();
                updateStatusBar();
            },
            async clearSetting(key) {
                await vscode.workspace.getConfiguration("bf1942").update(key, "", vscode.ConfigurationTarget.Global);
                updateStatusBar();
            },
            async testEngine() {
                try {
                    verifyBuiltInRfaCodec();
                } catch (err) {
                    return {
                        ok: false,
                        message: `Built-in RFA Engine self-test failed: ${err && err.message ? err.message : String(err)}`
                    };
                }
                const cfg = getEffectiveConfig();
                const modCount = cfg.gameInstallPath && fs.existsSync(cfg.gameInstallPath)
                    ? listInstalledModsFast(cfg.gameInstallPath).length
                    : 0;
                const res = await execTool(["probe-rfa", "--json"]);
                let workerOk = false;
                try {
                    const data = JSON.parse(res.stdout);
                    workerOk = Boolean(data && data.ok && data.ready);
                } catch (_e) {
                    workerOk = false;
                }
                if (workerOk) {
                    return {
                        ok: true,
                        message: `Built-in Pure-JS RFA & LZO1X-1 Engine OK · Pure-JS Validator Worker OK (${modCount} mod(s) detected in game folder).`
                    };
                }
                return {
                    ok: false,
                    message: `Built-in RFA codec OK, but Validator Worker probe failed: ${res.stderr || "invalid response"}`
                };
            },
            async setBackupsMode(mode) {
                const allowed = new Set(["ask", "workspace", "system", "custom", "disabled"]);
                if (!allowed.has(mode)) return;
                const wsCfg = vscode.workspace.getConfiguration("bf1942");
                if (mode === "custom") {
                    const cur = String(wsCfg.get("backupsCustomPath", "") || "").trim();
                    if (!cur) {
                        const dlg = await vscode.window.showOpenDialog({
                            canSelectFiles: false,
                            canSelectFolders: true,
                            canSelectMany: false,
                            openLabel: "Select Custom Backups Folder"
                        });
                        if (!dlg || dlg.length === 0) return;
                        await wsCfg.update("backupsCustomPath", dlg[0].fsPath, vscode.ConfigurationTarget.Global);
                    }
                }
                await wsCfg.update("backupsMode", mode, vscode.ConfigurationTarget.Global);
                updateStatusBar();
            },
            async setOpenTargetColumn(mode) {
                const allowed = new Set(["auto", "active", "beside"]);
                if (!allowed.has(mode)) return;
                await vscode.workspace.getConfiguration("bf1942").update("openTargetColumn", mode, vscode.ConfigurationTarget.Global);
            },
            async setProblemsPanelScope(mode) {
                const allowed = new Set(["visibleEditors", "activeLevel", "all"]);
                if (!allowed.has(mode)) return;
                state.problemsScope = null;
                await vscode.workspace.getConfiguration("bf1942").update("problemsPanelScope", mode, vscode.ConfigurationTarget.Global);
                flushDiagnostics();
                syncAuditProblemsContext();
                updateStatusBar();
            },
            async browseBackupCustom() {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    openLabel: "Select Custom Backups Folder"
                });
                if (!dlg || dlg.length === 0) return;
                const wsCfg = vscode.workspace.getConfiguration("bf1942");
                await wsCfg.update("backupsCustomPath", dlg[0].fsPath, vscode.ConfigurationTarget.Global);
                await wsCfg.update("backupsMode", "custom", vscode.ConfigurationTarget.Global);
                updateStatusBar();
            },
            async setMaxRolling(val) {
                const clamped = Math.max(0, Math.min(20, Math.round(Number(val) || 0)));
                await vscode.workspace.getConfiguration("bf1942").update("maxRollingBackups", clamped, vscode.ConfigurationTarget.Global);
                updateStatusBar();
            },
            async revealBackups() {
                if (!packerHooks || typeof packerHooks.getStorageStatusSummary !== "function") return;
                const st = packerHooks.getStorageStatusSummary();
                if (!st.backupRoot) return;
                fs.mkdirSync(st.backupRoot, { recursive: true });
                await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(st.backupRoot));
            },
            async manageBackups() {
                if (packerHooks && typeof packerHooks.manageBackupsCommand === "function") {
                    await packerHooks.manageBackupsCommand();
                }
                updateStatusBar();
            },
            async setLogMode(mode) {
                const allowed = new Set(["ask", "workspace", "system", "custom", "disabled"]);
                if (!allowed.has(mode)) return;
                const wsCfg = vscode.workspace.getConfiguration("bf1942");
                if (mode === "custom") {
                    const cur = String(wsCfg.get("operationLogCustomPath", "") || "").trim();
                    if (!cur) {
                        const dlg = await vscode.window.showOpenDialog({
                            canSelectFiles: false,
                            canSelectFolders: true,
                            canSelectMany: false,
                            openLabel: "Select Operation Log Folder"
                        });
                        if (!dlg || dlg.length === 0) return;
                        await wsCfg.update("operationLogCustomPath", dlg[0].fsPath, vscode.ConfigurationTarget.Global);
                    }
                }
                await wsCfg.update("operationLogMode", mode, vscode.ConfigurationTarget.Global);
                updateStatusBar();
            },
            async browseLogCustom() {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    openLabel: "Select Operation Log Folder"
                });
                if (!dlg || dlg.length === 0) return;
                const wsCfg = vscode.workspace.getConfiguration("bf1942");
                await wsCfg.update("operationLogCustomPath", dlg[0].fsPath, vscode.ConfigurationTarget.Global);
                await wsCfg.update("operationLogMode", "custom", vscode.ConfigurationTarget.Global);
                updateStatusBar();
            },
            async showLog() {
                if (packerHooks && typeof packerHooks.showOperationLogCommand === "function") {
                    await packerHooks.showOperationLogCommand();
                }
            },
            async clearCache() {
                await clearCacheCommand();
            }
        });
        return configPanelCtrl;
    }

    async function configurePathsWizard(_guidedSequence = false) {
        await context.globalState.update("bf1942.setupDismissed", false);
        ensureConfigPanel().open();
    }

    async function clearCacheCommand() {
        terminateWarmValidatorWorker();
        rfaArchive.invalidateRfaCache();
        state.rfaContentCache.clear();
        state.symbolsMemoryCache.clear();
        state.auditSnapshotMemoryCache.clear();
        state.symbols = null;
        state.symbolsKey = "";
        try {
            if (fs.existsSync(cacheDir)) {
                fs.rmSync(cacheDir, { recursive: true, force: true });
            }
            vscode.window.showInformationMessage("BF1942 VFS cache cleared. It will rebuild automatically on next check.");
        } catch (err) {
            vscode.window.showErrorMessage(`Could not clear BF1942 cache: ${err.message}`);
        }
    }

    async function auditModLevelsCommand() {
        const cfg = getEffectiveConfig();
        const mods = cfg.gameInstallPath ? listInstalledModsFast(cfg.gameInstallPath) : [];

        const kindPick = await vscode.window.showQuickPick([
            {
                label: "$(globe) Full Mod Audit (Objects, Scripts & All Levels)",
                description: "Audit EVERYTHING in a mod (Objects/, bf1942/game/, AI/, Init.con + every level)",
                detail: "Works on unpacked/hybrid mod folders (e.g. GCMOD) or packed Mods/<Mod> archives; click 'Send Filtered to Problems' to push all findings to Problems",
                auditKind: "full-mod"
            },
            {
                label: "$(package) Audit Mod Objects & Scripts Only",
                description: "Validate a mod's Objects/, bf1942/game/, AI/, and Init.con (skip levels)",
                detail: "Faster when you only changed vehicles, weapons, effects, or game scripts",
                auditKind: "mod"
            },
            {
                label: "$(map) Audit Levels in Mod (1, Selected, or All)",
                description: "Choose 1, a subset, or all levels in a packed mod or unpacked levels/ folder",
                detail: "Supports Cross-Level Dependency scans, Errors only, or Full Check",
                auditKind: "levels"
            },
            {
                label: "$(file-zip) Audit Single Level (.rfa or Unpacked Folder)...",
                description: "Browse directly for a standalone level .rfa file or unpacked level directory",
                detail: "Opens the Audit Report and paints editor squigglies immediately",
                auditKind: "single-level"
            }
        ], {
            title: "BF1942: Audit Mod / Levels (Step 1 — Choose Audit Type)",
            placeHolder: "What would you like to audit?"
        });
        if (!kindPick) return;

        if (!fs.existsSync(validatorWorkerPath)) {
            vscode.window.showErrorMessage(`Bundled pure-JS validator worker not found at ${validatorWorkerPath}`);
            return;
        }

        let args = [];
        let progressTitle = "BF1942: Running Audit";
        let autoApplySingleLevelSquigglies = false;

        if (kindPick.auditKind === "mod" || kindPick.auditKind === "full-mod") {
            const includeLevels = kindPick.auditKind === "full-mod";
            const modTargetItems = [];
            if (state.currentModRoot) {
                modTargetItems.push({
                    label: `$(folder-opened) Active Unpacked Mod: ${state.activeMod}`,
                    description: "Current dev environment",
                    detail: state.currentModRoot,
                    kind: "active-mod-root",
                    modRoot: state.currentModRoot,
                    modName: state.activeMod
                });
            }
            modTargetItems.push({
                label: "$(folder-opened) Browse Unpacked Mod Dev Folder...",
                description: "Select a local unpacked/hybrid mod root (e.g. GCMod src/ or BFHeroes/)",
                kind: "browse-mod-root"
            });
            if (mods.length > 0) {
                modTargetItems.push({ label: "Installed Mods (Packed .rfa)", kind: vscode.QuickPickItemKind.Separator });
                for (const m of mods) {
                    modTargetItems.push({
                        label: `$(layers) ${m.folder}`,
                        description: `${m.archiveCount} base .rfa(s)${m.version ? ` · v${m.version}` : ""}`,
                        detail: m.cascade.length > 1 ? `Cascade: ${m.cascade.join(" -> ")}` : "Vanilla BF1942 base archives",
                        kind: "installed-mod",
                        modFolder: m.folder
                    });
                }
            }

            const pickedModTarget = await vscode.window.showQuickPick(modTargetItems, {
                title: "BF1942: Audit Mod (Step 2/3 — Choose Mod)",
                placeHolder: "Choose an installed mod or an unpacked mod dev folder"
            });
            if (!pickedModTarget) return;

            let chosenMod = "bf1942";
            let chosenModRoot = null;
            if (pickedModTarget.kind === "active-mod-root") {
                chosenMod = pickedModTarget.modName;
                chosenModRoot = pickedModTarget.modRoot;
            } else if (pickedModTarget.kind === "browse-mod-root") {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    openLabel: "Select Unpacked Mod Dev Folder"
                });
                if (!dlg || dlg.length === 0) return;
                const det = detectUnpackedModRoot(dlg[0].fsPath) || {
                    modRoot: path.resolve(dlg[0].fsPath),
                    modName: path.basename(dlg[0].fsPath)
                };
                chosenModRoot = det.modRoot;
                chosenMod = det.modName;
            } else {
                chosenMod = pickedModTarget.modFolder;
            }

            const modePick = await vscode.window.showQuickPick([
                {
                    label: "$(checklist) All Diagnostics — Errors & Warnings (Full Audit)",
                    description: "Syntax, BF2 checks, missing templates, geometries, meshes & sound scripts",
                    mode: "all"
                },
                {
                    label: "$(error) Errors Only",
                    description: "Missing ObjectTemplates, syntax errors, BF2 contamination & missing parent mods",
                    mode: "errors"
                }
            ], {
                title: `BF1942: Audit Mod '${chosenMod}' (Step 3/3 — Scope)`,
                placeHolder: "Choose diagnostic depth"
            });
            if (!modePick) return;

            args = [...buildCommonCliArgs(cfg, chosenMod, chosenModRoot), "audit-mod", "--mode", modePick.mode, "--json"];
            if (includeLevels) {
                args.push("--include-levels");
            }
            progressTitle = includeLevels
                ? `BF1942: Full audit of '${chosenMod}' (objects + levels)`
                : `BF1942: Auditing mod '${chosenMod}'`;
        } else if (kindPick.auditKind === "levels") {
            const targetItems = mods.map((m) => ({
                label: `$(layers) ${m.folder}`,
                description: `${m.levelRfaCount} packed level .rfa(s)${m.version ? ` · v${m.version}` : ""}`,
                detail: m.cascade.length > 1 ? `Cascade: ${m.cascade.join(" -> ")}` : "Vanilla BF1942 base levels",
                kind: "mod",
                modFolder: m.folder
            }));
            targetItems.push({
                label: "$(folder-opened) Browse unpacked levels folder...",
                description: "Audit local unpacked level subfolders (each containing Init.con)",
                detail: "Useful for auditing an unpacked bf1942/levels/ directory",
                kind: "folder"
            });

            const targetPick = await vscode.window.showQuickPick(targetItems, {
                title: "BF1942: Audit Levels (Step 2/4 — Source)",
                placeHolder: "Choose an installed mod or browse an unpacked levels/ folder"
            });
            if (!targetPick) return;

            let chosenMod = state.activeMod || "bf1942";
            let chosenModRoot = null;
            let unpackedLevelsDir = null;
            let availableLevels = [];

            if (targetPick.kind === "mod") {
                chosenMod = targetPick.modFolder;
                availableLevels = listLevelsInModFast(cfg.gameInstallPath, chosenMod).map((l) => ({
                    label: l.name,
                    description: `${l.rfaCount} .rfa${l.rfaCount > 1 ? "s" : ""}`,
                    detail: l.archives.join(", "),
                    levelName: l.name
                }));
            } else {
                const folderRes = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    openLabel: "Select Unpacked Levels Folder"
                });
                if (!folderRes || folderRes.length === 0) return;
                unpackedLevelsDir = folderRes[0].fsPath;
                availableLevels = listUnpackedLevelsFast(unpackedLevelsDir).map((l) => ({
                    label: l.name,
                    description: "unpacked folder",
                    levelName: l.name
                }));

                const detRoot = detectUnpackedModRoot(unpackedLevelsDir);
                if (detRoot) {
                    chosenModRoot = detRoot.modRoot;
                    chosenMod = detRoot.modName;
                } else if (mods.length > 1) {
                    const modPick = await vscode.window.showQuickPick(
                        mods.map((m) => ({ label: m.folder, description: m.version ? `v${m.version}` : "" })),
                        { title: "Select Mod Context for Unpacked Levels", placeHolder: "Which mod do these unpacked levels belong to?" }
                    );
                    if (!modPick) return;
                    chosenMod = modPick.label;
                }
            }

            if (availableLevels.length === 0) {
                vscode.window.showWarningMessage(`No levels found to audit for '${chosenMod}'.`);
                return;
            }

            const pickedLevels = await vscode.window.showQuickPick(availableLevels, {
                canPickMany: true,
                title: `BF1942: Select Levels in '${chosenMod}' (${availableLevels.length} found — Step 3/4)`,
                placeHolder: "Check 1 or more levels, or click the top checkbox to select ALL levels"
            });
            if (!pickedLevels || pickedLevels.length === 0) return;

            const modePick = await vscode.window.showQuickPick([
                {
                    label: "$(references) Cross-Level Dependencies Only (Fast)",
                    description: "Detects ../bf1942/levels/<OtherMap>/... references & missing archives",
                    detail: "Scans selected maps quickly without full template resolution",
                    mode: "deps"
                },
                {
                    label: "$(error) Errors & Cross-Level Dependencies (Full Check)",
                    description: "Missing templates, syntax errors, BF2 contamination + cross-level deps",
                    detail: "Validates selected maps against cached bf1942 + mod archives",
                    mode: "errors"
                },
                {
                    label: "$(checklist) All Diagnostics — Errors & Warnings (Full Check)",
                    description: "Complete audit including missing meshes, sound scripts, envmap/.rcm & type mismatches",
                    detail: "Most thorough report; reuses cached base/mod layers once across selected maps",
                    mode: "all"
                }
            ], {
                title: `BF1942: Audit ${pickedLevels.length}/${availableLevels.length} Level(s) in '${chosenMod}' (Step 4/4)`,
                placeHolder: "Choose diagnostic depth"
            });
            if (!modePick) return;

            args = [...buildCommonCliArgs(cfg, chosenMod, chosenModRoot), "audit-levels", "--mode", modePick.mode, "--json"];
            if (unpackedLevelsDir) {
                args.push("--levels-dir", unpackedLevelsDir);
            }
            if (pickedLevels.length < availableLevels.length) {
                for (const p of pickedLevels) {
                    args.push("--only-level", p.levelName);
                }
            }
            autoApplySingleLevelSquigglies = pickedLevels.length === 1;
            progressTitle = `BF1942: Auditing ${pickedLevels.length} level(s) in '${chosenMod}'`;
        } else {
            // Single standalone level (.rfa file or unpacked level directory)
            const singleKind = await vscode.window.showQuickPick([
                { label: "$(file-zip) Select a Packed Level .rfa File...", kind: "rfa" },
                { label: "$(folder-opened) Select an Unpacked Level Folder...", kind: "dir" }
            ], {
                title: "BF1942: Audit Single Level (Step 2/3 — Choose Source)",
                placeHolder: "Audit a packed .rfa level archive or an unpacked level folder"
            });
            if (!singleKind) return;

            let singleRfa = null;
            let singleDir = null;
            let chosenMod = state.activeMod || "bf1942";
            let chosenModRoot = null;
            let inferredMod = null;

            if (singleKind.kind === "rfa") {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: { "BF1942 Archives": ["rfa"] },
                    openLabel: "Select Level .rfa Archive"
                });
                if (!dlg || dlg.length === 0) return;
                singleRfa = dlg[0].fsPath;
                const rfaInfo = detectModFromRfaPath(singleRfa);
                if (rfaInfo) inferredMod = rfaInfo.modName;
            } else {
                const dlg = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    openLabel: "Select Unpacked Level Folder"
                });
                if (!dlg || dlg.length === 0) return;
                singleDir = dlg[0].fsPath;
                const detRoot = detectUnpackedModRoot(singleDir);
                if (detRoot) {
                    chosenModRoot = detRoot.modRoot;
                    inferredMod = detRoot.modName;
                }
            }

            if (inferredMod) {
                chosenMod = inferredMod;
            } else if (mods.length > 1) {
                const modPick = await vscode.window.showQuickPick(
                    mods.map((m) => ({ label: m.folder, description: m.version ? `v${m.version}` : "" })),
                    { title: "Select Mod Context for Level", placeHolder: "Which mod does this level belong to?" }
                );
                if (!modPick) return;
                chosenMod = modPick.label;
            }

            const modePick = await vscode.window.showQuickPick([
                {
                    label: "$(checklist) All Diagnostics — Errors & Warnings (Full Check)",
                    description: "Complete audit including meshes, sound scripts, envmap/.rcm & cross-deps",
                    mode: "all"
                },
                {
                    label: "$(error) Errors & Cross-Level Dependencies",
                    description: "Missing templates, syntax errors, BF2 contamination & cross-deps",
                    mode: "errors"
                },
                {
                    label: "$(references) Cross-Level Dependencies Only (Fast)",
                    description: "Fast scan for ../bf1942/levels/<OtherMap>/... references",
                    mode: "deps"
                }
            ], {
                title: `BF1942: Audit Single Level [${chosenMod}] (Step 3/3 — Scope)`,
                placeHolder: "Choose diagnostic depth"
            });
            if (!modePick) return;

            args = [...buildCommonCliArgs(cfg, chosenMod, chosenModRoot)];
            if (singleRfa) args.push("--level-rfa", singleRfa);
            else if (singleDir) args.push("--level", singleDir);
            args.push("audit-levels", "--mode", modePick.mode, "--json");
            autoApplySingleLevelSquigglies = true;
            const singleName = path.basename(singleRfa || singleDir || "level");
            progressTitle = `BF1942: Auditing '${singleName}' (${chosenMod})`;
        }

        let auditPayload = null;
        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: progressTitle,
                cancellable: true
            },
            async (progress, token) => {
                fs.mkdirSync(cacheDir, { recursive: true });
                const result = await runAuditWithProgress(args, progress, token);

                if (result.cancelled) {
                    vscode.window.showInformationMessage("BF1942 level audit cancelled.");
                    return;
                }

                let payload = null;
                try {
                    payload = JSON.parse(result.stdout);
                } catch (_e) {
                    outputChannel.appendLine(`[BF1942] audit-levels failed (exit ${result.exitCode}): ${result.stderr || result.stdout.slice(0, 400)}`);
                    vscode.window.showErrorMessage(`BF1942 audit failed. See 'BF1942 Toolkit' Output channel for details.`);
                    outputChannel.show(true);
                    return;
                }

                if (payload.ok === false) {
                    vscode.window.showWarningMessage(`BF1942 audit failed: ${payload.error || payload.code}`);
                    return;
                }

                if (autoApplySingleLevelSquigglies && Array.isArray(payload.results) && payload.results.length === 1) {
                    applyAuditDiagnosticList(payload.results[0].diagnostics || []);
                }
                auditPayload = payload;
            }
        );

        if (auditPayload) {
            if (auditPayload.audit_kind === "full-mod") {
                const keyObj = getCurrentSnapshotKeyObj();
                const fp = computeModFingerprint(keyObj);
                state.lastModAuditPayload = auditPayload;
                state.auditSnapshotKey = keyObj.sig;
                state.auditSnapshotSavedAt = Date.now();
                state.auditSnapshotFingerprint = fp;
                state.modValidationStale = false;
                state.modStaleFilesMap = new Map();
                saveAuditSnapshot(auditSnapshotDir, keyObj, auditPayload, fp, validatorFingerprint);
                updateStatusBar();
            } else if (!state.lastModAuditPayload) {
                state.lastModAuditPayload = auditPayload;
            }
            presentAuditReport(auditPayload, null, null);
        }
    }

    async function validateModCommand(options = {}) {
        const autoOpenAudit = Boolean(options && options.autoOpenAudit);
        const initialTarget = (options && options.initialTarget && typeof options.initialTarget === "object")
            ? options.initialTarget
            : null;
        const cfg = getEffectiveConfig();
        const chosenMod = state.activeMod || "bf1942";
        const chosenModRoot = state.currentModRoot || null;

        if (!chosenModRoot && !cfg.gameInstallPath) {
            const pick = await vscode.window.showInformationMessage(
                "Configure your BF1942 game install folder or open an unpacked mod folder first.",
                "Configure Paths"
            );
            if (pick === "Configure Paths") await configurePathsWizard(false);
            return;
        }

        const args = [
            ...buildCommonCliArgs(cfg, chosenMod, chosenModRoot),
            "audit-mod",
            "--mode", "all",
            "--include-levels",
            "--json"
        ];
        const progressTitle = `BF1942: Validating entire mod '${chosenMod}'${chosenModRoot ? " (unpacked)" : ""}`;

        let completed = null;
        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: progressTitle,
                cancellable: true
            },
            async (progress, token) => {
                fs.mkdirSync(cacheDir, { recursive: true });
                const result = await runAuditWithProgress(args, progress, token);

                if (result.cancelled) {
                    vscode.window.showInformationMessage("BF1942 mod validation cancelled.");
                    return;
                }

                let payload = null;
                try {
                    payload = JSON.parse(result.stdout);
                } catch (_e) {
                    outputChannel.appendLine(`[BF1942] validate-mod failed (exit ${result.exitCode}): ${result.stderr || result.stdout.slice(0, 400)}`);
                    vscode.window.showErrorMessage("BF1942 mod validation failed. See 'BF1942 Toolkit' Output channel for details.");
                    outputChannel.show(true);
                    return;
                }

                if (payload.ok === false) {
                    vscode.window.showWarningMessage(`BF1942 mod validation failed: ${payload.error || payload.code}`);
                    return;
                }

                const allDiags = [];
                for (const r of (payload.results || [])) {
                    if (Array.isArray(r.diagnostics)) {
                        for (const d of r.diagnostics) allDiags.push(d);
                    }
                }
                const keyObj = buildSnapshotKey({
                    modName: chosenMod,
                    modRoot: chosenModRoot,
                    gameInstallPath: cfg.gameInstallPath || ""
                });
                const fp = computeModFingerprint(keyObj);
                state.lastModAuditPayload = payload;
                state.auditSnapshotKey = keyObj.sig;
                state.auditSnapshotSavedAt = Date.now();
                state.auditSnapshotFingerprint = fp;
                state.modValidationStale = false;
                state.modStaleFilesMap = new Map();
                saveAuditSnapshot(auditSnapshotDir, keyObj, payload, fp, validatorFingerprint);
                state.auditSnapshotMemoryCache.delete(keyObj.sig);
                const fileCount = applyAuditDiagnosticList(allDiags);
                const errCount = Number(payload.total_errors) || 0;
                const warnCount = Number(payload.total_warnings) || 0;
                const scriptsScanned = Number(payload.scripts_scanned) || 0;
                const totalLevels = Number(payload.total_levels) || 0;

                const byCode = new Map();
                for (const d of allDiags) {
                    const code = String((d && d.code) || "BF42");
                    byCode.set(code, (byCode.get(code) || 0) + 1);
                }
                const topCodes = Array.from(byCode.entries())
                    .sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
                    .slice(0, 3)
                    .map(([code, cnt]) => `${cnt} ${code}`);

                outputChannel.appendLine(
                    `[BF1942] Validated mod '${chosenMod}' -> ${errCount} error(s), ${warnCount} warning(s) across ${fileCount} file(s)`
                );
                completed = { payload, fileCount, errCount, warnCount, scriptsScanned, totalLevels, topCodes };
            }
        );

        if (completed) {
            const { payload, fileCount, errCount, warnCount, scriptsScanned, totalLevels, topCodes } = completed;
            if (autoOpenAudit || state.activeAuditPanel) {
                const scopeToKeep = initialTarget || state.activeAuditScope || null;
                const reportToShow = scopeToKeep ? buildScopedAuditPayload(payload, scopeToKeep) : payload;
                presentAuditReport(reportToShow, state.activeAuditPanel, scopeToKeep);
                if (autoOpenAudit) return;
            }
            const hasFindings = (errCount + warnCount) > 0 || fileCount > 0;
            const topSuffix = topCodes.length > 0 ? ` — Top: ${topCodes.join(", ")}` : "";
            const msg = hasFindings
                ? `BF1942 (${chosenMod}): ${errCount} error(s), ${warnCount} warning(s) across ${fileCount} file(s) (${scriptsScanned} scripts, ${totalLevels} level(s))${topSuffix}.`
                : `BF1942 (${chosenMod}): Clean! 0 errors, 0 warnings across ${scriptsScanned} scripts and ${totalLevels} level(s).`;
            const buttons = hasFindings
                ? ["Open Audit Report", "Filter by Level", "Open Problems"]
                : ["Open Audit Report"];
            const pick = await vscode.window.showInformationMessage(msg, ...buttons);
            if (pick === "Open Audit Report") {
                await openAuditReportForTargetCommand(null);
            } else if (pick === "Filter by Level") {
                await filterProblemsToLevelCommand(null);
            } else if (pick === "Open Problems") {
                await vscode.commands.executeCommand("workbench.actions.view.problems");
            }
        }
    }

    async function handleActiveDocument(doc) {
        updateStatusBar();
        if (!doc) return;
        if (isBfDocument(doc)) {
            maybeShowFirstScriptTip();
        }

        // Preserve diagnostics already populated for this exact document (e.g. just clicked from
        // the Audit Report webview) so the first-open symbol/check refresh never blanks squigglies
        // while Python runs (or wipes diagnostics on packed non-level .rfa scripts).
        if (doc.uri.scheme === RFA_URI_SCHEME) {
            rebindOpenRfaUriIfNeeded(doc.uri);
        }
        const preserveExistingForDoc = hasAnyDiagnosticsForUri(doc.uri);

        // When viewing a read-only member inside an .rfa archive (bf1942-rfa://), switch the
        // active symbol stack to that archive's own mod/level so stale workspace/bfdev folders
        // never pollute definitions or hovers.
        if (doc.uri.scheme === RFA_URI_SCHEME) {
            const cfg = getEffectiveConfig();
            if (!cfg.gameInstallPath) return;
            const parsed = parseRfaUri(doc.uri);
            if (!parsed || !parsed.rfaPath) return;
            const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
            if (!rfaInfo) return;
            const curOverride = getWorkspaceDevEnvOverride();
            // Respect a pinned unpacked mod/level root (e.g. GCMOD Unpacked) so peeking at a reference .rfa
            // tab never hijacks unpacked work, while allowing packed .rfa tabs (bfheroes <-> bf1942) to switch cleanly.
            if (!shouldRfaTabSwitchContext(curOverride, rfaInfo.modName)) {
                return;
            }
            if (curOverride && curOverride.mode === "installed-mod" && String(curOverride.modName || "").toLowerCase() !== rfaInfo.modName.toLowerCase()) {
                setWorkspaceDevEnvOverride({ mode: "installed-mod", modName: rfaInfo.modName }).catch(() => {});
            }

            if (rfaInfo.isLevelRfa) {
                const resolvedRfa = path.resolve(parsed.rfaPath);
                const baseLevelName = stripRfaPatchSuffix(resolvedRfa);
                const wantedKey = buildNormalizedSymbolsKey({ modName: rfaInfo.modName, levelName: baseLevelName });
                if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                    state.activeMod = rfaInfo.modName;
                    state.currentModRoot = null;
                    state.currentLevelDir = null;
                    state.currentLevelName = baseLevelName;
                    state.currentLevelRfa = resolvedRfa;
                    state.lastSummary = null;
                    if (!preserveExistingForDoc) clearLiveDiagnostics();
                    updateStatusBar();
                    runCheck(null, {
                        silent: true,
                        levelName: baseLevelName,
                        levelRfaPath: resolvedRfa,
                        forceSymbolsMod: rfaInfo.modName
                    });
                }
            } else {
                const wantedKey = buildNormalizedSymbolsKey({ modName: rfaInfo.modName });
                // Preserve loaded level context if already on this exact installed mod (no unpacked mod-root overlay)
                const sameModAlreadyLoaded =
                    !state.currentModRoot &&
                    state.symbols &&
                    String(state.activeMod || "").toLowerCase() === rfaInfo.modName.toLowerCase();
                if (!sameModAlreadyLoaded && state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                    state.activeMod = rfaInfo.modName;
                    state.currentModRoot = null;
                    state.currentLevelDir = null;
                    state.currentLevelName = null;
                    state.currentLevelRfa = null;
                    state.lastSummary = null;
                    if (!preserveExistingForDoc) clearLiveDiagnostics();
                    updateStatusBar();
                    runCheck(null, { silent: true, forceSymbolsMod: rfaInfo.modName });
                }
            }
            return;
        }

        if (doc.uri.scheme !== "file" || !isBfDocument(doc)) return;

        const devCtx = resolveDevContextForDoc(doc);
        if (devCtx.mode === "installed-mod") {
            // User explicitly pinned an installed packed mod — don't hijack active mod back to workspace disk files
            return;
        }
        const modRootInfo = devCtx.modRootInfo;
        const levelInfo = devCtx.levelInfo;
        const cfg = getEffectiveConfig();

        // Non-.con BF1942 files (.ssc/.rs) only trigger a check when inside a detected level folder
        if (!levelInfo && doc.languageId !== "bf1942") return;

        // Option A (2): Gentle one-time setup prompt on first open of an unpacked level if game path isn't configured
        if (!cfg.gameInstallPath && !modRootInfo) {
            if (levelInfo && !context.globalState.get("bf1942.setupDismissed", false)) {
                await context.globalState.update("bf1942.setupDismissed", true);
                const pick = await vscode.window.showInformationMessage(
                    "Set up your BF1942 game folder for mod validation, Problems squigglies, and .rfa Go-to-Definition?",
                    "Configure Paths",
                    "Not Now"
                );
                if (pick === "Configure Paths") {
                    await configurePathsWizard(false);
                }
            }
            return;
        }

        if (modRootInfo) {
            const sameModRootAlreadyIndexed =
                Boolean(state.symbols) &&
                state.currentModRoot === modRootInfo.modRoot &&
                !levelInfo;
            state.activeMod = modRootInfo.modName;
            state.currentModRoot = modRootInfo.modRoot;
            state.currentLevelDir = levelInfo ? levelInfo.levelDir : null;
            state.currentLevelName = levelInfo ? levelInfo.levelName : null;
            updateStatusBar();

            // If this file is already pinned in Audit Problems and the mod root symbols are
            // already loaded, skip re-running bf42_tool.py on tab click (0ms switching, preserves Problems!).
            if (sameModRootAlreadyIndexed && state.hasAuditProblems && hasAuditDiagnosticsForUri(doc.uri)) {
                return;
            }

            const wantedKey = buildNormalizedSymbolsKey({
                modRoot: modRootInfo.modRoot,
                modName: modRootInfo.modName,
                levelDir: levelInfo ? levelInfo.levelDir : "",
                standaloneFile: levelInfo ? "" : doc.uri.fsPath
            });
            if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                state.lastSummary = null;
                if (!preserveExistingForDoc) clearLiveDiagnostics();
                runCheck(doc, { silent: true });
            }
            return;
        }

        state.currentModRoot = null;
        if (levelInfo) {
            const levelKey = path.resolve(levelInfo.levelDir).toLowerCase();
            const activeMod = getModForLevel(levelInfo.levelDir);
            state.activeMod = activeMod;
            state.currentLevelDir = levelInfo.levelDir;
            state.currentLevelName = levelInfo.levelName;
            updateStatusBar();

            // One-time mod confirmation prompt per unpacked level folder
            const prompted = getPromptedLevelsMap();
            if (!Object.prototype.hasOwnProperty.call(prompted, levelKey)) {
                await markLevelPrompted(levelInfo.levelDir);
                const mods = listInstalledModsFast(cfg.gameInstallPath);
                if (mods.length > 1) {
                    const pick = await vscode.window.showInformationMessage(
                        `Level '${levelInfo.levelName}' is using mod '${activeMod}'.`,
                        "Switch Mod",
                        `Keep ${activeMod}`
                    );
                    if (pick === "Switch Mod") {
                        await selectModCommand();
                        return;
                    }
                }
            }

            // Load/check symbols for this level+mod if switching to a different level or mod
            const wantedKey = buildNormalizedSymbolsKey({ modName: state.activeMod, levelDir: levelInfo.levelDir });
            if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                state.lastSummary = null;
                if (!preserveExistingForDoc) clearLiveDiagnostics();
                runCheck(doc, { silent: true });
            }
        } else {
            const wantedKey = buildNormalizedSymbolsKey({ modName: state.activeMod, standaloneFile: doc.uri.fsPath });
            if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                state.currentLevelDir = null;
                state.currentLevelName = null;
                state.lastSummary = null;
                if (!preserveExistingForDoc) clearLiveDiagnostics();
                runCheck(doc, { silent: true });
            }
        }
    }

    function collectGroupRfaPaths(basePayload, rawName, sampleRfaPath) {
        const seen = new Map();
        const addPath = (p) => {
            if (!p) return;
            const k = path.resolve(p).toLowerCase();
            if (!seen.has(k)) seen.set(k, p);
        };
        if (sampleRfaPath) addPath(sampleRfaPath);
        const want = String(rawName || "").toLowerCase();
        for (const r of (basePayload && Array.isArray(basePayload.results) ? basePayload.results : [])) {
            if (String(r.level || "").toLowerCase() !== want) continue;
            for (const d of (Array.isArray(r.diagnostics) ? r.diagnostics : [])) {
                const rp = String(d.rfa_path || d.rfaPath || "");
                if (rp) addPath(rp);
            }
        }
        return Array.from(seen.values());
    }

    function resolveAuditGroupTarget(nav, basePayload) {
        const rawName = String((nav && nav.level) || "").trim();
        const modName = String((nav && nav.mod) || state.activeMod || "bf1942").trim();
        const isLevelCard = Boolean(nav && (nav.auditKind === "levels" || /^Level:\s*/i.test(rawName)));
        const cleanName = rawName.replace(/^Level:\s*/i, "").trim();
        const sampleRfaPath = String((nav && nav.sampleRfaPath) || "").trim();
        const sampleAbsPath = String((nav && nav.sampleAbsPath) || "").trim();
        const sourcePath = state.currentModRoot && fs.existsSync(state.currentModRoot)
            ? path.resolve(state.currentModRoot)
            : (normalizeAuditSourceDir(nav && nav.source) || normalizeAuditSourceDir(basePayload && basePayload.source));
        const groupRfaPaths = collectGroupRfaPaths(basePayload, rawName, sampleRfaPath);

        if (isLevelCard) {
            const hasPackedRfa = (Array.isArray(nav && nav.archives) && nav.archives.some((a) => /\.rfa$/i.test(a))) ||
                groupRfaPaths.length > 0;
            let levelDir = null;
            if (!hasPackedRfa) {
                if (sampleAbsPath) {
                    const hit = detectLevelRoot(sampleAbsPath);
                    if (hit) levelDir = hit.levelDir;
                }
                if (!levelDir && sourcePath && fs.existsSync(sourcePath)) {
                    const cand = path.join(sourcePath, "bf1942", "levels", cleanName);
                    if (fs.existsSync(cand)) levelDir = cand;
                }
            }
            return {
                isLevelCard: true,
                modName,
                cleanName,
                rawName,
                hasPackedRfa,
                levelDir,
                rfaPaths: groupRfaPaths,
                scope: {
                    kind: "level",
                    label: cleanName,
                    levelName: cleanName,
                    levelDir: levelDir || null,
                    levelRfa: groupRfaPaths[0] || null,
                    modName
                }
            };
        }

        if (groupRfaPaths.length > 0) {
            const prefix = rawName && rawName.toLowerCase() !== "(root)"
                ? rawName.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
                : "";
            return {
                isLevelCard: false,
                modName,
                cleanName,
                rawName,
                hasPackedRfa: true,
                dirPath: null,
                rfaPaths: groupRfaPaths,
                scope: {
                    kind: "folder",
                    label: rawName || path.basename(groupRfaPaths[0]),
                    rfaPaths: groupRfaPaths,
                    rfaPrefix: prefix
                }
            };
        }

        let dirPath = null;
        if (sourcePath && rawName && rawName.toLowerCase() !== "(root)") {
            const cand = path.join(sourcePath, rawName);
            try {
                if (fs.existsSync(cand) && fs.statSync(cand).isDirectory()) {
                    dirPath = cand;
                }
            } catch (_e) { /* ignore */ }
        }
        if (!dirPath && sampleAbsPath && fs.existsSync(sampleAbsPath)) {
            dirPath = path.dirname(sampleAbsPath);
        }
        if (dirPath) {
            return {
                isLevelCard: false,
                modName,
                cleanName,
                rawName,
                hasPackedRfa: false,
                dirPath,
                rfaPaths: [],
                scope: {
                    kind: "folder",
                    label: rawName || path.basename(dirPath),
                    absPath: dirPath
                }
            };
        }
        return {
            isLevelCard: false,
            modName,
            cleanName,
            rawName,
            hasPackedRfa: false,
            dirPath: null,
            rfaPaths: [],
            scope: {
                kind: "group",
                label: rawName || "Area",
                groupName: rawName
            }
        };
    }

    function makeAuditReportCallbacks(payload, panel = null) {
        return {
            openLocation: async (loc) => {
                if (Array.isArray(loc.levelDiagnostics) && loc.levelDiagnostics.length > 0) {
                    applyDiagnosticList(loc.levelDiagnostics);
                }
                await openAuditLocation(loc, getSmartOpenViewColumn(panel ? panel.viewColumn : undefined));
            },
            openLevelNav: async (nav) => {
                if (!nav || typeof nav !== "object") return;
                const full = state.lastModAuditPayload || payload;
                const target = resolveAuditGroupTarget(nav, full);

                if (target.isLevelCard) {
                    if (target.hasPackedRfa) {
                        await vscode.commands.executeCommand("bf1942.selectTarget", {
                            kind: "packedLevel",
                            levelName: target.cleanName,
                            topRfaPath: target.rfaPaths[0] || "",
                            modName: target.modName,
                            _focusFilesView: true
                        });
                        return;
                    }
                    if (target.levelDir && fs.existsSync(target.levelDir)) {
                        await vscode.commands.executeCommand("bf1942.selectTarget", {
                            kind: "unpackedLevel",
                            levelName: target.cleanName,
                            fsPath: target.levelDir,
                            modName: target.modName,
                            _focusFilesView: true
                        });
                        return;
                    }
                    await vscode.commands.executeCommand("bf1942.selectTarget", {
                        kind: "packedLevel",
                        levelName: target.cleanName,
                        topRfaPath: "",
                        modName: target.modName,
                        _focusFilesView: true
                    });
                    return;
                }

                if (target.hasPackedRfa && target.rfaPaths.length > 0) {
                    await vscode.commands.executeCommand("bf1942.selectTarget", {
                        kind: "packedArchive",
                        label: path.basename(target.rfaPaths[0]),
                        rfaPath: target.rfaPaths[0],
                        rfaPaths: target.rfaPaths,
                        modName: target.modName,
                        _focusFilesView: true
                    });
                    return;
                }
                if (target.dirPath && fs.existsSync(target.dirPath)) {
                    await vscode.commands.executeCommand("bf1942.selectTarget", {
                        kind: "unpackedModFolder",
                        label: target.rawName || path.basename(target.dirPath),
                        fsPath: target.dirPath,
                        modName: target.modName,
                        _focusFilesView: true
                    });
                    return;
                }
                vscode.window.showInformationMessage(`BF1942: Could not locate a folder or archive in the Files sidebar for '${target.rawName}'.`);
            },
            scopeToGroup: async (nav) => {
                if (!nav || typeof nav !== "object") return;
                const full = state.lastModAuditPayload || payload || buildFallbackAuditPayloadFromState();
                if (!full) return;
                const target = resolveAuditGroupTarget(nav, full);
                if (!target || !target.scope) return;
                const scoped = buildScopedAuditPayload(full, target.scope);
                presentAuditReport(scoped, panel, target.scope);
            },
            applyAuditScope: async (scopeObj) => {
                const full = state.lastModAuditPayload || buildFallbackAuditPayloadFromState();
                if (!full) {
                    vscode.window.showInformationMessage("BF1942: Re-run 'Validate Entire Mod' to navigate across the full mod report after a reload.");
                    return;
                }
                if (!scopeObj) {
                    presentAuditReport(full, panel, null);
                } else {
                    presentAuditReport(buildScopedAuditPayload(full, scopeObj), panel, scopeObj);
                }
            },
            scopeToFile: async (fMsg) => {
                if (!fMsg || typeof fMsg !== "object") return;
                const full = state.lastModAuditPayload || payload || buildFallbackAuditPayloadFromState();
                if (!full) return;
                const sf = String(fMsg.shortFile || "");
                const baseName = sf ? sf.split(/[\\/]/).pop() : "File";
                const fileScope = fMsg.absPath
                    ? { kind: "file", label: baseName, absPath: fMsg.absPath }
                    : (fMsg.rfaPath && fMsg.rfaMember
                        ? { kind: "file", label: baseName, rfaPath: fMsg.rfaPath, rfaMember: fMsg.rfaMember }
                        : null);
                if (!fileScope) return;
                presentAuditReport(buildScopedAuditPayload(full, fileScope), panel, fileScope);
            },
            openToolAction: async (action) => {
                if (action === "materialMatrix") {
                    await vscode.commands.executeCommand("bf1942.openMaterialMatrix");
                } else if (action === "browseSymbols") {
                    await vscode.commands.executeCommand("bf1942.browseSymbols");
                }
            },
            revalidateMod: async () => {
                await validateModCommand({
                    autoOpenAudit: true,
                    initialTarget: state.activeAuditScope || null
                });
            },
            sendToProblems: async (diags) => {
                const list = Array.isArray(diags) ? diags : [];
                let fileCount = 0;
                if (Array.isArray(state.allModDiagnostics) && state.allModDiagnostics.length > 0) {
                    // Preserve full cached mod findings so "Clear Problems Filter" can restore them
                    const byKey = buildDiagnosticsByUri(list, "BF1942 Audit");
                    liveByKey.clear();
                    auditByKey.clear();
                    for (const [canonKey, entry] of byKey.entries()) {
                        auditByKey.set(canonKey, entry);
                    }
                    state.problemsScope = {
                        kind: "custom",
                        label: (payload && payload.scope && payload.scope.label) || "Audit Report filter"
                    };
                    state.hasAuditProblems = true;
                    flushDiagnostics();
                    syncAuditProblemsContext();
                    updateStatusBar();
                    fileCount = byKey.size;
                } else {
                    fileCount = applyAuditDiagnosticList(list);
                }
                vscode.window.showInformationMessage(
                    `BF1942: Pinned ${list.length} Audit finding(s) across ${fileCount} file(s) to the Problems panel. Use 'Clear Problems Filter' to restore full mod problems.`
                );
            },
            clearAuditProblems: async () => {
                clearAuditProblemsCommand();
            },
            clearAuditScope: async () => {
                const full = state.lastModAuditPayload || buildFallbackAuditPayloadFromState();
                if (full) {
                    presentAuditReport(full, panel, null);
                } else {
                    vscode.window.showInformationMessage("BF1942: Re-run 'Validate Entire Mod' to load the full mod report after a reload.");
                }
            },
            exportMarkdown: async (filtered) => {
                const mdPayload = filtered && Array.isArray(filtered.results)
                    ? Object.assign({}, payload, {
                        results: filtered.results,
                        total_errors: Number(filtered.total_errors) || 0,
                        total_warnings: Number(filtered.total_warnings) || 0,
                        levels_with_issues: Number(filtered.levels_with_issues) || filtered.results.length
                    })
                    : payload;
                const md = formatAuditMarkdownReport(mdPayload);
                const doc = await vscode.workspace.openTextDocument({ content: md, language: "markdown" });
                await vscode.window.showTextDocument(doc, { preview: false });
            }
        };
    }

    // Read-only bf1942-rfa:// FileSystemProvider (survives Reload Window via onFileSystem:bf1942-rfa
    // and keeps the door open for future opt-in writeFile / delta-patch support)
    const rfaChangeEmitter = new vscode.EventEmitter();
    const rfaInFlightReads = new Map();

    async function readRfaMemberBytes(parsed) {
        const cacheKey = `${parsed.rfaPath}::${parsed.rfaMember.toLowerCase()}`;
        if (state.rfaContentCache.has(cacheKey)) {
            return state.rfaContentCache.get(cacheKey);
        }
        if (rfaInFlightReads.has(cacheKey)) {
            return await rfaInFlightReads.get(cacheKey);
        }

        const p = (async () => {
            try {
                const rawText = rfaArchive.readRfaFileText(parsed.rfaPath, parsed.rfaMember);
                const bytes = Buffer.from(rawText.replace(/\r\n/g, "\n"), "utf8");
                state.rfaContentCache.set(cacheKey, bytes);
                return bytes;
            } catch (err) {
                const errMsg = (err && err.message) ? err.message : "RFA read error";
                return Buffer.from(
                    `rem Could not read '${parsed.rfaMember}' from '${parsed.rfaPath}'\nrem ${errMsg.trim()}\n`,
                    "utf8"
                );
            }
        })();

        rfaInFlightReads.set(cacheKey, p);
        try {
            return await p;
        } finally {
            rfaInFlightReads.delete(cacheKey);
        }
    }

    function lookupRfaPathForVirtualPath(pathInfo, queryRfa) {
        if (queryRfa && fs.existsSync(queryRfa)) {
            registerRfaVirtualRoot(pathInfo.layer, queryRfa);
            return path.resolve(queryRfa);
        }
        // Seed registry from indexed symbol table RFAs if available
        if (state.symbols && Array.isArray(state.symbols.rfaTable)) {
            for (const p of state.symbols.rfaTable) {
                if (p) registerRfaVirtualRoot("", p);
            }
        }
        if (pathInfo.layer && pathInfo.rfaBase) {
            const direct = rfaVirtualRoots.get(`${pathInfo.layer}/${pathInfo.rfaBase}`.toLowerCase());
            if (direct && fs.existsSync(direct.rfaPath)) return direct.rfaPath;
            const wantBase = pathInfo.rfaBase.toLowerCase();
            for (const entry of rfaVirtualRoots.values()) {
                if (entry.rfaBase.toLowerCase() === wantBase && fs.existsSync(entry.rfaPath)) {
                    return entry.rfaPath;
                }
            }
        }
        return "";
    }

    async function resolveRfaFsEntry(uri) {
        const pathInfo = parseRfaUriPath(uri.path || "");
        const params = new URLSearchParams(String(uri.query || ""));
        const qRfa = params.get("rfa") || "";
        const qMember = params.get("member") || "";
        const qLayer = params.get("layer") || "";
        if (qRfa) registerRfaVirtualRoot(qLayer || pathInfo.layer, qRfa);

        if (pathInfo.depth <= 1) {
            return { kind: "virtualDir", pathInfo };
        }

        const rfaPath = lookupRfaPathForVirtualPath(pathInfo, qRfa);
        if (!rfaPath || !fs.existsSync(rfaPath)) {
            return null;
        }
        let st;
        try {
            st = fs.statSync(rfaPath);
        } catch (_err) {
            return null;
        }
        const ctime = st.ctimeMs || 0;
        const mtime = st.mtimeMs || 0;

        if (pathInfo.depth === 2 || !pathInfo.memberPath) {
            return { kind: "dir", rfaPath, dirPrefix: "", ctime, mtime };
        }

        const memberClean = pathInfo.memberPath.replace(/\\/g, "/").replace(/^\/+/, "");
        const memberLow = memberClean.toLowerCase();

        // Fast path: exact match with query's ?member=... (avoids rfa-list when simply opening a known file)
        if (qMember && qMember.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase() === memberLow) {
            return { kind: "file", rfaPath, rfaMember: qMember, layer: qLayer || pathInfo.layer, ctime, mtime };
        }

        // Breadcrumb navigation (directory or sibling file): consult cached RFA member index
        const members = await getRfaMemberIndex(rfaPath);
        if (members) {
            const exact = members.get(memberLow);
            if (exact) {
                return { kind: "file", rfaPath, rfaMember: exact, layer: qLayer || pathInfo.layer, ctime, mtime };
            }
            const prefixSlash = `${memberLow}/`;
            for (const key of members.keys()) {
                if (key.startsWith(prefixSlash)) {
                    return { kind: "dir", rfaPath, dirPrefix: memberClean, ctime, mtime };
                }
            }
        }
        return null;
    }

    const rfaFileSystemProvider = {
        onDidChangeFile: rfaChangeEmitter.event,
        watch() {
            return new vscode.Disposable(() => {});
        },
        async stat(uri) {
            const entry = await resolveRfaFsEntry(uri);
            if (!entry) {
                throw vscode.FileSystemError.FileNotFound(uri);
            }
            const readonlyPerm = vscode.FilePermission ? vscode.FilePermission.Readonly : 1;
            if (entry.kind === "virtualDir" || entry.kind === "dir") {
                return {
                    type: vscode.FileType.Directory,
                    ctime: entry.ctime || 0,
                    mtime: entry.mtime || 0,
                    size: 0,
                    permissions: readonlyPerm
                };
            }
            const bytes = await readRfaMemberBytes(entry);
            return {
                type: vscode.FileType.File,
                ctime: entry.ctime,
                mtime: entry.mtime,
                size: bytes.byteLength,
                permissions: readonlyPerm
            };
        },
        async readDirectory(uri) {
            const entry = await resolveRfaFsEntry(uri);
            if (!entry) return [];
            if (entry.kind === "virtualDir") {
                if (state.symbols && Array.isArray(state.symbols.rfaTable)) {
                    for (const p of state.symbols.rfaTable) {
                        if (p) registerRfaVirtualRoot("", p);
                    }
                }
                if (entry.pathInfo.depth === 0) {
                    const layers = new Map();
                    for (const v of rfaVirtualRoots.values()) {
                        const lk = v.layer.toLowerCase();
                        if (!layers.has(lk)) layers.set(lk, v.layer);
                    }
                    return [...layers.values()]
                        .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
                        .map((name) => [name, vscode.FileType.Directory]);
                }
                const wantLayer = entry.pathInfo.layer.toLowerCase();
                const rfas = new Map();
                for (const v of rfaVirtualRoots.values()) {
                    if (v.layer.toLowerCase() === wantLayer) {
                        const bk = v.rfaBase.toLowerCase();
                        if (!rfas.has(bk)) rfas.set(bk, v.rfaBase);
                    }
                }
                return [...rfas.values()]
                    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
                    .map((name) => [name, vscode.FileType.Directory]);
            }
            if (entry.kind !== "dir") return [];
            const members = await getRfaMemberIndex(entry.rfaPath);
            if (!members) return [];
            return listRfaDirectoryFromMembers(members, entry.dirPrefix).map(([name, isDir]) => [
                name,
                isDir ? vscode.FileType.Directory : vscode.FileType.File
            ]);
        },
        createDirectory() {
            throw vscode.FileSystemError.NoPermissions("BF1942 RFA archives are read-only.");
        },
        async readFile(uri) {
            const entry = await resolveRfaFsEntry(uri);
            if (!entry || entry.kind !== "file") {
                throw vscode.FileSystemError.FileNotFound(uri);
            }
            return await readRfaMemberBytes(entry);
        },
        writeFile() {
            throw vscode.FileSystemError.NoPermissions("BF1942 RFA archives are read-only.");
        },
        delete() {
            throw vscode.FileSystemError.NoPermissions("BF1942 RFA archives are read-only.");
        },
        rename() {
            throw vscode.FileSystemError.NoPermissions("BF1942 RFA archives are read-only.");
        }
    };

    function locationToVsCodeLocation(loc) {
        if (!loc) return null;
        const lineIdx = Math.max(0, (loc.line || 1) - 1);
        const range = new vscode.Range(lineIdx, 0, lineIdx, 0);
        if (loc.absPath && fs.existsSync(loc.absPath)) {
            return new vscode.Location(vscode.Uri.file(loc.absPath), range);
        }
        if (loc.rfaPath && loc.rfaMember) {
            const parts = buildRfaUriComponents(loc.rfaPath, loc.rfaMember, loc.layer);
            const uri = vscode.Uri.from(parts);
            return new vscode.Location(uri, range);
        }
        return null;
    }

    function entryToVsCodeUri(entry) {
        if (!entry) return null;
        if (entry.absPath && fs.existsSync(entry.absPath)) {
            return vscode.Uri.file(entry.absPath);
        }
        if (entry.rfaPath && entry.rfaMember) {
            return vscode.Uri.from(buildRfaUriComponents(entry.rfaPath, entry.rfaMember, entry.layer));
        }
        return null;
    }

    function getSmartOpenViewColumn(sourceColumn) {
        const rawCfg = vscode.workspace.getConfiguration("bf1942");
        const mode = String(rawCfg.get("openTargetColumn", "auto") || "auto");
        const tabGroups = (vscode.window.tabGroups && Array.isArray(vscode.window.tabGroups.all))
            ? vscode.window.tabGroups.all
            : [];
        const cols = tabGroups.map((g) => g.viewColumn).filter((c) => typeof c === "number");
        const activeCol = (typeof sourceColumn === "number" && sourceColumn > 0)
            ? sourceColumn
            : (vscode.window.tabGroups && vscode.window.tabGroups.activeTabGroup
                ? vscode.window.tabGroups.activeTabGroup.viewColumn
                : (vscode.window.activeTextEditor ? vscode.window.activeTextEditor.viewColumn : undefined));
        return resolveOpenViewColumn(mode, cols, activeCol, vscode.ViewColumn);
    }

    async function openAuditLocation(loc, viewColumn = null) {
        if (!loc || typeof loc !== "object") return;
        const resolvedCol = (typeof viewColumn === "number")
            ? viewColumn
            : (loc.fromSidebar ? vscode.ViewColumn.Active : getSmartOpenViewColumn());
        const targetPathCheck = String(loc.rfaMember || loc.absPath || "").toLowerCase();
        if (targetPathCheck.endsWith(".sm")) {
            if (loc.absPath && !loc.rfaPath && fs.existsSync(loc.absPath)) {
                await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(loc.absPath), {
                    viewColumn: resolvedCol,
                    preview: false
                });
                return;
            }
            await mediaPreview.openPreview({
                kind: "mesh",
                absPath: loc.absPath || "",
                rfaPath: loc.rfaPath || "",
                rfaMember: loc.rfaMember || "",
                relPath: loc.rfaMember || loc.absPath || "",
                layer: loc.layer || (loc.rfaPath ? "BF1942" : "DISK"),
                fromSidebar: Boolean(loc.fromSidebar)
            });
            return;
        }
        const lineIdx = Math.max(0, (Number(loc.line) || 1) - 1);
        const sel = new vscode.Range(lineIdx, 0, lineIdx, 0);
        let uri = null;
        if (loc.rfaPath && loc.rfaMember) {
            uri = vscode.Uri.from(buildRfaUriComponents(loc.rfaPath, loc.rfaMember, loc.layer || "LEVEL"));
        } else if (loc.absPath && fs.existsSync(loc.absPath)) {
            uri = vscode.Uri.file(loc.absPath);
        }
        if (!uri) {
            vscode.window.showWarningMessage("BF1942: Target file could not be resolved for this diagnostic.");
            return;
        }
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, {
            viewColumn: resolvedCol,
            selection: sel,
            preview: false
        });
    }

    // --- Subscriptions ---
    const codeLensChangeEmitter = new vscode.EventEmitter();

    function buildDocTargetKey(doc) {
        if (!doc || !doc.uri) return null;
        if (doc.uri.scheme === RFA_URI_SCHEME) {
            const parsed = parseRfaUri(doc.uri);
            if (!parsed || !parsed.rfaPath || !parsed.rfaMember) return null;
            const rfaTable = (state.symbols && Array.isArray(state.symbols.rfa_table)) ? state.symbols.rfa_table : [];
            const wantedRfa = path.resolve(parsed.rfaPath).toLowerCase();
            const rfaIdx = rfaTable.findIndex((p) => p && path.resolve(p).toLowerCase() === wantedRfa);
            if (rfaIdx < 0) return null;
            const normMem = String(parsed.rfaMember).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            return `rfa::${rfaIdx}::${normMem}`;
        }
        if (doc.uri.scheme === "file") {
            return `file::${path.resolve(doc.uri.fsPath).replace(/\\/g, "/").toLowerCase()}`;
        }
        return null;
    }

    function unpackFileCaller(rawItem) {
        if (!Array.isArray(rawItem) || rawItem.length < 5) return null;
        const rfaTable = (state.symbols && Array.isArray(state.symbols.rfa_table)) ? state.symbols.rfa_table : [];
        const line = Number(rawItem[0]) || 1;
        const absPath = String(rawItem[1] || "");
        const rfaIdx = Number(rawItem[2]);
        const rfaPath = (rfaIdx >= 0 && rfaIdx < rfaTable.length) ? String(rfaTable[rfaIdx] || "") : "";
        const rfaMember = String(rawItem[3] || "");
        const kind = String(rawItem[4] || "run");
        const rel = String(rawItem[5] || "");
        const layer = String(rawItem[6] || "LEVEL");
        const shortName = rel
            ? rel.replace(/^bf1942\/levels\/[^/]+\//i, "")
            : (rfaMember ? path.posix.basename(rfaMember.replace(/\\/g, "/")) : path.basename(absPath));
        return { line, absPath, rfaPath, rfaMember, kind, rel, layer, shortName };
    }

    function resolveFileCallersForDoc(doc) {
        if (!doc || !state.symbols) return { status: "unknown", callers: [] };
        const key = buildDocTargetKey(doc);
        const callersMap = state.symbols.file_callers || {};
        const entryList = Array.isArray(state.symbols.entry_files) ? state.symbols.entry_files : [];
        const rawCallers = key && Array.isArray(callersMap[key]) ? callersMap[key] : [];
        const callers = rawCallers.map(unpackFileCaller).filter(Boolean);
        const isEntry = Boolean(key && entryList.includes(key));

        if (callers.length > 0) {
            return { status: "called", isEntry, callers };
        }
        if (isEntry) {
            return { status: "entry", isEntry: true, callers: [] };
        }

        // Distinguish engine auto-loaded Objects/ scripts vs unreferenced files inside the indexed level
        const normPath = doc.uri.scheme === RFA_URI_SCHEME
            ? String((parseRfaUri(doc.uri) || {}).rfaMember || "").replace(/\\/g, "/").toLowerCase()
            : path.resolve(doc.uri.fsPath).replace(/\\/g, "/").toLowerCase();
        const ext = path.extname(normPath).toLowerCase();

        // Check if file belongs to the currently indexed level
        let insideCurrentLevel = false;
        if (doc.uri.scheme === "file" && state.currentLevelDir) {
            const lvlPrefix = path.resolve(state.currentLevelDir).replace(/\\/g, "/").toLowerCase() + "/";
            if (normPath.startsWith(lvlPrefix)) insideCurrentLevel = true;
        } else if (doc.uri.scheme === RFA_URI_SCHEME && state.currentLevelName) {
            const parsed = parseRfaUri(doc.uri);
            if (parsed && parsed.rfaPath) {
                const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                if (rfaInfo && rfaInfo.isLevelRfa &&
                    stripRfaPatchSuffix(parsed.rfaPath).toLowerCase() === state.currentLevelName.toLowerCase()) {
                    insideCurrentLevel = true;
                }
            }
        }

        if (insideCurrentLevel && (ext === ".con" || ext === ".inc" || ext === ".ssc" || ext === ".rcm")) {
            if (normPath.includes("/ai/") || normPath.startsWith("ai/")) {
                return { status: "unknown", callers: [] };
            }
            return { status: "unreferenced", callers: [] };
        }

        if (!insideCurrentLevel && (ext === ".con" || ext === ".inc")) {
            if (/(?:^|\/)bf1942\/game\/(?:damage_system|collision_armor|init|ai)\//i.test(normPath)) {
                return { status: "unreferenced_game", callers: [] };
            }
            if (/(?:^|\/)(?:objects|menu|settings|game)\//i.test(normPath) &&
                !/(?:^|\/)levels\//i.test(normPath)) {
                return { status: "autoload", callers: [] };
            }
        }

        return { status: "unknown", callers: [] };
    }

    async function showFileCallersCommand(arg) {
        // Direct jump when invoked from a single-caller CodeLens
        if (arg && typeof arg === "object" && (arg.absPath || (arg.rfaPath && arg.rfaMember))) {
            await openAuditLocation(arg, getSmartOpenViewColumn());
            return;
        }
        const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (!doc) {
            vscode.window.showInformationMessage("BF1942: Open a script, .ssc, .rcm, or .rs file first.");
            return;
        }
        const info = resolveFileCallersForDoc(doc);
        if (info.callers.length === 1) {
            await openAuditLocation(info.callers[0], getSmartOpenViewColumn());
            return;
        }
        if (info.callers.length > 1) {
            const items = info.callers.map((c) => ({
                label: `$(arrow-right) ${c.shortName}:${c.line}`,
                description: `${c.kind} · [${c.layer}]`,
                detail: c.rfaPath ? `${path.basename(c.rfaPath)} :: ${c.rfaMember}` : c.absPath,
                caller: c
            }));
            const picked = await vscode.window.showQuickPick(items, {
                title: `BF1942: Files referencing ${path.basename(doc.uri.path)}`,
                placeHolder: "Select a caller to jump to its reference line"
            });
            if (picked && picked.caller) {
                await openAuditLocation(picked.caller, getSmartOpenViewColumn());
            }
            return;
        }
        if (info.status === "entry") {
            vscode.window.showInformationMessage("BF1942: This file is an engine entry point loaded directly by BF1942.exe.");
        } else if (info.status === "autoload") {
            vscode.window.showInformationMessage("BF1942: This mod/base script is auto-loaded by the BF1942 engine from its archive.");
        } else if (info.status === "unreferenced_game") {
            vscode.window.showWarningMessage("BF1942: This Bf1942/Game/ script is not referenced by any 'run' or 'include' from Game.rfa entry scripts (e.g. materialManagerSettings.con, Init.con, AIDefault.con).");
        } else if (info.status === "unreferenced") {
            vscode.window.showWarningMessage("BF1942: This file is not referenced by any 'run', 'include', sound, or envmap directive in the active level.");
        } else {
            vscode.window.showInformationMessage("BF1942: No caller data indexed yet for this file. Run 'BF1942: Check Active Level / Script' first.");
        }
    }

    const rfaDecoEmitter = new vscode.EventEmitter();
    let rfaDecoTimer = null;
    const pendingRfaDecoUris = new Map();
    const subRfaDiagWatcher = vscode.languages.onDidChangeDiagnostics((ev) => {
        for (const u of (ev.uris || [])) {
            if (u && u.scheme === RFA_URI_SCHEME) {
                pendingRfaDecoUris.set(u.toString(), u);
            }
        }
        if (pendingRfaDecoUris.size === 0 || rfaDecoTimer) return;
        rfaDecoTimer = setTimeout(() => {
            rfaDecoTimer = null;
            const uris = Array.from(pendingRfaDecoUris.values());
            pendingRfaDecoUris.clear();
            if (uris.length > 100) {
                rfaDecoEmitter.fire(undefined);
            } else if (uris.length > 0) {
                rfaDecoEmitter.fire(uris);
            }
        }, 60);
    });

    const subRfaAuditDecoSync = auditDiagnosticsChangeEmitter.event(() => {
        rfaDecoEmitter.fire(undefined);
    });

    const subRfaDecorationProvider = vscode.window.registerFileDecorationProvider({
        onDidChangeFileDecorations: rfaDecoEmitter.event,
        provideFileDecoration(uri) {
            if (!uri || uri.scheme !== RFA_URI_SCHEME) return undefined;
            const parsed = parseRfaUri(uri);
            const archiveName = parsed && parsed.rfaPath ? path.basename(parsed.rfaPath) : "archive.rfa";
            const layerLabel = parsed && parsed.layer ? ` (${parsed.layer})` : "";
            const baseTip = `Packed read-only file inside ${archiveName}${layerLabel}`;
            // Let VS Code's native red/yellow diagnostic colors take precedence when published to Problems
            const diags = vscode.languages.getDiagnostics(uri) || [];
            const hasErrOrWarn = diags.some((d) =>
                d.severity === vscode.DiagnosticSeverity.Error || d.severity === vscode.DiagnosticSeverity.Warning
            );
            if (hasErrOrWarn) {
                return { color: undefined, tooltip: baseTip };
            }
            // When closed under visibleEditors scope, still highlight packed files that have audit findings
            const auditEntry = auditByKey.get(getCanonicalDiagnosticKey(uri));
            if (auditEntry && Array.isArray(auditEntry.diags) && auditEntry.diags.length > 0) {
                let errors = 0;
                let warnings = 0;
                for (const d of auditEntry.diags) {
                    if (d.severity === vscode.DiagnosticSeverity.Error) errors++;
                    else if (d.severity === vscode.DiagnosticSeverity.Warning) warnings++;
                }
                if (errors > 0 || warnings > 0) {
                    const hasErr = errors > 0;
                    const count = hasErr ? errors : warnings;
                    return {
                        badge: count > 9 ? "9+" : String(count),
                        color: new vscode.ThemeColor(hasErr ? "list.errorForeground" : "list.warningForeground"),
                        tooltip: `${errors} error(s), ${warnings} warning(s) · ${baseTip}`
                    };
                }
            }
            return {
                color: new vscode.ThemeColor("charts.orange"),
                tooltip: baseTip
            };
        }
    });

    const subFileCallerCodeLens = vscode.languages.registerCodeLensProvider(
        [
            { language: "bf1942" },
            { language: "bf1942-ssc" },
            { language: "bf1942-rs" },
            { scheme: RFA_URI_SCHEME },
            { pattern: "**/*.rcm" }
        ],
        {
            onDidChangeCodeLenses: codeLensChangeEmitter.event,
            provideCodeLenses(document) {
                const cfg = vscode.workspace.getConfiguration("bf1942");
                if (cfg.get("showFileCallerCodeLens", true) === false) return [];
                const info = resolveFileCallersForDoc(document);
                const topRange = new vscode.Range(0, 0, 0, 0);
                const lenses = [];

                if (info.isEntry) {
                    const isGameEntry = /(?:^|\/)bf1942\/game\//i.test(String(document.uri.path || ""));
                    lenses.push(new vscode.CodeLens(topRange, {
                        title: isGameEntry
                            ? "★ Game.rfa entry point (loaded by BF1942.exe)"
                            : "★ Level entry point (loaded by BF1942 engine)",
                        command: "",
                        tooltip: isGameEntry
                            ? "Loaded automatically by BF1942.exe from Bf1942/Game/"
                            : "Loaded automatically as a root entry script by BF1942"
                    }));
                }

                if (info.callers.length === 1) {
                    const c = info.callers[0];
                    lenses.push(new vscode.CodeLens(topRange, {
                        title: `↳ ${c.kind} by ${c.shortName}:${c.line}`,
                        command: "bf1942.showFileCallers",
                        arguments: [c],
                        tooltip: `Jump to ${c.shortName} line ${c.line} (${c.kind})`
                    }));
                } else if (info.callers.length > 1) {
                    const preview = info.callers.slice(0, 2).map((c) => `${c.shortName}:${c.line}`).join(", ");
                    const extra = info.callers.length > 2 ? `, +${info.callers.length - 2} more` : "";
                    lenses.push(new vscode.CodeLens(topRange, {
                        title: `↳ Referenced by ${info.callers.length} files (${preview}${extra})`,
                        command: "bf1942.showFileCallers",
                        tooltip: "Click to pick a caller file and jump to its reference line"
                    }));
                } else if (info.status === "autoload") {
                    lenses.push(new vscode.CodeLens(topRange, {
                        title: "★ Auto-loaded script (mod/base archive)",
                        command: "",
                        tooltip: "Scripts under Objects/Menu/Settings are loaded automatically by BF1942"
                    }));
                } else if (info.status === "unreferenced_game") {
                    lenses.push(new vscode.CodeLens(topRange, {
                        title: "⚠ Not referenced by Bf1942/Game/ entry scripts",
                        command: "bf1942.showFileCallers",
                        tooltip: "No active run/include from materialManagerSettings.con, Init.con, or AIDefault.con points to this file"
                    }));
                } else if (info.status === "unreferenced") {
                    lenses.push(new vscode.CodeLens(topRange, {
                        title: "⚠ Not referenced by any run/include in this level",
                        command: "bf1942.showFileCallers",
                        tooltip: "No active run, include, sound, or envmap directive in this level points to this file"
                    }));
                }

                // Inline 3D Assemble & Inspect Entity CodeLenses above PlayerControlObject and multi-part root templates
                const isConDoc = document.languageId === "bf1942" || /\.(?:con|inc)$/i.test(String(document.uri.path || ""));
                if (isConDoc) {
                    const objReg = (state.symbols && state.symbols.object_templates) || {};
                    let inBlockRem = false;
                    let curTpl = null;
                    const candidates = [];
                    const flushCand = () => {
                        if (!curTpl) return;
                        const tLow = curTpl.type.toLowerCase();
                        const rec = objReg[curTpl.key];
                        const hasChildren = curTpl.hasAdd || Boolean(rec && Array.isArray(rec.c) && rec.c.some((c) => Array.isArray(c) && String(c[1] || "").startsWith("addTemplate")));
                        const isPco = tLow === "playercontrolobject";
                        const isMultiPartRoot = hasChildren && (tLow === "bundle" || tLow === "handfirearms" || tLow === "firearms" || tLow === "rotationalbundle");
                        if (isPco || isMultiPartRoot) {
                            candidates.push(curTpl);
                        }
                        curTpl = null;
                    };
                    const maxScan = Math.min(document.lineCount, 4000);
                    for (let ln = 0; ln < maxScan; ln++) {
                        const raw = document.lineAt(ln).text.trim();
                        if (!raw) continue;
                        if (inBlockRem) { if (/^endrem\b/i.test(raw)) inBlockRem = false; continue; }
                        if (/^beginrem\b/i.test(raw)) { inBlockRem = true; continue; }
                        if (/^rem\b/i.test(raw)) continue;
                        const mCreate = /^ObjectTemplate\.create\s+(\S+)\s+(\S+)/i.exec(raw);
                        if (mCreate) {
                            flushCand();
                            curTpl = { line: ln, type: mCreate[1], name: mCreate[2], key: mCreate[2].toLowerCase(), hasAdd: false };
                            continue;
                        }
                        if (/^ObjectTemplate\.active\s+/i.test(raw) || /^GeometryTemplate\./i.test(raw)) {
                            flushCand();
                            continue;
                        }
                        if (curTpl && /^ObjectTemplate\.addTemplate\s+/i.test(raw)) {
                            curTpl.hasAdd = true;
                        }
                    }
                    flushCand();

                    for (const c of candidates) {
                        const rng = new vscode.Range(c.line, 0, c.line, 0);
                        lenses.push(new vscode.CodeLens(rng, {
                            title: `🧊 3D Assemble ${c.name}`,
                            command: "bf1942.assembleEntity3D",
                            arguments: [c.key],
                            tooltip: `Open interactive 3D assembled view of ${c.name} (${c.type}) with all child parts & helpers`
                        }));
                        lenses.push(new vscode.CodeLens(rng, {
                            title: "Inspect Entity & Assets",
                            command: "bf1942.inspectEntity",
                            arguments: [{ kind: "obj", key: c.key }],
                            tooltip: `Open ${c.name} in the Entity & Asset Inspector`
                        }));
                        lenses.push(new vscode.CodeLens(rng, {
                            title: "$(references) Find Usages",
                            command: "bf1942.findTemplateUsages",
                            arguments: [c.name],
                            tooltip: `Find all usages of ${c.name} across this mod and every level (unpacked & packed .rfa)`
                        }));
                    }
                }
                return lenses;
            }
        }
    );

    const subRfaProvider = vscode.workspace.registerFileSystemProvider(RFA_URI_SCHEME, rfaFileSystemProvider, {
        isCaseSensitive: false,
        isReadonly: true
    });
    const subConfigSerializer = vscode.window.registerWebviewPanelSerializer("bf1942.configPanel", {
        async deserializeWebviewPanel(webviewPanel) {
            ensureConfigPanel().revive(webviewPanel);
        }
    });
    const subAuditSerializer = vscode.window.registerWebviewPanelSerializer("bf1942.auditReport", {
        async deserializeWebviewPanel(webviewPanel, savedState) {
            if (savedState && savedState.report) {
                if (!savedState.report.scope && !state.lastModAuditPayload) {
                    state.lastModAuditPayload = savedState.report;
                }
                state.activeAuditPanel = webviewPanel;
                webviewPanel.onDidDispose(() => {
                    if (state.activeAuditPanel === webviewPanel) {
                        state.activeAuditPanel = null;
                    }
                });
                attachAuditReportPanel(vscode, webviewPanel, savedState.report, makeAuditReportCallbacks(savedState.report, webviewPanel));
            } else {
                webviewPanel.dispose();
            }
        }
    });
    async function openEnclosingVfsCommand() {
        const doc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        if (!doc) {
            await vscode.commands.executeCommand("bf1942.inspectLevelVfs");
            return;
        }
        if (doc.uri.scheme === RFA_URI_SCHEME) {
            const parsed = parseRfaUri(doc.uri);
            if (!parsed || !parsed.rfaPath) return;
            const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
            const normMem = String(parsed.rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "");
            const dirPart = path.posix.dirname(normMem);
            if (rfaInfo && rfaInfo.isLevelRfa) {
                const levelName = stripRfaPatchSuffix(parsed.rfaPath);
                const strippedDir = dirPart.replace(/^bf1942\/levels\/[^/]+(?:\/|$)/i, "");
                await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                    rawPath: normMem,
                    filterPrefix: strippedDir && strippedDir !== "." ? `${strippedDir.toLowerCase()}/` : "",
                    isLevelFolder: true,
                    levelName,
                    modName: rfaInfo.modName || state.activeMod || "bf1942",
                    rfaPath: parsed.rfaPath,
                    absDir: ""
                });
                return;
            }
            await vscode.commands.executeCommand("bf1942.openVfsFolder", {
                rawPath: normMem,
                filterPrefix: dirPart && dirPart !== "." ? `${dirPart.toLowerCase()}/` : "",
                isLevelFolder: false,
                levelName: "",
                modName: (rfaInfo && rfaInfo.modName) || state.activeMod || "bf1942",
                rfaPath: parsed.rfaPath,
                absDir: ""
            });
            return;
        }
        if (doc.uri.scheme === "file") {
            const lvl = detectLevelRoot(doc.uri.fsPath);
            if (lvl) {
                await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(lvl.levelDir));
            } else {
                await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(path.dirname(doc.uri.fsPath)));
            }
        }
    }

    const subCmdConfig = vscode.commands.registerCommand("bf1942.configurePaths", () => configurePathsWizard(false));
    const subCmdMod = vscode.commands.registerCommand("bf1942.selectMod", selectModCommand);
    const subCmdCheck = vscode.commands.registerCommand("bf1942.checkLevel", () => runCheck(null, { silent: false }));
    const subCmdClear = vscode.commands.registerCommand("bf1942.clearCache", clearCacheCommand);
    const subCmdAudit = vscode.commands.registerCommand("bf1942.auditModLevels", auditModLevelsCommand);
    const subCmdValidateMod = vscode.commands.registerCommand("bf1942.validateMod", validateModCommand);
    const subCmdFilterProblems = vscode.commands.registerCommand("bf1942.filterProblemsByLevel", (arg) => filterProblemsToLevelCommand(arg || null));
    const subCmdFilterProblemsFile = vscode.commands.registerCommand("bf1942.filterProblemsToFile", (t) => filterProblemsToTargetCommand(t));
    const subCmdOpenAuditReport = vscode.commands.registerCommand("bf1942.openAuditReport", () => openAuditReportForTargetCommand(null));
    const subCmdOpenAuditActiveFile = vscode.commands.registerCommand("bf1942.openAuditForActiveFile", () => openAuditReportForTargetCommand("activeFile"));
    const subCmdClearProblemsScope = vscode.commands.registerCommand("bf1942.clearProblemsScope", clearProblemsScopeCommand);
    const subCmdClearAudit = vscode.commands.registerCommand("bf1942.clearAuditProblems", clearAuditProblemsCommand);
    const subCmdBrowse = vscode.commands.registerCommand("bf1942.browseSymbols", browseSymbolsCommand);
    const subCmdInspectEntity = vscode.commands.registerCommand("bf1942.inspectEntity", inspectEntityCommand);
    let usagesPanel = null;
    async function findTemplateUsagesCommand(prefillName = null) {
        const cfg = getEffectiveConfig();
        let targetName = (typeof prefillName === "string" && prefillName.trim()) ? prefillName.trim() : "";
        if (!targetName) {
            const ed = vscode.window.activeTextEditor;
            if (ed && ed.document && ed.document.languageId === "bf1942") {
                const wr = ed.document.getWordRangeAtPosition(ed.selection.active, /[A-Za-z0-9_]+/);
                if (wr) targetName = ed.document.getText(wr).trim();
            }
        }
        if (!targetName) {
            const entered = await vscode.window.showInputBox({
                title: "BF1942: Find Template Usages Across All Mod Levels",
                prompt: "Enter an ObjectTemplate or GeometryTemplate name (e.g. bactatank, impart_shell, Willy)",
                placeHolder: "Template name"
            });
            if (!entered || !entered.trim()) return;
            targetName = entered.trim();
        }

        const modName = state.activeMod || "bf1942";
        const cliArgs = [
            ...buildCommonCliArgs(cfg, modName, state.currentModRoot),
            "find-usages",
            targetName,
            "--json"
        ];

        const report = await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: `BF1942: Searching '${targetName}' across ${modName} & all levels...`,
                cancellable: false
            },
            async () => {
                const res = await execTool(cliArgs);
                if (!res || !res.stdout) return { ok: false, error: (res && res.stderr) || "Tool returned no output." };
                try {
                    return JSON.parse(res.stdout);
                } catch (_err) {
                    return { ok: false, error: res.stderr || "Invalid JSON from find-usages." };
                }
            }
        );

        if (!report || !report.ok) {
            vscode.window.showErrorMessage(`BF1942 Find Usages failed: ${(report && report.error) || "Unknown error"}`);
            return;
        }

        const panelTitle = `Usages: ${report.template || targetName} (${report.total_hits || 0})`;
        if (!usagesPanel) {
            usagesPanel = vscode.window.createWebviewPanel(
                "bf1942UsagesReport",
                panelTitle,
                vscode.ViewColumn.Active,
                { enableScripts: true, retainContextWhenHidden: true }
            );
            usagesPanel.onDidDispose(() => {
                usagesPanel = null;
            });
            usagesPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openLocation") {
                    await openAuditLocation({
                        absPath: msg.absPath || "",
                        rfaPath: msg.rfaPath || "",
                        rfaMember: msg.rfaMember || "",
                        layer: msg.layer || "MOD",
                        line: msg.line || 1
                    }, getSmartOpenViewColumn(usagesPanel ? usagesPanel.viewColumn : undefined));
                } else if (msg.type === "searchTemplate" && msg.template) {
                    await findTemplateUsagesCommand(String(msg.template));
                } else if (msg.type === "exportMarkdown" && msg.filtered) {
                    const md = formatUsagesMarkdownReport(msg.filtered);
                    const doc = await vscode.workspace.openTextDocument({ content: md, language: "markdown" });
                    await vscode.window.showTextDocument(doc, {
                        viewColumn: getSmartOpenViewColumn(usagesPanel ? usagesPanel.viewColumn : undefined),
                        preview: false
                    });
                }
            });
        } else {
            usagesPanel.title = panelTitle;
            usagesPanel.reveal(vscode.ViewColumn.Active);
        }
        usagesPanel.webview.html = buildUsagesWebviewHtml(report);
    }

    async function diffAgainstBaseCommand(arg) {
        const cfg = getEffectiveConfig();
        let targetUri = null;
        let targetDiskPath = "";
        let targetRfa = null;

        if (arg && typeof arg === "object") {
            if (arg.kind === "diskFile" && arg.fsPath) {
                targetDiskPath = path.resolve(arg.fsPath);
                targetUri = vscode.Uri.file(targetDiskPath);
            } else if (arg.kind === "rfaFile" && arg.rfaPath && arg.rfaMember) {
                targetRfa = { rfaPath: path.resolve(arg.rfaPath), rfaMember: arg.rfaMember, layer: arg.layer || "RFA" };
                targetUri = vscode.Uri.from(buildRfaUriComponents(targetRfa.rfaPath, targetRfa.rfaMember, targetRfa.layer));
            } else if (arg.scheme === "file" && arg.fsPath) {
                targetDiskPath = path.resolve(arg.fsPath);
                targetUri = arg;
            } else if (arg.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(arg);
                if (parsed && parsed.rfaPath && parsed.rfaMember) {
                    targetRfa = { rfaPath: path.resolve(parsed.rfaPath), rfaMember: parsed.rfaMember, layer: parsed.layer || "RFA" };
                    targetUri = arg;
                }
            }
        }
        if (!targetUri) {
            const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
            if (!activeDoc) {
                vscode.window.showInformationMessage("BF1942: Open a .con, .ssc, or .rs file first to diff against its base/vanilla version.");
                return;
            }
            targetUri = activeDoc.uri;
            if (activeDoc.uri.scheme === "file") {
                targetDiskPath = path.resolve(activeDoc.uri.fsPath);
            } else if (activeDoc.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(activeDoc.uri);
                if (parsed && parsed.rfaPath && parsed.rfaMember) {
                    targetRfa = { rfaPath: path.resolve(parsed.rfaPath), rfaMember: parsed.rfaMember, layer: parsed.layer || "RFA" };
                }
            }
        }

        const fileName = targetDiskPath
            ? path.basename(targetDiskPath)
            : (targetRfa ? path.posix.basename(String(targetRfa.rfaMember).replace(/\\/g, "/")) : path.basename(targetUri.path || "file"));
        const selfCanonical = getCanonicalDiagnosticKey(targetUri);

        const candidates = [];
        const seenKeys = new Set();
        if (selfCanonical) seenKeys.add(selfCanonical);
        const addCandidate = (cand) => {
            if (!cand || !cand.uri) return;
            const ck = getCanonicalDiagnosticKey(cand.uri) || cand.uri.toString().toLowerCase();
            if (seenKeys.has(ck)) return;
            seenKeys.add(ck);
            candidates.push(cand);
        };

        // 1. Template-based counterparts from loaded symbols (e.g. level Objects/Willy/Objects.con <-> Objects.rfa)
        let targetText = "";
        try {
            const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === targetUri.toString());
            if (openDoc) {
                targetText = openDoc.getText();
            } else if (targetDiskPath && fs.existsSync(targetDiskPath)) {
                targetText = fs.readFileSync(targetDiskPath, "utf8");
            }
        } catch (_e) { /* ignore */ }

        if (targetText && /\.(?:con|inc)$/i.test(fileName) && state.symbols) {
            const localSyms = scanCurrentFileSymbols(targetText.split(/\r?\n/));
            const tplQueries = [
                { regKey: "object_templates", names: Object.keys(localSyms.object_templates || {}) },
                { regKey: "geometry_templates", names: Object.keys(localSyms.geometry_templates || {}) }
            ];
            for (const q of tplQueries) {
                const table = state.symbols[q.regKey] || {};
                for (const tplKey of q.names) {
                    const rec = table[tplKey];
                    if (!rec || !Array.isArray(rec.l)) continue;
                    const displayTpl = rec.n || tplKey;
                    for (const tup of rec.l) {
                        const loc = unpackSymbolLocation(state.symbols, tup);
                        if (!loc) continue;
                        if (loc.rfaPath && loc.rfaMember) {
                            const u = vscode.Uri.from(buildRfaUriComponents(loc.rfaPath, loc.rfaMember, loc.layer || "RFA"));
                            const layerTag = loc.layer || "RFA";
                            const isVanilla = layerTag.toUpperCase() === "BF1942";
                            addCandidate({
                                label: `$(layers) [${layerTag}] ${path.basename(loc.rfaPath)}`,
                                description: `${loc.rfaMember} · template: ${displayTpl}`,
                                uri: u,
                                title: `${path.basename(loc.rfaPath)} (${layerTag}) ↔ ${fileName}`,
                                rank: isVanilla ? 35 : 22
                            });
                        } else if (loc.absPath && fs.existsSync(loc.absPath)) {
                            const u = vscode.Uri.file(loc.absPath);
                            const relLabel = state.currentModRoot
                                ? path.relative(state.currentModRoot, loc.absPath).replace(/\\/g, "/")
                                : loc.absPath;
                            addCandidate({
                                label: `$(folder-opened) [${loc.layer || "Unpacked"}] ${path.basename(loc.absPath)}`,
                                description: `${relLabel} · template: ${displayTpl}`,
                                uri: u,
                                title: `${relLabel} ↔ ${fileName}`,
                                rank: 10
                            });
                        }
                    }
                }
            }
        }

        // 2. Exact VFS relative-path counterparts across unpacked mod root and installed mod -> vanilla .rfa cascade
        const relCandidates = [];
        const pushRel = (p) => {
            const norm = String(p || "").replace(/\\/g, "/").replace(/^\/+/, "");
            if (norm && !relCandidates.some((x) => x.toLowerCase() === norm.toLowerCase())) {
                relCandidates.push(norm);
            }
        };

        let activeModName = state.activeMod || "bf1942";
        if (targetRfa) {
            pushRel(targetRfa.rfaMember);
            const rfaInfo = detectModFromRfaPath(targetRfa.rfaPath);
            if (rfaInfo && rfaInfo.modName) activeModName = rfaInfo.modName;
        } else if (targetDiskPath) {
            const modRoot = state.currentModRoot || (detectUnpackedModRoot(targetDiskPath) || {}).modRoot || "";
            if (modRoot) {
                const relFromMod = path.relative(modRoot, targetDiskPath).replace(/\\/g, "/");
                if (relFromMod && !relFromMod.startsWith("..")) {
                    pushRel(relFromMod);
                    const lvlMatch = relFromMod.match(/^bf1942\/levels\/([^/]+)\/(.+)$/i);
                    if (lvlMatch) {
                        pushRel(lvlMatch[2]);
                        // Check unpacked mod-root counterpart for level-local overrides
                        const modLocalCandidate = path.join(modRoot, lvlMatch[2]);
                        if (fs.existsSync(modLocalCandidate) && path.resolve(modLocalCandidate).toLowerCase() !== targetDiskPath.toLowerCase()) {
                            addCandidate({
                                label: `$(folder-opened) [Unpacked Mod] ${lvlMatch[2]}`,
                                description: modRoot,
                                uri: vscode.Uri.file(modLocalCandidate),
                                title: `${lvlMatch[2]} (Mod Root) ↔ ${fileName}`,
                                rank: 5
                            });
                        }
                    }
                }
            }
            const lvlInfo = detectLevelRoot(targetDiskPath);
            if (lvlInfo && lvlInfo.levelDir) {
                const relFromLvl = path.relative(lvlInfo.levelDir, targetDiskPath).replace(/\\/g, "/");
                if (relFromLvl && !relFromLvl.startsWith("..")) {
                    pushRel(`bf1942/levels/${lvlInfo.levelName}/${relFromLvl}`);
                    pushRel(relFromLvl);
                }
            }
        }

        if (cfg.gameInstallPath && relCandidates.length > 0) {
            const installedMods = listInstalledModsFast(cfg.gameInstallPath);
            const modMeta = installedMods.find((m) => m.folder.toLowerCase() === activeModName.toLowerCase());
            const cascadeOrder = [];
            const pushMod = (m) => {
                if (m && !cascadeOrder.some((x) => x.toLowerCase() === m.toLowerCase())) cascadeOrder.push(m);
            };
            pushMod(activeModName);
            if (modMeta && Array.isArray(modMeta.cascade)) {
                for (let i = modMeta.cascade.length - 1; i >= 0; i--) pushMod(modMeta.cascade[i]);
            }
            pushMod("bf1942");

            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Window, title: `BF1942: Searching base/vanilla counterparts for ${fileName}...` },
                async () => {
                    for (let mIdx = 0; mIdx < cascadeOrder.length; mIdx++) {
                        const modFolder = cascadeOrder[mIdx];
                        const isVanilla = modFolder.toLowerCase() === "bf1942";
                        const layerTag = isVanilla ? "BF1942" : `MOD:${modFolder}`;
                        for (const rel of relCandidates) {
                            const fam = inferArchiveFamilyFromVfsPath(rel);
                            if (!fam) continue;
                            const archDir = path.join(cfg.gameInstallPath, "Mods", modFolder, "Archives", fam.subdir);
                            if (!fs.existsSync(archDir)) continue;
                            let dirNames = [];
                            try {
                                dirNames = fs.readdirSync(archDir);
                            } catch (_e) {
                                continue;
                            }
                            const stack = sortRfaStackDescending(dirNames, fam.stem);
                            for (const rfaName of stack) {
                                const rfaFull = path.join(archDir, rfaName);
                                if (targetRfa && path.resolve(rfaFull).toLowerCase() === targetRfa.rfaPath.toLowerCase()) {
                                    continue;
                                }
                                const members = await getRfaMemberIndex(rfaFull);
                                if (!members) continue;
                                const hitMember = members.get(fam.memberPath.toLowerCase())
                                    || (fam.localPath ? members.get(fam.localPath.toLowerCase()) : null);
                                if (hitMember) {
                                    const u = vscode.Uri.from(buildRfaUriComponents(rfaFull, hitMember, layerTag));
                                    addCandidate({
                                        label: `$(layers) [${layerTag}] ${rfaName}`,
                                        description: hitMember,
                                        uri: u,
                                        title: `${rfaName} (${layerTag}) ↔ ${fileName}`,
                                        rank: (isVanilla ? 30 : 15) + mIdx
                                    });
                                }
                            }
                        }
                    }
                }
            );
        }

        candidates.sort((a, b) => (a.rank - b.rank) || a.label.localeCompare(b.label));

        const pickManualFileAndDiff = async () => {
            const picked = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                openLabel: "Select Base File to Diff Against"
            });
            if (!picked || picked.length === 0) return;
            const leftUri = picked[0];
            await vscode.commands.executeCommand(
                "vscode.diff",
                leftUri,
                targetUri,
                `${path.basename(leftUri.fsPath)} ↔ ${fileName}`
            );
        };

        if (candidates.length === 0) {
            const choice = await vscode.window.showInformationMessage(
                `BF1942: No matching base or vanilla counterpart found for '${fileName}'.`,
                "Compare with Another File..."
            );
            if (choice === "Compare with Another File...") {
                await pickManualFileAndDiff();
            }
            return;
        }

        if (candidates.length === 1) {
            const c = candidates[0];
            await vscode.commands.executeCommand("vscode.diff", c.uri, targetUri, c.title);
            return;
        }

        const pickItems = [
            ...candidates,
            { label: "Other", kind: vscode.QuickPickItemKind.Separator },
            { label: "$(file) Compare with Another File on Disk...", description: "Choose any local file manually", manual: true }
        ];
        const chosen = await vscode.window.showQuickPick(pickItems, {
            title: `BF1942 Diff — Choose Base Version for ${fileName}`,
            placeHolder: "Select the mod or vanilla layer to compare against (shown on the left)..."
        });
        if (!chosen) return;
        if (chosen.manual) {
            await pickManualFileAndDiff();
            return;
        }
        await vscode.commands.executeCommand("vscode.diff", chosen.uri, targetUri, chosen.title);
    }

    const subCmdAssembleEntity = vscode.commands.registerCommand("bf1942.assembleEntity3D", assembleEntity3DCommand);
    const subCmdFindTemplateUsages = vscode.commands.registerCommand("bf1942.findTemplateUsages", findTemplateUsagesCommand);
    const subCmdDiffAgainstBase = vscode.commands.registerCommand("bf1942.diffAgainstBase", diffAgainstBaseCommand);
    const subCmdTraceTemplate = vscode.commands.registerCommand("bf1942.traceTemplate", traceTemplateCommand);
    const subCmdExportBundle = vscode.commands.registerCommand("bf1942.exportBundle", exportBundleCommand);
    const subCmdShowCallers = vscode.commands.registerCommand("bf1942.showFileCallers", showFileCallersCommand);
    const subCmdOpenEnclosingVfs = vscode.commands.registerCommand("bf1942.openEnclosingVfs", openEnclosingVfsCommand);
    const subCmdOpenRfaLink = vscode.commands.registerCommand("bf1942.openRfaLink", async (arg) => {
        if (arg && typeof arg === "object") {
            const col = (typeof arg.viewColumn === "number")
                ? arg.viewColumn
                : (arg.fromSidebar ? vscode.ViewColumn.Active : getSmartOpenViewColumn());
            await openAuditLocation(arg, col);
        }
    });
    const subCmdShowSymbolRefs = vscode.commands.registerCommand("bf1942.showSymbolRefs", async (arg) => {
        if (!arg || typeof arg !== "object" || !arg.name || !state.symbols) return;
        const regKey = (arg.kind && state.symbols[arg.kind]) ? arg.kind : "object_templates";
        const isObjTpl = regKey === "object_templates";
        const rec = (state.symbols[regKey] || {})[String(arg.name).toLowerCase()];
        const rawRefs = (rec && Array.isArray(rec.r)) ? rec.r : [];
        const refs = rawRefs.map((t) => unpackSymbolReference(state.symbols, t)).filter(Boolean);
        if (refs.length === 0) {
            if (isObjTpl) {
                await findTemplateUsagesCommand(arg.name);
            } else {
                vscode.window.showInformationMessage(`BF1942: No active-context references found for '${arg.name}'.`);
            }
            return;
        }
        if (refs.length === 1) {
            await openAuditLocation(refs[0], getSmartOpenViewColumn());
            return;
        }
        const items = [];
        if (isObjTpl) {
            items.push({
                label: `$(search) Find All Usages Across Entire Mod (${arg.name})...`,
                description: "Scan all levels & mod archives in Find Usages panel",
                openAllUsages: true
            });
            items.push({ label: `Active Context References (${refs.length})`, kind: vscode.QuickPickItemKind.Separator });
        }
        for (const r of refs) {
            const disp = r.rfaMember
                ? `${path.basename(r.rfaPath)} :: ${r.rfaMember}`
                : (state.currentModRoot ? path.relative(state.currentModRoot, r.absPath).replace(/\\/g, "/") : r.absPath);
            items.push({
                label: `$(arrow-right) ${path.posix.basename(String(disp).replace(/\\/g, "/"))}:${r.line}`,
                description: disp,
                ref: r
            });
        }
        const chosen = await vscode.window.showQuickPick(items, {
            title: `BF1942: References to '${arg.name}' (${refs.length})`,
            placeHolder: "Select a reference to jump to..."
        });
        if (!chosen) return;
        if (chosen.openAllUsages) {
            await findTemplateUsagesCommand(arg.name);
            return;
        }
        if (chosen.ref) {
            await openAuditLocation(chosen.ref, getSmartOpenViewColumn());
        }
    });
    const subCmdRevealAsset = vscode.commands.registerCommand("bf1942.revealAsset", async (arg) => {
        if (!arg || typeof arg !== "object") return;
        if (arg.action === "inspect-rfa" && arg.rfaPath && fs.existsSync(arg.rfaPath)) {
            await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(arg.rfaPath), "bf1942.rfaInspector");
            return;
        }
        const target = arg.absPath || arg.rfaPath;
        if (target && fs.existsSync(target)) {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(target));
        }
    });
    const subMdRfaLinks = vscode.languages.registerDocumentLinkProvider(
        { language: "markdown" },
        {
            provideDocumentLinks(document) {
                const links = [];
                for (let lineIdx = 0; lineIdx < document.lineCount; lineIdx++) {
                    const text = document.lineAt(lineIdx).text;
                    if (!text.includes("bf1942-rfa:")) continue;
                    const hits = findRfaMarkdownLinks(text);
                    for (const h of hits) {
                        const cmdUri = vscode.Uri.parse(
                            `command:bf1942.openRfaLink?${encodeURIComponent(JSON.stringify({
                                rfaPath: h.rfaPath,
                                rfaMember: h.rfaMember,
                                layer: h.layer,
                                line: h.line
                            }))}`
                        );
                        const link = new vscode.DocumentLink(
                            new vscode.Range(lineIdx, h.labelStart, lineIdx, h.labelEnd),
                            cmdUri
                        );
                        link.tooltip = `Open ${h.rfaMember} (line ${h.line}) from ${path.basename(h.rfaPath)} (read-only)`;
                        links.push(link);
                    }
                }
                return links;
            }
        }
    );

    const subActiveEditor = vscode.window.onDidChangeActiveTextEditor((ed) => {
        flushDiagnostics();
        handleActiveDocument(ed ? ed.document : null);
    });
    const subVisibleEditors = vscode.window.onDidChangeVisibleTextEditors(() => {
        flushDiagnostics();
    });

    // Option A (1): Automatically re-check on save in the background (debounced)
    const subSave = vscode.workspace.onDidSaveTextDocument((doc) => {
        if (doc.uri.scheme !== "file") return;
        if (doc.languageId !== "bf1942" && doc.languageId !== "bf1942-ssc" && doc.languageId !== "bf1942-rs") return;
        const cfg = getEffectiveConfig();
        if (!cfg.gameInstallPath && !state.currentModRoot) return;
        if (state.saveTimer) clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(() => {
            state.saveTimer = null;
            state.symbolsMemoryCache.clear();
            runCheck(doc, { silent: true, fromSave: true });
        }, 300);
    });

    const subCfgChange = vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("bf1942.showFileCallerCodeLens")) {
            codeLensChangeEmitter.fire();
        }
        if (e.affectsConfiguration("bf1942.problemsPanelScope")) {
            flushDiagnostics();
            syncAuditProblemsContext();
            updateStatusBar();
        }
        if (e.affectsConfiguration("bf1942")) {
            state.symbolsMemoryCache.clear();
            state.symbolsKey = "";
            updateStatusBar();
        }
    });

    const subWorkspaceFolders = vscode.workspace.onDidChangeWorkspaceFolders(() => {
        initializeWorkspaceContext();
    });

    const rfaBinaryCache = new Map();
    const rfaBinaryInFlight = new Map();
    const MAX_BINARY_CACHE = 32;
    const rfaMemberIndexCache = new Map();
    const rfaMemberIndexInFlight = new Map();

    async function getRfaMemberIndex(rfaPath) {
        if (!rfaPath) return null;
        const normKey = path.resolve(rfaPath).toLowerCase();
        let stamp = "";
        try {
            const st = await fs.promises.stat(rfaPath);
            stamp = `${st.mtimeMs}:${st.size}`;
        } catch (_e) {
            rfaMemberIndexCache.delete(normKey);
            return null;
        }
        if (rfaMemberIndexCache.has(normKey)) {
            const cached = rfaMemberIndexCache.get(normKey);
            if (cached && cached.stamp === stamp) return cached.members;
            rfaMemberIndexCache.delete(normKey);
        }
        const flightKey = `${normKey}::${stamp}`;
        if (rfaMemberIndexInFlight.has(flightKey)) {
            return await rfaMemberIndexInFlight.get(flightKey);
        }
        const p = (async () => {
            let entries = null;
            try {
                entries = rfaArchive.listRfaEntries(rfaPath);
            } catch (_e) {
                return null;
            }
            if (!Array.isArray(entries)) return null;
            const members = new Map();
            for (const e of entries) {
                const raw = typeof e === "string" ? e : (e && (e.path || e.norm));
                if (!raw) continue;
                const norm = String(raw).replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
                if (!members.has(norm)) members.set(norm, String(raw));
            }
            rfaMemberIndexCache.set(normKey, { stamp, members });
            return members;
        })();
        rfaMemberIndexInFlight.set(flightKey, p);
        try {
            return await p;
        } finally {
            rfaMemberIndexInFlight.delete(flightKey);
        }
    }

    async function readAssetBinaryBytes(payload) {
        if (!payload || typeof payload !== "object") return null;
        if (payload.absPath) {
            try {
                return await fs.promises.readFile(payload.absPath);
            } catch (_e) {
                return null;
            }
        }
        if (payload.rfaPath && payload.rfaMember) {
            const key = `${payload.rfaPath.toLowerCase()}::${payload.rfaMember.toLowerCase()}`;
            let stamp = "";
            try {
                const st = await fs.promises.stat(payload.rfaPath);
                stamp = `${st.mtimeMs}:${st.size}`;
            } catch (_e) {
                rfaBinaryCache.delete(key);
                return null;
            }
            if (rfaBinaryCache.has(key)) {
                const cached = rfaBinaryCache.get(key);
                if (cached && cached.stamp === stamp) {
                    rfaBinaryCache.delete(key);
                    rfaBinaryCache.set(key, cached);
                    return cached.buf;
                }
                rfaBinaryCache.delete(key);
            }
            const flightKey = `${key}::${stamp}`;
            if (rfaBinaryInFlight.has(flightKey)) {
                return await rfaBinaryInFlight.get(flightKey);
            }
            const p = (async () => {
                let buf = null;
                try {
                    buf = rfaArchive.readRfaFileBytes(payload.rfaPath, payload.rfaMember);
                } catch (_e) {
                    return null;
                }
                if (buf && buf.length > 0) {
                    rfaBinaryCache.set(key, { stamp, buf });
                    if (rfaBinaryCache.size > MAX_BINARY_CACHE) {
                        const oldest = rfaBinaryCache.keys().next().value;
                        rfaBinaryCache.delete(oldest);
                    }
                }
                return buf;
            })();
            rfaBinaryInFlight.set(flightKey, p);
            try {
                return await p;
            } finally {
                rfaBinaryInFlight.delete(flightKey);
            }
        }
        return null;
    }

    async function resolveRsForMesh(payload) {
        if (!payload || typeof payload !== "object") return null;
        // 1. Disk sibling .rs
        if (payload.absPath) {
            const rsCand = payload.absPath.replace(/\.sm$/i, ".rs");
            if (rsCand !== payload.absPath && fs.existsSync(rsCand)) {
                try {
                    const text = await fs.promises.readFile(rsCand, "utf8");
                    return { text, rsPayload: { absPath: rsCand, rfaPath: "", rfaMember: "", layer: payload.layer || "DISK", line: 1 } };
                } catch (_e) { /* ignore */ }
            }
        }
        // 2. Same .rfa archive sibling .rs (check cached member index first to avoid wasted spawns)
        if (payload.rfaPath && payload.rfaMember) {
            const rsMember = payload.rfaMember.replace(/\.sm$/i, ".rs");
            if (rsMember !== payload.rfaMember) {
                const members = await getRfaMemberIndex(payload.rfaPath);
                const rsNorm = rsMember.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
                const exactRs = members ? members.get(rsNorm) : rsMember;
                if (exactRs) {
                    const buf = await readAssetBinaryBytes({ rfaPath: payload.rfaPath, rfaMember: exactRs });
                    if (buf && buf.length > 0) {
                        return {
                            text: buf.toString("utf8"),
                            rsPayload: { absPath: "", rfaPath: payload.rfaPath, rfaMember: exactRs, layer: payload.layer || "LEVEL", line: 1 }
                        };
                    }
                }
            }
        }
        // 3. Fallback via indexed VFS text files
        const textFiles = (state.symbols && state.symbols.vfs_files) || {};
        const rfaTable = (state.symbols && Array.isArray(state.symbols.rfa_table)) ? state.symbols.rfa_table : [];
        const rel = String(payload.relPath || payload.rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
        const stripped = rel.replace(/^bf1942\/levels\/[^/]+\//i, "");
        const baseName = path.posix.basename(stripped);
        const rsCands = [
            stripped.replace(/\.sm$/i, ".rs"),
            rel.replace(/\.sm$/i, ".rs"),
            `standardmesh/${baseName.replace(/\.sm$/i, ".rs")}`
        ];
        for (const rc of rsCands) {
            const rec = textFiles[rc];
            if (!rec || !Array.isArray(rec) || rec.length < 4) continue;
            const [layer, absPath, rfaIdx, rfaMem] = rec;
            const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
            const buf = await readAssetBinaryBytes({ absPath, rfaPath, rfaMember: rfaMem });
            if (buf && buf.length > 0) {
                return {
                    text: buf.toString("utf8"),
                    rsPayload: { absPath: absPath || "", rfaPath, rfaMember: rfaMem || "", layer: layer || "RFA", line: 1 }
                };
            }
        }
        return null;
    }

    async function resolveTextureForRs(texPath, meshPayload) {
        if (!texPath) return null;
        const curLvlName = (meshPayload && meshPayload.levelName) || state.currentLevelName || "";
        // 1. Try indexed VFS first (covers level Textures/, Texture.rfa, mod overlays, etc.)
        const hit = findRsTextureAsset(state.symbols, `texture "${texPath}"`, 10, curLvlName);
        const hitAsset = hit && !hit.isBinkVideo ? hit.asset : null;
        if (hitAsset && (hitAsset.absPath || (hitAsset.rfaPath && hitAsset.rfaMember))) {
            const buf = await readAssetBinaryBytes(hitAsset);
            if (buf && buf.length > 0) {
                return { buf, name: hitAsset.rfaMember || hitAsset.absPath || texPath };
            }
        }

        const clean = String(texPath).replace(/\\/g, "/").replace(/^\/+/, "");
        const noExt = clean.replace(/\.(?:dds|tga|bmp|png)$/i, "");
        const stripped = noExt.replace(/^(?:\.\.\/)*bf1942\/levels\/[^/]+\//i, "");
        const baseStem = path.posix.basename(stripped);
        const relExts = [];
        for (const stem of new Set([
            stripped,
            noExt,
            `texture/${stripped}`,
            `textures/${stripped}`,
            `texture/${baseStem}`,
            `textures/${baseStem}`
        ])) {
            relExts.push(`${stem}.dds`, `${stem}.tga`);
        }

        // 2. Disk fallback relative to unpacked level/mod root (works even before symbols finish indexing)
        const searchRoots = [];
        if (meshPayload && meshPayload.absPath) {
            const lvl = detectLevelRoot(meshPayload.absPath);
            if (lvl) searchRoots.push(lvl.levelDir);
            const mod = detectUnpackedModRoot(meshPayload.absPath);
            if (mod) searchRoots.push(mod.modRoot);
            // Also include parent of standardMesh/ (handles standalone dumps without an objects/ sibling)
            const smDir = path.dirname(meshPayload.absPath);
            if (path.basename(smDir).toLowerCase() === "standardmesh") {
                searchRoots.push(path.dirname(smDir));
            }
        }
        if (state.currentLevelDir) searchRoots.push(state.currentLevelDir);
        if (state.currentModRoot) searchRoots.push(state.currentModRoot);

        for (const root of new Set(searchRoots)) {
            for (const rel of relExts) {
                const segs = rel.split("/").filter(Boolean);
                let cur = root;
                let ok = true;
                for (let i = 0; i < segs.length; i++) {
                    const hitPath = findEntryCaseInsensitive(cur, segs[i], i < segs.length - 1);
                    if (!hitPath) { ok = false; break; }
                    cur = hitPath;
                }
                if (ok && fs.existsSync(cur)) {
                    try {
                        const buf = await fs.promises.readFile(cur);
                        if (buf && buf.length > 0) return { buf, name: cur };
                    } catch (_e) { /* continue */ }
                }
            }
        }

        // 3. Direct .rfa archive fallback (when previewing a .sm from a packed .rfa whose mod/level isn't in state.symbols)
        const cfg = getEffectiveConfig();
        const candidateRfas = [];
        const addRfaIfExists = (p) => {
            if (p && fs.existsSync(p)) {
                const norm = path.resolve(p);
                if (!candidateRfas.some((x) => x.toLowerCase() === norm.toLowerCase())) {
                    candidateRfas.push(norm);
                }
            }
        };
        const collectTextureRfasInDir = (archDir) => {
            if (!archDir || !fs.existsSync(archDir)) return;
            try {
                const texRfas = fs.readdirSync(archDir, { withFileTypes: true })
                    .filter((e) => e.isFile() && /^texture(?:_\d{1,4})?\.rfa$/i.test(e.name))
                    .map((e) => path.join(archDir, e.name))
                    .sort((a, b) => b.toLowerCase().localeCompare(a.toLowerCase())); // highest _00x patch first
                for (const p of texRfas) addRfaIfExists(p);
            } catch (_e) { /* ignore */ }
        };

        if (meshPayload && meshPayload.rfaPath) {
            const rfaInfo = detectModFromRfaPath(meshPayload.rfaPath);
            if (rfaInfo && rfaInfo.isLevelRfa) {
                addRfaIfExists(meshPayload.rfaPath);
            }
            if (cfg.gameInstallPath && rfaInfo && rfaInfo.modName) {
                collectTextureRfasInDir(path.join(cfg.gameInstallPath, "Mods", rfaInfo.modName, "Archives"));
            }
        }
        if (cfg.gameInstallPath) {
            if (state.activeMod && state.activeMod.toLowerCase() !== "bf1942") {
                collectTextureRfasInDir(path.join(cfg.gameInstallPath, "Mods", state.activeMod, "Archives"));
            }
            collectTextureRfasInDir(path.join(cfg.gameInstallPath, "Mods", "bf1942", "Archives"));
        }

        const rfaMemberCands = [];
        if (meshPayload && meshPayload.rfaPath && curLvlName) {
            rfaMemberCands.push(`bf1942/levels/${curLvlName}/${stripped}.dds`);
            rfaMemberCands.push(`bf1942/levels/${curLvlName}/${stripped}.tga`);
            if (!stripped.startsWith("textures/")) {
                rfaMemberCands.push(`bf1942/levels/${curLvlName}/textures/${baseStem}.dds`);
            }
        }
        rfaMemberCands.push(...relExts);

        const uniqMembers = Array.from(new Set(rfaMemberCands.map((c) => c.toLowerCase())));
        // Warm cached header-only .rfa member indices concurrently (1 spawn per archive per session, O(1) lookup thereafter)
        const rfaIndices = await Promise.all(candidateRfas.map((p) => getRfaMemberIndex(p)));
        for (let i = 0; i < candidateRfas.length; i++) {
            const rfaPath = candidateRfas[i];
            const members = rfaIndices[i];
            if (!members || members.size === 0) continue;
            const isTexArchive = /^texture(?:_\d{1,4})?\.rfa$/i.test(path.basename(rfaPath));
            const probeList = isTexArchive
                ? uniqMembers.filter((m) => m.startsWith("texture/") && m.endsWith(".dds")).concat(
                    uniqMembers.filter((m) => !m.startsWith("bf1942/levels/") && !(m.startsWith("texture/") && m.endsWith(".dds")))
                )
                : uniqMembers.filter((m) => m.startsWith("bf1942/levels/"));
            for (const mem of probeList) {
                const exactMem = members.get(mem);
                if (!exactMem) continue;
                const buf = await readAssetBinaryBytes({ rfaPath, rfaMember: exactMem });
                if (buf && buf.length > 0) {
                    return { buf, name: exactMem };
                }
            }
        }
        return null;
    }

    const collisionMatCache = new Map();

    async function resolveCollisionMaterials() {
        const modKey = `${(state.activeMod || "bf1942").toLowerCase()}::${(state.currentModRoot || "").toLowerCase()}`;
        const cached = collisionMatCache.get(modKey);
        if (cached && (Date.now() - cached.ts) < 60000) return cached.map;

        try {
            // Reuse full merged Game.rfa + parent cascade + unpacked disk loader so
            // both vanilla fallback AND secondary `run`-included mod material files resolve!
            const loaded = await loadGameMaterialFiles();
            const parsed = {};
            if (loaded && loaded.matrixData && Array.isArray(loaded.matrixData.materials)) {
                for (const m of loaded.matrixData.materials) {
                    parsed[m.id] = {
                        name: m.name || `Material #${m.id}`,
                        category: m.category || "",
                        attGroup: m.attGroup,
                        defGroup: m.defGroup,
                        damage: m.damage
                    };
                }
            }
            if (Object.keys(parsed).length > 0) {
                collisionMatCache.set(modKey, { ts: Date.now(), map: parsed });
                return parsed;
            }
        } catch (_e) { /* fall back below */ }

        // Lightweight single-file fallback if full Game.rfa batch read wasn't available
        const vfsFiles = (state.symbols && state.symbols.vfs_files) || {};
        const rfaTable = (state.symbols && Array.isArray(state.symbols.rfa_table)) ? state.symbols.rfa_table : [];
        let targetPayload = null;
        const vRec = vfsFiles["bf1942/game/materialmanagerdefine.con"];
        if (Array.isArray(vRec) && vRec.length >= 4) {
            const [, absP, rfaIdx, rfaMem] = vRec;
            const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
            if (absP || (rfaPath && rfaMem)) {
                targetPayload = { absPath: absP || "", rfaPath, rfaMember: rfaMem || "" };
            }
        }
        if (!targetPayload) return {};
        try {
            const buf = await readAssetBinaryBytes(targetPayload);
            if (!buf || buf.length === 0) return {};
            const parsed = parseMaterialManagerDefine(buf.toString("utf8"));
            collisionMatCache.set(modKey, { ts: Date.now(), map: parsed });
            return parsed;
        } catch (_e) {
            return {};
        }
    }

    let materialMatrixPanel = null;
    let materialMatrixDisposed = true;

    async function loadGameMaterialFiles() {
        const cfg = getEffectiveConfig();
        const modName = state.activeMod || "bf1942";
        const modRoot = state.currentModRoot || null;
        const fileMap = new Map();

        // Build ordered mod cascade from lowest priority (bf1942) to highest (activeMod)
        const cascadeOrder = [];
        const seenMod = new Set();
        const pushMod = (m) => {
            const clean = String(m || "").trim();
            if (!clean) return;
            const low = clean.toLowerCase();
            if (seenMod.has(low)) return;
            seenMod.add(low);
            cascadeOrder.push(clean);
        };
        pushMod("bf1942");

        if (cfg.gameInstallPath) {
            const installed = listInstalledModsFast(cfg.gameInstallPath);
            const activeMeta = installed.find((x) => x.folder.toLowerCase() === modName.toLowerCase());
            if (activeMeta && Array.isArray(activeMeta.cascade)) {
                // activeMeta.cascade is highest->lowest; reverse to load lowest->highest
                for (const m of activeMeta.cascade.slice().reverse()) pushMod(m);
            }
            if (modRoot) {
                const initCands = [
                    path.join(modRoot, "Init.con"),
                    path.join(modRoot, "Mods", modName, "Init.con"),
                    path.join(path.dirname(modRoot), "Mods", modName, "Init.con")
                ];
                for (const ic of initCands) {
                    if (!fs.existsSync(ic)) continue;
                    const parsed = parseModInitFast(ic);
                    if (parsed && Array.isArray(parsed.modPaths)) {
                        for (const mp of parsed.modPaths.slice().reverse()) pushMod(mp);
                        break;
                    }
                }
            }
            pushMod(modName);

            for (const m of cascadeOrder) {
                if (modRoot && m.toLowerCase() === modName.toLowerCase()) continue; // unpacked mod overlaid from disk below
                const archDir = path.join(cfg.gameInstallPath, "Mods", m, "Archives");
                const bfSub = findEntryCaseInsensitive(archDir, "bf1942", true);
                if (!bfSub) continue;
                let gameRfas = [];
                try {
                    gameRfas = fs.readdirSync(bfSub, { withFileTypes: true })
                        .filter((e) => e.isFile() && /^game(?:_\d+)?\.rfa$/i.test(e.name))
                        .map((e) => path.join(bfSub, e.name))
                        .sort((a, b) => {
                            const na = (/_(\d+)\.rfa$/i.exec(a) || [0, "0"])[1];
                            const nb = (/_(\d+)\.rfa$/i.exec(b) || [0, "0"])[1];
                            return (parseInt(na, 10) - parseInt(nb, 10)) || a.toLowerCase().localeCompare(b.toLowerCase());
                        });
                } catch (_e) { /* ignore */ }

                for (const rfaPath of gameRfas) {
                    let filesMap = null;
                    try {
                        filesMap = rfaArchive.readRfaFilesFiltered(rfaPath, {
                            prefix: "bf1942/game/",
                            extensions: [".con"]
                        });
                    } catch (_e) {
                        filesMap = null;
                    }
                    if (!filesMap) continue;
                    const layer = m.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${m}`;
                    for (const [relPath, text] of Object.entries(filesMap)) {
                        const cleanRel = String(relPath).replace(/\\/g, "/").replace(/^\/+/, "");
                        fileMap.set(cleanRel.toLowerCase(), {
                            relPath: cleanRel,
                            text: String(text || ""),
                            absPath: "",
                            rfaPath,
                            rfaMember: cleanRel,
                            layer
                        });
                    }
                }
            }
        }

        // Overlay unpacked Bf1942/Game/*.con directly from disk (highest priority!)
        // Check both <modRoot>/bf1942/game and <modRoot>/src/bf1942/game (Git repo parent fallback)
        if (modRoot && fs.existsSync(modRoot)) {
            let bfDir = findEntryCaseInsensitive(modRoot, "bf1942", true);
            if (!bfDir) {
                const srcDir = findEntryCaseInsensitive(modRoot, "src", true);
                if (srcDir) bfDir = findEntryCaseInsensitive(srcDir, "bf1942", true);
            }
            const gameDir = bfDir ? findEntryCaseInsensitive(bfDir, "game", true) : null;
            if (gameDir) {
                const walkGameDisk = (dir, relBase) => {
                    let entries = [];
                    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_e) { return; }
                    for (const e of entries) {
                        const full = path.join(dir, e.name);
                        const rel = `${relBase}/${e.name}`;
                        if (e.isDirectory()) {
                            walkGameDisk(full, rel);
                        } else if (e.isFile() && e.name.toLowerCase().endsWith(".con")) {
                            try {
                                const text = fs.readFileSync(full, "utf8");
                                fileMap.set(rel.toLowerCase(), {
                                    relPath: rel,
                                    text,
                                    absPath: full,
                                    rfaPath: "",
                                    rfaMember: "",
                                    layer: "DISK"
                                });
                            } catch (_err) { /* ignore unreadable */ }
                        }
                    }
                };
                walkGameDisk(gameDir, "Bf1942/Game");
            }
        }

        return { modName, matrixData: parseMaterialManagerVfs(fileMap) };
    }

    let materialMatrixLoadedKey = "";
    let materialHoverCache = null; // { key, byId: Map<number, mat>, attIds: Set<number>, defIds: Set<number>, modName }
    let materialHoverInFlight = null;

    async function getMaterialHoverIndex() {
        const cfg = getEffectiveConfig();
        const modName = state.activeMod || "bf1942";
        const key = `${modName.toLowerCase()}::${(state.currentModRoot || "").toLowerCase()}::${(cfg.gameInstallPath || "").toLowerCase()}`;
        if (materialHoverCache && materialHoverCache.key === key) {
            return materialHoverCache;
        }
        if (materialHoverInFlight && materialHoverInFlight.key === key) {
            return await materialHoverInFlight.promise;
        }
        const promise = (async () => {
            try {
                const res = await collectMaterialMatrixData();
                const md = res && res.matrixData;
                const byId = new Map();
                const attIds = new Set();
                const defIds = new Set();
                if (md && Array.isArray(md.materials)) {
                    for (const m of md.materials) {
                        byId.set(m.id, m);
                        attIds.add(m.id);
                        defIds.add(m.id);
                        if (Number.isInteger(m.attGroup)) attIds.add(m.attGroup);
                        if (Number.isInteger(m.defGroup)) defIds.add(m.defGroup);
                    }
                }
                const entry = { key, byId, attIds, defIds, modName: (res && res.modName) || modName };
                materialHoverCache = entry;
                return entry;
            } catch (_e) {
                return null;
            } finally {
                if (materialHoverInFlight && materialHoverInFlight.key === key) {
                    materialHoverInFlight = null;
                }
            }
        })();
        materialHoverInFlight = { key, promise };
        return await promise;
    }

    async function openMaterialMatrixCommand(opts = {}) {
        const initialMatId = (opts && opts.matId !== undefined && opts.matId !== null && Number.isFinite(Number(opts.matId)))
            ? Number(opts.matId)
            : null;
        const modName = state.activeMod || "bf1942";
        const curKey = `${modName.toLowerCase()}::${(state.currentModRoot || "").toLowerCase()}`;

        if (materialMatrixPanel && !materialMatrixDisposed && !opts.forceReload && materialMatrixLoadedKey === curKey) {
            materialMatrixPanel.reveal(vscode.ViewColumn.Active);
            if (initialMatId !== null) {
                materialMatrixPanel.webview.postMessage({ type: "focusMatId", matId: initialMatId });
            }
            return;
        }

        if (!materialMatrixPanel || materialMatrixDisposed) {
            materialMatrixPanel = vscode.window.createWebviewPanel(
                "bf1942.materialMatrix",
                `BF1942 Material Matrix: ${modName}`,
                vscode.ViewColumn.Active,
                { enableScripts: true, retainContextWhenHidden: true }
            );
            materialMatrixDisposed = false;
            materialMatrixLoadedKey = "";
            materialMatrixPanel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "tab-symbols.svg"));
            materialMatrixPanel.onDidDispose(() => {
                materialMatrixDisposed = true;
                materialMatrixPanel = null;
                materialMatrixLoadedKey = "";
            });
            materialMatrixPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openFile") {
                    await openAuditLocation(msg, getSmartOpenViewColumn(materialMatrixPanel ? materialMatrixPanel.viewColumn : undefined));
                } else if (msg.type === "openSymbol") {
                    const symKey = String(msg.name || "").trim().toLowerCase();
                    if (!symKey) return;
                    const objs = (state.symbols && state.symbols.object_templates) || {};
                    const rfaTable = (state.symbols && Array.isArray(state.symbols.rfa_table)) ? state.symbols.rfa_table : [];
                    const rec = objs[symKey];
                    if (rec && Array.isArray(rec.l) && rec.l.length > 0) {
                        const [layer, line, , absPath, rfaIdx, rfaMember] = rec.l[0];
                        const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
                        await openAuditLocation({ absPath: absPath || "", rfaPath, rfaMember: rfaMember || "", layer: layer || "BF1942", line: line || 1 }, getSmartOpenViewColumn(materialMatrixPanel ? materialMatrixPanel.viewColumn : undefined));
                    } else {
                        vscode.window.showInformationMessage(`Template '${msg.name}' was not found in the indexed mod symbols.`);
                    }
                } else if (msg.type === "openMesh") {
                    await mediaPreview.openPreview({
                        kind: "mesh",
                        absPath: msg.absPath || "",
                        rfaPath: msg.rfaPath || "",
                        rfaMember: msg.rfaMember || "",
                        relPath: msg.rfaMember || msg.name || "",
                        layer: msg.layer || (msg.rfaPath ? "BF1942" : "DISK")
                    });
                } else if (msg.type === "indexSymbols") {
                    await runCheck(null, { silent: false, forceSymbolsMod: state.activeMod || "bf1942" });
                    await openMaterialMatrixCommand({ matId: msg.matId, forceReload: true, skipAutoIndex: true });
                } else if (msg.type === "refresh") {
                    collisionMatCache.clear();
                    await openMaterialMatrixCommand({ matId: msg.matId, forceReload: true });
                }
            });
        }

        const panel = materialMatrixPanel;
        panel.title = `BF1942 Material Matrix: ${modName}`;
        panel.reveal(vscode.ViewColumn.Active);
        if (!opts.preserveCurrentView) {
            panel.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:18px;">Loading Bf1942/Game MaterialManager scripts for ${String(modName).replace(/</g, "&lt;")}...</body></html>`;
        }

        // Load Game.rfa + unpacked Bf1942/Game/*.con IMMEDIATELY (fast, ~0.2s) without blocking on full mod symbol indexing!
        let loaded = null;
        try {
            loaded = await loadGameMaterialFiles();
        } catch (err) {
            if (!materialMatrixDisposed && panel === materialMatrixPanel) {
                panel.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:18px;"><h3>Failed to load MaterialManager scripts</h3><p>${String(err && err.message ? err.message : err).replace(/</g, "&lt;")}</p></body></html>`;
            }
            return;
        }
        if (materialMatrixDisposed || panel !== materialMatrixPanel) return;
        if (!loaded || !loaded.matrixData || (loaded.matrixData.materials.length === 0 && loaded.matrixData.rules.length === 0)) {
            panel.webview.html = `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:18px;"><h3>No MaterialManager definitions found</h3><p>Configure your BF1942 game install path (with <code>Mods/bf1942/Archives/bf1942/Game.rfa</code>) or open an unpacked mod containing <code>bf1942/Game/materialManagerSettings.con</code>.</p></body></html>`;
            return;
        }

        const renderMatrixPanelHtml = () => {
            if (materialMatrixDisposed || panel !== materialMatrixPanel) return;
            const materialUsers = {};
            const rfaTable = (state.symbols && Array.isArray(state.symbols.rfa_table)) ? state.symbols.rfa_table : [];
            const rawUsers = (state.symbols && state.symbols.material_users) || {};
            for (const [midKey, list] of Object.entries(rawUsers)) {
                if (!Array.isArray(list)) continue;
                materialUsers[midKey] = list.map((item) => {
                    const [name, type, role, layer, line, absPath, rfaIdx, rfaMember] = item;
                    const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
                    return {
                        name: name || "",
                        type: type || "",
                        role: role || "direct",
                        layer: layer || "BF1942",
                        line: line || 1,
                        absPath: absPath || "",
                        rfaPath,
                        rfaMember: rfaMember || ""
                    };
                });
            }
            const materialSounds = (state.symbols && state.symbols.material_sounds) || {};
            const smColMaterials = {};
            const rawSmCols = (state.symbols && state.symbols.sm_col_materials) || {};
            for (const [midKey, list] of Object.entries(rawSmCols)) {
                if (!Array.isArray(list)) continue;
                smColMaterials[midKey] = list.map((item) => {
                    const [name, colIdx, layer, absPath, rfaIdx, rfaMember] = item;
                    const rfaPath = (typeof rfaIdx === "number" && rfaIdx >= 0 && rfaIdx < rfaTable.length) ? rfaTable[rfaIdx] : "";
                    return {
                        name: name || "",
                        colIdx: Number(colIdx) || 0,
                        layer: layer || "BF1942",
                        absPath: absPath || "",
                        rfaPath,
                        rfaMember: rfaMember || ""
                    };
                });
            }

            materialMatrixLoadedKey = curKey;
            panel.webview.html = buildMaterialMatrixHtml(loaded.matrixData, {
                modName: loaded.modName,
                initialMatId,
                hasSymbols: Boolean(state.symbols && state.symbols.material_users),
                materialUsers,
                materialSounds,
                smColMaterials
            });
        };

        renderMatrixPanelHtml();

        // Hydrate Used By / .sm COL chips in the background without ever blocking the initial view!
        if ((!state.symbols || !state.symbols.material_users || !state.symbols.sm_col_materials) && !opts.skipAutoIndex) {
            runCheck(null, { silent: true, forceSymbolsMod: state.currentModRoot ? undefined : modName })
                .then(() => {
                    if (!materialMatrixDisposed && panel === materialMatrixPanel && state.symbols && state.symbols.material_users) {
                        renderMatrixPanelHtml();
                    }
                })
                .catch(() => { /* non-fatal */ });
        }
    }

    const subCmdMaterialMatrix = vscode.commands.registerCommand("bf1942.openMaterialMatrix", openMaterialMatrixCommand);

    let levelMapPanel = null;
    async function loadLevelMapData({ levelDir = "", levelName = "", levelRfaPath = "", modName = "", initialLayer = "", rawFilePath = "" } = {}) {
        const cfg = getEffectiveConfig();
        const effMod = modName || state.activeMod || "bf1942";
        let resolvedDir = levelDir && fs.existsSync(levelDir) ? path.resolve(levelDir) : "";
        let resolvedRfas = [];
        let effName = levelName || (resolvedDir ? path.basename(resolvedDir) : "");

        // If packed level RFA path provided (or discovered via modName + levelName), gather full base + _00x.rfa stack (newest first)
        if (!resolvedDir) {
            let primaryRfa = levelRfaPath && fs.existsSync(levelRfaPath) ? path.resolve(levelRfaPath) : "";
            if (!primaryRfa && effName && cfg.gameInstallPath) {
                const tryMods = effMod.toLowerCase() !== "bf1942" ? [effMod, "bf1942"] : ["bf1942"];
                for (const m of tryMods) {
                    const lvlsDir = path.join(cfg.gameInstallPath, "Mods", m, "Archives", "bf1942", "levels");
                    if (!fs.existsSync(lvlsDir)) continue;
                    const stackNames = sortRfaStackDescending(fs.readdirSync(lvlsDir), effName);
                    if (stackNames.length > 0) {
                        resolvedRfas = stackNames.map((n) => path.join(lvlsDir, n));
                        break;
                    }
                }
            } else if (primaryRfa) {
                const stem = stripRfaPatchSuffix(primaryRfa);
                if (!effName) effName = stem;
                const parentDir = path.dirname(primaryRfa);
                try {
                    const stackNames = sortRfaStackDescending(fs.readdirSync(parentDir), stem);
                    resolvedRfas = stackNames.length > 0 ? stackNames.map((n) => path.join(parentDir, n)) : [primaryRfa];
                } catch (_e) {
                    resolvedRfas = [primaryRfa];
                }
            }
        }

        // Helper to read a level-relative file from either unpacked levelDir or packed .rfa stack (newest patch first)
        const rfaIndices = new Map();
        const getIdx = async (rp) => {
            if (!rfaIndices.has(rp)) {
                rfaIndices.set(rp, await getRfaMemberIndex(rp));
            }
            return rfaIndices.get(rp);
        };

        const readLevelFile = async (relSubPath) => {
            const cleanRel = String(relSubPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
            if (!cleanRel) return null;
            if (resolvedDir) {
                let cur = resolvedDir;
                const segs = cleanRel.split("/").filter(Boolean);
                for (let i = 0; i < segs.length; i++) {
                    const isDir = i < segs.length - 1;
                    const hit = findEntryCaseInsensitive(cur, segs[i], isDir);
                    if (!hit) { cur = ""; break; }
                    cur = hit;
                }
                if (cur && fs.existsSync(cur)) {
                    try {
                        return { buf: await fs.promises.readFile(cur), fileLoc: { absPath: cur } };
                    } catch (_e) { return null; }
                }
                return null;
            }
            if (resolvedRfas.length > 0) {
                const lowRel = cleanRel.toLowerCase();
                const prefRel = effName ? `bf1942/levels/${effName.toLowerCase()}/${lowRel}` : "";
                for (const rp of resolvedRfas) {
                    const idx = await getIdx(rp);
                    if (!idx) continue;
                    let member = (prefRel && idx.get(prefRel)) || idx.get(lowRel) || null;
                    if (!member) {
                        for (const [k, raw] of idx.entries()) {
                            if (k.endsWith("/" + lowRel) && k.startsWith("bf1942/levels/")) {
                                member = raw;
                                break;
                            }
                        }
                    }
                    if (member) {
                        const buf = await readAssetBinaryBytes({ rfaPath: rp, rfaMember: member });
                        if (buf) return { buf, fileLoc: { rfaPath: rp, rfaMember: member, layer: "LEVEL" } };
                    }
                }
            }
            return null;
        };

        // Load Init/Terrain.con & Init.con
        const [terrainRes, initRes, colMats] = await Promise.all([
            readLevelFile("Init/Terrain.con"),
            readLevelFile("Init.con"),
            resolveCollisionMaterials().catch(() => ({}))
        ]);
        const terrain = parseTerrainCon(terrainRes ? terrainRes.buf.toString("utf8") : "");
        const initMeta = parseLevelInitMeta(initRes ? initRes.buf.toString("utf8") : "");

        const matNamesMap = new Map();
        if (colMats && typeof colMats === "object") {
            for (const [k, v] of Object.entries(colMats)) {
                if (v && v.name) matNamesMap.set(Number(k), String(v.name));
            }
        }

        // Load Minimap, Heightmap.raw, Materialmap.raw, StaticObjects.con
        const hmName = terrain.heightmapRef ? `${path.posix.basename(terrain.heightmapRef.replace(/\\/g, "/")).replace(/\.raw$/i, "")}.raw` : "Heightmap.raw";
        const mmName = terrain.materialmapRef ? `${path.posix.basename(terrain.materialmapRef.replace(/\\/g, "/")).replace(/\.raw$/i, "")}.raw` : "Materialmap.raw";
        const [mmImg1, mmImg2, mmImg3, hmRes, mmRes, staticRes] = await Promise.all([
            readLevelFile("Textures/IngameMap.dds"),
            readLevelFile("Menu/IngameMap.dds"),
            readLevelFile("IngameMap.dds"),
            readLevelFile(hmName).then((r) => r || (hmName.toLowerCase() !== "heightmap.raw" ? readLevelFile("Heightmap.raw") : null)),
            readLevelFile(mmName).then((r) => r || (mmName.toLowerCase() !== "materialmap.raw" ? readLevelFile("Materialmap.raw") : null)),
            readLevelFile("StaticObjects.con")
        ]);

        // Fallback for standalone .raw opened outside a recognized level root
        let hmBuf = hmRes ? hmRes.buf : null;
        let mmBuf = mmRes ? mmRes.buf : null;
        if (rawFilePath && fs.existsSync(rawFilePath)) {
            const rawBase = path.basename(rawFilePath).toLowerCase();
            if (/material/i.test(rawBase) && !mmBuf) {
                try { mmBuf = await fs.promises.readFile(rawFilePath); } catch (_e) { /* ignore */ }
            } else if (!hmBuf) {
                try { hmBuf = await fs.promises.readFile(rawFilePath); } catch (_e) { /* ignore */ }
            }
        }

        const minimapRes = mmImg1 || mmImg2 || mmImg3 || null;
        const minimap = minimapRes ? decodeMinimapImage(minimapRes.buf, "IngameMap.dds") : null;
        const heightmap = hmBuf ? decodeHeightmapRaw(hmBuf, terrain) : null;
        const materialmap = mmBuf ? decodeMaterialmapRaw(mmBuf, matNamesMap) : null;

        const staticObjects = staticRes
            ? parseObjectPlacements(staticRes.buf.toString("utf8"), staticRes.fileLoc)
                .slice(0, 4000)
                .map((p) => ({ template: p.template, x: p.pos[0], y: p.pos[1], z: p.pos[2], line: p.line, fileLoc: p.fileLoc }))
            : [];

        // Discover and parse all gamemode folders
        const gamemodes = [];
        for (const mode of KNOWN_GAMEMODE_DIRS) {
            const [cp, cpTpl, obj, objTpl, sold, soldTpl] = await Promise.all([
                readLevelFile(`${mode}/ControlPoints.con`),
                readLevelFile(`${mode}/ControlPointTemplates.con`),
                readLevelFile(`${mode}/ObjectSpawns.con`),
                readLevelFile(`${mode}/ObjectSpawnTemplates.con`),
                readLevelFile(`${mode}/SoldierSpawns.con`),
                readLevelFile(`${mode}/SoldierSpawnTemplates.con`)
            ]);
            if (!cp && !obj && !sold) continue;
            gamemodes.push(buildGamemodeData(mode, {
                cpText: cp ? cp.buf.toString("utf8") : "",
                cpLoc: cp ? cp.fileLoc : null,
                cpTplText: cpTpl ? cpTpl.buf.toString("utf8") : "",
                objText: obj ? obj.buf.toString("utf8") : "",
                objLoc: obj ? obj.fileLoc : null,
                objTplText: objTpl ? objTpl.buf.toString("utf8") : "",
                soldierText: sold ? sold.buf.toString("utf8") : "",
                soldierLoc: sold ? sold.fileLoc : null,
                soldierTplText: soldTpl ? soldTpl.buf.toString("utf8") : ""
            }));
        }

        return {
            levelName: effName || (rawFilePath ? path.basename(rawFilePath) : "BF1942 Level"),
            modName: effMod,
            initialLayer: initialLayer || "",
            terrain,
            initMeta,
            minimap,
            heightmap,
            materialmap,
            staticObjects,
            gamemodes
        };
    }

    async function openLevelMapCommand(arg) {
        let opts = {};
        if (arg && typeof arg === "object") {
            if (arg.kind === "unpackedLevel" && arg.fsPath) {
                opts = { levelDir: arg.fsPath, levelName: arg.levelName || path.basename(arg.fsPath), modName: arg.modName || state.activeMod };
            } else if (arg.kind === "packedLevel") {
                opts = { levelRfaPath: arg.topRfaPath || "", levelName: arg.levelName || "", modName: arg.modName || state.activeMod };
            } else {
                opts = Object.assign({}, arg);
            }
        }
        if (!opts.levelDir && !opts.levelRfaPath && !opts.levelName) {
            if (state.currentLevelDir && fs.existsSync(state.currentLevelDir)) {
                opts = { levelDir: state.currentLevelDir, levelName: state.currentLevelName || path.basename(state.currentLevelDir), modName: state.activeMod };
            } else if (state.currentLevelRfa || state.currentLevelName) {
                opts = { levelRfaPath: state.currentLevelRfa || "", levelName: state.currentLevelName || "", modName: state.activeMod };
            } else {
                // Offer quick level picker for active mod
                const cfg = getEffectiveConfig();
                const picks = [];
                if (state.currentModRoot) {
                    const bfDir = findEntryCaseInsensitive(state.currentModRoot, "bf1942", true);
                    const lvlsDir = bfDir ? findEntryCaseInsensitive(bfDir, "levels", true) : findEntryCaseInsensitive(state.currentModRoot, "levels", true);
                    if (lvlsDir) {
                        for (const lv of listUnpackedLevelsFast(lvlsDir)) {
                            picks.push({ label: `$(map) ${lv.name}`, description: "Unpacked", opts: { levelDir: lv.dir, levelName: lv.name, modName: state.activeMod } });
                        }
                    }
                }
                if (cfg.gameInstallPath) {
                    for (const lv of listLevelsInModFast(cfg.gameInstallPath, state.activeMod || "bf1942")) {
                        if (!picks.some((p) => p.opts.levelName.toLowerCase() === lv.name.toLowerCase())) {
                            picks.push({ label: `$(layers) ${lv.name}`, description: "Packed .rfa", opts: { levelRfaPath: lv.rfaPath, levelName: lv.name, modName: state.activeMod || "bf1942" } });
                        }
                    }
                }
                if (picks.length === 0) {
                    vscode.window.showInformationMessage("BF1942: Open a level or configure your BF1942 game folder first to inspect a Tactical Map.");
                    return;
                }
                const chosen = await vscode.window.showQuickPick(picks, {
                    title: `BF1942 (${state.activeMod || "bf1942"}): Open Level Tactical Map & Terrain`,
                    placeHolder: "Select a level to inspect..."
                });
                if (!chosen) return;
                opts = chosen.opts;
            }
        }

        const data = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `BF1942: Loading Tactical Map & Terrain for '${opts.levelName || "level"}'...` },
            () => loadLevelMapData(opts)
        );
        const tabTitle = `Map: ${data.levelName}`;
        if (!levelMapPanel) {
            levelMapPanel = vscode.window.createWebviewPanel(
                "bf1942.levelMapViewer",
                tabTitle,
                vscode.ViewColumn.Active,
                { enableScripts: true, retainContextWhenHidden: true }
            );
            levelMapPanel.iconPath = vscode.Uri.file(path.resolve(__dirname, "..", "icons", "lang-raw.svg"));
            levelMapPanel.onDidDispose(() => { levelMapPanel = null; });
            levelMapPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openLocation" && msg.loc) {
                    await openAuditLocation(msg.loc, getSmartOpenViewColumn(levelMapPanel ? levelMapPanel.viewColumn : undefined));
                }
            });
        } else {
            levelMapPanel.title = tabTitle;
            levelMapPanel.reveal(levelMapPanel.viewColumn || vscode.ViewColumn.Active, false);
        }
        levelMapPanel.webview.html = buildLevelMapHtml(data);
    }

    const subCmdLevelMap = vscode.commands.registerCommand("bf1942.openLevelMap", openLevelMapCommand);

    const subRawCustomEditor = vscode.window.registerCustomEditorProvider("bf1942.rawPreview", {
        async openCustomDocument(uri) {
            return { uri, dispose: () => {} };
        },
        async resolveCustomEditor(document, webviewPanel) {
            const isRfa = document.uri && document.uri.scheme === RFA_URI_SCHEME;
            let absPath = "";
            let fileName = "";
            let detLvl = null;
            let levelRfa = "";
            let levelName = "";
            let modName = state.activeMod || "bf1942";

            if (isRfa) {
                const parsed = parseRfaUri(document.uri);
                if (!parsed || !parsed.rfaPath || !parsed.rfaMember) {
                    webviewPanel.webview.html = `<!DOCTYPE html><html><body style="background:#1e1e1e;color:#f87171;font-family:sans-serif;padding:24px;">Could not resolve packed .raw archive URI.</body></html>`;
                    return;
                }
                levelRfa = parsed.rfaPath;
                fileName = path.posix.basename(String(parsed.rfaMember).replace(/\\/g, "/"));
                const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                if (rfaInfo && rfaInfo.modName) modName = rfaInfo.modName;
                levelName = stripRfaPatchSuffix(parsed.rfaPath);
            } else {
                absPath = document.uri.fsPath;
                fileName = path.basename(absPath);
                detLvl = detectLevelRoot(absPath);
                levelName = detLvl ? detLvl.levelName : path.basename(path.dirname(absPath));
            }
            const initialLayer = /material/i.test(fileName) ? "material" : "heightShaded";
            webviewPanel.webview.options = { enableScripts: true };
            webviewPanel.webview.html = `<!DOCTYPE html><html><body style="background:#1e1e1e;color:#ccc;font-family:sans-serif;padding:24px;">Loading ${fileName} &amp; level terrain...</body></html>`;
            webviewPanel.webview.onDidReceiveMessage(async (msg) => {
                if (!msg || typeof msg !== "object") return;
                if (msg.type === "openLocation" && msg.loc) {
                    await openAuditLocation(msg.loc, getSmartOpenViewColumn(webviewPanel.viewColumn));
                }
            });
            try {
                const data = await loadLevelMapData({
                    levelDir: detLvl ? detLvl.levelDir : "",
                    levelRfa,
                    levelName,
                    modName,
                    initialLayer,
                    rawFilePath: absPath
                });
                webviewPanel.webview.html = buildLevelMapHtml(data);
            } catch (err) {
                webviewPanel.webview.html = `<!DOCTYPE html><html><body style="background:#1e1e1e;color:#f87171;font-family:sans-serif;padding:24px;">Failed to decode ${fileName}: ${err && err.message ? err.message : String(err)}</body></html>`;
            }
        }
    }, {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false
    });

    // --- Environment Cubemap (.rcm) Discovery & On-Demand Face Decoder for 3D Studio ---
    const envmapCache = new Map(); // envId.toLowerCase() -> { ok, id, label, faces: {px,nx,py,ny,pz,nz} }

    function findUnpackedLevelDirByName(levelName) {
        if (!levelName) return "";
        const want = String(levelName).toLowerCase();
        if (state.currentLevelDir && state.currentLevelName && state.currentLevelName.toLowerCase() === want && fs.existsSync(state.currentLevelDir)) {
            return state.currentLevelDir;
        }
        const roots = [];
        if (state.currentModRoot) roots.push(state.currentModRoot);
        for (const root of roots) {
            const bfDir = findEntryCaseInsensitive(root, "bf1942", true);
            const lvlsDir = bfDir ? findEntryCaseInsensitive(bfDir, "levels", true) : findEntryCaseInsensitive(root, "levels", true);
            if (!lvlsDir) continue;
            const hit = findEntryCaseInsensitive(lvlsDir, levelName, true);
            if (hit && fs.existsSync(hit)) return hit;
        }
        return "";
    }

    function findLevelRfaPathsByName(levelName) {
        const cfg = getEffectiveConfig();
        if (!cfg.gameInstallPath || !levelName) return [];
        const want = String(levelName).toLowerCase();
        const modOrder = [];
        if (state.activeMod && state.activeMod.toLowerCase() !== "bf1942") modOrder.push(state.activeMod);
        modOrder.push("bf1942");
        const rePatch = /^(.*?)(?:_(\d{1,4}))?$/;
        for (const mf of modOrder) {
            const modsDir = findEntryCaseInsensitive(cfg.gameInstallPath, "Mods", true);
            const modDir = modsDir ? findEntryCaseInsensitive(modsDir, mf, true) : null;
            const archDir = modDir ? findEntryCaseInsensitive(modDir, "Archives", true) : null;
            const bfDir = archDir ? findEntryCaseInsensitive(archDir, "bf1942", true) : null;
            const lvlsDir = bfDir ? findEntryCaseInsensitive(bfDir, "levels", true) : null;
            if (!lvlsDir) continue;
            try {
                const matched = [];
                for (const e of fs.readdirSync(lvlsDir, { withFileTypes: true })) {
                    if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
                    const stem = e.name.slice(0, -4);
                    const m = rePatch.exec(stem);
                    const base = (m && m[2] !== undefined && m[1]) ? m[1] : stem;
                    if (base.toLowerCase() === want) {
                        const patchNum = (m && m[2] !== undefined) ? parseInt(m[2], 10) : -1;
                        matched.push({ p: path.join(lvlsDir, e.name), patchNum });
                    }
                }
                if (matched.length > 0) {
                    matched.sort((a, b) => b.patchNum - a.patchNum); // highest _00x patch wins first
                    return matched.map((x) => x.p);
                }
            } catch (_e) { /* ignore */ }
        }
        return [];
    }

    function listAvailableEnvmaps(preferredLevelName = "") {
        const options = [{ id: "studio", label: "Studio Default" }];
        const seen = new Set();
        const addLevel = (name) => {
            if (!name) return;
            const low = String(name).toLowerCase();
            if (seen.has(low)) return;
            seen.add(low);
            options.push({ id: `level:${name}`, label: name, levelName: name });
        };

        if (state.currentLevelName) addLevel(state.currentLevelName);
        if (state.currentModRoot) {
            const bfDir = findEntryCaseInsensitive(state.currentModRoot, "bf1942", true);
            const lvlsDir = bfDir ? findEntryCaseInsensitive(bfDir, "levels", true) : findEntryCaseInsensitive(state.currentModRoot, "levels", true);
            if (lvlsDir) {
                for (const lv of listUnpackedLevelsFast(lvlsDir)) addLevel(lv.name);
            }
        }
        const cfg = getEffectiveConfig();
        if (cfg.gameInstallPath) {
            if (state.activeMod && state.activeMod.toLowerCase() !== "bf1942") {
                for (const lv of listLevelsInModFast(cfg.gameInstallPath, state.activeMod)) addLevel(lv.name);
            }
            if (options.length <= 1) {
                for (const lv of listLevelsInModFast(cfg.gameInstallPath, "bf1942")) addLevel(lv.name);
            }
        }

        const prefLow = String(preferredLevelName || "").toLowerCase();
        const hit = prefLow ? options.find((o) => o.levelName && o.levelName.toLowerCase() === prefLow) : null;
        return { options, defaultId: hit ? hit.id : "studio" };
    }

    async function readLevelRelativeFile(levelName, relSubPath) {
        const cleanSub = String(relSubPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
        if (!cleanSub) return null;

        // 1. Check unpacked level directory first
        const lvlDir = findUnpackedLevelDirByName(levelName);
        if (lvlDir) {
            const segs = cleanSub.split("/").filter(Boolean);
            let cur = lvlDir;
            let ok = true;
            for (let i = 0; i < segs.length; i++) {
                const hit = findEntryCaseInsensitive(cur, segs[i], i < segs.length - 1);
                if (!hit) { ok = false; break; }
                cur = hit;
            }
            if (ok && fs.existsSync(cur)) {
                try {
                    const buf = await fs.promises.readFile(cur);
                    if (buf && buf.length > 0) return { buf, name: cur };
                } catch (_e) { /* continue */ }
            }
        }

        // 2. Check packed level .rfa stack (highest patch wins)
        const rfas = findLevelRfaPathsByName(levelName);
        if (rfas.length > 0) {
            const wantA = `bf1942/levels/${String(levelName).toLowerCase()}/${cleanSub.toLowerCase()}`;
            const wantB = cleanSub.toLowerCase();
            const indices = await Promise.all(rfas.map((p) => getRfaMemberIndex(p)));
            for (let i = 0; i < rfas.length; i++) {
                const idx = indices[i];
                if (!idx || idx.size === 0) continue;
                const exact = idx.get(wantA) || idx.get(wantB);
                if (!exact) continue;
                const buf = await readAssetBinaryBytes({ rfaPath: rfas[i], rfaMember: exact });
                if (buf && buf.length > 0) return { buf, name: exact };
            }
        }
        return null;
    }

    async function readVfsPathBytesForEnvmap(rawPath, ownerLevelName) {
        const clean = String(rawPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
        if (!clean) return null;
        const mLvl = /^(?:\.\.\/)*bf1942\/levels\/([^/]+)\/(.+)$/i.exec(clean);
        if (mLvl) {
            const hit = await readLevelRelativeFile(mLvl[1], mLvl[2]);
            if (hit) return hit;
        }
        const ownHit = await readLevelRelativeFile(ownerLevelName, clean);
        if (ownHit) return ownHit;
        return resolveTextureForRs(clean, { levelName: ownerLevelName });
    }

    async function loadEnvmapCubemap(envId) {
        const id = String(envId || "studio").trim();
        if (!id || id === "studio" || id === "off") {
            return { ok: true, id: id || "studio", label: id === "off" ? "Off" : "Studio Default", faces: null };
        }
        const cacheKey = id.toLowerCase();
        if (envmapCache.has(cacheKey)) {
            return envmapCache.get(cacheKey);
        }
        if (!id.startsWith("level:")) {
            return { ok: false, id, error: "Unsupported envmap source." };
        }
        const levelName = id.slice(6);
        try {
            // 1. Check Init.con for ShaderManager.setTextureParam envmap <rcmPath>
            let rcmRelPath = `bf1942/levels/${levelName}/Textures/ENVMAP_G_.rcm`;
            const initRes = await readLevelRelativeFile(levelName, "Init.con");
            if (initRes && initRes.buf) {
                const initTxt = initRes.buf.toString("utf8");
                const mEnv = /^\s*ShaderManager\.setTextureParam\s+envmap\s+("[^"]+"|\S+)/im.exec(initTxt);
                if (mEnv && mEnv[1]) {
                    rcmRelPath = mEnv[1].replace(/^"|"$/g, "").trim();
                }
            }
            const rcmRes = await readVfsPathBytesForEnvmap(rcmRelPath, levelName);
            if (!rcmRes || !rcmRes.buf) {
                return { ok: false, id, label: levelName, error: `Envmap .rcm not found for ${levelName}.` };
            }
            const parsedFaces = parseRcmCubemap(rcmRes.buf.toString("utf8"));
            if (!parsedFaces) {
                return { ok: false, id, label: levelName, error: `Invalid .rcm cubemap file for ${levelName}.` };
            }
            const faceKeys = ["px", "nx", "py", "ny", "pz", "nz"];
            const decodedFaces = {};
            let okCount = 0;
            await Promise.all(faceKeys.map(async (fk) => {
                const fPath = parsedFaces[fk];
                if (!fPath) return;
                const fRes = await readVfsPathBytesForEnvmap(fPath, levelName);
                if (!fRes || !fRes.buf || fRes.buf.length > 16 * 1024 * 1024) return;
                const dec = decodeImageToPng(fRes.buf, fRes.name || fPath, { maxDim: 256 });
                if (dec && dec.ok && dec.pngBase64) {
                    decodedFaces[fk] = `data:image/png;base64,${dec.pngBase64}`;
                    okCount++;
                }
            }));
            if (okCount === 0) {
                return { ok: false, id, label: levelName, error: `Could not decode .dds cubemap faces for ${levelName}.` };
            }
            // Fill any missing single face with an existing face so WebGL cubemap stays complete
            const fallbackFace = decodedFaces.py || decodedFaces.pz || Object.values(decodedFaces)[0];
            for (const fk of faceKeys) {
                if (!decodedFaces[fk]) decodedFaces[fk] = fallbackFace;
            }
            const result = { ok: true, id, label: levelName, faces: decodedFaces };
            if (envmapCache.size >= 8) {
                const oldest = envmapCache.keys().next().value;
                envmapCache.delete(oldest);
            }
            envmapCache.set(cacheKey, result);
            return result;
        } catch (err) {
            return { ok: false, id, label: levelName, error: err && err.message ? err.message : String(err) };
        }
    }

    const mediaPreview = createMediaPreviewController(vscode, readAssetBinaryBytes, {
        resolveUriToPayload: (uri, kind) => {
            if (!uri) return null;
            if (uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(uri);
                if (!parsed || !parsed.rfaPath || !parsed.rfaMember) return null;
                const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                const isLvl = Boolean(rfaInfo && rfaInfo.isLevelRfa) || String(parsed.layer || "").toUpperCase() === "LEVEL";
                const lvlName = isLvl ? stripRfaPatchSuffix(parsed.rfaPath) : "";
                return {
                    kind,
                    absPath: "",
                    rfaPath: parsed.rfaPath,
                    rfaMember: parsed.rfaMember,
                    relPath: parsed.rfaMember,
                    layer: parsed.layer || (isLvl ? "LEVEL" : "RFA"),
                    isLevelFolder: isLvl,
                    levelName: lvlName,
                    modName: (rfaInfo && rfaInfo.modName) || state.activeMod || "bf1942"
                };
            }
            const absPath = uri.fsPath || "";
            const detLvl = absPath ? detectLevelRoot(absPath) : null;
            return {
                kind,
                absPath,
                rfaPath: "",
                rfaMember: "",
                relPath: path.basename(absPath || "asset"),
                layer: "DISK",
                isLevelFolder: Boolean(detLvl),
                levelName: detLvl ? detLvl.levelName : "",
                modName: state.activeMod || "bf1942"
            };
        },
        resolveViewColumn: (payload) => {
            if (payload && typeof payload.viewColumn === "number") return payload.viewColumn;
            return (payload && payload.fromSidebar) ? vscode.ViewColumn.Active : getSmartOpenViewColumn();
        },
        resolveRsForMesh,
        resolveTextureForRs,
        resolveCollisionMaterials,
        findParentPcos: (meshName) => findParentPcosForAsset(state.symbols, { meshStem: meshName }),
        listAvailableEnvmaps: (payload) => {
            let pref = (payload && payload.levelName) || "";
            if (!pref && payload && payload.absPath) {
                const det = detectLevelRoot(payload.absPath);
                if (det) pref = det.levelName;
            }
            return listAvailableEnvmaps(pref || state.currentLevelName || "");
        },
        loadEnvmapCubemap
    });
    const subSmCustomEditor = mediaPreview.registerSmCustomEditor();
    const subTextureCustomEditor = mediaPreview.registerTextureCustomEditor();
    async function collectSscPlaylistForDocument(document, clickedHint = null) {
        if (!document || !state.symbols) return { playlist: [], activeIndex: 0, sscTitle: "" };
        let curPath = "";
        let lvlDir = state.currentLevelDir || "";
        let curLvl = state.currentLevelName || "";
        let sscTitle = "SoundScript.ssc";
        if (document.uri.scheme === "file") {
            curPath = document.uri.fsPath;
            sscTitle = path.basename(curPath);
            const det = detectLevelRoot(curPath);
            if (det) {
                lvlDir = det.levelDir;
                curLvl = det.levelName;
            }
        } else if (document.uri.scheme === RFA_URI_SCHEME) {
            const parsed = parseRfaUri(document.uri);
            if (parsed) {
                curPath = parsed.rfaMember || "";
                sscTitle = path.posix.basename(curPath.replace(/\\/g, "/")) || sscTitle;
                if (parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                }
            }
            lvlDir = "";
        }

        const playlist = [];
        const seenTrackKey = new Set();
        const seenSscFiles = new Set();
        const MAX_TRACKS = 180;
        let patchCounter = -1;
        let activeIndex = -1;
        const clickedLine = (clickedHint && typeof clickedHint.clickedLine === "number") ? clickedHint.clickedLine : -1;
        const clickedRelLow = (clickedHint && clickedHint.relPath) ? String(clickedHint.relPath).toLowerCase() : "";

        const walkSscText = async (text, curSscPath, isRootDoc, depth) => {
            if (!text || depth > 4 || playlist.length >= MAX_TRACKS) return;
            const fileLabel = path.posix.basename(String(curSscPath || sscTitle).replace(/\\/g, "/"));
            const hasHighTier = /^\s*#templateLevel\s+HIGH\b/im.test(text);
            let currentTier = "";
            const lines = text.split(/\r?\n/);
            for (let li = 0; li < lines.length; li++) {
                if (playlist.length >= MAX_TRACKS) break;
                const line = lines[li];
                const mTier = /^\s*#templateLevel\s+(\S+)/i.exec(line);
                if (mTier) {
                    currentTier = mTier[1].toUpperCase();
                    continue;
                }
                if (/^\s*newPatch\b/i.test(line)) {
                    patchCounter++;
                    continue;
                }
                const mInc = /^\s*#include\s+("[^"]+"|[^\s;#]+)/i.exec(line);
                if (mInc) {
                    if (hasHighTier && (currentTier === "MEDIUM" || currentTier === "LOW")) continue;
                    const incRaw = mInc[1].replace(/^"|"$/g, "").trim();
                    const incEntry = resolveVfsScriptEntry(state.symbols, curSscPath, incRaw, lvlDir, false);
                    if (incEntry) {
                        const vk = (incEntry.rfaPath ? `${incEntry.rfaPath}::${incEntry.rfaMember}` : incEntry.absPath || incRaw).toLowerCase();
                        if (!seenSscFiles.has(vk)) {
                            seenSscFiles.add(vk);
                            try {
                                const buf = await readAssetBinaryBytes(incEntry);
                                if (buf && buf.length > 0) {
                                    const nextPath = incEntry.rfaMember || incEntry.relKey || incEntry.absPath || incRaw;
                                    await walkSscText(buf.toString("utf8"), nextPath, false, depth + 1);
                                }
                            } catch (_e) { /* skip unreadable include */ }
                        }
                    }
                    continue;
                }
                if (!/^\s*load\s+/i.test(line)) continue;
                const hit = findSscWavAsset(state.symbols, line, null, curSscPath, lvlDir);
                if (!hit || !hit.matches || hit.matches.length === 0) continue;
                const grpLabel = (patchCounter >= 0 ? `Patch #${patchCounter}` : "Sounds") +
                    (!isRootDoc ? ` · ${fileLabel}` : "");
                for (const m of hit.matches) {
                    if (playlist.length >= MAX_TRACKS) break;
                    const tk = `${(m.rfaPath || "").toLowerCase()}|${(m.rfaMember || m.absPath || m.relPath).toLowerCase()}`;
                    if (seenTrackKey.has(tk)) {
                        if (activeIndex < 0 && isRootDoc && li === clickedLine) {
                            const existingIdx = playlist.findIndex((p) => p._tk === tk);
                            if (existingIdx >= 0) activeIndex = existingIdx;
                        }
                        continue;
                    }
                    seenTrackKey.add(tk);
                    const baseFile = path.posix.basename(String(m.rfaMember || m.relPath || m.absPath || hit.fileName).replace(/\\/g, "/"));
                    const idx = playlist.length;
                    if (activeIndex < 0) {
                        if (isRootDoc && clickedLine >= 0 && li === clickedLine) {
                            activeIndex = idx;
                        } else if (clickedLine < 0 && clickedRelLow && m.relPath.toLowerCase() === clickedRelLow) {
                            activeIndex = idx;
                        }
                    }
                    playlist.push({
                        _tk: tk,
                        fileName: baseFile,
                        label: baseFile,
                        group: grpLabel,
                        lang: m.lang || "",
                        rawPath: hit.rawPath,
                        rfaPath: m.rfaPath || "",
                        rfaMember: m.rfaMember || "",
                        absPath: m.absPath || "",
                        relPath: m.relPath || hit.rawPath,
                        layer: m.layer || "",
                        isLevelFolder: m.layer === "LEVEL" && Boolean(curLvl),
                        levelName: curLvl || "",
                        modName: state.activeMod || "bf1942"
                    });
                }
            }
        };

        await walkSscText(document.getText(), curPath, true, 0);
        const cleanList = playlist.map(({ _tk, ...rest }) => rest);
        return { playlist: cleanList, activeIndex: Math.max(0, activeIndex), sscTitle };
    }

    const subCmdPreviewAsset = vscode.commands.registerCommand("bf1942.previewAsset", async (arg) => {
        if (!arg || typeof arg !== "object") return;
        let enriched = arg;
        if ((arg.kind === "audio" || String(arg.relPath || arg.rfaMember || arg.absPath || "").toLowerCase().endsWith(".wav")) && arg.sscDocUri && !Array.isArray(arg.playlist)) {
            const matchDoc = (vscode.workspace.textDocuments || []).find((d) => d && d.uri && d.uri.toString() === arg.sscDocUri)
                || (vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null);
            if (matchDoc) {
                const pl = await collectSscPlaylistForDocument(matchDoc, arg);
                if (pl.playlist.length > 0) {
                    enriched = {
                        ...arg,
                        playlist: pl.playlist,
                        activeIndex: pl.activeIndex,
                        sscTitle: pl.sscTitle
                    };
                }
            }
        }
        await mediaPreview.openPreview(enriched);
    });

    const subCmdPreviewSscSounds = vscode.commands.registerCommand("bf1942.previewSscSounds", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor || !editor.document) return;
        if (!state.symbols) {
            await runCheck(editor.document, { silent: true });
        }
        const pl = await collectSscPlaylistForDocument(editor.document, { clickedLine: editor.selection ? editor.selection.active.line : -1 });
        if (!pl.playlist || pl.playlist.length === 0) {
            vscode.window.showInformationMessage("No playable .wav files found in this .ssc script (check if sound.rfa is indexed).");
            return;
        }
        const first = pl.playlist[pl.activeIndex] || pl.playlist[0];
        await mediaPreview.openPreview({
            kind: "audio",
            ...first,
            playlist: pl.playlist,
            activeIndex: pl.activeIndex,
            sscTitle: pl.sscTitle
        });
    });

    function isPreviewableImagePath(p) {
        return /\.(?:dds|tga|bmp|png)$/i.test(String(p || ""));
    }

    function isPreviewableAudioPath(p) {
        return /\.wav$/i.test(String(p || ""));
    }

    function isPreviewableMeshPath(p) {
        return /\.sm$/i.test(String(p || ""));
    }

    function formatHoverThumbSection(thumb) {
        if (!thumb || !thumb.pngBase64) return "";
        const w = Math.min(180, Math.max(24, thumb.width || 128));
        const mipText = thumb.mipCount > 1 ? ` · ${thumb.mipCount} mips` : "";
        const alphaText = thumb.hasAlpha ? " · Alpha" : "";
        return `\n\n<img src="data:image/png;base64,${thumb.pngBase64}" width="${w}" />\n\n*${thumb.origWidth}&times;${thumb.origHeight} · ${thumb.format}${mipText}${alphaText}*`;
    }

    context.subscriptions.push(
        diagnosticCollection, outputChannel, statusBarItem, rfaChangeEmitter, rfaDecoEmitter, codeLensChangeEmitter, contextChangeEmitter, modFilesChangeEmitter, auditDiagnosticsChangeEmitter,
        { dispose: disposeModFileWatcher },
        { dispose: disposeValidatorWorkers },
        { dispose: () => { if (rfaDecoTimer) { clearTimeout(rfaDecoTimer); rfaDecoTimer = null; } } },
        subRfaProvider, subRfaDiagWatcher, subRfaAuditDecoSync, subRfaDecorationProvider, subFileCallerCodeLens, subConfigSerializer, subAuditSerializer,
        subCmdConfig, subCmdMod, subCmdCheck, subCmdClear, subCmdAudit, subCmdValidateMod, subCmdFilterProblems, subCmdFilterProblemsFile, subCmdOpenAuditReport, subCmdOpenAuditActiveFile, subCmdClearProblemsScope, subCmdClearAudit, subCmdBrowse, subCmdInspectEntity, subCmdAssembleEntity, subCmdFindTemplateUsages, subCmdDiffAgainstBase, subCmdTraceTemplate, subCmdExportBundle, subCmdMaterialMatrix, subCmdLevelMap, subCmdShowCallers, subCmdOpenEnclosingVfs,
        subCmdOpenRfaLink, subCmdShowSymbolRefs, subCmdRevealAsset, subCmdPreviewAsset, subCmdPreviewSscSounds, subSmCustomEditor, subTextureCustomEditor, subRawCustomEditor, subMdRfaLinks,
        subActiveEditor, subVisibleEditors, subSave, subCfgChange, subWorkspaceFolders
    );

    function initializeWorkspaceContext() {
        const activeDoc = vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document : null;
        const override = getWorkspaceDevEnvOverride();
        let activeDocCanDriveInit = Boolean(activeDoc && isBfDocument(activeDoc));
        if (activeDocCanDriveInit && activeDoc.uri.scheme === RFA_URI_SCHEME) {
            const parsed = parseRfaUri(activeDoc.uri);
            const rfaInfo = parsed && parsed.rfaPath ? detectModFromRfaPath(parsed.rfaPath) : null;
            if (!rfaInfo || !shouldRfaTabSwitchContext(override, rfaInfo.modName)) {
                activeDocCanDriveInit = false;
            }
        } else if (activeDocCanDriveInit && activeDoc.uri.scheme === "file" && override && override.mode === "installed-mod") {
            activeDocCanDriveInit = false;
        }
        if (activeDocCanDriveInit) {
            state.initialized = true;
            handleActiveDocument(activeDoc);
            return;
        }
        const saved = loadLastSession();
        const devCtx = resolveDevContextForDoc(null);
        if (devCtx.mode === "installed-mod" && devCtx.installedModName) {
            state.activeMod = devCtx.installedModName;
            state.currentModRoot = null;
            state.currentLevelDir = null;
            state.currentLevelName = null;
            state.currentLevelRfa = null;
            state.initialized = true;
            updateStatusBar();
            const wantedKey = buildNormalizedSymbolsKey({ modName: state.activeMod });
            if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                runCheck(null, { silent: true, forceSymbolsMod: state.activeMod });
            }
        } else if (devCtx.modRootInfo) {
            state.activeMod = devCtx.modRootInfo.modName;
            state.currentModRoot = devCtx.modRootInfo.modRoot;
            rememberRecentModRoot(devCtx.modRootInfo.modRoot, devCtx.modRootInfo.modName).catch(() => {});
            // Restore last-opened level inside this unpacked mod root if still valid
            const savedLvlValid = Boolean(
                saved &&
                saved.currentLevelDir &&
                path.resolve(saved.currentLevelDir).toLowerCase().startsWith(path.resolve(devCtx.modRootInfo.modRoot).toLowerCase() + path.sep)
            );
            state.currentLevelDir = savedLvlValid ? saved.currentLevelDir : null;
            state.currentLevelName = savedLvlValid ? (saved.currentLevelName || path.basename(saved.currentLevelDir)) : null;
            state.currentLevelRfa = null;
            state.initialized = true;
            updateStatusBar();
            const wantedKey = buildNormalizedSymbolsKey({
                modRoot: devCtx.modRootInfo.modRoot,
                modName: devCtx.modRootInfo.modName,
                levelDir: state.currentLevelDir || ""
            });
            if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                runCheck(null, { silent: true, modRootPath: devCtx.modRootInfo.modRoot, modName: devCtx.modRootInfo.modName, levelDir: state.currentLevelDir || undefined });
            }
        } else if (devCtx.levelInfo) {
            state.activeMod = getModForLevel(devCtx.levelInfo.levelDir);
            state.currentModRoot = null;
            state.currentLevelDir = devCtx.levelInfo.levelDir;
            state.currentLevelName = devCtx.levelInfo.levelName;
            state.currentLevelRfa = null;
            state.initialized = true;
            updateStatusBar();
            const wantedKey = buildNormalizedSymbolsKey({ modName: state.activeMod, levelDir: devCtx.levelInfo.levelDir });
            if (state.symbolsKey !== wantedKey && state.inFlightSymbolsKey !== wantedKey) {
                runCheck(null, { silent: true, levelDir: devCtx.levelInfo.levelDir });
            }
        } else if (saved) {
            // Restore last selected mod / unpacked mod root / level across IDE restarts
            state.activeMod = saved.activeMod || "bf1942";
            state.currentModRoot = saved.currentModRoot || null;
            state.currentLevelDir = saved.currentLevelDir || null;
            state.currentLevelName = saved.currentLevelName || null;
            state.currentLevelRfa = saved.currentLevelRfa || null;
            state.initialized = true;
            updateStatusBar();
            if (state.currentLevelRfa || (state.currentLevelName && !state.currentLevelDir && !state.currentModRoot)) {
                runCheck(null, {
                    silent: true,
                    levelName: state.currentLevelName,
                    levelRfaPath: state.currentLevelRfa || undefined,
                    forceSymbolsMod: state.activeMod
                });
            } else if (state.currentModRoot || state.currentLevelDir || getEffectiveConfig().gameInstallPath) {
                runCheck(null, {
                    silent: true,
                    modName: state.activeMod,
                    modRootPath: state.currentModRoot || undefined,
                    levelDir: state.currentLevelDir || undefined
                });
            }
        } else {
            state.initialized = true;
            updateStatusBar();
        }
    }

    // Initialize for already-open editor OR opened BF1942 mod/level workspace folder on activation
    syncAuditProblemsContext();
    initializeWorkspaceContext();

    return {
        onDidChangeContext: contextChangeEmitter.event,
        onDidChangeModFiles: modFilesChangeEmitter.event,
        onDidChangeAuditDiagnostics: auditDiagnosticsChangeEmitter.event,
        readAssetBytes: readAssetBinaryBytes,
        getToolbarState,
        isModValidationStale: () => Boolean(state.modValidationStale),
        getCurrentLevelName: () => state.currentLevelName,
        getCurrentLevelRfa: () => state.currentLevelRfa,
        setActiveLevel: (info) => {
            if (!info || typeof info !== "object") return;
            state.currentLevelDir = info.levelDir ? path.resolve(info.levelDir) : null;
            state.currentLevelName = info.levelName || (state.currentLevelDir ? path.basename(state.currentLevelDir) : null);
            state.currentLevelRfa = info.levelRfa ? path.resolve(info.levelRfa) : null;
            persistLastSession();
            updateStatusBar();
        },
        getProblemsScope: () => state.problemsScope,
        getAllModDiagnostics: () => state.allModDiagnostics,
        filterProblemsToLevel: filterProblemsToLevelCommand,
        filterProblemsToTarget: filterProblemsToTargetCommand,
        openAuditForTarget: openAuditReportForTargetCommand,
        clearProblemsScope: clearProblemsScopeCommand,
        getSymbols: () => state.symbols,
        async ensureSymbolsForDocument(document, token) {
            if (!document) return;
            if (document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                const rfaInfo = parsed && parsed.rfaPath ? detectModFromRfaPath(parsed.rfaPath) : null;
                if (rfaInfo && shouldRfaTabSwitchContext(getWorkspaceDevEnvOverride(), rfaInfo.modName)) {
                    const baseLevelName = rfaInfo.isLevelRfa ? stripRfaPatchSuffix(parsed.rfaPath) : "";
                    const wantedKey = buildNormalizedSymbolsKey({
                        modName: rfaInfo.modName,
                        levelName: rfaInfo.isLevelRfa ? baseLevelName : ""
                    });
                    const alreadyLoaded = Boolean(
                        state.symbols &&
                        (state.symbolsKey === wantedKey ||
                            (!rfaInfo.isLevelRfa && !state.currentModRoot && String(state.activeMod || "").toLowerCase() === rfaInfo.modName.toLowerCase()))
                    );
                    if (!alreadyLoaded && state.inFlightSymbolsKey !== wantedKey && !state.pendingCheckPromise) {
                        await handleActiveDocument(document);
                    }
                }
            }
            const pending = state.pendingCheckPromise;
            if (!pending) return;
            await new Promise((resolve) => {
                let done = false;
                let cancelDisp = null;
                const finish = () => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    if (cancelDisp) cancelDisp.dispose();
                    resolve();
                };
                const timer = setTimeout(finish, 15000);
                if (token) {
                    if (token.isCancellationRequested) {
                        finish();
                        return;
                    }
                    if (typeof token.onCancellationRequested === "function") {
                        cancelDisp = token.onCancellationRequested(finish);
                    }
                }
                Promise.resolve(pending).then(finish, finish);
            });
        },
        getCurrentLevelDir: () => state.currentLevelDir,
        lookupExternalType: (kind, name) => lookupExternalTemplateType(state.symbols, kind, name),
        getExternalDefinitions(lineText, charIndex, currentDoc) {
            const hit = findExternalSymbolLocations(state.symbols, lineText, charIndex);
            if (!hit) return [];
            const curFs = (currentDoc && currentDoc.uri.scheme === "file") ? path.resolve(currentDoc.uri.fsPath).toLowerCase() : "";
            const curRfa = (currentDoc && currentDoc.uri.scheme === RFA_URI_SCHEME) ? parseRfaUri(currentDoc.uri) : null;
            const curLine = currentDoc ? (currentDoc._cursorLine || -1) : -1;

            const curRfaPathNorm = (curRfa && curRfa.rfaPath) ? path.resolve(curRfa.rfaPath).toLowerCase() : "";
            const curRfaMemberNorm = (curRfa && curRfa.rfaMember) ? curRfa.rfaMember.replace(/\\/g, "/").toLowerCase() : "";

            const isSelf = (loc) => {
                if (curFs && loc.absPath && path.resolve(loc.absPath).toLowerCase() === curFs && loc.line === curLine) {
                    return true;
                }
                if (
                    curRfaPathNorm &&
                    loc.rfaPath &&
                    path.resolve(loc.rfaPath).toLowerCase() === curRfaPathNorm &&
                    String(loc.rfaMember || "").replace(/\\/g, "/").toLowerCase() === curRfaMemberNorm &&
                    loc.line === curLine
                ) {
                    return true;
                }
                return false;
            };

            // If other layer definitions exist (e.g. level override over mod/base .rfa), jump straight to them.
            const otherDefs = hit.locs.filter((loc) => !isSelf(loc));
            if (otherDefs.length > 0) {
                return otherDefs.map(locationToVsCodeLocation).filter(Boolean);
            }
            // If standing on the sole definition itself, return the exact token range on this line
            // so VS Code sees range.contains(position) === true and triggers Go-to-References!
            if (hit.locs.length > 0) {
                return hit.locs.map((loc) => {
                    const vloc = locationToVsCodeLocation(loc);
                    if (vloc && isSelf(loc) && typeof hit.start === "number" && typeof hit.end === "number") {
                        const ln = Math.max(0, (loc.line || 1) - 1);
                        return new vscode.Location(vloc.uri, new vscode.Range(ln, hit.start, ln, hit.end));
                    }
                    return vloc;
                }).filter(Boolean);
            }
            return [];
        },
        getExternalReferences(lineText, charIndex, includeDeclaration = true) {
            const hit = findExternalSymbolLocations(state.symbols, lineText, charIndex);
            if (!hit) return [];
            const combined = [];
            const seen = new Set();
            const pushLoc = (loc) => {
                const vloc = locationToVsCodeLocation(loc);
                if (!vloc) return;
                const k = `${vloc.uri.toString()}::${vloc.range.start.line}`;
                if (!seen.has(k)) {
                    seen.add(k);
                    combined.push(vloc);
                }
            };
            for (const ref of hit.refs || []) pushLoc(ref);
            if (includeDeclaration) {
                for (const loc of hit.locs || []) pushLoc(loc);
            } else {
                // Also include active override blocks as references
                for (const loc of hit.locs || []) {
                    if (loc.action === "active") pushLoc(loc);
                }
            }
            return combined;
        },
        getExternalCompletions(linePrefix, currentDocLines = null) {
            return resolveExternalSymbolCompletions(state.symbols, linePrefix, 120, currentDocLines);
        },
        execTool,
        getEffectiveConfig,
        outputChannel,
        getActiveMod: () => state.activeMod,
        getCurrentModRoot: () => state.currentModRoot,
        getCurrentLevelName: () => state.currentLevelName,
        getCurrentLevelDir: () => state.currentLevelDir,
        buildCliArgs: (cfg, modName, modRootPath = null) => buildCommonCliArgs(cfg, modName, modRootPath),
        listLevelsInMod: (modFolder) => {
            const cfg = getEffectiveConfig();
            return cfg.gameInstallPath ? listLevelsInModFast(cfg.gameInstallPath, modFolder) : [];
        },
        invalidateAfterPack: () => {
            rfaArchive.invalidateRfaCache();
            state.rfaContentCache.clear();
            state.symbolsMemoryCache.clear();
            state.symbolsKey = "";
            updateStatusBar();
        },
        attachPackerHooks: (hooks) => {
            packerHooks = hooks || null;
            updateStatusBar();
        },
        listInstalledMods: () => {
            const cfg = getEffectiveConfig();
            return cfg.gameInstallPath ? listInstalledModsFast(cfg.gameInstallPath) : [];
        },
        async openRfaMember(rfaPath, rfaMember, layer = "RFA") {
            const uri = vscode.Uri.from(buildRfaUriComponents(rfaPath, rfaMember, layer));
            const doc = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(doc, { preview: false });
        },
        rememberRfaEntries(rfaPath, entries, layer = "RFA") {
            if (!rfaPath || !Array.isArray(entries)) return;
            const key = path.resolve(rfaPath).toLowerCase();
            const map = new Map();
            for (const e of entries) {
                const rawMember = String((e && (e.path || e.member)) || "");
                if (!rawMember) continue;
                const norm = rawMember.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
                const stripped = norm.replace(/^bf1942\/levels\/[^/]+\//i, "");
                const winPath = (e && e.winner_rfa_path) ? e.winner_rfa_path : rfaPath;
                const winLayer = (e && e.winner_rfa) ? path.basename(e.winner_rfa, ".rfa") : layer;
                const rec = { rfaPath: winPath, rfaMember: rawMember, layer: winLayer };
                map.set(norm, rec);
                if (stripped && stripped !== norm) map.set(stripped, rec);
            }
            state.inspectedRfaFiles.set(key, map);
        },
        async checkLevelRfa(rfaPath) {
            const rfaInfo = detectModFromRfaPath(rfaPath);
            return runCheck(null, {
                silent: false,
                levelName: rfaInfo && rfaInfo.isLevelRfa ? stripRfaPatchSuffix(rfaPath) : undefined,
                levelRfaPath: rfaPath,
                forceSymbolsMod: rfaInfo ? rfaInfo.modName : undefined
            });
        },
        async getExternalHover(lineText, charIndex) {
            // 1. MaterialManager / ObjectTemplate numeric material ID hover card (Game.rfa)
            const matTok = parseMaterialIdHoverToken(lineText, charIndex);
            if (matTok) {
                const matIdx = await getMaterialHoverIndex();
                if (matIdx && matIdx.byId.size > 0) {
                    const mat = matIdx.byId.get(matTok.matId);
                    const openArg = encodeURIComponent(JSON.stringify({ matId: matTok.matId }));
                    const openCmd = `[$(table) Open #${matTok.matId} in Material Explorer](command:bf1942.openMaterialMatrix?${openArg})`;
                    if (mat) {
                        const layerLbl = mat.layer === "DISK" ? `${matIdx.modName} · Unpacked` : (mat.layer || "Game.rfa");
                        const title = `**Material #${mat.id}${mat.name ? ` — \`${mat.name}\`` : ""}** (${matTok.role})`;
                        const metaParts = [];
                        if (mat.category) metaParts.push(`Category: **${mat.category}**`);
                        metaParts.push(`Layer: \`${layerLbl}\``);
                        const statParts = [];
                        if (Number.isFinite(mat.damage) && mat.damage !== 0) statParts.push(`Base Damage: \`${mat.damage}\``);
                        if (Number.isFinite(mat.friction)) statParts.push(`Friction: \`${mat.friction}\``);
                        if (Number.isFinite(mat.elasticity)) statParts.push(`Elasticity: \`${mat.elasticity}\``);
                        if (Number.isFinite(mat.resistance)) statParts.push(`Resistance: \`${mat.resistance}\``);
                        if (Number.isInteger(mat.attGroup) && mat.attGroup !== mat.id) statParts.push(`AttGroup: \`#${mat.attGroup}\``);
                        if (Number.isInteger(mat.defGroup) && mat.defGroup !== mat.id) statParts.push(`DefGroup: \`#${mat.defGroup}\``);
                        const bodyLines = [
                            title,
                            metaParts.join(" · "),
                            statParts.length > 0 ? statParts.join(" · ") : null,
                            mat.sourceFile ? `Defined in \`${mat.sourceFile}:${mat.sourceLine || 1}\`` : null,
                            openCmd
                        ].filter(Boolean);
                        return {
                            markdown: bodyLines.join("\n\n"),
                            trusted: true,
                            start: matTok.start,
                            end: matTok.end
                        };
                    }
                    const isGroupOnly = matIdx.attIds.has(matTok.matId) || matIdx.defIds.has(matTok.matId);
                    if (isGroupOnly) {
                        return {
                            markdown: `**Material Group #${matTok.matId}** (${matTok.role})\n\nShared attacker/defender group referenced by \`MaterialManager.materialAttGroup\` / \`materialDefGroup\`.\n\n${openCmd}`,
                            trusted: true,
                            start: matTok.start,
                            end: matTok.end
                        };
                    }
                    return {
                        markdown: `**⚠ Material #${matTok.matId} — Undefined in Game.rfa** (${matTok.role})\n\nNot registered by any \`MaterialManager.material\` / group in the active \`${matIdx.modName}\` + vanilla cascade.\n\n[$(table) Open Material Explorer](command:bf1942.openMaterialMatrix)`,
                        trusted: true,
                        start: matTok.start,
                        end: matTok.end
                    };
                }
            }

            const hit = findExternalSymbolLocations(state.symbols, lineText, charIndex);
            if (hit && hit.locs && hit.locs.length > 0) {
                return buildSymbolHoverMarkdown(hit);
            }
            const cfg = getEffectiveConfig();
            const assetCtx = {
                gameInstallPath: cfg.gameInstallPath,
                activeMod: state.activeMod,
                currentModRoot: state.currentModRoot
            };
            const asset = findExternalAssetLocation(state.symbols, lineText, charIndex, assetCtx)
                || findLooseMusicAsset(lineText, charIndex, cfg.gameInstallPath, state.activeMod, state.currentModRoot);
            if (asset) {
                const title = asset.isBinkVideo
                    ? `**BF1942 Bink Video Texture (.bik)** — \`${asset.relPath}\``
                    : `**BF1942 ${asset.kind.toUpperCase()} Asset** — \`${asset.relPath}\``;
                const assetPathHint = asset.rfaMember || asset.absPath || asset.relPath || "";
                const canImg = !asset.isBinkVideo && isPreviewableImagePath(assetPathHint);
                const canWav = isPreviewableAudioPath(assetPathHint);
                const canMesh = isPreviewableMeshPath(assetPathHint);
                const previewPayload = {
                    kind: canMesh ? "mesh" : (canWav ? "audio" : "image"),
                    rfaPath: asset.rfaPath || "",
                    rfaMember: asset.rfaMember || "",
                    absPath: asset.absPath || "",
                    relPath: asset.relPath || "",
                    layer: asset.layer || "",
                    isLevelFolder: asset.layer === "LEVEL" && Boolean(state.currentLevelName),
                    levelName: state.currentLevelName || "",
                    modName: state.activeMod || "bf1942"
                };
                const previewArg = encodeURIComponent(JSON.stringify(previewPayload));
                let thumbMd = "";
                if (canImg) {
                    const thumb = await mediaPreview.getImageHoverThumbnail(previewPayload);
                    thumbMd = formatHoverThumbSection(thumb);
                }
                const rs = asset.companionRs || null;
                const rsOpenArg = rs
                    ? encodeURIComponent(JSON.stringify({
                        rfaPath: rs.rfaPath || "",
                        rfaMember: rs.rfaMember || "",
                        absPath: rs.absPath || "",
                        layer: rs.layer || "RFA",
                        line: 1
                    }))
                    : "";
                const rsLine = rs
                    ? (rs.absPath
                        ? `\n- **Shader (.rs) [${rs.layer}]** \`${rs.absPath}\``
                        : `\n- **Shader (.rs) [${rs.layer}]** ${path.basename(rs.rfaPath)} :: \`${rs.rfaMember}\``)
                    : "";
                if (asset.absPath) {
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", absPath: asset.absPath }));
                    let extraNote = "";
                    if (asset.isBinkVideo) {
                        extraNote = asset.isMusicPathBlocked
                            ? "\n\n> **Warning:** Path contains `music/` — `TextureHandlerBink` treats `music/` paths as audio-only and will not create a render texture."
                            : "\n\n*Streamed directly from disk via `TextureHandlerBink` (must remain loose outside `.rfa`).*";
                    }
                    const actions = [];
                    if (canMesh) actions.push(`[Preview 3D Mesh (.sm)](command:bf1942.previewAsset?${previewArg})`);
                    if (rs) actions.push(`[Open Shader (.rs)](command:bf1942.openRfaLink?${rsOpenArg})`);
                    if (canImg) actions.push(`[Preview Full Image](command:bf1942.previewAsset?${previewArg})`);
                    else if (canWav) actions.push(`[▶ Play Sound](command:bf1942.previewAsset?${previewArg})`);
                    actions.push(`[Reveal in File Explorer](command:bf1942.revealAsset?${revealArg})`);
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[${asset.layer}]** \`${asset.absPath}\`${rsLine}${extraNote}\n\n${actions.join(" · ")}`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd)
                    };
                }
                if (asset.rfaPath) {
                    const baseFilter = path.posix.basename(asset.relPath).toLowerCase();
                    const locatePrefix = rs ? baseFilter.replace(/\.(?:sm|tm)$/i, ".") : baseFilter;
                    const locateArg = encodeURIComponent(JSON.stringify({
                        rawPath: asset.relPath,
                        filterPrefix: locatePrefix,
                        isLevelFolder: asset.layer === "LEVEL" && Boolean(state.currentLevelName),
                        levelName: state.currentLevelName || "",
                        modName: state.activeMod || "bf1942",
                        rfaPath: asset.rfaPath,
                        absDir: ""
                    }));
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", rfaPath: asset.rfaPath }));
                    const actions = [];
                    if (canMesh) actions.push(`[Preview 3D Mesh (.sm)](command:bf1942.previewAsset?${previewArg})`);
                    if (rs) actions.push(`[Open Shader (.rs)](command:bf1942.openRfaLink?${rsOpenArg})`);
                    if (canImg) actions.push(`[Preview Full Image](command:bf1942.previewAsset?${previewArg})`);
                    else if (canWav) actions.push(`[▶ Play Sound](command:bf1942.previewAsset?${previewArg})`);
                    actions.push(`[${rs ? "Locate .sm + .rs in RFA Inspector" : "Locate in RFA Inspector"}](command:bf1942.openVfsFolder?${locateArg})`);
                    actions.push(`[Reveal .rfa in Explorer](command:bf1942.revealAsset?${revealArg})`);
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[${asset.layer}]** ${path.basename(asset.rfaPath)} :: \`${asset.rfaMember}\`${rsLine}\n\n${actions.join(" · ")}`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd)
                    };
                }
            }
            const folderInfo = findVfsFolderOrPrefix(state.symbols, lineText, charIndex, {
                currentLevelName: state.currentLevelName,
                currentLevelDir: state.currentLevelDir,
                gameInstallPath: cfg.gameInstallPath
            });
            if (folderInfo) {
                const unit = folderInfo.unit || "file";
                const countLabel = folderInfo.kind === "modFolder"
                    ? `${folderInfo.archiveCount || 0} archive(s), ${folderInfo.levelRfaCount || 0} level(s)`
                    : `${folderInfo.count} ${unit}${folderInfo.count === 1 ? "" : "s"}`;
                const header = `**${folderInfo.label}** — \`${folderInfo.rawPath}\` (**${countLabel}**)`;
                const openPayload = {
                    rawPath: folderInfo.rawPath,
                    filterPrefix: folderInfo.filterPrefix,
                    isLevelFolder: folderInfo.isLevelFolder,
                    levelName: folderInfo.targetLevelName || state.currentLevelName || "",
                    modName: state.activeMod || "bf1942",
                    rfaPath: folderInfo.primaryRfaPath || "",
                    absDir: folderInfo.primaryAbsDir || ""
                };
                const openArg = encodeURIComponent(JSON.stringify(openPayload));
                if (folderInfo.kind === "modFolder") {
                    if (folderInfo.primaryAbsDir) {
                        return {
                            markdown: `${header}\n\n- \`${folderInfo.primaryAbsDir}\`\n\n[Reveal Mod Folder in Explorer](command:bf1942.openVfsFolder?${openArg}) · *Ctrl+Click path to reveal*`,
                            trusted: true
                        };
                    }
                    return {
                        markdown: `${header}\n\nMod folder not found under configured BF1942 install path.`,
                        trusted: true
                    };
                }
                if (folderInfo.count > 0) {
                    const srcLines = folderInfo.sources.slice(0, 5).map((s) => {
                        const where = s.rfaPath ? path.basename(s.rfaPath) : `\`${s.absDir}\``;
                        return `- **[${s.layer}]** ${where} (${s.count} ${unit}${s.count === 1 ? "" : "s"})`;
                    });
                    const actionLabel = openPayload.absDir
                        ? `[Reveal Folder in Explorer](command:bf1942.openVfsFolder?${openArg})`
                        : `[Browse in VFS Inspector](command:bf1942.openVfsFolder?${openArg})`;
                    return {
                        markdown: `${header}\n\n${srcLines.join("\n")}\n\n${actionLabel} · *Ctrl+Click path to jump directly*`,
                        trusted: true
                    };
                }
                const note = folderInfo.isKnownTheater
                    ? "0 textures found in active VFS — falls back to default `Texture/` (normal on vanilla maps unless a mod adds overrides here)."
                    : `0 ${unit}s found in active VFS — folder/prefix is empty or does not exist.`;
                return {
                    markdown: `${header}\n\n${note}`,
                    trusted: true
                };
            }
            return null;
        },
        async getSscExternalHover(document, lineText, charIndex) {
            let curPath = "";
            let lvlDir = state.currentLevelDir || "";
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === "file") {
                curPath = document.uri.fsPath;
                const det = detectLevelRoot(curPath);
                if (det) {
                    lvlDir = det.levelDir;
                    curLvl = det.levelName;
                }
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed) {
                    curPath = parsed.rfaMember;
                    if (parsed.rfaPath) {
                        const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                        if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                    }
                }
                lvlDir = "";
            }
            const info = findSscWavAsset(state.symbols, lineText, charIndex, curPath, lvlDir);
            if (!info) return null;
            const title = `**BF1942 WAV Asset** — \`${info.rawPath}\``;
            if (info.matches.length > 0) {
                const lines = info.matches.slice(0, 6).map((m) => {
                    if (m.absPath) return `- **[${m.layer}]** \`${m.absPath}\``;
                    return `- **[${m.layer}]** ${path.basename(m.rfaPath)} :: \`${m.rfaMember}\``;
                });
                const first = info.matches[0];
                const previewArg = encodeURIComponent(JSON.stringify({
                    kind: "audio",
                    rfaPath: first.rfaPath || "",
                    rfaMember: first.rfaMember || "",
                    absPath: first.absPath || "",
                    relPath: first.relPath || info.rawPath,
                    layer: first.layer || "",
                    isLevelFolder: first.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942",
                    sscDocUri: document && document.uri ? document.uri.toString() : ""
                }));
                let actions = "";
                if (first.absPath) {
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", absPath: first.absPath }));
                    actions = `[▶ Play Sound](command:bf1942.previewAsset?${previewArg}) · [Reveal in File Explorer](command:bf1942.revealAsset?${revealArg})`;
                } else if (first.rfaPath) {
                    const filterArg = encodeURIComponent(JSON.stringify({
                        rawPath: info.rawPath,
                        filterPrefix: info.fileName.toLowerCase(),
                        isLevelFolder: first.layer === "LEVEL" && Boolean(curLvl),
                        levelName: curLvl || "",
                        modName: state.activeMod || "bf1942",
                        rfaPath: first.rfaPath,
                        absDir: ""
                    }));
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", rfaPath: first.rfaPath }));
                    actions = `[▶ Play Sound](command:bf1942.previewAsset?${previewArg}) · [Locate in RFA Inspector](command:bf1942.openVfsFolder?${filterArg}) · [Reveal .rfa in Explorer](command:bf1942.revealAsset?${revealArg})`;
                }
                return {
                    markdown: `${title}\n\n${lines.join("\n")}${actions ? `\n\n${actions}` : ""}`,
                    trusted: true,
                    start: info.start,
                    end: info.end
                };
            }
            if (info.hasSymbols) {
                return {
                    markdown: `${title}\n\nNot found in active VFS (checked \`44khz\` / \`22khz\` / \`11khz\` and relative paths).`,
                    trusted: false,
                    start: info.start,
                    end: info.end
                };
            }
            return null;
        },
        async getRsExternalHover(document, lineText, charIndex) {
            const cfg = getEffectiveConfig();
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed && parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                }
            }
            const info = findRsTextureAsset(state.symbols, lineText, charIndex, curLvl, {
                gameInstallPath: cfg.gameInstallPath,
                activeMod: state.activeMod,
                currentModRoot: state.currentModRoot
            });
            if (!info) return null;
            if (info.isDynamicParam) {
                return {
                    markdown: "**Dynamic Shader Texture (`envmap`)**\n\nBound at runtime via `ShaderManager.setTextureParam envmap <path.rcm>` in the level's `Init.con`.",
                    trusted: false,
                    start: info.start,
                    end: info.end
                };
            }
            const title = info.isBinkVideo
                ? `**BF1942 Bink Video Texture (.bik)** — \`${info.rawPath}\``
                : `**BF1942 Shader Texture** — \`${info.rawPath}\``;
            if (info.asset) {
                const a = info.asset;
                const canImg = !info.isBinkVideo && isPreviewableImagePath(a.rfaMember || a.absPath || a.relPath);
                const previewPayload = {
                    kind: "image",
                    rfaPath: a.rfaPath || "",
                    rfaMember: a.rfaMember || "",
                    absPath: a.absPath || "",
                    relPath: a.relPath || info.rawPath,
                    layer: a.layer || "",
                    isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942"
                };
                const previewArg = encodeURIComponent(JSON.stringify(previewPayload));
                let thumbMd = "";
                if (canImg) {
                    const thumb = await mediaPreview.getImageHoverThumbnail(previewPayload);
                    thumbMd = formatHoverThumbSection(thumb);
                }
                if (a.absPath) {
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", absPath: a.absPath }));
                    let extraNote = "";
                    if (info.isBinkVideo) {
                        extraNote = info.isMusicPathBlocked
                            ? "\n\n> **Warning:** Path contains `music/` — `TextureHandlerBink` treats `music/` paths as audio-only and will not create a render texture."
                            : "\n\n*Streamed directly from disk via `TextureHandlerBink` (must remain loose outside `.rfa`).*";
                    }
                    const actions = [];
                    if (canImg) actions.push(`[Preview Full Image](command:bf1942.previewAsset?${previewArg})`);
                    actions.push(`[Reveal in File Explorer](command:bf1942.revealAsset?${revealArg})`);
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[${a.layer}]** \`${a.absPath}\`${extraNote}\n\n${actions.join(" · ")}`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd),
                        start: info.start,
                        end: info.end
                    };
                }
                if (a.rfaPath) {
                    const filterArg = encodeURIComponent(JSON.stringify({
                        rawPath: info.rawPath,
                        filterPrefix: path.posix.basename(a.relPath).toLowerCase(),
                        isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                        levelName: curLvl || "",
                        modName: state.activeMod || "bf1942",
                        rfaPath: a.rfaPath,
                        absDir: ""
                    }));
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", rfaPath: a.rfaPath }));
                    const actions = [];
                    if (canImg) actions.push(`[Preview Full Image](command:bf1942.previewAsset?${previewArg})`);
                    actions.push(`[Locate in RFA Inspector](command:bf1942.openVfsFolder?${filterArg})`);
                    actions.push(`[Reveal .rfa in Explorer](command:bf1942.revealAsset?${revealArg})`);
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[${a.layer}]** ${path.basename(a.rfaPath)} :: \`${a.rfaMember}\`\n\n${actions.join(" · ")}`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd),
                        start: info.start,
                        end: info.end
                    };
                }
            }
            if (info.looksLikeBinkPath) {
                return {
                    markdown: `${title}\n\nBink video texture (\`.bik\`) not found on disk under the BF1942 install root (\`TextureHandlerBink\` streams loose files relative to the game folder, e.g. \`Mods/<Mod>/movies/...\`, never inside \`.rfa\`).`,
                    trusted: false,
                    start: info.start,
                    end: info.end
                };
            }
            if (info.hasSymbols) {
                return {
                    markdown: `${title}\n\nTexture not found in active VFS (note: may be provided by a level's \`textureManager.alternativePath\`).`,
                    trusted: false,
                    start: info.start,
                    end: info.end
                };
            }
            return null;
        },
        async getRcmExternalHover(document, lineText, charIndex) {
            const cfg = getEffectiveConfig();
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === "file") {
                const det = detectLevelRoot(document.uri.fsPath);
                if (det) curLvl = det.levelName;
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed && parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                }
            }
            const info = findRcmFaceAsset(state.symbols, lineText, charIndex, {
                currentLevelName: curLvl,
                gameInstallPath: cfg.gameInstallPath,
                activeMod: state.activeMod
            });
            if (!info) return null;
            const title = `**BF1942 CubeMap Face (${info.faceLabel})** — \`${info.rawPath}\``;
            if (info.isForeignLevel) {
                if (info.foreignRfaPath) {
                    const foreignMember = `bf1942/levels/${info.targetLevelName}/${info.targetSub}`;
                    const previewPayload = {
                        kind: "image",
                        rfaPath: info.foreignRfaPath,
                        rfaMember: foreignMember,
                        absPath: "",
                        relPath: info.rawPath,
                        layer: `FOREIGN_LEVEL:${info.targetLevelName}`,
                        isLevelFolder: true,
                        levelName: info.targetLevelName,
                        modName: info.foreignMod || "bf1942"
                    };
                    const previewArg = encodeURIComponent(JSON.stringify(previewPayload));
                    const thumb = isPreviewableImagePath(foreignMember)
                        ? await mediaPreview.getImageHoverThumbnail(previewPayload)
                        : null;
                    const thumbMd = formatHoverThumbSection(thumb);
                    const filterArg = encodeURIComponent(JSON.stringify({
                        rawPath: info.rawPath,
                        filterPrefix: info.fileName.toLowerCase(),
                        isLevelFolder: true,
                        levelName: info.targetLevelName,
                        modName: info.foreignMod || "bf1942",
                        rfaPath: info.foreignRfaPath,
                        absDir: ""
                    }));
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", rfaPath: info.foreignRfaPath }));
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[FOREIGN_LEVEL:${info.targetLevelName}]** ${path.basename(info.foreignRfaPath)} (${info.foreignMod})\n- *Cross-level dependency:* fails if \`${info.targetLevelName}.rfa\` is not installed.\n\n[Preview Full Image](command:bf1942.previewAsset?${previewArg}) · [Locate in Level VFS Inspector](command:bf1942.openVfsFolder?${filterArg}) · [Reveal .rfa in Explorer](command:bf1942.revealAsset?${revealArg})`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd),
                        start: info.start,
                        end: info.end
                    };
                }
                return {
                    markdown: `${title}\n\nCross-level target \`${info.targetLevelName}.rfa\` was not found under your BF1942 install.`,
                    trusted: false,
                    start: info.start,
                    end: info.end
                };
            }
            if (info.asset) {
                const a = info.asset;
                const canImg = isPreviewableImagePath(a.rfaMember || a.absPath || a.relPath);
                const previewPayload = {
                    kind: "image",
                    rfaPath: a.rfaPath || "",
                    rfaMember: a.rfaMember || "",
                    absPath: a.absPath || "",
                    relPath: a.relPath || info.rawPath,
                    layer: a.layer || "",
                    isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942"
                };
                const previewArg = encodeURIComponent(JSON.stringify(previewPayload));
                const thumb = canImg ? await mediaPreview.getImageHoverThumbnail(previewPayload) : null;
                const thumbMd = formatHoverThumbSection(thumb);
                if (a.absPath) {
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", absPath: a.absPath }));
                    const actions = [];
                    if (canImg) actions.push(`[Preview Full Image](command:bf1942.previewAsset?${previewArg})`);
                    actions.push(`[Reveal in File Explorer](command:bf1942.revealAsset?${revealArg})`);
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[${a.layer}]** \`${a.absPath}\`\n\n${actions.join(" · ")}`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd),
                        start: info.start,
                        end: info.end
                    };
                }
                if (a.rfaPath) {
                    const filterArg = encodeURIComponent(JSON.stringify({
                        rawPath: info.rawPath,
                        filterPrefix: info.fileName.toLowerCase(),
                        isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                        levelName: curLvl || "",
                        modName: state.activeMod || "bf1942",
                        rfaPath: a.rfaPath,
                        absDir: ""
                    }));
                    const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", rfaPath: a.rfaPath }));
                    const actions = [];
                    if (canImg) actions.push(`[Preview Full Image](command:bf1942.previewAsset?${previewArg})`);
                    actions.push(`[Locate in VFS Inspector](command:bf1942.openVfsFolder?${filterArg})`);
                    actions.push(`[Reveal .rfa in Explorer](command:bf1942.revealAsset?${revealArg})`);
                    return {
                        markdown: `${title}${thumbMd}\n\n- **[${a.layer}]** ${path.basename(a.rfaPath)} :: \`${a.rfaMember}\`\n\n${actions.join(" · ")}`,
                        trusted: true,
                        supportHtml: Boolean(thumbMd),
                        start: info.start,
                        end: info.end
                    };
                }
            }
            if (info.hasSymbols) {
                return {
                    markdown: `${title}\n\nCubeMap face texture not found in active VFS.`,
                    trusted: false,
                    start: info.start,
                    end: info.end
                };
            }
            return null;
        },
        resolveVfsFolderLink(document, lineText) {
            const cfg = getEffectiveConfig();
            let curLvl = state.currentLevelName || "";
            let curLvlDir = state.currentLevelDir || "";
            if (document && document.uri.scheme === "file") {
                const det = detectLevelRoot(document.uri.fsPath);
                if (det) {
                    curLvl = det.levelName;
                    curLvlDir = det.levelDir;
                }
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed && parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) {
                        curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                    }
                }
            }
            const info = findVfsFolderOrPrefix(state.symbols, lineText, null, {
                currentLevelName: curLvl,
                currentLevelDir: curLvlDir,
                gameInstallPath: cfg.gameInstallPath
            });
            if (!info) return null;
            if (info.count === 0 && !info.primaryAbsDir && !info.isLevelFolder) {
                return null;
            }
            const payload = {
                rawPath: info.rawPath,
                filterPrefix: info.filterPrefix,
                isLevelFolder: info.isLevelFolder,
                levelName: info.targetLevelName || curLvl || "",
                modName: state.activeMod || "bf1942",
                rfaPath: info.primaryRfaPath || "",
                absDir: info.primaryAbsDir || ""
            };
            const cmdUri = vscode.Uri.parse(`command:bf1942.openVfsFolder?${encodeURIComponent(JSON.stringify(payload))}`);
            const unit = info.unit || "file";
            const tooltip = info.kind === "modFolder"
                ? `Reveal mod folder '${info.rawPath}' (${info.archiveCount || 0} archives, ${info.levelRfaCount || 0} levels) in Explorer`
                : (info.count > 0
                    ? `Browse '${info.rawPath}' (${info.count} ${unit}${info.count === 1 ? "" : "s"}) in VFS Inspector`
                    : `Open '${info.rawPath}' (0 ${unit}s in active VFS)`);
            return { start: info.start, end: info.end, targetUri: cmdUri, tooltip };
        },
        resolveAlternativePathLink(document, lineText) {
            return this.resolveVfsFolderLink(document, lineText);
        },
        resolveConAssetLink(document, lineText) {
            const cfg = getEffectiveConfig();
            // Game.addLevel <LevelName> (e.g. CampaignMapList.con) -> open level Init.con (unpacked) or Merged Level VFS
            const mAddLvl = /^(\s*game\.addLevel\s+)("[^"]+"|\S+)/i.exec(lineText || "");
            if (mAddLvl && !/^\s*rem\b/i.test(lineText)) {
                const rawTok = mAddLvl[2];
                const start = mAddLvl[1].length + (rawTok.startsWith('"') ? 1 : 0);
                const end = mAddLvl[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
                const lvlName = rawTok.replace(/^"|"$/g, "").trim();
                const lvlLow = lvlName.toLowerCase();
                if (lvlName) {
                    if (state.currentModRoot) {
                        const bfDir = findEntryCaseInsensitive(state.currentModRoot, "bf1942", true);
                        const lvlsDir = bfDir ? findEntryCaseInsensitive(bfDir, "levels", true) : null;
                        const lvlDir = lvlsDir ? findEntryCaseInsensitive(lvlsDir, lvlName, true) : null;
                        const initCon = lvlDir ? findEntryCaseInsensitive(lvlDir, "Init.con", false) : null;
                        if (initCon) {
                            return {
                                start,
                                end,
                                targetUri: vscode.Uri.file(initCon),
                                tooltip: `Open unpacked level Init.con — ${lvlName}`
                            };
                        }
                    }
                    if (cfg.gameInstallPath) {
                        const modsToCheck = [];
                        const seenM = new Set();
                        const addM = (m) => {
                            if (!m) return;
                            const l = m.toLowerCase();
                            if (seenM.has(l)) return;
                            seenM.add(l);
                            modsToCheck.push(m);
                        };
                        addM(state.activeMod);
                        const installed = listInstalledModsFast(cfg.gameInstallPath);
                        const actMeta = installed.find((x) => x.folder.toLowerCase() === String(state.activeMod || "").toLowerCase());
                        if (actMeta && Array.isArray(actMeta.cascade)) {
                            for (const cm of actMeta.cascade) addM(cm);
                        }
                        addM("bf1942");
                        for (const mFolder of modsToCheck) {
                            const lvls = listLevelsInModFast(cfg.gameInstallPath, mFolder);
                            const hit = lvls.find((l) => l.name.toLowerCase() === lvlLow);
                            if (hit) {
                                const arg = encodeURIComponent(JSON.stringify({
                                    rawPath: hit.name,
                                    filterPrefix: "",
                                    isLevelFolder: true,
                                    levelName: hit.name,
                                    modName: mFolder,
                                    rfaPath: "",
                                    absDir: ""
                                }));
                                return {
                                    start,
                                    end,
                                    targetUri: vscode.Uri.parse(`command:bf1942.openVfsFolder?${arg}`),
                                    tooltip: `Open Level VFS (${mFolder}) — ${hit.name} (${hit.archives.join(" -> ")})`
                                };
                            }
                        }
                    }
                }
            }
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === "file") {
                const det = detectLevelRoot(document.uri.fsPath);
                if (det) curLvl = det.levelName;
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed && parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                }
            }
            const assetCtx = {
                gameInstallPath: cfg.gameInstallPath,
                activeMod: state.activeMod,
                currentModRoot: state.currentModRoot
            };
            const asset = findExternalAssetLocation(state.symbols, lineText, null, assetCtx)
                || findLooseMusicAsset(lineText, null, cfg.gameInstallPath, state.activeMod, state.currentModRoot);
            if (!asset) return null;
            // Text scripts (.con/.inc/.ssc/.rcm/.rs) are opened directly in editor tabs by extractConFileLinks
            if (/\.(?:con|inc|ssc|rcm|rs)$/i.test(asset.relPath || "")) return null;
            const pathHint = asset.rfaMember || asset.absPath || asset.relPath || "";
            // StandardMesh (.sm): Ctrl+Click opens the interactive 3D preview (which also links to companion .rs)
            if (isPreviewableMeshPath(pathHint)) {
                const previewArg = encodeURIComponent(JSON.stringify({
                    kind: "mesh",
                    rfaPath: asset.rfaPath || "",
                    rfaMember: asset.rfaMember || "",
                    absPath: asset.absPath || "",
                    relPath: asset.relPath || "",
                    layer: asset.layer || "",
                    isLevelFolder: asset.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942"
                }));
                const meshSrc = asset.rfaPath ? `${path.basename(asset.rfaPath)} :: ${asset.rfaMember}` : asset.absPath;
                return {
                    start: asset.start,
                    end: asset.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.previewAsset?${previewArg}`),
                    tooltip: `Preview 3D Mesh (.sm) — [${asset.layer}] ${meshSrc}${asset.companionRs ? " (+ .rs shader)" : ""}`
                };
            }
            // Mesh with companion .rs shader (non-.sm, e.g. .tm): Ctrl+Click opens the .rs shader directly
            if (asset.companionRs) {
                const rs = asset.companionRs;
                const rsUri = entryToVsCodeUri(rs);
                if (rsUri) {
                    const rsSrc = rs.rfaPath ? `${path.basename(rs.rfaPath)} :: ${rs.rfaMember}` : rs.absPath;
                    const meshSrc = asset.rfaPath ? `${path.basename(asset.rfaPath)} :: ${asset.rfaMember}` : asset.absPath;
                    return {
                        start: asset.start,
                        end: asset.end,
                        targetUri: rsUri,
                        tooltip: `Open companion shader (.rs) — [${rs.layer}] ${rsSrc} (mesh: ${meshSrc})`
                    };
                }
            }
            if (!asset.isBinkVideo && (isPreviewableImagePath(pathHint) || isPreviewableAudioPath(pathHint))) {
                const isWav = isPreviewableAudioPath(pathHint);
                const previewArg = encodeURIComponent(JSON.stringify({
                    kind: isWav ? "audio" : "image",
                    rfaPath: asset.rfaPath || "",
                    rfaMember: asset.rfaMember || "",
                    absPath: asset.absPath || "",
                    relPath: asset.relPath || "",
                    layer: asset.layer || "",
                    isLevelFolder: asset.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942"
                }));
                const srcLabel = asset.rfaPath ? `${path.basename(asset.rfaPath)} :: ${asset.rfaMember}` : asset.absPath;
                return {
                    start: asset.start,
                    end: asset.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.previewAsset?${previewArg}`),
                    tooltip: `${isWav ? "Play WAV sound" : "Preview image"} — [${asset.layer}] ${srcLabel}`
                };
            }
            if (asset.absPath) {
                const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", absPath: asset.absPath }));
                return {
                    start: asset.start,
                    end: asset.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.revealAsset?${revealArg}`),
                    tooltip: `Reveal in File Explorer — [${asset.layer}] ${asset.absPath}`
                };
            }
            if (asset.rfaPath) {
                const locateArg = encodeURIComponent(JSON.stringify({
                    rawPath: asset.relPath,
                    filterPrefix: path.posix.basename(asset.relPath || asset.rfaMember).toLowerCase(),
                    isLevelFolder: asset.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942",
                    rfaPath: asset.rfaPath,
                    absDir: ""
                }));
                return {
                    start: asset.start,
                    end: asset.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.openVfsFolder?${locateArg}`),
                    tooltip: `Locate in RFA Inspector — [${asset.layer}] ${path.basename(asset.rfaPath)} :: ${asset.rfaMember}`
                };
            }
            return null;
        },
        resolveSscWavLink(document, lineText) {
            let curPath = "";
            let lvlDir = state.currentLevelDir || "";
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === "file") {
                curPath = document.uri.fsPath;
                const det = detectLevelRoot(curPath);
                if (det) {
                    lvlDir = det.levelDir;
                    curLvl = det.levelName;
                }
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed) {
                    curPath = parsed.rfaMember;
                    if (parsed.rfaPath) {
                        const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                        if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                    }
                }
                lvlDir = "";
            }
            const info = findSscWavAsset(state.symbols, lineText, null, curPath, lvlDir);
            if (!info || info.matches.length === 0) return null;
            const first = info.matches[0];
            const previewArg = encodeURIComponent(JSON.stringify({
                kind: "audio",
                rfaPath: first.rfaPath || "",
                rfaMember: first.rfaMember || "",
                absPath: first.absPath || "",
                relPath: first.relPath || info.rawPath,
                layer: first.layer || "",
                isLevelFolder: first.layer === "LEVEL" && Boolean(curLvl),
                levelName: curLvl || "",
                modName: state.activeMod || "bf1942",
                sscDocUri: document && document.uri ? document.uri.toString() : ""
            }));
            const srcLabel = first.rfaPath ? `${path.basename(first.rfaPath)} :: ${first.rfaMember}` : first.absPath;
            const variantNote = info.matches.length > 1
                ? ` (+${info.matches.length - 1} variants: ${info.matches.map((m) => m.lang).filter(Boolean).join(", ")})`
                : "";
            return {
                start: info.start,
                end: info.end,
                targetUri: vscode.Uri.parse(`command:bf1942.previewAsset?${previewArg}`),
                tooltip: `Play WAV sound — [${first.layer}] ${srcLabel}${variantNote}`
            };
        },
        resolveRsTextureLink(document, lineText) {
            const cfg = getEffectiveConfig();
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === "file") {
                const det = detectLevelRoot(document.uri.fsPath);
                if (det) curLvl = det.levelName;
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed && parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                }
            }
            const info = findRsTextureAsset(state.symbols, lineText, null, curLvl, {
                gameInstallPath: cfg.gameInstallPath,
                activeMod: state.activeMod,
                currentModRoot: state.currentModRoot
            });
            if (!info || info.isDynamicParam || !info.asset) return null;
            const a = info.asset;
            if (!info.isBinkVideo && isPreviewableImagePath(a.rfaMember || a.absPath || a.relPath)) {
                const previewArg = encodeURIComponent(JSON.stringify({
                    kind: "image",
                    rfaPath: a.rfaPath || "",
                    rfaMember: a.rfaMember || "",
                    absPath: a.absPath || "",
                    relPath: a.relPath || info.rawPath,
                    layer: a.layer || "",
                    isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942"
                }));
                const srcLabel = a.rfaPath ? `${path.basename(a.rfaPath)} :: ${a.rfaMember}` : a.absPath;
                return {
                    start: info.start,
                    end: info.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.previewAsset?${previewArg}`),
                    tooltip: `Preview texture — [${a.layer}] ${srcLabel}`
                };
            }
            if (a.absPath) {
                const revealArg = encodeURIComponent(JSON.stringify({ action: "reveal", absPath: a.absPath }));
                return {
                    start: info.start,
                    end: info.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.revealAsset?${revealArg}`),
                    tooltip: info.isBinkVideo
                        ? `Reveal Bink video texture in File Explorer — [${a.layer}] ${a.absPath}`
                        : `Reveal texture in File Explorer — [${a.layer}] ${a.absPath}`
                };
            }
            if (a.rfaPath) {
                const filterArg = encodeURIComponent(JSON.stringify({
                    rawPath: info.rawPath,
                    filterPrefix: path.posix.basename(a.relPath || a.rfaMember).toLowerCase(),
                    isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                    levelName: curLvl || "",
                    modName: state.activeMod || "bf1942",
                    rfaPath: a.rfaPath,
                    absDir: ""
                }));
                return {
                    start: info.start,
                    end: info.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.openVfsFolder?${filterArg}`),
                    tooltip: `Locate texture in RFA Inspector — [${a.layer}] ${path.basename(a.rfaPath)} :: ${a.rfaMember}`
                };
            }
            return null;
        },
        resolveRcmFaceLink(document, lineText) {
            const cfg = getEffectiveConfig();
            let curLvl = state.currentLevelName || "";
            if (document && document.uri.scheme === "file") {
                const det = detectLevelRoot(document.uri.fsPath);
                if (det) curLvl = det.levelName;
            } else if (document && document.uri.scheme === RFA_URI_SCHEME) {
                const parsed = parseRfaUri(document.uri);
                if (parsed && parsed.rfaPath) {
                    const rfaInfo = detectModFromRfaPath(parsed.rfaPath);
                    if (rfaInfo && rfaInfo.isLevelRfa) curLvl = stripRfaPatchSuffix(parsed.rfaPath);
                }
            }
            const info = findRcmFaceAsset(state.symbols, lineText, null, {
                currentLevelName: curLvl,
                gameInstallPath: cfg.gameInstallPath,
                activeMod: state.activeMod
            });
            if (!info) return null;
            if (info.isForeignLevel) {
                if (!info.foreignRfaPath) return null;
                const foreignMember = `bf1942/levels/${info.targetLevelName}/${info.targetSub}`;
                const previewArg = encodeURIComponent(JSON.stringify({
                    kind: "image",
                    rfaPath: info.foreignRfaPath,
                    rfaMember: foreignMember,
                    absPath: "",
                    relPath: info.rawPath,
                    layer: `FOREIGN_LEVEL:${info.targetLevelName}`,
                    isLevelFolder: true,
                    levelName: info.targetLevelName,
                    modName: info.foreignMod || state.activeMod || "bf1942"
                }));
                return {
                    start: info.start,
                    end: info.end,
                    targetUri: vscode.Uri.parse(`command:bf1942.previewAsset?${previewArg}`),
                    tooltip: `Preview ${info.faceLabel} face from '${info.targetLevelName}' (${info.foreignMod})`
                };
            }
            if (!info.asset) return null;
            const a = info.asset;
            const previewArg = encodeURIComponent(JSON.stringify({
                kind: "image",
                rfaPath: a.rfaPath || "",
                rfaMember: a.rfaMember || "",
                absPath: a.absPath || "",
                relPath: a.relPath || info.rawPath,
                layer: a.layer || "",
                isLevelFolder: a.layer === "LEVEL" && Boolean(curLvl),
                levelName: curLvl || "",
                modName: state.activeMod || "bf1942"
            }));
            const srcLabel = a.rfaPath ? `${path.basename(a.rfaPath)} :: ${a.rfaMember}` : a.absPath;
            return {
                start: info.start,
                end: info.end,
                targetUri: vscode.Uri.parse(`command:bf1942.previewAsset?${previewArg}`),
                tooltip: `Preview ${info.faceLabel} face — [${a.layer}] ${srcLabel}`
            };
        },
        resolveVfsLinkUri(document, rawTarget, allowConSuffix) {
            let curPath = "";
            let lvlDir = state.currentLevelDir;
            let parsedRfa = null;
            if (document.uri.scheme === "file") {
                curPath = document.uri.fsPath;
                const det = detectLevelRoot(curPath);
                if (det) lvlDir = det.levelDir;
            } else if (document.uri.scheme === RFA_URI_SCHEME) {
                parsedRfa = parseRfaUri(document.uri);
                if (parsedRfa) curPath = parsedRfa.rfaMember;
                lvlDir = null;
            }

            if (state.symbols) {
                const entry = resolveVfsScriptEntry(state.symbols, curPath, rawTarget, lvlDir, allowConSuffix);
                if (entry) {
                    const uri = entryToVsCodeUri(entry);
                    if (uri) {
                        const tip = entry.rfaMember
                            ? `Open from [${entry.layer}] ${path.basename(entry.rfaPath)} :: ${entry.rfaMember} (read-only)`
                            : `Open [${entry.layer}] ${entry.absPath}`;
                        return { uri, tooltip: tip };
                    }
                }
            }

            // Explicit cross-level link (e.g. bf1942\levels\El_Alamein\Textures\ENVMAP_G_.rcm from EMP_DesertValley):
            // NEVER fall back to current level's .rfa; resolve directly to the target level's installed .rfa!
            const cleanedTarget = String(rawTarget || "").trim().replace(/^["']+|["']+$/g, "").replace(/\\/g, "/");
            const mForeign = /^(?:\.\.\/)*bf1942\/levels\/([^/]+)\/(.+)$/i.exec(cleanedTarget.replace(/^\/+/, ""));
            if (mForeign) {
                let curLvlName = lvlDir ? path.basename(lvlDir).toLowerCase() : "";
                if (!curLvlName && curPath) {
                    const mc = /(?:^|\/)bf1942\/levels\/([^/]+)\//i.exec(String(curPath).replace(/\\/g, "/"));
                    if (mc) curLvlName = mc[1].toLowerCase();
                }
                const targetLvl = mForeign[1];
                let targetSub = mForeign[2].replace(/^\/+/, "");
                if (allowConSuffix && !/\.[a-z0-9]{1,5}$/i.test(targetSub)) {
                    targetSub = `${targetSub}.con`;
                }
                if (!curLvlName || targetLvl.toLowerCase() !== curLvlName) {
                    // Check unpacked mod workspace first if active
                    if (state.activeModRoot) {
                        const unpackedCandidate = path.join(state.activeModRoot, "bf1942", "levels", targetLvl, ...targetSub.split("/"));
                        if (fs.existsSync(unpackedCandidate)) {
                            return {
                                uri: vscode.Uri.file(unpackedCandidate),
                                tooltip: `Open cross-level file from unpacked mod: ${unpackedCandidate}`
                            };
                        }
                    }
                    const cfg = getEffectiveConfig();
                    if (cfg.gameInstallPath) {
                        const modsToSearch = [];
                        const activeMod = state.activeMod || "bf1942";
                        if (activeMod.toLowerCase() !== "bf1942") modsToSearch.push(activeMod);
                        modsToSearch.push("bf1942");
                        for (const mFolder of modsToSearch) {
                            const lvlsDir = path.join(cfg.gameInstallPath, "Mods", mFolder, "Archives", "bf1942", "levels");
                            if (!fs.existsSync(lvlsDir)) continue;
                            const want = targetLvl.toLowerCase();
                            let matchedRfa = "";
                            try {
                                for (const e of fs.readdirSync(lvlsDir, { withFileTypes: true })) {
                                    if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
                                    const stem = e.name.slice(0, -4).toLowerCase();
                                    if (stem === want) {
                                        matchedRfa = path.join(lvlsDir, e.name);
                                        break;
                                    }
                                }
                            } catch (_err) {
                                // ignore unreadable dir
                            }
                            if (matchedRfa) {
                                const member = `bf1942/levels/${targetLvl}/${targetSub}`;
                                const layerTag = `FOREIGN_LEVEL:${targetLvl}`;
                                const uri = vscode.Uri.from(buildRfaUriComponents(matchedRfa, member, layerTag));
                                return {
                                    uri,
                                    tooltip: `Open cross-level asset from [${mFolder}] ${path.basename(matchedRfa)} :: ${member} (read-only)`
                                };
                            }
                        }
                    }
                    return null;
                }
            }

            // Fallback for files opened directly from RFA Inspector / Merged Level VFS before running Check & Index Level
            if (parsedRfa && parsedRfa.rfaPath) {
                const memMap = state.inspectedRfaFiles.get(path.resolve(parsedRfa.rfaPath).toLowerCase());
                if (memMap) {
                    const cleaned = String(rawTarget || "").trim().replace(/^["']+|["']+$/g, "").replace(/\\/g, "/");
                    const lower = cleaned.toLowerCase();
                    if (lower && !lower.startsWith("@")) {
                        const cands = [lower];
                        if (allowConSuffix && !/\.(?:con|inc|ssc|rs|rcm)$/i.test(lower)) {
                            cands.push(`${lower}.con`);
                        }
                        const normCur = String(parsedRfa.rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "");
                        const pRaw = path.posix.dirname(normCur).toLowerCase();
                        const pStrip = pRaw.replace(/^bf1942\/levels\/[^/]+(?:\/|$)/i, "");
                        const dirs = [];
                        if (pRaw && pRaw !== ".") dirs.push(pRaw);
                        if (pStrip && pStrip !== "." && pStrip !== pRaw) dirs.push(pStrip);
                        dirs.push("");
                        for (const d of dirs) {
                            for (const c of cands) {
                                const joined = path.posix.normalize(d ? `${d}/${c}` : c).replace(/^\/+/, "").replace(/^\.\//, "").toLowerCase();
                                const hit = memMap.get(joined) || memMap.get(joined.replace(/^bf1942\/levels\/[^/]+\//i, ""));
                                if (hit) {
                                    const uri = vscode.Uri.from(buildRfaUriComponents(hit.rfaPath, hit.rfaMember, hit.layer));
                                    return {
                                        uri,
                                        tooltip: `Open from [${hit.layer}] ${path.basename(hit.rfaPath)} :: ${hit.rfaMember} (read-only)`
                                    };
                                }
                            }
                        }
                    }
                }
            }
            return null;
        }
    };
}

module.exports = {
    RFA_URI_SCHEME,
    MAX_REMEMBERED_LEVELS,
    parseModInitFast,
    listInstalledModsFast,
    listLevelsInModFast,
    listUnpackedLevelsFast,
    detectLevelRoot,
    detectUnpackedModRoot,
    detectModFromRfaPath,
    scanCurrentFileSymbols,
    getLayerSortRank,
    loadLocalPathsFallback,
    buildRfaUriComponents,
    stripRfaPatchSuffix,
    parseRfaUriQuery,
    parseRfaUri,
    parseRfaUriPath,
    getCanonicalDiagnosticKey,
    mergeDiagnosticLayers,
    shouldRfaTabSwitchContext,
    computeMemoryCacheLimits,
    putByteBudgetedLru,
    filterPublishedDiagnostics,
    resolveOpenViewColumn,
    buildSymbolHoverMarkdown,
    inferArchiveFamilyFromVfsPath,
    sortRfaStackDescending,
    pruneRecentModRoots,
    hasExplicitRunCheckTarget,
    buildNormalizedSymbolsKey,
    listRfaDirectoryFromMembers,
    findRfaMarkdownLinks,
    unpackSymbolLocation,
    buildLocalFolderSymbolsOverlay,
    lookupExternalTemplateType,
    findExternalSymbolLocations,
    parseMaterialIdHoverToken,
    resolveLooseBinkTexturePath,
    findExternalAssetLocation,
    findLooseMusicAsset,
    findVfsFolderOrPrefix,
    findAlternativePathFolder,
    findSscWavAsset,
    findRsTextureAsset,
    findRcmFaceAsset,
    resolveVfsScriptEntry,
    resolveExternalSymbolCompletions,
    pruneLevelModMap,
    prunePromptedLevelsMap,
    formatAuditMarkdownReport,
    formatTraceMarkdownReport,
    createVfsController
};
