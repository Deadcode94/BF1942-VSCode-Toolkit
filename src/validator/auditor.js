"use strict";

/**
 * BF1942 (Refractor 1) Multi-Level Auditor, Mod Auditor, Cross-Mod Find Usages & Schema Extractor.
 *
 * Clean-room 1:1 port of `run_audit_levels`, `run_audit_mod`, `run_find_template_usages`,
 * and `extract_schema` from `Scripts/tools/bf42_tool.py`. Zero Python dependencies.
 */

const fs = require("fs");
const path = require("path");

const rfaArchive = require("../rfa_archive");
const {
    splitLinesPython,
    splitWsPython,
    cmpCodepoint,
    resolveRealPath,
    wavFolderExpectedRate,
    RE_LINE_COMMENT,
    RE_BEGIN_REM,
    RE_END_REM,
    RE_RETURN_BIND,
    RE_STATEMENT,
    RE_CONST_C_G,
    RE_VEC3,
    RE_VEC2,
    RE_INT,
    RE_FLOAT,
    RE_LEVEL_RFA_PREFIX,
    RE_CROSS_LEVEL_REF_SEARCH,
    RE_CROSS_LEVEL_REF_G,
    BF2_CONTAMINATION_RULES,
    isVanillaTextureCrossDep,
    isBaseScriptRel,
    isBaseAuxScriptRel,
    getSharedReferenceData
} = require("./reference_data");
const {
    findSubdirCi,
    findFileCi,
    relativePosix,
    discoverGameArchiveLayers,
    discoverModRootLayers,
    discoverModLevels,
    VFSIndex
} = require("./vfs_index");
const {
    Diagnostic,
    BF42Analyzer
} = require("./analyzer");

// --- Helpers ---

function walkDirTopDown(rootDir) {
    const results = [];
    const visit = (curDir) => {
        let entries = [];
        try {
            entries = fs.readdirSync(curDir, { withFileTypes: true });
        } catch (_err) {
            return;
        }
        const subDirs = [];
        const files = [];
        for (const e of entries) {
            const fullP = path.join(curDir, e.name);
            let isDir = e.isDirectory();
            let isFile = e.isFile();
            if (e.isSymbolicLink()) {
                try {
                    const st = fs.statSync(fullP);
                    isDir = st.isDirectory();
                    isFile = st.isFile();
                } catch (_e) {
                    continue;
                }
            }
            if (isDir) subDirs.push(e.name);
            else if (isFile) files.push(e.name);
        }
        results.push([curDir, subDirs, files]);
        for (const d of subDirs) {
            visit(path.join(curDir, d));
        }
    };
    visit(rootDir);
    return results;
}

function scanTextCrossLevelDeps(text, currentLevelName) {
    const curLower = String(currentLevelName || "").toLowerCase();
    let inBlock = false;
    const hits = [];
    const lines = splitLinesPython(text);
    for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const stripped = lines[i].trim();
        if (inBlock) {
            if (RE_END_REM.test(stripped)) inBlock = false;
            continue;
        }
        if (!stripped || RE_LINE_COMMENT.test(stripped)) continue;
        if (RE_BEGIN_REM.test(stripped)) {
            inBlock = true;
            continue;
        }
        if (RE_END_REM.test(stripped)) continue;
        for (const m of stripped.matchAll(RE_CROSS_LEVEL_REF_G)) {
            const rawPath = m[1];
            const refLvl = m[2];
            if (refLvl.toLowerCase() !== curLower) {
                hits.push([lineNo, refLvl, rawPath]);
            }
        }
    }
    return hits;
}

const PARTIAL_LEVEL_DIRS = new Set([
    "conquest", "ctf", "tdm", "coop", "singleplayer", "objectivemode", "gamemodes"
]);
const PARTIAL_LEVEL_FILES = new Set([
    "init.con", "staticobjects.con", "heightmap.raw", "materialmap.raw",
    "conquest.con", "ctf.con", "tdm.con", "coop.con", "singleplayer.con", "objectivemode.con"
]);

function isUnpackedLevelDir(childDir) {
    let st = null;
    try {
        st = fs.statSync(childDir);
    } catch (_err) {
        return false;
    }
    if (!st.isDirectory()) return false;
    let entries = [];
    try {
        entries = fs.readdirSync(childDir, { withFileTypes: true });
    } catch (_err) {
        return false;
    }
    for (const p of entries) {
        if (p.isDirectory() && p.name.toLowerCase() === "archives") return false;
    }
    for (const p of entries) {
        const low = p.name.toLowerCase();
        if (p.isFile() && PARTIAL_LEVEL_FILES.has(low)) return true;
        if (p.isDirectory() && PARTIAL_LEVEL_DIRS.has(low)) return true;
    }
    return false;
}

// --- Multi-Level Auditor ---

