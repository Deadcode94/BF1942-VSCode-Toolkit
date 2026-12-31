"use strict";

/**
 * BF1942 (Refractor 1) 5-Layer Virtual File System Index & Layer/Disk Cache Manager.
 *
 * Clean-room 1:1 port of `VFSEntry`, `LayerCacheManager`, `VFSIndex`, and mod/level
 * discovery helpers from `Scripts/tools/bf42_tool.py` & `Scripts/tools/rfa_bridge.py`,
 * backed directly in-process by `src/rfa_archive.js` and `src/bf42_xml_compiler.js`
 * (zero Python / zero subprocess spawns).
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const v8 = require("v8");

const rfaArchive = require("../rfa_archive");
const xmlCompiler = require("../bf42_xml_compiler");
const {
    REPO_ROOT,
    CACHE_SCHEMA_VERSION,
    FILE_PARSE_CACHE_VERSION,
    splitWsPython,
    cmpCodepoint,
    normVfsLookupRel,
    resolveRealPath,
    RE_LEVEL_RFA_PREFIX,
    RE_EXPLICIT_LEVEL_PATH_MATCH,
    RE_EXPLICIT_LEVEL_PATH_SEARCH,
    BASE_ASSET_SUBDIRS,
    isBaseScriptRel
} = require("./reference_data");
const {
    parseConTextToSummary,
    compileConTextToIr
} = require("./con_ir");

const { RfaError } = rfaArchive;

// --- Filesystem Case-Insensitive & Subtree Helpers ---

function findSubdirCi(parentDir, wantedName) {
    if (!parentDir) return null;
    const low = String(wantedName || "").toLowerCase();
    try {
        for (const e of fs.readdirSync(parentDir, { withFileTypes: true })) {
            if (e.isDirectory() && e.name.toLowerCase() === low) {
                return path.join(parentDir, e.name);
            }
        }
    } catch (_err) {
        return null;
    }
    return null;
}

function findFileCi(parentDir, wantedName) {
    if (!parentDir) return null;
    const low = String(wantedName || "").toLowerCase();
    try {
        for (const e of fs.readdirSync(parentDir, { withFileTypes: true })) {
            if (e.isFile() && e.name.toLowerCase() === low) {
                return path.join(parentDir, e.name);
            }
        }
    } catch (_err) {
        return null;
    }
    return null;
}

function isPathUnder(childPath, parentPath) {
    const childRes = resolveRealPath(childPath);
    const parentRes = resolveRealPath(parentPath);
    const cCmp = process.platform === "win32" ? childRes.toLowerCase() : childRes;
    const pCmp = process.platform === "win32" ? parentRes.toLowerCase() : parentRes;
    if (cCmp === pCmp) return true;
    const pWithSep = pCmp.endsWith(path.sep) ? pCmp : `${pCmp}${path.sep}`;
    return cCmp.startsWith(pWithSep);
}

function relativePosix(childPath, parentPath) {
    const childRes = resolveRealPath(childPath);
    const parentRes = resolveRealPath(parentPath);
    if (process.platform === "win32") {
        const pWithSep = parentRes.endsWith(path.sep) ? parentRes : `${parentRes}${path.sep}`;
        if (childRes.toLowerCase() === parentRes.toLowerCase()) return "";
        if (childRes.toLowerCase().startsWith(pWithSep.toLowerCase())) {
            return childRes.slice(pWithSep.length).replace(/\\/g, "/");
        }
    }
    return path.relative(parentRes, childRes).replace(/\\/g, "/");
}

// --- Mod & Level Discovery Helpers (1:1 with rfa_bridge.py) ---

function collectDirRfas(archivesDir) {
    if (!archivesDir) return [];
    let st = null;
    try {
        st = fs.statSync(archivesDir);
    } catch (_err) {
        return [];
    }
    if (!st.isDirectory()) return [];

    const rfas = [];
    try {
        for (const e of fs.readdirSync(archivesDir, { withFileTypes: true })) {
            if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                rfas.push(resolveRealPath(path.join(archivesDir, e.name)));
            }
        }
        const bfSub = findSubdirCi(archivesDir, "bf1942");
        if (bfSub) {
            for (const e of fs.readdirSync(bfSub, { withFileTypes: true })) {
                if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                    rfas.push(resolveRealPath(path.join(bfSub, e.name)));
                }
            }
        }
    } catch (_err) {
        return [];
    }
    return rfaArchive.sortRfaPaths(rfas);
}

function parseModInitFull(modDir) {
    const meta = rfaArchive.parseModInit(modDir);
    const arch = findSubdirCi(modDir, "Archives");
    let archiveCount = 0;
    let levelRfaCount = 0;
    if (arch) {
        try {
            for (const e of fs.readdirSync(arch, { withFileTypes: true })) {
                if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) archiveCount++;
            }
        } catch (_err) { /* ignore */ }
        const bfSub = findSubdirCi(arch, "bf1942");
        const lvlDir = bfSub ? findSubdirCi(bfSub, "levels") : null;
        if (lvlDir) {
            try {
                for (const e of fs.readdirSync(lvlDir, { withFileTypes: true })) {
                    if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) levelRfaCount++;
                }
            } catch (_err) { /* ignore */ }
        }
    }
    return {
        folder: meta.folder,
        name: meta.name,
        version: meta.version,
        info: meta.info,
        mod_paths: meta.mod_paths,
        archive_count: archiveCount,
        level_rfa_count: levelRfaCount
    };
}

function listInstalledMods(gameDir) {
    const modsDir = findSubdirCi(gameDir, "Mods");
    if (!modsDir) return [];
    let entries = [];
    try {
        entries = fs.readdirSync(modsDir, { withFileTypes: true });
    } catch (_err) {
        return [];
    }

    const mods = [];
    for (const e of entries) {
        if (!e.isDirectory()) continue;
        const mPath = path.join(modsDir, e.name);
        if (!findSubdirCi(mPath, "Archives") && !findFileCi(mPath, "Init.con")) {
            continue;
        }
        const meta = parseModInitFull(mPath);
        meta.cascade = rfaArchive.resolveModCascade(gameDir, e.name);
        mods.push(meta);
    }

    mods.sort((a, b) => {
        const rankA = a.folder.toLowerCase() === "bf1942" ? 0 : 1;
        const rankB = b.folder.toLowerCase() === "bf1942" ? 0 : 1;
        if (rankA !== rankB) return rankA - rankB;
        return cmpCodepoint(a.folder.toLowerCase(), b.folder.toLowerCase());
    });
    return mods;
}

function discoverGameArchiveLayers(gameDir, modName = null) {
    const modsDir = findSubdirCi(gameDir, "Mods");
    if (!modsDir) return [];
    const layers = [];
    for (const mname of rfaArchive.resolveModCascade(gameDir, modName)) {
        const mdir = findSubdirCi(modsDir, mname);
        if (!mdir) continue;
        const archivesDir = findSubdirCi(mdir, "Archives");
        if (!archivesDir) continue;
        const rfas = collectDirRfas(archivesDir);
        if (rfas.length > 0) {
            const actualName = path.basename(mdir);
            const label = actualName.toLowerCase() === "bf1942" ? "BF1942" : `MOD:${actualName}`;
            layers.push([label, rfas]);
        }
    }
    return layers;
}

function discoverModRootLayers(modRoot, modName = null, fallbackGameDir = null) {
    const resolvedCand = rfaArchive.resolveUnpackedModRoot(modRoot);
    const resolvedRoot = resolveRealPath(resolvedCand || modRoot);
    const localModsDir = findSubdirCi(resolvedRoot, "Mods");
    const fallbackModsDir = fallbackGameDir ? findSubdirCi(fallbackGameDir, "Mods") : null;

    let detectedMod = String(modName || "").trim();
    let localModDir = null;
    if (detectedMod && localModsDir) {
        localModDir = findSubdirCi(localModsDir, detectedMod);
    }
    if (!detectedMod && localModsDir) {
        try {
            const dirs = fs.readdirSync(localModsDir, { withFileTypes: true })
                .filter((e) => e.isDirectory())
                .sort((a, b) => cmpCodepoint(a.name.toLowerCase(), b.name.toLowerCase()));
            for (const d of dirs) {
                if (d.name.toLowerCase() !== "bf1942") {
                    detectedMod = d.name;
                    localModDir = path.join(localModsDir, d.name);
                    break;
                }
            }
        } catch (_err) { /* ignore */ }
    }
    if (!detectedMod) {
        detectedMod = path.basename(resolvedRoot).toLowerCase() === "src"
            ? path.basename(path.dirname(resolvedRoot))
            : path.basename(resolvedRoot);
    }

    const rfaLayers = [];

    // Layer 5: Vanilla bf1942 .rfa(s)
    const bfLocal = localModsDir ? findSubdirCi(localModsDir, "bf1942") : null;
    let bfRfas = collectDirRfas(bfLocal ? findSubdirCi(bfLocal, "Archives") : null);
    if (bfRfas.length === 0 && fallbackModsDir) {
        const bfFb = findSubdirCi(fallbackModsDir, "bf1942");
        bfRfas = collectDirRfas(bfFb ? findSubdirCi(bfFb, "Archives") : null);
    }
    if (bfRfas.length > 0) {
        rfaLayers.push(["BF1942", bfRfas]);
    }

    // Layer 4: Parent cascade mods
    if (localModDir) {
        const meta = rfaArchive.parseModInit(localModDir);
        const rawPaths = meta.mod_paths || [];
        const seenParents = new Set(["bf1942", detectedMod.toLowerCase()]);
        for (let i = rawPaths.length - 1; i >= 0; i--) {
            const parent = rawPaths[i];
            const pl = parent.toLowerCase();
            if (seenParents.has(pl)) continue;
            seenParents.add(pl);
            const pdir = (localModsDir ? findSubdirCi(localModsDir, parent) : null) ||
                (fallbackModsDir ? findSubdirCi(fallbackModsDir, parent) : null);
            const pRfas = collectDirRfas(pdir ? findSubdirCi(pdir, "Archives") : null);
            if (pRfas.length > 0 && pdir) {
                rfaLayers.push([`MOD:${path.basename(pdir)}`, pRfas]);
            }
        }
    }

    // Layer 3: Hybrid local packed .rfa(s)
    if (localModDir) {
        const hybridRfas = collectDirRfas(findSubdirCi(localModDir, "Archives"));
        if (hybridRfas.length > 0) {
            rfaLayers.push([`MOD_HYBRID:${detectedMod}`, hybridRfas]);
        }
    }

    // Layer 2: Unpacked mod folders inside resolvedRoot
    const baseDirLayers = [[`MOD:${detectedMod}`, resolvedRoot]];

    return {
        mod_root: resolvedRoot,
        mod_name: detectedMod,
        rfa_layers: rfaLayers,
        base_dir_layers: baseDirLayers
    };
}

function discoverModLevels(gameDir, modName = null) {
    const modsDir = findSubdirCi(gameDir, "Mods");
    if (!modsDir) return { grouped: [], allInstalled: new Set() };

    const cascade = rfaArchive.resolveModCascade(gameDir, modName);
    const targetMod = cascade.length > 0 ? cascade[cascade.length - 1] : "bf1942";

    const byModLevel = new Map();
    const allInstalled = new Set();
    const displayNames = new Map();

    for (const mname of cascade) {
        const mdir = findSubdirCi(modsDir, mname);
        if (!mdir) continue;
        const arch = findSubdirCi(mdir, "Archives");
        const bfSub = arch ? findSubdirCi(arch, "bf1942") : null;
        const lvlDir = bfSub ? findSubdirCi(bfSub, "levels") : null;
        if (!lvlDir) continue;
        const modMap = new Map();
        let dirEntries = [];
        try {
            dirEntries = fs.readdirSync(lvlDir, { withFileTypes: true });
        } catch (_err) {
            dirEntries = [];
        }
        for (const e of dirEntries) {
            if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
            const fullP = resolveRealPath(path.join(lvlDir, e.name));
            const pk = rfaArchive.parseRfaPatchKey(fullP);
            const baseStem = pk.baseStemLower;
            allInstalled.add(baseStem);
            if (!displayNames.has(baseStem)) {
                displayNames.set(baseStem, pk.baseStemOrig);
            }
            if (!modMap.has(baseStem)) modMap.set(baseStem, []);
            modMap.get(baseStem).push(fullP);
        }
        byModLevel.set(mname.toLowerCase(), modMap);
    }

    const targetMap = byModLevel.get(targetMod.toLowerCase());
    const targetStems = targetMap ? Array.from(targetMap.keys()).sort(cmpCodepoint) : [];
    const grouped = [];
    for (const stem of targetStems) {
        const combined = [];
        for (const mname of cascade) {
            const mMap = byModLevel.get(mname.toLowerCase());
            const paths = mMap ? mMap.get(stem) : null;
            if (paths && paths.length > 0) {
                combined.push(...rfaArchive.sortRfaPaths(paths));
            }
        }
        if (combined.length > 0) {
            grouped.push([displayNames.get(stem) || stem, combined]);
        }
    }
    return { grouped, allInstalled };
}

function discoverLevelRfasReal(gameDir, levelName, modName = null) {
    return rfaArchive.discoverLevelRfas(gameDir, levelName, modName).map((p) => resolveRealPath(p));
}