function runAuditLevels({
    cacheMgr,
    mode = "deps",
    gameDir = null,
    modName = null,
    levelsDir = null,
    checkClassMethods = true,
    onlyLevels = null,
    singleLevelDir = null,
    singleLevelRfas = null,
    modRoot = null,
    onProgress = null
}) {
    const emitProgress = typeof onProgress === "function" ? onProgress : (() => {});
    let activeMod = modName || "bf1942";
    let installedLevels = new Set();
    const targets = []; // [levelName, rfaPaths, diskDirOrNull]
    let sourceLabel = "";
    const onlySet = new Set(
        (onlyLevels || [])
            .map((l) => String(l || "").trim().toLowerCase())
            .filter(Boolean)
    );

    if (singleLevelDir) {
        const sdir = resolveRealPath(singleLevelDir);
        sourceLabel = sdir;
        if (gameDir) {
            installedLevels = discoverModLevels(gameDir, activeMod).allInstalled;
        }
        installedLevels.add(path.basename(sdir).toLowerCase());
        targets.push([path.basename(sdir), [], sdir]);
    } else if (singleLevelRfas && singleLevelRfas.length > 0) {
        const sortedRfas = rfaArchive.sortRfaPaths(singleLevelRfas.map((p) => resolveRealPath(p)));
        const firstBase = sortedRfas.length > 0 ? path.basename(sortedRfas[0]) : "level.rfa";
        const lvlStem = firstBase.toLowerCase().endsWith(".rfa") ? firstBase.slice(0, -4) : firstBase;
        sourceLabel = sortedRfas[0] || "";
        if (gameDir) {
            installedLevels = discoverModLevels(gameDir, activeMod).allInstalled;
        }
        installedLevels.add(lvlStem.toLowerCase());
        targets.push([lvlStem, sortedRfas, null]);
    } else if (levelsDir) {
        const ldir = resolveRealPath(levelsDir);
        sourceLabel = ldir;
        if (gameDir) {
            installedLevels = discoverModLevels(gameDir, activeMod).allInstalled;
        }
        try {
            if (fs.existsSync(ldir) && fs.statSync(ldir).isDirectory()) {
                const children = fs.readdirSync(ldir, { withFileTypes: true })
                    .filter((e) => e.isDirectory())
                    .sort((a, b) => cmpCodepoint(a.name.toLowerCase(), b.name.toLowerCase()));
                for (const ch of children) {
                    const chPath = resolveRealPath(path.join(ldir, ch.name));
                    if (isUnpackedLevelDir(chPath)) {
                        installedLevels.add(ch.name.toLowerCase());
                        if (onlySet.size === 0 || onlySet.has(ch.name.toLowerCase())) {
                            targets.push([ch.name, [], chPath]);
                        }
                    }
                }
            }
        } catch (_err) { /* ignore */ }
    } else if (gameDir) {
        const resolvedGame = resolveRealPath(gameDir);
        const { grouped, allInstalled } = discoverModLevels(resolvedGame, activeMod);
        installedLevels = allInstalled;
        sourceLabel = `${resolvedGame} (Mod: ${activeMod})`;
        for (const [lvlName, rfas] of grouped) {
            if (onlySet.size === 0 || onlySet.has(lvlName.toLowerCase())) {
                targets.push([lvlName, rfas, null]);
            }
        }
    } else {
        throw new Error("Provide --game-dir, --levels-dir, --level, or --level-rfa for audit-levels.");
    }

    const total = targets.length;
    const allRfaPaths = [];
    for (const [, rfas] of targets) {
        allRfaPaths.push(...rfas);
    }

    let rfaListings = {};
    if (allRfaPaths.length > 0) {
        emitProgress(`PROGRESS 0/${total} Listing ${allRfaPaths.length} level archive headers...`);
        rfaListings = rfaArchive.listRfaEntriesMulti(allRfaPaths);
    }

    let baseVfs = null;
    let baseAnalyzer = null;
    let refData = null;
    if ((mode === "errors" || mode === "all") && (gameDir || modRoot)) {
        emitProgress(`PROGRESS 0/${total} Loading base/mod VFS (${activeMod})...`);
        if (modRoot) {
            const modStack = discoverModRootLayers(modRoot, modName, gameDir);
            activeMod = modStack.mod_name;
            baseVfs = new VFSIndex({
                baseDirLayers: modStack.base_dir_layers,
                rfaLayers: modStack.rfa_layers,
                cacheMgr,
                gameDir,
                modName: activeMod
            });
        } else if (gameDir) {
            const rfaLayers = discoverGameArchiveLayers(gameDir, activeMod);
            baseVfs = new VFSIndex({
                rfaLayers,
                cacheMgr,
                gameDir,
                modName: activeMod
            });
        }
        if (baseVfs) {
            refData = getSharedReferenceData();
            baseAnalyzer = new BF42Analyzer(baseVfs, { ref: refData, checkClassMethods });
            if (baseVfs.baseFiles.size > 0) {
                baseAnalyzer.loadBaseObjects();
            }
        }
    }

    const chunkSize = 12;
    const results = [];
    const depGraph = [];
    let totalErrors = 0;
    let totalWarnings = 0;
    let levelsWithCrossDeps = 0;
    let doneCount = 0;

    for (let startIdx = 0; startIdx < total; startIdx += chunkSize) {
        const chunk = targets.slice(startIdx, startIdx + chunkSize);
        const chunkJobs = {};
        const chunkSmJobs = {};
        const chunkWinningScripts = new Map();

        for (const [lvlName, rfas] of chunk) {
            if (!rfas || rfas.length === 0) continue;
            const winning = new Map();
            const winningSm = new Map();
            for (const rfaP of rfas) {
                const rfaStr = resolveRealPath(rfaP);
                for (const item of rfaListings[rfaStr] || []) {
                    const normM = item.norm;
                    const origM = item.path;
                    const rel = normM.replace(RE_LEVEL_RFA_PREFIX, "");
                    if (/\.(?:con|inc|rcm|ssc|rs)$/.test(rel)) {
                        winning.set(rel, [rfaStr, origM, normM]);
                    } else if (mode !== "deps" && rel.endsWith(".sm")) {
                        winningSm.set(rel, [rfaStr, normM]);
                    }
                }
            }
            chunkWinningScripts.set(lvlName, winning);
            const byRfa = new Map();
            for (const [rfaStr, , normM] of winning.values()) {
                if (!byRfa.has(rfaStr)) byRfa.set(rfaStr, new Set());
                byRfa.get(rfaStr).add(normM);
            }
            for (const [rfaStr, members] of byRfa.entries()) {
                if (!chunkJobs[rfaStr]) chunkJobs[rfaStr] = [];
                chunkJobs[rfaStr].push(...Array.from(members).sort(cmpCodepoint));
            }
            if (winningSm.size > 0) {
                const smByRfa = new Map();
                for (const [rfaStr, normM] of winningSm.values()) {
                    if (!smByRfa.has(rfaStr)) smByRfa.set(rfaStr, new Set());
                    smByRfa.get(rfaStr).add(normM);
                }
                for (const [rfaStr, members] of smByRfa.entries()) {
                    if (!chunkSmJobs[rfaStr]) chunkSmJobs[rfaStr] = [];
                    chunkSmJobs[rfaStr].push(...Array.from(members).sort(cmpCodepoint));
                }
            }
        }

        const chunkTexts = Object.keys(chunkJobs).length > 0 ? rfaArchive.readRfaFilesMultiBatch(chunkJobs) : {};
        const chunkSmCols = Object.keys(chunkSmJobs).length > 0 ? rfaArchive.scanRfaSmColMatsMulti(chunkSmJobs) : {};

        for (const [lvlName, rfas, diskDir] of chunk) {
            doneCount++;
            emitProgress(`PROGRESS ${doneCount}/${total} ${lvlName}`);

            const diagsDicts = [];
            const crossDepCounts = new Map();
            const crossDepNames = new Map();

            if (mode === "deps") {
                if (diskDir) {
                    for (const [root, , files] of walkDirTopDown(diskDir)) {
                        for (const fname of files) {
                            const fl = fname.toLowerCase();
                            if (!fl.endsWith(".con") && !fl.endsWith(".inc")) continue;
                            const fpath = resolveRealPath(path.join(root, fname));
                            const rel = relativePosix(fpath, diskDir);
                            let txt;
                            try {
                                txt = fs.readFileSync(fpath, "utf8");
                            } catch (_err) {
                                continue;
                            }
                            for (const [ln, refLvl, rawP] of scanTextCrossLevelDeps(txt, lvlName)) {
                                const rlKey = refLvl.toLowerCase();
                                crossDepCounts.set(rlKey, (crossDepCounts.get(rlKey) || 0) + 1);
                                if (!crossDepNames.has(rlKey)) crossDepNames.set(rlKey, refLvl);
                                const inst = installedLevels.has(rlKey);
                                const isVanillaTex = isVanillaTextureCrossDep(refLvl, rawP);
                                const statusTxt = isVanillaTex
                                    ? "vanilla BF1942 texture"
                                    : (inst ? "installed in mod" : "NOT installed in mod!");
                                diagsDicts.push({
                                    code: "CROSS_LEVEL_DEPENDENCY",
                                    severity: isVanillaTex ? "INFO" : "WARN",
                                    file: `[LEVEL]/${rel}`,
                                    line: ln,
                                    message: `Depends on level '${refLvl}' (${statusTxt}): '${rawP}'`,
                                    abs_path: fpath,
                                    target_level: refLvl,
                                    target_installed: inst,
                                    raw_path: rawP
                                });
                            }
                        }
                    }
                } else {
                    const winning = chunkWinningScripts.get(lvlName) || new Map();
                    const sortedWin = Array.from(winning.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
                    for (const [rel, [rfaStr, origM, normM]] of sortedWin) {
                        const txt = (chunkTexts[rfaStr] && chunkTexts[rfaStr][normM]) || "";
                        if (!txt) continue;
                        const rfaName = path.basename(rfaStr);
                        for (const [ln, refLvl, rawP] of scanTextCrossLevelDeps(txt, lvlName)) {
                            const rlKey = refLvl.toLowerCase();
                            crossDepCounts.set(rlKey, (crossDepCounts.get(rlKey) || 0) + 1);
                            if (!crossDepNames.has(rlKey)) crossDepNames.set(rlKey, refLvl);
                            const inst = installedLevels.has(rlKey);
                            const isVanillaTex = isVanillaTextureCrossDep(refLvl, rawP);
                            const statusTxt = isVanillaTex
                                ? "vanilla BF1942 texture"
                                : (inst ? "installed in mod" : "NOT installed in mod!");
                            diagsDicts.push({
                                code: "CROSS_LEVEL_DEPENDENCY",
                                severity: isVanillaTex ? "INFO" : "WARN",
                                file: `[LEVEL:${rfaName}]/${rel}`,
                                line: ln,
                                message: `Depends on level '${refLvl}' (${statusTxt}): '${rawP}'`,
                                rfa_path: rfaStr,
                                rfa_member: origM,
                                target_level: refLvl,
                                target_installed: inst,
                                raw_path: rawP
                            });
                        }
                    }
                }
            } else {
                const hasRfas = rfas && rfas.length > 0;
                const lvlVfs = new VFSIndex({
                    levelDir: diskDir,
                    levelRfas: rfas,
                    cacheMgr,
                    preloadedBase: baseVfs,
                    preloadedRfaListings: hasRfas ? rfaListings : null,
                    preloadedRfaTexts: hasRfas ? chunkTexts : null,
                    preloadedLevelSmCols: hasRfas ? chunkSmCols : null
                });
                if (!lvlVfs.levelName) lvlVfs.levelName = lvlName;
                const lvlAnalyzer = new BF42Analyzer(lvlVfs, {
                    ref: refData,
                    checkClassMethods,
                    baseSnapshot: baseAnalyzer
                });
                if (lvlVfs.levelFiles.size > 0) {
                    lvlAnalyzer.loadLevel();
                    lvlAnalyzer.validateReferences();
                }

                for (const d of lvlAnalyzer.diagnostics) {
                    if (d.code === "CROSS_LEVEL_DEPENDENCY") {
                        const mRef = RE_CROSS_LEVEL_REF_SEARCH.exec(d.message);
                        const refLvl = mRef ? mRef[2] : "";
                        if (refLvl) {
                            const rlKey = refLvl.toLowerCase();
                            crossDepCounts.set(rlKey, (crossDepCounts.get(rlKey) || 0) + 1);
                            if (!crossDepNames.has(rlKey)) crossDepNames.set(rlKey, refLvl);
                        }
                    }
                    if (mode === "errors" && d.severity !== "ERROR" && !(d.code === "CROSS_LEVEL_DEPENDENCY" && d.severity !== "INFO")) {
                        continue;
                    }
                    const dd = d.toDict();
                    if (d.code === "CROSS_LEVEL_DEPENDENCY") {
                        const mRef = RE_CROSS_LEVEL_REF_SEARCH.exec(d.message);
                        if (mRef) {
                            const rl = mRef[2];
                            dd.target_level = rl;
                            dd.target_installed = installedLevels.has(rl.toLowerCase());
                        }
                    }
                    diagsDicts.push(dd);
                }
            }

            let errCnt = 0;
            let warnCnt = 0;
            for (const d of diagsDicts) {
                if (d.severity === "ERROR") errCnt++;
                else if (d.severity === "WARN") warnCnt++;
            }
            totalErrors += errCnt;
            totalWarnings += warnCnt;

            const depEntries = Array.from(crossDepCounts.keys())
                .sort(cmpCodepoint)
                .map((k) => ({
                    target: crossDepNames.get(k),
                    installed: installedLevels.has(k),
                    count: crossDepCounts.get(k)
                }));
            if (depEntries.length > 0) {
                levelsWithCrossDeps++;
                depGraph.push({ level: lvlName, depends_on: depEntries });
            }

            if (diagsDicts.length > 0) {
                results.push({
                    level: lvlName,
                    archives: (rfas && rfas.length > 0) ? rfas.map((p) => path.basename(p)) : [String(diskDir)],
                    errors: errCnt,
                    warnings: warnCnt,
                    depends_on: depEntries,
                    diagnostics: diagsDicts
                });
            }
        }
    }

    cacheMgr.flushFileCache();
    return {
        ok: true,
        audit_kind: "levels",
        mod: activeMod,
        source: sourceLabel,
        mode,
        total_levels: total,
        levels_with_issues: results.length,
        levels_with_cross_deps: levelsWithCrossDeps,
        total_errors: totalErrors,
        total_warnings: totalWarnings,
        installed_levels_count: installedLevels.size,
        dependency_graph: depGraph,
        results
    };
}

// --- Mod Auditor ---

const MOD_OBJ_SUBCAT_LABELS = Object.freeze({
    vehicles: "Vehicles",
    handweapons: "HandWeapons",
    effects: "Effects",
    soldiers: "Soldiers",
    stationary_weapons: "Stationary_Weapons",
    buildings: "Buildings",
    common: "Common",
    items: "Items",
    move_files: "Move_Files",
    vegetation: "Vegetation"
});

function pythonTitle(s) {
    return String(s || "").replace(/[A-Za-z]+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

function categorizeModRelpath(relPath) {
    const clean = String(relPath || "").replace(/^\[[^\]]+\]\//, "").replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = clean.split("/").filter(Boolean);
    if (parts.length === 0) return "Mod Root";
    const low0 = parts[0].toLowerCase();
    if (low0 === "objects" && parts.length >= 2) {
        const sub = parts[1].toLowerCase();
        const prettySub = Object.prototype.hasOwnProperty.call(MOD_OBJ_SUBCAT_LABELS, sub)
            ? MOD_OBJ_SUBCAT_LABELS[sub]
            : pythonTitle(parts[1]);
        return `Objects/${prettySub}`;
    }
    if (low0 === "bf1942" && parts.length >= 2) {
        return `bf1942/${parts[1]}`;
    }
    if (low0 === "ai") return "AI";
    if (low0 === "menu" || low0 === "sound" || low0 === "standardmesh" || low0 === "treemesh" || low0 === "animations") {
        return pythonTitle(parts[0]);
    }
    if (parts.length === 1) return "Mod Manifest";
    return parts[0];
}

function runAuditMod({
    cacheMgr,
    mode = "all",
    gameDir = null,
    modName = null,
    modRoot = null,
    checkClassMethods = true,
    includeLevels = false,
    onProgress = null
}) {
    const emitProgress = typeof onProgress === "function" ? onProgress : (() => {});
    const baseDirLayers = [];
    const rfaLayers = [];
    const targetLayers = [];
    let manifestInitPath = null;
    let manifestModsDir = null;
    let resolvedRoot = null;
    let sourceLabel = "";
    let activeMod = modName || "bf1942";

    if (modRoot) {
        const modStack = discoverModRootLayers(modRoot, modName, gameDir);
        activeMod = modStack.mod_name;
        resolvedRoot = modStack.mod_root;
        sourceLabel = `${resolvedRoot} (Unpacked Mod: ${activeMod})`;
        baseDirLayers.push(...modStack.base_dir_layers);
        rfaLayers.push(...modStack.rfa_layers);
        for (const [lbl] of modStack.base_dir_layers) targetLayers.push(lbl);
        for (const [lbl] of modStack.rfa_layers) {
            if (lbl.startsWith("MOD_HYBRID:")) targetLayers.push(lbl);
        }
        const modsSub = findSubdirCi(resolvedRoot, "mods");
        if (modsSub) {
            manifestModsDir = modsSub;
            const mdir = findSubdirCi(modsSub, activeMod);
            if (mdir) manifestInitPath = findFileCi(mdir, "init.con");
        }
    } else if (gameDir) {
        const resolvedGame = resolveRealPath(gameDir);
        rfaLayers.push(...discoverGameArchiveLayers(resolvedGame, activeMod));
        if (rfaLayers.length === 0) {
            throw new Error(`No archives found for mod '${activeMod}' under ${gameDir}.`);
        }
        sourceLabel = `${resolvedGame} (Mod: ${activeMod})`;
        targetLayers.push(rfaLayers[rfaLayers.length - 1][0]);
        const modsSub = findSubdirCi(resolvedGame, "mods");
        if (modsSub) {
            manifestModsDir = modsSub;
            const mdir = findSubdirCi(modsSub, activeMod);
            if (mdir) manifestInitPath = findFileCi(mdir, "init.con");
        }
    } else {
        throw new Error("Provide --game-dir or --mod-root for audit-mod.");
    }

    const targetLayerSet = new Set(targetLayers);
    emitProgress(`PROGRESS 0/3 Building VFS for '${activeMod}'...`);
    const vfs = new VFSIndex({
        baseDirLayers,
        rfaLayers,
        cacheMgr,
        gameDir,
        modName: activeMod
    });

    const refData = getSharedReferenceData();
    const analyzer = new BF42Analyzer(vfs, { ref: refData, checkClassMethods });

    const targetScripts = [];
    const targetAuxScripts = [];
    const sortedBaseEntries = Array.from(vfs.baseFiles.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));

    for (const [rel, entry] of sortedBaseEntries) {
        if (isBaseScriptRel(rel)) {
            if (targetLayerSet.has(entry.layer)) {
                targetScripts.push(entry);
            } else {
                if (entry.sourceKind === "rfa") {
                    const summary = vfs.getCachedSummary(entry.layer, rel);
                    if (summary !== undefined) {
                        analyzer._hydrateCachedSummary(entry, summary);
                        continue;
                    }
                }
                analyzer._parseEntry(entry, false, false);
            }
        } else if (targetLayerSet.has(entry.layer) && isBaseAuxScriptRel(rel)) {
            targetAuxScripts.push(entry);
        }
    }

    const lowerLayersTemplates = new Set(analyzer.objectTemplates.keys());

    // Batch-extract winning target mod scripts from .rfa
    const rfaJobs = {};
    const rfaUidMap = new Map();
    let rfaExtractCount = 0;
    for (const entry of [...targetScripts, ...targetAuxScripts]) {
        if (entry.sourceKind === "rfa" && entry.rfaPath && entry.rfaMember) {
            const rfaStr = entry.rfaPathStr();
            const normM = rfaArchive.normalizeRfaMember(entry.rfaMember);
            if (!rfaJobs[rfaStr]) rfaJobs[rfaStr] = [];
            rfaJobs[rfaStr].push(normM);
            rfaUidMap.set(`${rfaStr}\0${normM}`, entry.uniqueId());
            rfaExtractCount++;
        }
    }

    if (rfaExtractCount > 0) {
        emitProgress(`PROGRESS 1/3 Extracting ${rfaExtractCount} mod scripts...`);
        const extracted = rfaArchive.readRfaFilesMultiBatch(rfaJobs);
        for (const [rfaStr, memberMap] of Object.entries(extracted)) {
            for (const [normM, txt] of Object.entries(memberMap || {})) {
                const uid = rfaUidMap.get(`${rfaStr}\0${normM}`);
                if (uid) vfs._rfaTextCache.set(uid, txt);
            }
        }
    }

    const totalScripts = targetScripts.length + targetAuxScripts.length;
    emitProgress(`PROGRESS 2/3 Analyzing ${totalScripts} mod script(s)...`);
    for (let idx = 0; idx < targetScripts.length; idx++) {
        const cur = idx + 1;
        const entry = targetScripts[idx];
        if (cur === totalScripts || cur % 200 === 0) {
            emitProgress(`PROGRESS ${cur}/${Math.max(1, totalScripts)} ${entry.relPath}`);
        }
        analyzer._parseEntry(entry, false, true);
    }
    for (let j = 0; j < targetAuxScripts.length; j++) {
        const offset = targetScripts.length + j + 1;
        const entry = targetAuxScripts[j];
        if (offset === totalScripts || offset % 200 === 0) {
            emitProgress(`PROGRESS ${offset}/${Math.max(1, totalScripts)} ${entry.relPath}`);
        }
        if (entry.suffix === ".ssc") analyzer.validateSscEntry(entry);
        else if (entry.suffix === ".rs") analyzer.validateRsEntry(entry);
    }

    // Validate Mod Manifest Init.con
    const manifestDiags = [];
    if (manifestInitPath && fs.existsSync(manifestInitPath) && fs.statSync(manifestInitPath).isFile()) {
        try {
            const initLines = splitLinesPython(fs.readFileSync(manifestInitPath, "utf8"));
            const initAbs = resolveRealPath(manifestInitPath);
            const initDisp = `[${targetLayers[0]}]/Init.con`;
            for (let i = 0; i < initLines.length; i++) {
                const ln = i + 1;
                const st = initLines[i].trim();
                if (!st || RE_LINE_COMMENT.test(st)) continue;
                for (const [bf2Pat, bf2Msg] of BF2_CONTAMINATION_RULES) {
                    if (bf2Pat.test(st)) {
                        manifestDiags.push(new Diagnostic("BF2_CONTAMINATION", "ERROR", initDisp, ln, bf2Msg, initAbs));
                    }
                }
                const mMp = /^game\.(?:set)?addmodpath\s+(.+)$/i.exec(st);
                if (mMp) {
                    const val = mMp[1].trim().replace(/^"+|"+$/g, "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
                    const parts = val.split("/").filter(Boolean);
                    const refMod = (parts.length >= 2 && parts[0].toLowerCase() === "mods")
                        ? parts[1]
                        : (parts.length > 0 ? parts[parts.length - 1] : "");
                    if (refMod && refMod.toLowerCase() !== activeMod.toLowerCase() && refMod.toLowerCase() !== "bf1942") {
                        const existsLocal = Boolean(manifestModsDir && findSubdirCi(manifestModsDir, refMod));
                        const gameModsSub = gameDir ? findSubdirCi(gameDir, "Mods") : null;
                        const existsGame = Boolean(gameModsSub && findSubdirCi(gameModsSub, refMod));
                        if (!existsLocal && !existsGame) {
                            manifestDiags.push(
                                new Diagnostic(
                                    "MISSING_PARENT_MOD",
                                    "ERROR",
                                    initDisp,
                                    ln,
                                    `game.addModPath references parent mod '${refMod}', which was not found under Mods/.`,
                                    initAbs
                                )
                            );
                        }
                    }
                }
            }
        } catch (_err) { /* ignore */ }
    }

    analyzer.validateReferences(targetLayers);
    analyzer.validateWavSampleRates({ inLevel: false, targetLayers: targetLayerSet });

    const targetPrefixes = targetLayers.map((ly) => `[${ly}`);
    const allDiags = manifestDiags.slice();
    for (const d of analyzer.diagnostics) {
        if (!targetPrefixes.some((p) => d.filePath.startsWith(p))) continue;
        if (mode === "errors" && d.severity !== "ERROR") continue;
        allDiags.push(d);
    }

    const vanillaOverrides = [];
    for (const [k, rec] of analyzer.objectTemplates.entries()) {
        if (!lowerLayersTemplates.has(k) || !rec.definedLayers.some((ly) => targetLayerSet.has(ly))) {
            continue;
        }
        const modBlocks = rec.blocks.filter((b) => targetLayerSet.has(b.layer));
        const baseBlocks = rec.blocks.filter((b) => !targetLayerSet.has(b.layer));
        const modBlk = modBlocks.length > 0 ? modBlocks[modBlocks.length - 1] : null;
        const baseBlk = baseBlocks.find((b) => b.action === "create") || (baseBlocks.length > 0 ? baseBlocks[0] : null);
        vanillaOverrides.push({
            name: rec.name,
            type: rec.templateType || "",
            action: modBlk ? modBlk.action : "create",
            mod_file: modBlk ? modBlk.filePath : "",
            mod_line: modBlk ? modBlk.startLine : 1,
            mod_abs_path: modBlk ? modBlk.absPath : "",
            mod_rfa_path: modBlk ? modBlk.rfaPath : "",
            mod_rfa_member: modBlk ? modBlk.rfaMember : "",
            base_layer: baseBlk ? baseBlk.layer : "VANILLA",
            base_file: baseBlk ? baseBlk.filePath : "",
            base_line: baseBlk ? baseBlk.startLine : 1,
            base_abs_path: baseBlk ? baseBlk.absPath : "",
            base_rfa_path: baseBlk ? baseBlk.rfaPath : "",
            base_rfa_member: baseBlk ? baseBlk.rfaMember : ""
        });
    }
    vanillaOverrides.sort((a, b) => cmpCodepoint(String(a.name).toLowerCase(), String(b.name).toLowerCase()));
    const overridesCount = vanillaOverrides.length;

    const grouped = new Map();
    for (const d of allDiags) {
        const cat = categorizeModRelpath(d.filePath);
        if (!grouped.has(cat)) grouped.set(cat, []);
        grouped.get(cat).push(d.toDict());
    }

    const results = [];
    let totalErrors = 0;
    let totalWarnings = 0;
    const sortedCats = Array.from(grouped.keys()).sort((a, b) => cmpCodepoint(a.toLowerCase(), b.toLowerCase()));
    for (const cat of sortedCats) {
        const dlist = grouped.get(cat);
        let errCnt = 0;
        let warnCnt = 0;
        for (const d of dlist) {
            if (d.severity === "ERROR") errCnt++;
            else if (d.severity === "WARN") warnCnt++;
        }
        totalErrors += errCnt;
        totalWarnings += warnCnt;
        results.push({
            level: cat,
            archives: targetLayers.slice(),
            errors: errCnt,
            warnings: warnCnt,
            depends_on: [],
            diagnostics: dlist
        });
    }

    // Optional: audit all levels belonging to this mod reusing base+mod VFS & analyzer snapshot
    const levelTargets = [];
    const installedLevels = new Set();
    const depGraph = [];
    let levelsWithCrossDeps = 0;

    if (includeLevels) {
        const seenLevelKeys = new Set();
        if (resolvedRoot) {
            const bfSub = findSubdirCi(resolvedRoot, "bf1942");
            const lvlsSub = bfSub ? findSubdirCi(bfSub, "levels") : null;
            if (lvlsSub) {
                try {
                    const children = fs.readdirSync(lvlsSub, { withFileTypes: true })
                        .filter((e) => e.isDirectory())
                        .sort((a, b) => cmpCodepoint(a.name.toLowerCase(), b.name.toLowerCase()));
                    for (const ch of children) {
                        const chPath = resolveRealPath(path.join(lvlsSub, ch.name));
                        if (isUnpackedLevelDir(chPath)) {
                            const key = ch.name.toLowerCase();
                            seenLevelKeys.add(key);
                            installedLevels.add(key);
                            levelTargets.push([ch.name, [], chPath]);
                        }
                    }
                } catch (_err) { /* ignore */ }
            }
            if (manifestModsDir) {
                const { grouped: groupedLocal, allInstalled: instLocal } = discoverModLevels(resolvedRoot, activeMod);
                for (const x of instLocal) installedLevels.add(x);
                for (const [lvlName, rfas] of groupedLocal) {
                    if (!seenLevelKeys.has(lvlName.toLowerCase())) {
                        seenLevelKeys.add(lvlName.toLowerCase());
                        levelTargets.push([lvlName, rfas, null]);
                    }
                }
            }
            if (gameDir) {
                const { allInstalled: instGame } = discoverModLevels(gameDir, activeMod);
                for (const x of instGame) installedLevels.add(x);
            }
        } else if (gameDir) {
            const { grouped: groupedMod, allInstalled: instMod } = discoverModLevels(gameDir, activeMod);
            for (const x of instMod) installedLevels.add(x);
            for (const [lvlName, rfas] of groupedMod) {
                levelTargets.push([lvlName, rfas, null]);
            }
        }

        const totalLvls = levelTargets.length;
        const allLvlRfas = [];
        for (const [, rfas] of levelTargets) allLvlRfas.push(...rfas);
        let lvlRfaListings = {};
        if (allLvlRfas.length > 0) {
            emitProgress(`PROGRESS 0/${Math.max(1, totalLvls)} Listing ${allLvlRfas.length} level archive headers...`);
            lvlRfaListings = rfaArchive.listRfaEntriesMulti(allLvlRfas);
        }

        const chunkSize = 12;
        let doneLvls = 0;
        for (let startIdx = 0; startIdx < totalLvls; startIdx += chunkSize) {
            const chunk = levelTargets.slice(startIdx, startIdx + chunkSize);
            const chunkJobs = {};
            const chunkSmJobs = {};
            const chunkWavJobs = {};

            for (const [, rfas] of chunk) {
                if (!rfas || rfas.length === 0) continue;
                const winning = new Map();
                const winningSm = new Map();
                const winningWav = new Map();
                for (const rfaP of rfas) {
                    const rfaStr = resolveRealPath(rfaP);
                    for (const item of lvlRfaListings[rfaStr] || []) {
                        const normM = item.norm;
                        const rel = normM.replace(RE_LEVEL_RFA_PREFIX, "");
                        if (/\.(?:con|inc|rcm|ssc|rs)$/.test(rel)) {
                            winning.set(rel, [rfaStr, normM]);
                        } else if (rel.endsWith(".sm")) {
                            winningSm.set(rel, [rfaStr, normM]);
                        } else if (rel.endsWith(".wav") && wavFolderExpectedRate(rel) !== null) {
                            winningWav.set(rel, [rfaStr, normM]);
                        }
                    }
                }
                const addGroupedJobs = (winMap, destObj) => {
                    const byRfa = new Map();
                    for (const [rfaStr, normM] of winMap.values()) {
                        if (!byRfa.has(rfaStr)) byRfa.set(rfaStr, new Set());
                        byRfa.get(rfaStr).add(normM);
                    }
                    for (const [rfaStr, members] of byRfa.entries()) {
                        if (!destObj[rfaStr]) destObj[rfaStr] = [];
                        destObj[rfaStr].push(...Array.from(members).sort(cmpCodepoint));
                    }
                };
                addGroupedJobs(winning, chunkJobs);
                if (winningSm.size > 0) addGroupedJobs(winningSm, chunkSmJobs);
                if (winningWav.size > 0) addGroupedJobs(winningWav, chunkWavJobs);
            }

            const chunkTexts = Object.keys(chunkJobs).length > 0 ? rfaArchive.readRfaFilesMultiBatch(chunkJobs) : {};
            const chunkSmCols = Object.keys(chunkSmJobs).length > 0 ? rfaArchive.scanRfaSmColMatsMulti(chunkSmJobs) : {};
            const chunkWavRates = Object.keys(chunkWavJobs).length > 0 ? rfaArchive.scanRfaWavSampleRatesMulti(chunkWavJobs) : {};

            for (const [lvlName, rfas, diskDir] of chunk) {
                doneLvls++;
                emitProgress(`PROGRESS ${doneLvls}/${Math.max(1, totalLvls)} Level: ${lvlName}`);
                const hasRfas = rfas && rfas.length > 0;
                const lvlVfs = new VFSIndex({
                    levelDir: diskDir,
                    levelRfas: rfas,
                    cacheMgr,
                    preloadedBase: vfs,
                    preloadedRfaListings: hasRfas ? lvlRfaListings : null,
                    preloadedRfaTexts: hasRfas ? chunkTexts : null,
                    preloadedLevelSmCols: hasRfas ? chunkSmCols : null,
                    preloadedLevelWavRates: hasRfas ? chunkWavRates : null
                });
                if (!lvlVfs.levelName) lvlVfs.levelName = lvlName;
                const lvlAnalyzer = new BF42Analyzer(lvlVfs, {
                    ref: refData,
                    checkClassMethods,
                    baseSnapshot: analyzer
                });
                if (lvlVfs.levelFiles.size > 0) {
                    lvlAnalyzer.loadLevel();
                    lvlAnalyzer.validateReferences();
                }

                const diagsDicts = [];
                const crossDepCounts = new Map();
                const crossDepNames = new Map();
                for (const d of lvlAnalyzer.diagnostics) {
                    if (d.code === "CROSS_LEVEL_DEPENDENCY") {
                        const mRef = RE_CROSS_LEVEL_REF_SEARCH.exec(d.message);
                        const refLvl = mRef ? mRef[2] : "";
                        if (refLvl) {
                            const rlKey = refLvl.toLowerCase();
                            crossDepCounts.set(rlKey, (crossDepCounts.get(rlKey) || 0) + 1);
                            if (!crossDepNames.has(rlKey)) crossDepNames.set(rlKey, refLvl);
                        }
                    }
                    if (mode === "errors" && d.severity !== "ERROR" && !(d.code === "CROSS_LEVEL_DEPENDENCY" && d.severity !== "INFO")) {
                        continue;
                    }
                    const dd = d.toDict();
                    if (d.code === "CROSS_LEVEL_DEPENDENCY") {
                        const mRef = RE_CROSS_LEVEL_REF_SEARCH.exec(d.message);
                        if (mRef) {
                            const rl = mRef[2];
                            dd.target_level = rl;
                            dd.target_installed = installedLevels.has(rl.toLowerCase());
                        }
                    }
                    diagsDicts.push(dd);
                }

                const depEntries = Array.from(crossDepCounts.keys())
                    .sort(cmpCodepoint)
                    .map((k) => ({
                        target: crossDepNames.get(k),
                        installed: installedLevels.has(k),
                        count: crossDepCounts.get(k)
                    }));
                if (depEntries.length > 0) {
                    levelsWithCrossDeps++;
                    depGraph.push({ level: lvlName, depends_on: depEntries });
                }

                if (diagsDicts.length > 0) {
                    let errCnt = 0;
                    let warnCnt = 0;
                    for (const d of diagsDicts) {
                        if (d.severity === "ERROR") errCnt++;
                        else if (d.severity === "WARN") warnCnt++;
                    }
                    totalErrors += errCnt;
                    totalWarnings += warnCnt;
                    results.push({
                        level: `Level: ${lvlName}`,
                        archives: hasRfas ? rfas.map((p) => path.basename(p)) : [String(diskDir)],
                        errors: errCnt,
                        warnings: warnCnt,
                        depends_on: depEntries,
                        diagnostics: diagsDicts
                    });
                }
            }
        }
    }

    let totalInfos = 0;
    for (const r of results) {
        for (const d of r.diagnostics || []) {
            const sv = String(d.severity || "").toUpperCase();
            if (sv !== "ERROR" && sv !== "WARN") totalInfos++;
        }
    }

    cacheMgr.flushFileCache();
    return {
        ok: true,
        audit_kind: includeLevels ? "full-mod" : "mod",
        mod: activeMod,
        source: sourceLabel,
        mode,
        scripts_scanned: totalScripts,
        overrides_count: overridesCount,
        vanilla_overrides: vanillaOverrides,
        total_levels: includeLevels ? levelTargets.length : totalScripts,
        levels_with_issues: results.length,
        levels_with_cross_deps: levelsWithCrossDeps,
        total_errors: totalErrors,
        total_warnings: totalWarnings,
        total_infos: totalInfos,
        dependency_graph: depGraph,
        results
    };
}

// --- Cross-Mod Find Template Usages ---

function classifyUsageRole(strippedLine) {
    const low = strippedLine.toLowerCase();
    if (/^(?:objecttemplate|geometrytemplate|lodselectortemplate|aitemplate|networkableinfo)\.create\b/.test(low)) {
        return "create";
    }
    if (/^(?:objecttemplate|geometrytemplate)\.(?:set)?active\b/.test(low)) {
        return "active";
    }
    if (/^object\.create\b/.test(low) || /^objecttemplate\.setobjecttemplate\b/.test(low)) {
        return "spawn";
    }
    if (/^(?:objecttemplate\.(?:addtemplate|geometry|(?:set)?projectiletemplate|addarmoreffect|aitemplate|lodselector|(?:set)?visiblebarreltemplate|(?:set)?startoneffects|template)|game\.set(?:kit|teamskin))\b/.test(low)) {
        return "child";
    }
    return "reference";
}

function scanConTextForTemplate(text, tokRe, targetLow, disp, layer, absPath = "", rfaPath = "", rfaMember = "") {
    const hits = [];
    if (!text || !text.toLowerCase().includes(targetLow)) return hits;
    let inBlock = false;
    const lines = splitLinesPython(text);
    for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const s = lines[i].trim();
        if (!s) continue;
        if (inBlock) {
            if (RE_END_REM.test(s)) inBlock = false;
            continue;
        }
        if (RE_BEGIN_REM.test(s)) {
            inBlock = true;
            continue;
        }
        if (RE_LINE_COMMENT.test(s)) continue;
        if (!tokRe.test(s)) continue;
        hits.push({
            file: disp,
            line: lineNo,
            role: classifyUsageRole(s),
            snippet: s.length <= 120 ? s : `${s.slice(0, 117)}...`,
            abs_path: absPath,
            rfa_path: rfaPath,
            rfa_member: rfaMember,
            layer
        });
    }
    return hits;
}

function runFindTemplateUsages({
    templateName,
    gameDir = null,
    modName = null,
    modRoot = null
}) {
    const tpl = String(templateName || "").trim();
    if (!tpl) {
        throw new Error("Template name must not be empty.");
    }
    const targetLow = tpl.toLowerCase();
    const escaped = tpl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokRe = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, "i");

    let resolvedRoot = null;
    let activeMod = modName || "bf1942";
    const modHits = [];
    const levelTargets = [];
    const seenLevels = new Set();

    if (modRoot) {
        const stack = discoverModRootLayers(modRoot, modName, gameDir);
        resolvedRoot = stack.mod_root;
        activeMod = stack.mod_name;
        const manifestModsDir = stack.manifest_mods_dir || null;

        for (const rootSub of ["objects", "animations"]) {
            const subDir = findSubdirCi(resolvedRoot, rootSub);
            if (!subDir) continue;
            for (const [dp, , fns] of walkDirTopDown(subDir)) {
                for (const fn of fns.slice().sort(cmpCodepoint)) {
                    const fl = fn.toLowerCase();
                    if (!fl.endsWith(".con") && !fl.endsWith(".inc")) continue;
                    const fp = resolveRealPath(path.join(dp, fn));
                    let txt;
                    try {
                        txt = fs.readFileSync(fp, "latin1");
                    } catch (_err) {
                        continue;
                    }
                    const rel = relativePosix(fp, resolvedRoot);
                    modHits.push(
                        ...scanConTextForTemplate(txt, tokRe, targetLow, `[${activeMod.toUpperCase()}]/${rel}`, activeMod.toUpperCase(), fp)
                    );
                }
            }
        }
        const bfSub = findSubdirCi(resolvedRoot, "bf1942");
        const gameSub = bfSub ? findSubdirCi(bfSub, "game") : null;
        if (gameSub) {
            for (const [dp, , fns] of walkDirTopDown(gameSub)) {
                for (const fn of fns.slice().sort(cmpCodepoint)) {
                    const fl = fn.toLowerCase();
                    if (!fl.endsWith(".con") && !fl.endsWith(".inc")) continue;
                    const fp = resolveRealPath(path.join(dp, fn));
                    let txt;
                    try {
                        txt = fs.readFileSync(fp, "latin1");
                    } catch (_err) {
                        continue;
                    }
                    const rel = relativePosix(fp, resolvedRoot);
                    modHits.push(
                        ...scanConTextForTemplate(txt, tokRe, targetLow, `[${activeMod.toUpperCase()}]/${rel}`, activeMod.toUpperCase(), fp)
                    );
                }
            }
        }

        const lvlsSub = bfSub ? findSubdirCi(bfSub, "levels") : null;
        if (lvlsSub) {
            try {
                const children = fs.readdirSync(lvlsSub, { withFileTypes: true })
                    .filter((e) => e.isDirectory())
                    .sort((a, b) => cmpCodepoint(a.name.toLowerCase(), b.name.toLowerCase()));
                for (const ch of children) {
                    const chPath = resolveRealPath(path.join(lvlsSub, ch.name));
                    if (isUnpackedLevelDir(chPath)) {
                        seenLevels.add(ch.name.toLowerCase());
                        levelTargets.push([ch.name, [], chPath]);
                    }
                }
            } catch (_err) { /* ignore */ }
        }
        if (manifestModsDir) {
            const { grouped: groupedLocal } = discoverModLevels(resolvedRoot, activeMod);
            for (const [lvlName, rfas] of groupedLocal) {
                if (!seenLevels.has(lvlName.toLowerCase())) {
                    seenLevels.add(lvlName.toLowerCase());
                    levelTargets.push([lvlName, rfas, null]);
                }
            }
        }
    } else if (gameDir) {
        const layers = discoverGameArchiveLayers(gameDir, activeMod);
        const modRfas = [];
        for (const [lbl, rfaList] of layers) {
            if (lbl.toUpperCase() === activeMod.toUpperCase() || (activeMod.toLowerCase() === "bf1942" && lbl.toUpperCase() === "VANILLA")) {
                for (const rp of rfaList) {
                    const bn = path.basename(rp).toLowerCase();
                    if (bn.startsWith("objects") || bn.startsWith("game") || bn.startsWith("animations")) {
                        modRfas.push(rp);
                    }
                }
            }
        }
        if (modRfas.length > 0) {
            const listings = rfaArchive.listRfaEntriesMulti(modRfas);
            const winningMod = new Map();
            for (const rp of modRfas) {
                const rpStr = resolveRealPath(rp);
                for (const item of listings[rpStr] || []) {
                    const nm = item.norm;
                    if (nm.endsWith(".con") || nm.endsWith(".inc")) {
                        winningMod.set(nm, [rpStr, item.path || nm]);
                    }
                }
            }
            const jobs = {};
            const origLookup = new Map();
            const sortedWin = Array.from(winningMod.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
            for (const [nm, [rpStr, orig]] of sortedWin) {
                if (!jobs[rpStr]) jobs[rpStr] = [];
                jobs[rpStr].push(nm);
                origLookup.set(`${rpStr}\0${nm}`, orig);
            }
            const extracted = Object.keys(jobs).length > 0 ? rfaArchive.readRfaFilesMultiBatch(jobs) : {};
            for (const [rpStr, fmap] of Object.entries(extracted)) {
                const rpName = path.basename(rpStr);
                const sortedF = Object.entries(fmap || {}).sort((a, b) => cmpCodepoint(a[0], b[0]));
                for (const [nm, txt] of sortedF) {
                    const orig = origLookup.get(`${rpStr}\0${nm}`) || nm;
                    modHits.push(
                        ...scanConTextForTemplate(
                            txt,
                            tokRe,
                            targetLow,
                            `[${activeMod.toUpperCase()}:${rpName}]/${orig}`,
                            activeMod.toUpperCase(),
                            "",
                            rpStr,
                            orig
                        )
                    );
                }
            }
        }
        const { grouped: groupedMod } = discoverModLevels(gameDir, activeMod);
        for (const [lvlName, rfas] of groupedMod) {
            seenLevels.add(lvlName.toLowerCase());
            levelTargets.push([lvlName, rfas, null]);
        }
    }

    const levelHitsOut = [];
    const packedRfas = [];
    for (const [, rfas] of levelTargets) packedRfas.push(...rfas);
    const rfaListings = packedRfas.length > 0 ? rfaArchive.listRfaEntriesMulti(packedRfas) : {};

    const chunkSize = 15;
    for (let start = 0; start < levelTargets.length; start += chunkSize) {
        const chunk = levelTargets.slice(start, start + chunkSize);
        const chunkJobs = {};
        const chunkWinning = new Map();

        for (const [lvlName, rfas] of chunk) {
            if (!rfas || rfas.length === 0) continue;
            const win = new Map();
            for (const rp of rfas) {
                const rpStr = resolveRealPath(rp);
                for (const item of rfaListings[rpStr] || []) {
                    const nm = item.norm;
                    const rel = nm.replace(RE_LEVEL_RFA_PREFIX, "");
                    if (rel.endsWith(".con") || rel.endsWith(".inc")) {
                        win.set(rel, [rpStr, nm, item.path || nm]);
                    }
                }
            }
            chunkWinning.set(lvlName, win);
            const byRfa = new Map();
            for (const [rpStr, nm] of win.values()) {
                if (!byRfa.has(rpStr)) byRfa.set(rpStr, new Set());
                byRfa.get(rpStr).add(nm);
            }
            for (const [rpStr, mems] of byRfa.entries()) {
                if (!chunkJobs[rpStr]) chunkJobs[rpStr] = [];
                chunkJobs[rpStr].push(...Array.from(mems).sort(cmpCodepoint));
            }
        }

        const chunkTexts = Object.keys(chunkJobs).length > 0 ? rfaArchive.readRfaFilesMultiBatch(chunkJobs) : {};

        for (const [lvlName, , diskDir] of chunk) {
            const lHits = [];
            if (diskDir && fs.existsSync(diskDir) && fs.statSync(diskDir).isDirectory()) {
                for (const [dp, , fns] of walkDirTopDown(diskDir)) {
                    for (const fn of fns.slice().sort(cmpCodepoint)) {
                        const fl = fn.toLowerCase();
                        if (!fl.endsWith(".con") && !fl.endsWith(".inc")) continue;
                        const fp = resolveRealPath(path.join(dp, fn));
                        let txt;
                        try {
                            txt = fs.readFileSync(fp, "latin1");
                        } catch (_err) {
                            continue;
                        }
                        const rel = relativePosix(fp, diskDir);
                        lHits.push(
                            ...scanConTextForTemplate(txt, tokRe, targetLow, `[LEVEL:${lvlName}]/${rel}`, "LEVEL", fp)
                        );
                    }
                }
            } else if (chunkWinning.has(lvlName)) {
                const sortedWin = Array.from(chunkWinning.get(lvlName).entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
                for (const [rel, [rpStr, nm, orig]] of sortedWin) {
                    const txt = (chunkTexts[rpStr] && chunkTexts[rpStr][nm]) || "";
                    if (!txt) continue;
                    lHits.push(
                        ...scanConTextForTemplate(txt, tokRe, targetLow, `[LEVEL:${lvlName}]/${rel}`, "LEVEL", "", rpStr, orig)
                    );
                }
            }
            if (lHits.length > 0) {
                levelHitsOut.push({
                    level: lvlName,
                    count: lHits.length,
                    hits: lHits
                });
            }
        }
    }

    const totalHits = modHits.length + levelHitsOut.reduce((acc, x) => acc + x.count, 0);
    return {
        ok: true,
        template: tpl,
        mod: activeMod,
        levels_scanned: levelTargets.length,
        levels_matched: levelHitsOut.length,
        total_hits: totalHits,
        mod_hits: modHits,
        level_hits: levelHitsOut
    };
}

// --- Schema Extractor ---

function inferArgType(token) {
    if (RE_VEC3.test(token)) return "<vec3>";
    if (RE_VEC2.test(token)) return "<vec2>";
    if (RE_INT.test(token)) return "<int>";
    if (RE_FLOAT.test(token)) return "<float>";
    if (token.startsWith("c_")) return "<const>";
    if (token.startsWith("CRD_")) return "<crd>";
    if (token.includes("|")) return "<curve>";
    return "<string>";
}

function extractSchema(vfs) {
    const commands = new Map();
    const constants = new Set();

    const allEntries = [];
    for (const e of vfs.baseFiles.values()) {
        if (e.suffix === ".con" || e.suffix === ".inc") allEntries.push(e);
    }
    for (const e of vfs.levelFiles.values()) {
        if (e.suffix === ".con" || e.suffix === ".inc") allEntries.push(e);
    }

    for (const vfsEntry of allEntries) {
        let inBlockComment = false;
        let lines;
        try {
            lines = splitLinesPython(vfs.readEntryText(vfsEntry));
        } catch (_err) {
            continue;
        }
        for (const rawLine of lines) {
            const stripped = rawLine.trim();
            if (inBlockComment) {
                if (RE_END_REM.test(stripped)) inBlockComment = false;
                continue;
            }
            if (!stripped || RE_LINE_COMMENT.test(stripped)) continue;
            if (RE_BEGIN_REM.test(stripped)) {
                inBlockComment = true;
                continue;
            }
            const cMatches = stripped.match(RE_CONST_C_G);
            if (cMatches) {
                for (const c of cMatches) constants.add(c);
            }
            const stmtText = stripped.replace(RE_RETURN_BIND, "");
            const mStmt = RE_STATEMENT.exec(stmtText);
            if (!mStmt) continue;

            const fullCmd = `${mStmt[1]}.${mStmt[2]}`;
            const cmdKey = fullCmd.toLowerCase();
            const argsStr = (mStmt[3] || "").trim();
            const sig = argsStr ? splitWsPython(argsStr).map(inferArgType).join(" ") : "";

            let entry = commands.get(cmdKey);
            if (!entry) {
                entry = { command: fullCmd, count: 0, signatures: new Set(), examples: [] };
                commands.set(cmdKey, entry);
            }
            entry.count++;
            entry.signatures.add(sig);
            if (entry.examples.length < 3 && !entry.examples.includes(stripped)) {
                entry.examples.push(stripped);
            }
        }
    }

    const serializedCommands = {};
    const sortedEntries = Array.from(commands.values())
        .sort((a, b) => cmpCodepoint(a.command.toLowerCase(), b.command.toLowerCase()));
    for (const entry of sortedEntries) {
        serializedCommands[entry.command] = {
            count: entry.count,
            signatures: Array.from(entry.signatures).sort(cmpCodepoint),
            examples: entry.examples
        };
    }

    const sortedConstants = Array.from(constants).sort(cmpCodepoint);
    return {
        engine: "Battlefield 1942 (Refractor 1)",
        total_commands: Object.keys(serializedCommands).length,
        total_constants: sortedConstants.length,
        constants: sortedConstants,
        commands: serializedCommands
    };
}

module.exports = {
    walkDirTopDown,
    scanTextCrossLevelDeps,
    isUnpackedLevelDir,
    runAuditLevels,
    categorizeModRelpath,
    runAuditMod,
    classifyUsageRole,
    scanConTextForTemplate,
    runFindTemplateUsages,
    inferArgType,
    extractSchema
};