function compileModXmls(modRoot, { modName = null, onlyChanged = true } = {}) {
    const info = rfaArchive.discoverModXmlTargets(modRoot, modName);
    const jobs = [];
    const skippedUpToDate = [];
    for (const t of info.targets) {
        if (onlyChanged && t.up_to_date) {
            skippedUpToDate.push({
                kind: t.kind,
                name: t.name,
                source: t.source,
                output: t.output
            });
        } else {
            jobs.push({
                kind: t.kind,
                source: t.source,
                output: t.output
            });
        }
    }
    let compiled = [];
    let errors = [];
    if (jobs.length > 0) {
        const res = xmlCompiler.compileXmlJobs(jobs);
        compiled = res.compiled || [];
        errors = res.errors || [];
    }
    return {
        mod_root: info.mod_root,
        mod_name: info.mod_name,
        compiled,
        skipped_up_to_date: skippedUpToDate,
        errors
    };
}

// --- VFSEntry ---

class VFSEntry {
    constructor(layer, relPath, sourceKind, { diskPath = null, rfaPath = null, rfaMember = null } = {}) {
        this.layer = layer;
        this.relPath = relPath;
        this.sourceKind = sourceKind; // "disk" | "rfa"
        this.diskPath = diskPath ? String(diskPath) : null;
        this.rfaPath = rfaPath ? String(rfaPath) : null;
        this.rfaMember = rfaMember !== null && rfaMember !== undefined ? String(rfaMember) : null;
        this._absCache = null;
        this._rfaCache = null;
        this._statCache = null; // [sizeNumber, mtimeNsString]
    }

    get suffix() {
        const idxSlash = this.relPath.lastIndexOf("/");
        const name = idxSlash >= 0 ? this.relPath.slice(idxSlash + 1) : this.relPath;
        const idxDot = name.lastIndexOf(".");
        if (idxDot >= 0) {
            return `.${name.slice(idxDot + 1).toLowerCase()}`;
        }
        return "";
    }

    get parentRel() {
        const idx = this.relPath.lastIndexOf("/");
        return idx >= 0 ? this.relPath.slice(0, idx) : "";
    }

    rfaPathStr() {
        if (this._rfaCache === null) {
            this._rfaCache = this.rfaPath ? resolveRealPath(this.rfaPath) : "";
        }
        return this._rfaCache;
    }

    absPathStr() {
        if (this._absCache === null) {
            this._absCache = this.diskPath ? resolveRealPath(this.diskPath) : "";
        }
        return this._absCache;
    }

    uniqueId() {
        if (this.sourceKind === "rfa" && this.rfaPath && this.rfaMember) {
            return `rfa://${this.rfaPathStr()}::${this.rfaMember.toLowerCase()}`;
        }
        if (this.diskPath) {
            return this.absPathStr();
        }
        return `${this.layer}::${this.relPath}`;
    }

    displayPath() {
        if (this.sourceKind === "rfa" && this.rfaPath) {
            return `[${this.layer}:${path.basename(this.rfaPath)}]/${this.relPath}`;
        }
        return `[${this.layer}]/${this.relPath}`;
    }

    toSourceDict() {
        const out = {
            layer: this.layer,
            source_kind: this.sourceKind,
            rel_path: this.relPath,
            display: this.displayPath()
        };
        if (this.diskPath) {
            out.abs_path = this.absPathStr();
        }
        if (this.rfaPath) {
            out.rfa_path = this.rfaPathStr();
            out.rfa_member = this.rfaMember || this.relPath;
        }
        return out;
    }
}

// --- Mesh Stem / Relpath Indexing Helper ---

const MESH_EXTS = new Set(["sm", "rs", "tm", "msh"]);
const MESH_ROOT_PREFIXES = ["standardmesh/", "aimeshes/", "treemesh/"];

function collectMeshFromRel(relLower, stems, relpaths) {
    const idxSlash = relLower.lastIndexOf("/");
    const basename = idxSlash >= 0 ? relLower.slice(idxSlash + 1) : relLower;
    const idxDot = basename.lastIndexOf(".");
    if (idxDot < 0) return;
    const stem = basename.slice(0, idxDot);
    const ext = basename.slice(idxDot + 1);
    if (MESH_EXTS.has(ext)) {
        stems.add(stem);
        for (const prefix of MESH_ROOT_PREFIXES) {
            if (relLower.startsWith(prefix)) {
                const sub = relLower.slice(prefix.length);
                relpaths.add(sub);
                const subDot = sub.lastIndexOf(".");
                if (subDot >= 0) relpaths.add(sub.slice(0, subDot));
            }
        }
    }
}

// --- Per-Layer RFA Cache + Whole-File Disk Parse Cache ---

// Process-wide warm LRU for parsed layer JSON payloads (max 8 layers in memory)
const _inMemLayerCache = new Map();
const MAX_MEM_LAYER_CACHE = 8;

class LayerCacheManager {
    constructor({ cacheDir = null, enabled = true } = {}) {
        this.enabled = Boolean(enabled);
        this.cacheDir = cacheDir ? path.resolve(cacheDir) : path.join(REPO_ROOT, ".cache");
        this._fileCacheLoaded = false;
        this._fileCacheDirty = false;
        this._fileCacheRefFp = "";
        this._smDiskCache = new Map();  // keyLower -> [sizeNum, mtimeNsStr, cols]
        this._conDiskCache = new Map(); // keyLower -> [sizeNum, mtimeNsStr, irOps]
        this.stats = { sm_hits: 0, sm_misses: 0, con_hits: 0, con_misses: 0 };
    }

    _fileCachePath() {
        return path.join(this.cacheDir, `file_parse_cache_v${FILE_PARSE_CACHE_VERSION}_node.v8`);
    }

    _ensureFileCacheLoaded(refFp = "") {
        if (!this.enabled) return;
        if (this._fileCacheLoaded) {
            if (refFp && this._fileCacheRefFp && this._fileCacheRefFp !== refFp) {
                this._conDiskCache.clear();
                this._fileCacheRefFp = refFp;
                this._fileCacheDirty = true;
            } else if (refFp && !this._fileCacheRefFp) {
                this._fileCacheRefFp = refFp;
            }
            return;
        }
        this._fileCacheLoaded = true;
        const cfile = this._fileCachePath();
        try {
            if (fs.existsSync(cfile) && fs.statSync(cfile).isFile()) {
                const raw = v8.deserialize(fs.readFileSync(cfile));
                if (raw && typeof raw === "object" && raw.v === FILE_PARSE_CACHE_VERSION) {
                    if (raw.sm instanceof Map) {
                        this._smDiskCache = raw.sm;
                    }
                    const savedRefFp = String(raw.ref_fp || "");
                    if (raw.con instanceof Map && (!refFp || savedRefFp === refFp)) {
                        this._conDiskCache = raw.con;
                        this._fileCacheRefFp = savedRefFp || refFp;
                    } else {
                        this._fileCacheRefFp = refFp;
                    }
                    return;
                }
            }
        } catch (_err) {
            // corrupted or old cache -> rebuild cleanly
        }
        this._fileCacheRefFp = refFp;
    }

    static _statSizeAndMtimeNs(filePath) {
        const st = fs.statSync(filePath, { bigint: true });
        return [Number(st.size), st.mtimeNs.toString()];
    }

    getOrScanDiskSm(fpath, absStr = null, statPair = null) {
        const pathStr = absStr || resolveRealPath(fpath);
        if (!this.enabled) {
            return rfaArchive.scanSmColMatsBuffer(fs.readFileSync(pathStr));
        }
        this._ensureFileCacheLoaded();
        let sz;
        let mt;
        try {
            if (statPair) {
                [sz, mt] = statPair;
            } else {
                [sz, mt] = LayerCacheManager._statSizeAndMtimeNs(pathStr);
            }
        } catch (_err) {
            return [];
        }
        const key = pathStr.toLowerCase();
        const hit = this._smDiskCache.get(key);
        if (hit !== undefined && hit[0] === sz && hit[1] === mt) {
            this.stats.sm_hits++;
            return hit[2].map((c) => c.slice());
        }
        this.stats.sm_misses++;
        const cols = rfaArchive.scanSmColMatsBuffer(fs.readFileSync(pathStr));
        this._smDiskCache.set(key, [sz, mt, cols.map((c) => c.slice())]);
        this._fileCacheDirty = true;
        return cols;
    }

    getOrParseDiskCon(fpath, ref, absStr = null, statPair = null) {
        const refFp = ref.cacheFingerprint();
        this._ensureFileCacheLoaded(refFp);
        const pathStr = absStr || resolveRealPath(fpath);
        const [sz, mt] = statPair || LayerCacheManager._statSizeAndMtimeNs(pathStr);
        const key = pathStr.toLowerCase();
        if (this.enabled) {
            const hit = this._conDiskCache.get(key);
            if (hit !== undefined && hit[0] === sz && hit[1] === mt) {
                this.stats.con_hits++;
                return hit[2];
            }
        }
        this.stats.con_misses++;
        const text = fs.readFileSync(pathStr, "utf8");
        const irOps = compileConTextToIr(text, ref);
        if (this.enabled) {
            this._conDiskCache.set(key, [sz, mt, irOps]);
            this._fileCacheDirty = true;
        }
        return irOps;
    }

    flushFileCache() {
        if (!this.enabled || !this._fileCacheDirty) return;
        try {
            if (this._smDiskCache.size > 40000) {
                const entries = Array.from(this._smDiskCache.entries()).slice(-30000);
                this._smDiskCache = new Map(entries);
            }
            if (this._conDiskCache.size > 60000) {
                const entries = Array.from(this._conDiskCache.entries()).slice(-45000);
                this._conDiskCache = new Map(entries);
            }
            fs.mkdirSync(this.cacheDir, { recursive: true });
            const cfile = this._fileCachePath();
            const tmp = `${cfile}.${process.pid}.tmp`;
            const payload = {
                v: FILE_PARSE_CACHE_VERSION,
                ref_fp: this._fileCacheRefFp,
                sm: this._smDiskCache,
                con: this._conDiskCache
            };
            fs.writeFileSync(tmp, v8.serialize(payload));
            rfaArchive.atomicReplaceFile(tmp, cfile);
            this._fileCacheDirty = false;
        } catch (_err) {
            // ignore cache write errors
        }
    }

    static fingerprintRfas(rfaPaths) {
        const itemStrs = [];
        for (const p of rfaPaths) {
            const rp = resolveRealPath(p);
            const st = fs.statSync(rp, { bigint: true });
            itemStrs.push(`[${JSON.stringify(rp.toLowerCase())},${st.size.toString()},${st.mtimeNs.toString()}]`);
        }
        const rawJson = `{"v":${CACHE_SCHEMA_VERSION},"rfas":[${itemStrs.join(",")}]}`;
        return crypto.createHash("sha256").update(rawJson, "utf8").digest("hex");
    }

    _cacheFile(layerLabel, fp) {
        const safe = String(layerLabel || "")
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "_")
            .replace(/^_+|_+$/g, "") || "layer";
        return path.join(this.cacheDir, `layer_${safe}_${fp.slice(0, 12)}.json`);
    }

    loadOrBuildLayer(layerLabel, rfaPaths) {
        const resolvedPaths = rfaPaths.map((p) => resolveRealPath(p));
        const fp = LayerCacheManager.fingerprintRfas(resolvedPaths);
        const memKey = `${this.cacheDir}::${layerLabel}::${fp}`;

        if (this.enabled) {
            const memHit = _inMemLayerCache.get(memKey);
            if (memHit) {
                _inMemLayerCache.delete(memKey);
                _inMemLayerCache.set(memKey, memHit);
                return [memHit, true];
            }
        }

        const cfile = this._cacheFile(layerLabel, fp);
        if (this.enabled) {
            try {
                if (fs.existsSync(cfile) && fs.statSync(cfile).isFile()) {
                    const cached = JSON.parse(fs.readFileSync(cfile, "utf8"));
                    if (cached && cached.schema_version === CACHE_SCHEMA_VERSION && cached.fingerprint === fp) {
                        if (_inMemLayerCache.size >= MAX_MEM_LAYER_CACHE) {
                            const oldest = _inMemLayerCache.keys().next().value;
                            _inMemLayerCache.delete(oldest);
                        }
                        _inMemLayerCache.set(memKey, cached);
                        return [cached, true];
                    }
                }
            } catch (_err) {
                // rebuild on invalid JSON
            }
        }

        const listed = rfaArchive.listRfaEntriesMulti(resolvedPaths);
        const filesMap = {};
        const meshStems = new Set();
        const meshRelpaths = new Set();

        for (const rfaStr of resolvedPaths) {
            for (const item of listed[rfaStr] || []) {
                const rel = item.norm;
                const orig = item.path;
                filesMap[rel] = [rfaStr, orig];
                collectMeshFromRel(rel, meshStems, meshRelpaths);
            }
        }

        const scriptsByRfa = new Map();
        const smByRfa = {};
        for (const [rel, pair] of Object.entries(filesMap)) {
            const rfaStr = pair[0];
            if (isBaseScriptRel(rel)) {
                if (!scriptsByRfa.has(rfaStr)) scriptsByRfa.set(rfaStr, []);
                scriptsByRfa.get(rfaStr).push(rel);
            }
            if (rel.endsWith(".sm")) {
                if (!smByRfa[rfaStr]) smByRfa[rfaStr] = [];
                smByRfa[rfaStr].push(rel);
            }
        }

        const parsedFiles = {};
        for (const [rfaStr, relList] of scriptsByRfa.entries()) {
            const texts = rfaArchive.readRfaFilesBatch(rfaStr, relList);
            for (const rel of relList) {
                const content = Object.prototype.hasOwnProperty.call(texts, rel) ? texts[rel] : "";
                parsedFiles[rel] = parseConTextToSummary(content);
            }
        }

        const smColMats = {};
        if (Object.keys(smByRfa).length > 0) {
            const scannedSm = rfaArchive.scanRfaSmColMatsMulti(smByRfa);
            for (const relMap of Object.values(scannedSm)) {
                for (const [rel, cols] of Object.entries(relMap || {})) {
                    if (cols && cols.length > 0) {
                        smColMats[rel] = cols;
                    }
                }
            }
        }

        const payload = {
            schema_version: CACHE_SCHEMA_VERSION,
            layer: layerLabel,
            fingerprint: fp,
            archives: resolvedPaths,
            files: filesMap,
            mesh_stems: Array.from(meshStems).sort(cmpCodepoint),
            mesh_relpaths: Array.from(meshRelpaths).sort(cmpCodepoint),
            parsed: parsedFiles,
            sm_col_mats: smColMats
        };

        if (this.enabled) {
            try {
                fs.mkdirSync(this.cacheDir, { recursive: true });
                const tmpPath = `${cfile}.${process.pid}.tmp`;
                fs.writeFileSync(tmpPath, JSON.stringify(payload), "utf8");
                rfaArchive.atomicReplaceFile(tmpPath, cfile);
            } catch (_err) {
                // ignore cache write failure
            }
            if (_inMemLayerCache.size >= MAX_MEM_LAYER_CACHE) {
                const oldest = _inMemLayerCache.keys().next().value;
                _inMemLayerCache.delete(oldest);
            }
            _inMemLayerCache.set(memKey, payload);
        }

        return [payload, false];
    }
}

// --- Virtual File System Index ---

class VFSIndex {
    constructor({
        baseDirs = null,
        levelDir = null,
        rfaLayers = null,
        levelRfas = null,
        cacheMgr = null,
        preloadedBase = null,
        preloadedRfaListings = null,
        preloadedRfaTexts = null,
        preloadedLevelSmCols = null,
        preloadedLevelWavRates = null,
        baseDirLayers = null,
        gameDir = null,
        modName = null
    } = {}) {
        if (baseDirLayers !== null && baseDirLayers !== undefined) {
            this.baseDirLayers = baseDirLayers.map(([lbl, d]) => [lbl, resolveRealPath(d)]);
            this.baseDirs = this.baseDirLayers.map(([, d]) => d);
        } else {
            const resolvedBases = (baseDirs || []).map((d) => resolveRealPath(d));
            this.baseDirs = resolvedBases;
            this.baseDirLayers = resolvedBases.map((d, idx) => [
                resolvedBases.length === 1 ? "BASE" : `BASE_${idx + 1}`,
                d
            ]);
        }

        this.levelDir = levelDir ? resolveRealPath(levelDir) : null;
        this.rfaLayers = (rfaLayers || []).map(([lbl, rfas]) => [lbl, rfas.map((p) => resolveRealPath(p))]);
        this.levelRfas = rfaArchive.sortRfaPaths((levelRfas || []).map((p) => resolveRealPath(p)));
        this.cacheMgr = cacheMgr || new LayerCacheManager({ enabled: true });
        this._preloadedBase = preloadedBase;
        this._preloadedRfaListings = preloadedRfaListings;
        this._preloadedRfaTexts = preloadedRfaTexts;
        this._preloadedLevelSmCols = preloadedLevelSmCols;
        this._preloadedLevelWavRates = preloadedLevelWavRates;
        this.gameDir = gameDir ? resolveRealPath(gameDir) : (preloadedBase ? preloadedBase.gameDir : null);
        this.modName = modName || (preloadedBase ? preloadedBase.modName : null);
        this._foreignLevelEntries = new Map();
        this.pollutingLevelEntries = [];

        this.baseFiles = preloadedBase ? preloadedBase.baseFiles : new Map();
        this.levelFiles = new Map();
        this.layerHistory = new Map();

        this.cachedParsed = preloadedBase ? preloadedBase.cachedParsed : new Map();
        this.cacheStats = preloadedBase ? preloadedBase.cacheStats.slice() : [];
        this.smColMats = preloadedBase ? preloadedBase.smColMats : new Map();
        this.levelSmColMats = new Map();

        this.meshStems = preloadedBase ? preloadedBase.meshStems : new Set();
        this.meshRelpaths = preloadedBase ? preloadedBase.meshRelpaths : new Set();
        this.levelMeshStems = new Set();
        this.levelMeshRelpaths = new Set();
        this.levelName = this.levelDir ? path.basename(this.levelDir) : null;

        this._rfaTextCache = new Map();
        this._indexAll();
    }

    static _parsedKey(layer, rel) {
        return `${layer}\0${rel}`;
    }

    getCachedSummary(layer, rel) {
        return this.cachedParsed.get(VFSIndex._parsedKey(layer, rel));
    }

    _recordEntry(targetMap, rel, entry) {
        targetMap.set(rel, entry);
        let hist = this.layerHistory.get(rel);
        if (!hist) {
            hist = [];
            this.layerHistory.set(rel, hist);
        }
        hist.push(entry);
    }

    _indexAll() {
        // 1. Base / Mod .rfa layers (lowest -> highest, per-layer cached)
        if (!this._preloadedBase) {
            for (const [layerLabel, rfaPaths] of this.rfaLayers) {
                if (!rfaPaths || rfaPaths.length === 0) continue;
                const [layerData, hit] = this.cacheMgr.loadOrBuildLayer(layerLabel, rfaPaths);
                const filesObj = layerData.files || {};
                const fileKeys = Object.keys(filesObj);
                this.cacheStats.push({
                    layer: layerLabel,
                    archives: rfaPaths.length,
                    files: fileKeys.length,
                    cache_hit: hit
                });
                for (const s of layerData.mesh_stems || []) this.meshStems.add(s);
                for (const rp of layerData.mesh_relpaths || []) this.meshRelpaths.add(rp);

                for (const rel of fileKeys) {
                    const pair = filesObj[rel];
                    const rfaStr = pair[0];
                    const origMember = pair[1];
                    const entry = new VFSEntry(layerLabel, rel, "rfa", {
                        rfaPath: rfaStr,
                        rfaMember: origMember
                    });
                    entry._rfaCache = rfaStr;
                    this._recordEntry(this.baseFiles, rel, entry);
                    if (rel.endsWith(".sm")) {
                        this.smColMats.delete(rel);
                    }
                }

                for (const [rel, summary] of Object.entries(layerData.parsed || {})) {
                    this.cachedParsed.set(VFSIndex._parsedKey(layerLabel, rel), summary);
                }

                for (const [rel, cols] of Object.entries(layerData.sm_col_mats || {})) {
                    this.smColMats.set(rel, cols);
                }
            }

            // 2. Unpacked --base / --mod-root directories
            for (const [label, bdir] of this.baseDirLayers) {
                if (!bdir || !fs.existsSync(bdir)) continue;

                const assetRoots = [];
                try {
                    for (const e of fs.readdirSync(bdir, { withFileTypes: true })) {
                        if (!e.isDirectory()) continue;
                        const elow = e.name.toLowerCase();
                        if (BASE_ASSET_SUBDIRS.has(elow)) {
                            assetRoots.push(path.join(bdir, e.name));
                        } else if (elow === "bf1942") {
                            const bfDir = path.join(bdir, e.name);
                            for (const sub of fs.readdirSync(bfDir, { withFileTypes: true })) {
                                if (sub.isDirectory() && sub.name.toLowerCase() === "game") {
                                    assetRoots.push(path.join(bfDir, sub.name));
                                }
                            }
                        }
                    }
                } catch (_err) { /* ignore */ }

                const walkTargets = assetRoots.length > 0 ? assetRoots : [bdir];
                const prefixAsObjects = assetRoots.length === 0 && path.basename(bdir).toLowerCase().startsWith("objects");
                const bdirResolved = resolveRealPath(bdir);

                const walkBaseDir = (dirStr, relPrefix) => {
                    let entries = [];
                    try {
                        entries = fs.readdirSync(dirStr, { withFileTypes: true });
                    } catch (_err) {
                        return;
                    }
                    for (const de of entries) {
                        const name = de.name;
                        const rel = relPrefix ? `${relPrefix}/${name.toLowerCase()}` : name.toLowerCase();
                        const fullPath = path.join(dirStr, name);
                        let isDir = de.isDirectory();
                        let isFile = de.isFile();
                        if (de.isSymbolicLink()) {
                            try {
                                const lst = fs.statSync(fullPath);
                                isDir = lst.isDirectory();
                                isFile = lst.isFile();
                            } catch (_e) {
                                continue;
                            }
                        }
                        if (isDir) {
                            walkBaseDir(fullPath, rel);
                        } else if (isFile) {
                            const finalRel = (prefixAsObjects && !rel.startsWith("objects/")) ? `objects/${rel}` : rel;
                            const vfsEntry = new VFSEntry(label, finalRel, "disk", { diskPath: fullPath });
                            vfsEntry._absCache = fullPath;
                            try {
                                vfsEntry._statCache = LayerCacheManager._statSizeAndMtimeNs(fullPath);
                            } catch (_e) { /* ignore */ }
                            this._recordEntry(this.baseFiles, finalRel, vfsEntry);
                            collectMeshFromRel(finalRel, this.meshStems, this.meshRelpaths);
                            if (finalRel.endsWith(".sm")) {
                                try {
                                    const cols = this.cacheMgr.getOrScanDiskSm(fullPath, fullPath, vfsEntry._statCache);
                                    if (cols && cols.length > 0) {
                                        this.smColMats.set(finalRel, cols);
                                    } else {
                                        this.smColMats.delete(finalRel);
                                    }
                                } catch (_e) { /* ignore */ }
                            }
                        }
                    }
                };

                for (const target of walkTargets) {
                    const tResolved = resolveRealPath(target);
                    const initRel = tResolved === bdirResolved ? "" : relativePosix(tResolved, bdirResolved).toLowerCase();
                    walkBaseDir(tResolved, initRel);
                }
            }
        }

        // 3. Packed level .rfa archives
        if (this.levelRfas.length > 0) {
            const listed = this._preloadedRfaListings !== null && this._preloadedRfaListings !== undefined
                ? this._preloadedRfaListings
                : rfaArchive.listRfaEntriesMulti(this.levelRfas);

            const expectedLvlStem = this.levelRfas.length > 0
                ? rfaArchive.parseRfaPatchKey(this.levelRfas[0]).baseStemLower
                : (this.levelName ? this.levelName.toLowerCase() : "");
            const expectedLvlPrefix = expectedLvlStem ? `bf1942/levels/${expectedLvlStem}/` : "";

            for (const rfaPath of this.levelRfas) {
                const rfaStr = resolveRealPath(rfaPath);
                for (const item of listed[rfaStr] || []) {
                    const rawNorm = item.norm;
                    const orig = item.path;
                    if (expectedLvlPrefix && !rawNorm.startsWith(expectedLvlPrefix)) {
                        this.pollutingLevelEntries.push([rfaStr, orig]);
                    }
                    if (!this.levelName) {
                        const mLvl = RE_EXPLICIT_LEVEL_PATH_SEARCH.exec(rawNorm);
                        if (mLvl) this.levelName = mLvl[1];
                    }
                    const rel = rawNorm.replace(RE_LEVEL_RFA_PREFIX, "");
                    const entry = new VFSEntry("LEVEL", rel, "rfa", {
                        rfaPath: rfaStr,
                        rfaMember: orig
                    });
                    entry._rfaCache = rfaStr;
                    this._recordEntry(this.levelFiles, rel, entry);
                    if (!this._preloadedBase) {
                        collectMeshFromRel(rel, this.meshStems, this.meshRelpaths);
                    }
                    collectMeshFromRel(rel, this.levelMeshStems, this.levelMeshRelpaths);
                }
            }

            // Pre-batch extract all winning .con/.inc/.ssc/.rs files from level .rfa archives
            const lvlScriptsByRfa = new Map();
            const lvlSmByRfa = new Map();
            for (const [rel, entry] of this.levelFiles.entries()) {
                if (entry.sourceKind === "rfa" && entry.rfaPath && entry.rfaMember) {
                    const suf = entry.suffix;
                    const rfaStr = entry.rfaPathStr();
                    if (suf === ".con" || suf === ".inc" || suf === ".ssc" || suf === ".rs") {
                        if (!lvlScriptsByRfa.has(rfaStr)) lvlScriptsByRfa.set(rfaStr, []);
                        lvlScriptsByRfa.get(rfaStr).push([rfaArchive.normalizeRfaMember(entry.rfaMember), entry.uniqueId()]);
                    } else if (rel.endsWith(".sm")) {
                        if (!lvlSmByRfa.has(rfaStr)) lvlSmByRfa.set(rfaStr, []);
                        lvlSmByRfa.get(rfaStr).push([rel, rfaArchive.normalizeRfaMember(entry.rfaMember)]);
                    }
                }
            }

            for (const [rfaStr, pairs] of lvlScriptsByRfa.entries()) {
                const batch = (this._preloadedRfaTexts && Object.prototype.hasOwnProperty.call(this._preloadedRfaTexts, rfaStr))
                    ? this._preloadedRfaTexts[rfaStr]
                    : rfaArchive.readRfaFilesBatch(rfaStr, pairs.map((p) => p[0]));
                for (const [normMember, uid] of pairs) {
                    if (Object.prototype.hasOwnProperty.call(batch, normMember)) {
                        this._rfaTextCache.set(uid, batch[normMember]);
                    }
                }
            }

            if (lvlSmByRfa.size > 0) {
                const missingSmJobs = {};
                for (const [rfaStr, pairs] of lvlSmByRfa.entries()) {
                    if (this._preloadedLevelSmCols && Object.prototype.hasOwnProperty.call(this._preloadedLevelSmCols, rfaStr)) {
                        const colMap = this._preloadedLevelSmCols[rfaStr] || {};
                        for (const [rel, normM] of pairs) {
                            const cols = colMap[normM];
                            if (cols && cols.length > 0) this.levelSmColMats.set(rel, cols);
                        }
                    } else {
                        missingSmJobs[rfaStr] = pairs.map((p) => p[1]);
                    }
                }
                if (Object.keys(missingSmJobs).length > 0) {
                    const scannedLvlSm = rfaArchive.scanRfaSmColMatsMulti(missingSmJobs);
                    for (const [rfaStr, pairs] of lvlSmByRfa.entries()) {
                        if (!Object.prototype.hasOwnProperty.call(missingSmJobs, rfaStr)) continue;
                        const colMap = scannedLvlSm[rfaStr] || {};
                        for (const [rel, normM] of pairs) {
                            const cols = colMap[normM];
                            if (cols && cols.length > 0) this.levelSmColMats.set(rel, cols);
                        }
                    }
                }
            }
        }

        // 4. Unpacked --level directory (highest priority)
        if (this.levelDir && fs.existsSync(this.levelDir)) {
            const ldirStr = resolveRealPath(this.levelDir);
            const walkLevelDir = (dirStr, relPrefix) => {
                let entries = [];
                try {
                    entries = fs.readdirSync(dirStr, { withFileTypes: true });
                } catch (_err) {
                    return;
                }
                for (const de of entries) {
                    const name = de.name;
                    const rel = relPrefix ? `${relPrefix}/${name.toLowerCase()}` : name.toLowerCase();
                    const fullPath = path.join(dirStr, name);
                    let isDir = de.isDirectory();
                    let isFile = de.isFile();
                    if (de.isSymbolicLink()) {
                        try {
                            const lst = fs.statSync(fullPath);
                            isDir = lst.isDirectory();
                            isFile = lst.isFile();
                        } catch (_e) {
                            continue;
                        }
                    }
                    if (isDir) {
                        walkLevelDir(fullPath, rel);
                    } else if (isFile) {
                        const vfsEntry = new VFSEntry("LEVEL", rel, "disk", { diskPath: fullPath });
                        vfsEntry._absCache = fullPath;
                        try {
                            vfsEntry._statCache = LayerCacheManager._statSizeAndMtimeNs(fullPath);
                        } catch (_e) { /* ignore */ }
                        this._recordEntry(this.levelFiles, rel, vfsEntry);
                        if (!this._preloadedBase) {
                            collectMeshFromRel(rel, this.meshStems, this.meshRelpaths);
                        }
                        collectMeshFromRel(rel, this.levelMeshStems, this.levelMeshRelpaths);
                        if (rel.endsWith(".sm")) {
                            try {
                                const cols = this.cacheMgr.getOrScanDiskSm(fullPath, fullPath, vfsEntry._statCache);
                                if (cols && cols.length > 0) {
                                    this.levelSmColMats.set(rel, cols);
                                }
                            } catch (_e) { /* ignore */ }
                        }
                    }
                }
            };
            walkLevelDir(ldirStr, "");
        }
    }

    readEntryText(entry) {
        if (entry.sourceKind === "disk" && entry.diskPath) {
            return fs.readFileSync(entry.diskPath, "utf8");
        }
        if (entry.sourceKind === "rfa" && entry.rfaPath && entry.rfaMember) {
            const uid = entry.uniqueId();
            if (this._rfaTextCache.has(uid)) {
                return this._rfaTextCache.get(uid);
            }
            const txt = rfaArchive.readRfaFileText(entry.rfaPathStr(), entry.rfaMember);
            this._rfaTextCache.set(uid, txt);
            return txt;
        }
        throw new Error(`Cannot read VFSEntry: ${entry.displayPath()}`);
    }

    hasMesh(meshRef) {
        const cleaned = String(meshRef || "")
            .trim()
            .replace(/^"+|"+$/g, "")
            .replace(/\\/g, "/")
            .replace(/^\/+/, "")
            .toLowerCase();
        if (!cleaned) return true;

        const mLvl = RE_EXPLICIT_LEVEL_PATH_SEARCH.exec(cleaned);
        if (mLvl) {
            const refLvl = mLvl[1];
            const subRel = mLvl[2];
            if (this.levelName && refLvl.toLowerCase() !== this.levelName.toLowerCase()) {
                return true;
            }
            let subClean = subRel.replace(/^\/+/, "");
            for (const prefix of MESH_ROOT_PREFIXES) {
                if (subClean.startsWith(prefix)) {
                    subClean = subClean.slice(prefix.length);
                    break;
                }
            }
            const slashIdx = subClean.lastIndexOf("/");
            const subBase = slashIdx >= 0 ? subClean.slice(slashIdx + 1) : subClean;
            if (this.levelMeshRelpaths.has(subClean) || this.levelMeshStems.has(subBase)) {
                return true;
            }
            const dotIdx = subBase.lastIndexOf(".");
            if (dotIdx >= 0 && this.levelMeshStems.has(subBase.slice(0, dotIdx))) {
                return true;
            }
            return false;
        }

        if (
            this.levelMeshStems.has(cleaned) ||
            this.levelMeshRelpaths.has(cleaned) ||
            this.meshStems.has(cleaned) ||
            this.meshRelpaths.has(cleaned)
        ) {
            return true;
        }
        const slashIdx = cleaned.lastIndexOf("/");
        const basename = slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned;
        if (this.levelMeshStems.has(basename) || this.meshStems.has(basename)) {
            return true;
        }
        const dotIdx = basename.lastIndexOf(".");
        if (dotIdx >= 0) {
            const stem = basename.slice(0, dotIdx);
            if (this.levelMeshStems.has(stem) || this.meshStems.has(stem)) {
                return true;
            }
        }
        return false;
    }

    resolvePathLookup(rawRel) {
        const rawNorm = rfaArchive.normalizeRfaMember(rawRel);
        const norm = rawNorm.replace(RE_LEVEL_RFA_PREFIX, "");

        const winner = this.levelFiles.get(norm) || this.baseFiles.get(rawNorm) || this.baseFiles.get(norm) || null;
        const history = (this.layerHistory.get(norm) || []).slice();
        if (rawNorm !== norm && this.layerHistory.has(rawNorm)) {
            for (const e of this.layerHistory.get(rawNorm)) {
                if (!history.includes(e)) history.push(e);
            }
        }

        if (!winner) {
            return { found: false, query: rawRel, normalized: norm };
        }

        const winUid = winner.uniqueId();
        const shadowed = history
            .filter((e) => e.uniqueId() !== winUid)
            .map((e) => e.toSourceDict());

        return {
            found: true,
            query: rawRel,
            normalized: winner.relPath,
            winner: winner.toSourceDict(),
            shadowed_layers: shadowed
        };
    }

    resolveRelativeEntry(currentEntry, rawTarget, inLevel, allowConSuffix = true) {
        let target = String(rawTarget || "").trim().replace(/\\/g, "/");
        if (!target) return null;

        if (target.startsWith('"')) {
            const endQuote = target.indexOf('"', 1);
            target = endQuote !== -1 ? target.slice(1, endQuote) : target.replace(/^"+|"+$/g, "");
        } else {
            const parts = splitWsPython(target);
            target = parts.length > 0 ? parts[0] : "";
        }
        if (!target) return null;

        const tLower = target.toLowerCase();
        const candidatesSuffix = [tLower];
        if (allowConSuffix && !/\.(?:con|inc|ssc|rs)$/.test(tLower)) {
            candidatesSuffix.push(`${tLower}.con`);
        }

        // 1. Relative to current file's parent directory
        const parentRel = currentEntry.parentRel;
        let virtLvlParent = "";
        if (inLevel && this.levelName) {
            const lvlRootVirt = `bf1942/levels/${this.levelName.toLowerCase()}`;
            virtLvlParent = parentRel ? `${lvlRootVirt}/${parentRel}` : lvlRootVirt;
        }

        for (const cand of candidatesSuffix) {
            const joined = normVfsLookupRel(parentRel ? `${parentRel}/${cand}` : cand).toLowerCase();
            if (inLevel && this.levelFiles.has(joined)) {
                return this.levelFiles.get(joined);
            }
            if (this.baseFiles.has(joined)) {
                return this.baseFiles.get(joined);
            }
            if (virtLvlParent && cand.startsWith("..")) {
                const virtJoined = normVfsLookupRel(`${virtLvlParent}/${cand}`).toLowerCase();
                if (this.baseFiles.has(virtJoined)) {
                    return this.baseFiles.get(virtJoined);
                }
            }
            if (currentEntry.sourceKind === "disk" && currentEntry.diskPath) {
                const direct = path.join(path.dirname(currentEntry.diskPath), cand);
                try {
                    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
                        const resolved = resolveRealPath(direct);
                        if (this.levelDir && isPathUnder(resolved, this.levelDir)) {
                            const rel = relativePosix(resolved, this.levelDir).toLowerCase();
                            return this.levelFiles.get(rel) || new VFSEntry("LEVEL", rel, "disk", { diskPath: resolved });
                        }
                        return new VFSEntry(
                            currentEntry.layer === "FILE" ? "FILE" : "BASE",
                            path.basename(resolved).toLowerCase(),
                            "disk",
                            { diskPath: resolved }
                        );
                    }
                } catch (_err) { /* ignore */ }
            }
        }

        // 2. Relative to level root
        if (inLevel && this.levelFiles.size > 0) {
            for (const cand of candidatesSuffix) {
                const norm = normVfsLookupRel(cand).toLowerCase();
                if (this.levelFiles.has(norm)) {
                    return this.levelFiles.get(norm);
                }
                const mLvl = RE_EXPLICIT_LEVEL_PATH_MATCH.exec(norm);
                if (mLvl) {
                    if (!this.levelName || mLvl[1].toLowerCase() === this.levelName.toLowerCase()) {
                        const subRel = mLvl[2].replace(/^\/+/, "");
                        if (this.levelFiles.has(subRel)) {
                            return this.levelFiles.get(subRel);
                        }
                    }
                }
            }
        }

        // 3. Relative to base / mod VFS layers
        for (const cand of candidatesSuffix) {
            const norm = normVfsLookupRel(cand).toLowerCase();
            if (this.baseFiles.has(norm)) {
                return this.baseFiles.get(norm);
            }
            for (const anchor of ["objects/", "sound/", "sounds/"]) {
                const idx = norm.indexOf(anchor);
                if (idx !== -1) {
                    const sub = norm.slice(idx);
                    if (this.baseFiles.has(sub)) {
                        return this.baseFiles.get(sub);
                    }
                }
            }
            const csIdx = norm.indexOf("common/sounds/");
            if (csIdx !== -1) {
                const suffix = `/${norm.slice(csIdx)}`;
                for (const [relKey, val] of this.baseFiles.entries()) {
                    if (relKey.endsWith(suffix)) {
                        return val;
                    }
                }
            }
        }

        // 4. Cross-level 'run bf1942/levels/<OtherMap>/...' resolution from installed cascade .rfa(s)
        if (this.gameDir) {
            for (const cand of candidatesSuffix) {
                const norm = normVfsLookupRel(cand).toLowerCase();
                const mXlvl = RE_EXPLICIT_LEVEL_PATH_SEARCH.exec(norm);
                if (!mXlvl) continue;
                const otherLvl = mXlvl[1];
                const subRel = mXlvl[2].replace(/^\/+/, "");
                if (this.levelName && otherLvl.toLowerCase() === this.levelName.toLowerCase()) {
                    continue;
                }
                const foreignMap = this._loadForeignLevelIndex(otherLvl);
                if (foreignMap.has(subRel)) {
                    return foreignMap.get(subRel);
                }
            }
        }

        return null;
    }

    _loadForeignLevelIndex(otherLevel) {
        const key = String(otherLevel || "").toLowerCase();
        if (this._foreignLevelEntries.has(key)) {
            return this._foreignLevelEntries.get(key);
        }
        const entriesMap = new Map();
        if (this.gameDir) {
            const rfas = discoverLevelRfasReal(this.gameDir, otherLevel, this.modName);
            if (rfas.length > 0) {
                try {
                    const listings = rfaArchive.listRfaEntriesMulti(rfas);
                    for (const rfaStr of rfas) {
                        for (const item of listings[rfaStr] || []) {
                            const rel = item.norm.replace(RE_LEVEL_RFA_PREFIX, "");
                            const ent = new VFSEntry(`FOREIGN_LEVEL:${otherLevel}`, rel, "rfa", {
                                rfaPath: rfaStr,
                                rfaMember: item.path
                            });
                            ent._rfaCache = rfaStr;
                            entriesMap.set(rel, ent);
                        }
                    }
                } catch (_err) { /* ignore */ }
            }
        }
        this._foreignLevelEntries.set(key, entriesMap);
        return entriesMap;
    }
}

module.exports = {
    RfaError,
    findSubdirCi,
    findFileCi,
    isPathUnder,
    relativePosix,
    collectDirRfas,
    parseModInitFull,
    listInstalledMods,
    discoverGameArchiveLayers,
    discoverModRootLayers,
    discoverModLevels,
    discoverLevelRfasReal,
    compileModXmls,
    VFSEntry,
    collectMeshFromRel,
    LayerCacheManager,
    VFSIndex
};
