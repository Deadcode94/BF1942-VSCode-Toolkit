"use strict";

/**
 * BF1942 (Refractor 1) Static Analyzer, Validator, Symbol Exporter, Dependency Tracer & Bundler.
 *
 * Clean-room 1:1 port of `Diagnostic`, `CodeBlock`, `TemplateRecord`, and `BF42Analyzer`
 * from `Scripts/tools/bf42_tool.py`. Zero Python / zero external dependencies.
 */

const fs = require("fs");
const path = require("path");

const rfaArchive = require("../rfa_archive");
const {
    CON_DOTLESS_KEYWORDS,
    splitLinesPython,
    splitWsPython,
    cmpCodepoint,
    stripQuotesBoth,
    stripDoubleQuotes,
    posixNormpath,
    pythonRound,
    parseFloatPython,
    parseVec3Slash,
    resolveRealPath,
    wavFolderExpectedRate,
    readWavSampleRateFile,
    RE_LINE_COMMENT,
    RE_BEGIN_REM,
    RE_END_REM,
    RE_IF,
    RE_ELSEIF,
    RE_ELSE,
    RE_ENDIF,
    RE_VAR_DECL,
    RE_RETURN_BIND,
    RE_RUN,
    RE_STATEMENT,
    RE_CONST_C_G,
    RE_INT,
    RE_FLOAT,
    RE_LEVEL_RFA_PREFIX,
    RE_NON_BF42_LEVELS_PREFIX,
    RE_RCM_FACE,
    RE_CROSS_LEVEL_REF_SEARCH,
    RE_CROSS_LEVEL_REF_G,
    RE_EXPLICIT_LEVEL_PATH_MATCH,
    RE_EXPLICIT_LEVEL_PATH_SEARCH,
    BF2_CONTAMINATION_RULES,
    BFV_ONLY_OBJECT_TYPES,
    isVanillaTextureCrossDep,
    LEVEL_ENTRY_FILES,
    GAME_ENTRY_FILES,
    isBaseScriptRel,
    getSharedReferenceData
} = require("./reference_data");
const {
    AI_STRATEGY_REF_METHODS,
    AI_CONDITION_CREATORS,
    MENU_TEX_METHODS,
    ALT_TEX_METHODS
} = require("./con_ir");
const {
    isPathUnder,
    relativePosix,
    VFSEntry
} = require("./vfs_index");

// --- Data Models ---

class Diagnostic {
    constructor(code, severity, filePath, lineNo, message, absPath = "", rfaPath = "", rfaMember = "") {
        this.code = code;
        this.severity = severity;
        this.filePath = filePath;
        this.lineNo = lineNo;
        this.message = message;
        this.absPath = absPath || "";
        this.rfaPath = rfaPath || "";
        this.rfaMember = rfaMember || "";
    }

    format() {
        return `${this.filePath}:${this.lineNo}: [${this.severity}] (${this.code}) ${this.message}`;
    }

    toDict() {
        const d = {
            code: this.code,
            severity: this.severity,
            file: this.filePath,
            abs_path: this.absPath,
            line: this.lineNo,
            message: this.message
        };
        if (this.rfaPath) {
            d.rfa_path = this.rfaPath;
            d.rfa_member = this.rfaMember;
        }
        return d;
    }
}

class CodeBlock {
    constructor(layer, filePath, startLine, endLine, action, lines = [], absPath = "", rfaPath = "", rfaMember = "") {
        this.layer = layer;
        this.filePath = filePath;
        this.startLine = startLine;
        this.endLine = endLine;
        this.action = action;
        this.lines = lines;
        this.absPath = absPath || "";
        this.rfaPath = rfaPath || "";
        this.rfaMember = rfaMember || "";
    }
}

class TemplateRecord {
    constructor(name, kind, templateType = null) {
        this.name = name;
        this.kind = kind;
        this.templateType = templateType || null;
        this.definedLayers = [];
        this.children = [];
        this.geometries = [];
        this.meshFiles = [];
        this.networkables = [];
        this.lodSelectors = [];
        this.soundScripts = [];
        this.aiTemplates = [];
        this.childXforms = [];
        this.entryRadius = null;
        this.blocks = [];
    }

    cloneShallow() {
        const copy = new TemplateRecord(this.name, this.kind, this.templateType);
        copy.definedLayers = this.definedLayers.slice();
        copy.blocks = this.blocks.slice();
        copy.children = this.children.slice();
        copy.geometries = this.geometries.slice();
        copy.networkables = this.networkables.slice();
        copy.lodSelectors = this.lodSelectors.slice();
        copy.soundScripts = this.soundScripts.slice();
        copy.aiTemplates = this.aiTemplates.slice();
        copy.meshFiles = this.meshFiles.slice();
        copy.childXforms = this.childXforms.map(([p, r]) => [p.slice(), r.slice()]);
        copy.entryRadius = this.entryRadius;
        return copy;
    }
}

const KNOWN_THEATERS = new Set([
    "texture/europe", "texture/africa", "texture/pacific", "texture/russia",
    "texture/italy", "texture/french", "texture/canadian", "texture/british",
    "texture/winter", "texture/italybritish", "texture/italybritts"
]);

const SSC_PATCH_COMMANDS = new Set([
    "load", "stream", "stereo", "loop", "volume", "pan", "mindistance",
    "priority", "trigger", "randomstartpitch", "begineffect", "endeffect",
    "controlsource", "controldestination", "envelope", "param",
    "paramcontroller", "randomplay", "relativeposition", "doppleroff",
    "stop", "addgroup"
]);

const RS_VALID_CLASSES = new Set(["standardmesh/default", "patchterrain/water"]);
const RS_BOOL_PROPS = new Set([
    "lighting", "lightingspecular", "envmap", "transparent",
    "depthwrite", "twosided", "texturefade"
]);
const RS_COLOR_PROPS = new Set(["materialdiffuse", "materialambient", "materialspecular"]);
const RS_FLOAT_PROPS = new Set(["materialspecularpower", "alphatestref"]);
const RS_BLEND_PROPS = new Set(["blendsrc", "blenddest"]);
const RS_VALID_BLEND_MODES = new Set([
    "zero", "one",
    "sourcecolor", "invsourcecolor",
    "sourcealpha", "invsourcealpha", "sourcealphasat",
    "destcolor", "invdestcolor",
    "destalpha", "invdestalpha"
]);
const RS_KNOWN_STANDARDMESH_PROPS = new Set([
    ...RS_BOOL_PROPS,
    ...RS_COLOR_PROPS,
    ...RS_FLOAT_PROPS,
    ...RS_BLEND_PROPS,
    "texture"
]);

const TEXT_VFS_EXTS = new Set([".con", ".inc", ".ssc", ".rs", ".rcm"]);
const ASSET_VFS_EXTS = new Set([".sm", ".tm", ".ske", ".skn", ".dds", ".tga", ".raw", ".wav", ".bik", ".baf"]);

// --- Analyzer Engine ---

class BF42Analyzer {
    constructor(vfs, { ref = null, checkClassMethods = true, baseSnapshot = null } = {}) {
        this.vfs = vfs;
        this.ref = ref || (baseSnapshot ? baseSnapshot.ref : getSharedReferenceData());
        this.checkClassMethods = Boolean(checkClassMethods);

        if (baseSnapshot) {
            this.objectTemplates = new Map(baseSnapshot.objectTemplates);
            this.geometryTemplates = new Map(baseSnapshot.geometryTemplates);
            this.networkableInfos = new Map(baseSnapshot.networkableInfos);
            this.lodSelectors = new Map(baseSnapshot.lodSelectors);
            this.aiTemplates = new Map(baseSnapshot.aiTemplates);
            this.aiPlugins = new Map(baseSnapshot.aiPlugins);
            this.aiPluginRefs = baseSnapshot.aiPluginRefs.slice();
            this.aiStrategies = new Map(baseSnapshot.aiStrategies);
            this.aiStrategyRefs = baseSnapshot.aiStrategyRefs.slice();
            this.materialEffectRefs = baseSnapshot.materialEffectRefs.slice();
            this.materialUsers = baseSnapshot.materialUsers.slice();
            this.materialSounds = new Map(baseSnapshot.materialSounds);
            this.definedMaterialIds = new Set(baseSnapshot.definedMaterialIds);
            this.definedAttGroups = new Set(baseSnapshot.definedAttGroups);
            this.definedDefGroups = new Set(baseSnapshot.definedDefGroups);
            this._createdSites = new Map();
            for (const [k, v] of baseSnapshot._createdSites.entries()) {
                this._createdSites.set(k, v.slice());
            }
            this._sharedRecords = new Set();
            for (const reg of [
                this.objectTemplates,
                this.geometryTemplates,
                this.networkableInfos,
                this.lodSelectors,
                this.aiTemplates,
                this.aiPlugins,
                this.aiStrategies
            ]) {
                for (const rec of reg.values()) {
                    this._sharedRecords.add(rec);
                }
            }
        } else {
            this.objectTemplates = new Map();
            this.geometryTemplates = new Map();
            this.networkableInfos = new Map();
            this.lodSelectors = new Map();
            this.aiTemplates = new Map();
            this.aiPlugins = new Map();
            this.aiPluginRefs = [];
            this.aiStrategies = new Map();
            this.aiStrategyRefs = [];
            this.materialEffectRefs = [];
            this.materialUsers = [];
            this.materialSounds = new Map();
            this.definedMaterialIds = new Set();
            this.definedAttGroups = new Set();
            this.definedDefGroups = new Set();
            this._createdSites = new Map();
            this._sharedRecords = new Set();
        }

        this.materialGroupRefs = [];
        this.placedObjects = [];
        this.envmapRefs = [];
        this.menuTexRefs = [];
        this.altTexturePaths = [];
        this.envSoundRefs = [];
        this.diagnostics = [];
        this.executedLevelFiles = new Set();
        this.entryFiles = baseSnapshot ? baseSnapshot.entryFiles.slice() : [];

        this._fileCallerTargets = baseSnapshot ? new Map(baseSnapshot._fileCallerTargets) : new Map();
        this.fileCallers = new Map();
        if (baseSnapshot) {
            for (const [k, v] of baseSnapshot.fileCallers.entries()) {
                this.fileCallers.set(k, v.slice());
            }
        }
        this._fileCallerSeen = baseSnapshot ? new Set(baseSnapshot._fileCallerSeen) : new Set();

        this.checkedStandaloneFiles = [];
        this.overrides = new Map();

        this._baseSnapshot = baseSnapshot;
        this._wavIndexBuilt = false;
        this._wavAllPaths = new Set();
        this._levelWavPaths = new Set();
        this._wavLangByTail = new Map();
        this._sscWavResolveCache = new Map();

        this._texIndexBuilt = false;
        this._texAllPaths = new Set();
        this._texTheaterAltPaths = new Set();
        this._levelTexPaths = new Set();
        this._rsTexResolveCache = new Map();

        this._ciDirCache = baseSnapshot ? baseSnapshot._ciDirCache : new Map();
        this._looseBikCache = baseSnapshot ? baseSnapshot._looseBikCache : new Map();
    }

    static _siteKey(kind, key) {
        return `${kind}\0${key}`;
    }

    _appendCreatedSite(kind, key, site) {
        const sk = BF42Analyzer._siteKey(kind, key);
        let arr = this._createdSites.get(sk);
        if (!arr) {
            arr = [];
            this._createdSites.set(sk, arr);
        }
        arr.push(site);
    }

    _recordFileCaller(targetEntry, lineNo, kind, callerAbs, callerRfa, callerRfaMem, callerRel, callerLayer) {
        const tUid = targetEntry.uniqueId();
        const cId = callerRfa ? `rfa://${callerRfa}::${callerRfaMem.toLowerCase()}` : callerAbs.toLowerCase();
        const sig = `${tUid}\0${cId}\0${lineNo}\0${kind}`;
        if (this._fileCallerSeen.has(sig)) return;
        this._fileCallerSeen.add(sig);
        this._fileCallerTargets.set(tUid, targetEntry);
        let list = this.fileCallers.get(tUid);
        if (!list) {
            list = [];
            this.fileCallers.set(tUid, list);
        }
        list.push([lineNo, callerAbs, callerRfa, callerRfaMem, kind, callerRel, callerLayer]);
    }

    _recordFileCallerEntry(targetEntry, callerEntry, lineNo, kind) {
        if (!callerEntry) return;
        this._recordFileCaller(
            targetEntry,
            lineNo,
            kind,
            callerEntry.absPathStr(),
            callerEntry.rfaPathStr(),
            callerEntry.rfaMember || "",
            callerEntry.relPath,
            callerEntry.layer
        );
    }

    loadBaseObjects({ skipDiskPaths = null, skipRfaMembers = null } = {}) {
        const sortedEntries = Array.from(this.vfs.baseFiles.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
        for (const [rel, entry] of sortedEntries) {
            if (!isBaseScriptRel(rel)) continue;
            if (
                skipDiskPaths &&
                entry.sourceKind === "disk" &&
                entry.diskPath &&
                skipDiskPaths.has(entry.absPathStr().toLowerCase())
            ) {
                continue;
            }
            if (
                skipRfaMembers &&
                entry.sourceKind === "rfa" &&
                entry.rfaPath &&
                skipRfaMembers.has(
                    `${entry.rfaPathStr().toLowerCase()}\0${(entry.rfaMember || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`
                )
            ) {
                continue;
            }
            if (entry.sourceKind === "rfa") {
                const summary = this.vfs.getCachedSummary(entry.layer, rel);
                if (summary !== undefined) {
                    this._hydrateCachedSummary(entry, summary);
                    continue;
                }
            }
            this._parseEntry(entry, false, false);
        }
        this._traceGameEntryCallers();
    }

    _traceGameEntryCallers() {
        const visited = new Set();
        const queue = [];
        for (const rel of GAME_ENTRY_FILES) {
            const ent = this.vfs.baseFiles.get(rel);
            if (!ent) continue;
            this.entryFiles.push(ent);
            if (ent.suffix === ".con" || ent.suffix === ".inc") {
                queue.push(ent);
            }
        }

        let head = 0;
        while (head < queue.length) {
            const cur = queue[head++];
            const uid = cur.uniqueId();
            if (visited.has(uid)) continue;
            visited.add(uid);
            let text;
            try {
                text = this.vfs.readEntryText(cur);
            } catch (_err) {
                continue;
            }
            let inBlock = false;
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
                const mRun = RE_RUN.exec(stripped);
                if (!mRun) continue;
                const rawTarget = mRun[1];
                const resolvedTarget = this.vfs.resolveRelativeEntry(cur, rawTarget, false, true);
                if (resolvedTarget) {
                    const directive = stripped.toLowerCase().startsWith("include") ? "include" : "run";
                    this._recordFileCallerEntry(resolvedTarget, cur, lineNo, directive);
                    if (!visited.has(resolvedTarget.uniqueId()) && (resolvedTarget.suffix === ".con" || resolvedTarget.suffix === ".inc")) {
                        queue.push(resolvedTarget);
                    }
                }
            }
        }
    }

    _hydrateCachedSummary(entry, summary) {
        const layer = entry.layer;
        const disp = entry.displayPath();
        const absStr = entry.absPathStr();
        const rfaStr = entry.rfaPathStr();
        const rfaMem = entry.rfaMember || "";

        for (const o of summary.obj || []) {
            const tName = o.name;
            const tKey = tName.toLowerCase();
            const rec = this._getOrCreateTemplate(this.objectTemplates, tKey, tName, "ObjectTemplate", o.type, layer, disp);
            if (o.action === "create" && !entry.relPath.startsWith("ai/")) {
                this._appendCreatedSite("ObjectTemplate", tKey, [
                    layer,
                    "common",
                    disp,
                    Number(o.start || 1),
                    String(o.type || "")
                ]);
            }
            rec.blocks.push(new CodeBlock(layer, disp, o.start, o.end, o.action, [], absStr, rfaStr, rfaMem));
            if (o.er !== undefined && o.er !== null) {
                rec.entryRadius = Number(o.er);
            }
            for (const chItem of o.ch || []) {
                const chKey = chItem[0];
                const ln = chItem[1];
                const rel = chItem[2];
                const cPos = (chItem.length > 3 && chItem[3]) ? chItem[3].slice() : [0.0, 0.0, 0.0];
                const cRot = (chItem.length > 4 && chItem[4]) ? chItem[4].slice() : [0.0, 0.0, 0.0];
                rec.children.push([chKey, disp, ln, rel, absStr, rfaStr, rfaMem]);
                rec.childXforms.push([cPos, cRot]);
            }
            if (o.xf && o.xf.length > 0) {
                let xfSlot = null;
                const addIndices = [];
                for (let ci = 0; ci < rec.children.length; ci++) {
                    if (rec.children[ci][3] === "addTemplate") addIndices.push(ci);
                }
                for (const opItem of o.xf) {
                    const opKind = opItem[0];
                    const opVal = opItem[1];
                    if (opKind === "act" && Number.isInteger(opVal) && opVal >= 0 && opVal < addIndices.length) {
                        xfSlot = addIndices[opVal];
                    } else if (opKind === "pos" && xfSlot !== null && xfSlot < rec.childXforms.length) {
                        rec.childXforms[xfSlot] = [opVal.slice(), rec.childXforms[xfSlot][1]];
                    } else if (opKind === "rot" && xfSlot !== null && xfSlot < rec.childXforms.length) {
                        rec.childXforms[xfSlot] = [rec.childXforms[xfSlot][0], opVal.slice()];
                    }
                }
            }
            for (const [gmKey, ln] of o.gm || []) rec.geometries.push([gmKey, disp, ln, absStr, rfaStr, rfaMem]);
            for (const [ntKey, ln] of o.nt || []) rec.networkables.push([ntKey, disp, ln, absStr, rfaStr, rfaMem]);
            for (const [ldKey, ln] of o.ld || []) rec.lodSelectors.push([ldKey, disp, ln, absStr, rfaStr, rfaMem]);
            for (const [rawSc, ln] of o.sc || []) rec.soundScripts.push([rawSc, disp, ln, entry]);
            for (const [aiKey, ln] of o.ai || []) rec.aiTemplates.push([aiKey, disp, ln, absStr, rfaStr, rfaMem]);
        }

        for (const g of summary.geom || []) {
            const gName = g.name;
            const gKey = gName.toLowerCase();
            const rec = this._getOrCreateTemplate(this.geometryTemplates, gKey, gName, "GeometryTemplate", g.type, layer, disp);
            if (g.action === "create") {
                this._appendCreatedSite("GeometryTemplate", gKey, [
                    layer,
                    "common",
                    disp,
                    Number(g.start || 1),
                    String(g.type || "")
                ]);
            }
            rec.blocks.push(new CodeBlock(layer, disp, g.start, g.end, g.action, [], absStr, rfaStr, rfaMem));
            for (const [mf, ln] of g.mf || []) {
                rec.meshFiles.push([mf, disp, ln, absStr, rfaStr, rfaMem]);
            }
        }

        for (const n of summary.net || []) {
            const nName = n.name;
            const rec = this._getOrCreateTemplate(this.networkableInfos, nName.toLowerCase(), nName, "NetworkableInfo", "NetworkableInfo", layer, disp);
            rec.blocks.push(new CodeBlock(layer, disp, n.start, n.end, "create", [], absStr, rfaStr, rfaMem));
        }

        for (const l of summary.lod || []) {
            const lName = l.name;
            const rec = this._getOrCreateTemplate(this.lodSelectors, lName.toLowerCase(), lName, "LodSelectorTemplate", l.type, layer, disp);
            rec.blocks.push(new CodeBlock(layer, disp, l.start, l.end, "create", [], absStr, rfaStr, rfaMem));
        }

        for (const a of summary.ai || []) {
            const aName = a.name;
            const rec = this._getOrCreateTemplate(this.aiTemplates, aName.toLowerCase(), aName, "aiTemplate", "aiTemplate", layer, disp);
            rec.blocks.push(new CodeBlock(layer, disp, a.start, a.end, "create", [], absStr, rfaStr, rfaMem));
        }

        for (const ap of summary.aip || []) {
            const apName = ap.name;
            const rec = this._getOrCreateTemplate(this.aiPlugins, apName.toLowerCase(), apName, "aiTemplatePlugIn", ap.type, layer, disp);
            rec.blocks.push(new CodeBlock(layer, disp, ap.start, ap.end, "create", [], absStr, rfaStr, rfaMem));
        }

        for (const [apKey, ln] of summary.aip_ref || []) {
            this.aiPluginRefs.push([apKey, ln, absStr, rfaStr, rfaMem]);
        }

        for (const st of summary.ais || []) {
            const stName = st.name;
            const rec = this._getOrCreateTemplate(this.aiStrategies, stName.toLowerCase(), stName, "aiStrategy", st.type, layer, disp);
            rec.blocks.push(new CodeBlock(layer, disp, st.start, st.end, "create", [], absStr, rfaStr, rfaMem));
        }

        for (const [stKey, ln] of summary.ais_ref || []) {
            this.aiStrategyRefs.push([stKey, ln, absStr, rfaStr, rfaMem]);
        }

        for (const [effKey, ln] of summary.meff_ref || []) {
            this.materialEffectRefs.push([effKey, ln, absStr, rfaStr, rfaMem]);
        }

        for (const [mid, tplName, tplType, role, ln] of summary.mr || []) {
            this.materialUsers.push([Number(mid), tplName, tplType, role, layer, Number(ln), absStr, rfaStr, rfaMem]);
        }

        for (const [mid, surf] of summary.ms || []) {
            this.materialSounds.set(Number(mid), String(surf));
        }

        for (const mid of summary.md || []) {
            const iv = Number(mid);
            this.definedMaterialIds.add(iv);
            this.definedAttGroups.add(iv);
            this.definedDefGroups.add(iv);
        }
        for (const grp of summary.mag || []) {
            this.definedAttGroups.add(Number(grp));
        }
        for (const grp of summary.mdg || []) {
            this.definedDefGroups.add(Number(grp));
        }
    }

    loadStandaloneFiles(files) {
        const visited = new Set();
        for (const fpath of files) {
            const resolved = resolveRealPath(fpath);
            this.checkedStandaloneFiles.push(resolved);
            let relPath = path.basename(resolved).toLowerCase();
            if (this.vfs.levelDir && isPathUnder(resolved, this.vfs.levelDir)) {
                relPath = relativePosix(resolved, this.vfs.levelDir).toLowerCase();
            } else {
                for (const bdir of this.vfs.baseDirs) {
                    if (isPathUnder(resolved, bdir)) {
                        relPath = relativePosix(resolved, bdir).toLowerCase();
                        break;
                    }
                }
            }
            const entry = new VFSEntry("FILE", relPath, "disk", { diskPath: resolved });
            if (entry.suffix === ".ssc") {
                this.validateSscEntry(entry);
            } else if (entry.suffix === ".rs") {
                this.validateRsEntry(entry);
            } else {
                this._executeRecursive(entry, visited, true);
            }
        }
    }

    loadRfaMembers(members) {
        const visited = new Set();
        for (const [rfaPath, rawMember] of members) {
            const resolvedRfa = resolveRealPath(rfaPath);
            const cleanMem = String(rawMember || "").replace(/\\/g, "/").replace(/^\/+/, "");
            const normRel = cleanMem.toLowerCase();
            const entry = new VFSEntry("FILE", normRel, "rfa", {
                rfaPath: resolvedRfa,
                rfaMember: cleanMem
            });
            if (entry.suffix === ".ssc") {
                this.validateSscEntry(entry);
            } else if (entry.suffix === ".rs") {
                this.validateRsEntry(entry);
            } else {
                this._executeRecursive(entry, visited, true);
            }
        }
    }

    static _stripCCommentsPreserveLines(text) {
        const out = [];
        let i = 0;
        const n = text.length;
        let inStr = false;
        while (i < n) {
            const ch = text[i];
            if (inStr) {
                out.push(ch);
                if (ch === '"' && (i === 0 || text[i - 1] !== "\\")) {
                    inStr = false;
                } else if (ch === "\n") {
                    inStr = false;
                }
                i++;
                continue;
            }
            if (ch === '"') {
                inStr = true;
                out.push(ch);
                i++;
                continue;
            }
            if (ch === "/" && i + 1 < n && text[i + 1] === "*") {
                out.push("  ");
                i += 2;
                while (i < n) {
                    if (text[i] === "*" && i + 1 < n && text[i + 1] === "/") {
                        out.push("  ");
                        i += 2;
                        break;
                    }
                    out.push(text[i] === "\n" ? "\n" : " ");
                    i++;
                }
                continue;
            }
            if (ch === "/" && i + 1 < n && text[i + 1] === "/") {
                while (i < n && text[i] !== "\n") {
                    out.push(" ");
                    i++;
                }
                continue;
            }
            out.push(ch);
            i++;
        }
        return out.join("");
    }

    _ensureSscWavIndex() {
        if (this._wavIndexBuilt) return;
        this._wavIndexBuilt = true;
        const reLangWav = /^(?:sound\/)?(?:44khz|22khz|11khz)\/([^/]+)\/(.+\.wav)$/;

        const indexWav = (rel, targetSet, langMap) => {
            targetSet.add(rel);
            const mDyn = reLangWav.exec(rel);
            if (mDyn) {
                const folder = mDyn[1];
                const tail = mDyn[2];
                const lst = langMap.get(tail);
                if (!lst) {
                    langMap.set(tail, [folder]);
                } else if (!lst.includes(folder)) {
                    lst.push(folder);
                }
            }
        };

        if (this._baseSnapshot) {
            this._baseSnapshot._ensureSscWavIndex();
            this._wavAllPaths = this._baseSnapshot._wavAllPaths;
            this._wavLangByTail = this._baseSnapshot._wavLangByTail;
            if (this.vfs.levelFiles.size > 0) {
                const lvlLang = new Map();
                for (const rel of this.vfs.levelFiles.keys()) {
                    if (rel.endsWith(".wav")) {
                        indexWav(rel, this._levelWavPaths, lvlLang);
                    }
                }
                if (lvlLang.size > 0) {
                    const merged = new Map();
                    for (const [k, v] of this._wavLangByTail.entries()) {
                        merged.set(k, v.slice());
                    }
                    for (const [tail, folders] of lvlLang.entries()) {
                        let cur = merged.get(tail);
                        if (!cur) {
                            cur = [];
                            merged.set(tail, cur);
                        }
                        for (const f of folders) {
                            if (!cur.includes(f)) cur.push(f);
                        }
                    }
                    this._wavLangByTail = merged;
                }
            }
        } else {
            for (const fileMap of [this.vfs.baseFiles, this.vfs.levelFiles]) {
                for (const rel of fileMap.keys()) {
                    if (rel.endsWith(".wav")) {
                        indexWav(rel, this._wavAllPaths, this._wavLangByTail);
                    }
                }
            }
        }
    }

    _resolveSscWav(entry, rawWav) {
        this._ensureSscWavIndex();
        const cleaned = stripQuotesBoth(rawWav).replace(/\\/g, "/");
        if (!cleaned) return false;

        const parentRel = entry.parentRel;
        const cacheKey = `${cleaned.startsWith("@") ? "" : parentRel}\0${cleaned.toLowerCase()}`;
        const cached = this._sscWavResolveCache.get(cacheKey);
        if (cached !== undefined) return cached;

        const hasRtd = /@rtd\b/i.test(cleaned);
        const hasLang = /@lang(?:uage)?\b/i.test(cleaned);
        const rtdRates = hasRtd ? ["44khz", "22khz", "11khz", ""] : [""];
        const langs = hasLang
            ? ["english", "usenglish", "german", "russian", "japanese", "canadian", "italian", "french", ""]
            : [""];

        if (hasLang) {
            const mTail = /@lang(?:uage)?\/(.+)$/i.exec(cleaned);
            if (mTail) {
                let tail = mTail[1].replace(/^\/+/, "").toLowerCase();
                if (!tail.endsWith(".wav")) tail += ".wav";
                const dynFolders = this._wavLangByTail.get(tail);
                if (dynFolders) {
                    const knownLangs = new Set(langs);
                    for (const folder of dynFolders) {
                        if (!knownLangs.has(folder)) {
                            knownLangs.add(folder);
                            langs.splice(langs.length - 1, 0, folder);
                        }
                    }
                }
            }
        }

        const parentStripped = parentRel ? parentRel.replace(RE_LEVEL_RFA_PREFIX, "").replace(/^\/+|\/+$/g, "") : "";
        const candidates = [];
        const seen = new Set();

        const pushCand = (p) => {
            const norm = posixNormpath(p.replace(/\/+/g, "/"))
                .replace(/^\/+/, "")
                .replace(/^[./]+/, "")
                .toLowerCase();
            if (!norm || norm === ".") return;
            if (!seen.has(norm)) {
                seen.add(norm);
                candidates.push(norm);
            }
            if (!norm.endsWith(".wav")) {
                const w = `${norm}.wav`;
                if (!seen.has(w)) {
                    seen.add(w);
                    candidates.push(w);
                }
            }
        };

        for (const rate of rtdRates) {
            for (const lang of langs) {
                let expanded = cleaned.replace(/^@root\/?/i, "");
                expanded = expanded.replace(/@rtd\/?/gi, rate ? `${rate}/` : "");
                expanded = expanded.replace(/@lang(?:uage)?\/?/gi, lang ? `${lang}/` : "");
                const lowExp = expanded.replace(/^\/+/, "").toLowerCase();
                pushCand(lowExp);
                const strippedLvl = lowExp.replace(/^(?:\.\.\/)*bf1942\/levels\/[^/]+\//i, "");
                if (strippedLvl !== lowExp) {
                    pushCand(strippedLvl);
                }
                if (!cleaned.startsWith("@")) {
                    if (parentRel) pushCand(`${parentRel}/${lowExp}`);
                    if (parentStripped && parentStripped !== parentRel) {
                        pushCand(`${parentStripped}/${lowExp}`);
                    }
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

        let found = false;
        for (const cand of candidates) {
            if (this._wavAllPaths.has(cand) || this._levelWavPaths.has(cand)) {
                found = true;
                break;
            }
            if (cand.includes("bf1942/levels/") && this._resolveVfsAsset(cand) !== null) {
                found = true;
                break;
            }
            if (entry.sourceKind === "disk" && entry.diskPath && !cleaned.startsWith("@")) {
                try {
                    const directP = path.join(path.dirname(entry.diskPath), cand);
                    if (fs.existsSync(directP) && fs.statSync(directP).isFile()) {
                        found = true;
                        break;
                    }
                } catch (_err) { /* ignore */ }
            }
        }

        this._sscWavResolveCache.set(cacheKey, found);
        return found;
    }

    validateSscEntry(entry) {
        const disp = entry.displayPath();
        const absStr = entry.absPathStr();
        const rfaStr = entry.rfaPathStr();
        const rfaMem = entry.rfaMember || "";
        let rawText;
        try {
            rawText = this.vfs.readEntryText(entry);
        } catch (err) {
            this.diagnostics.push(
                new Diagnostic("UNREADABLE_FILE", "ERROR", disp, 1, `Could not read sound script: ${err.message || err}`, absStr, rfaStr, rfaMem)
            );
            return;
        }

        this._ensureSscWavIndex();
        const hasWavAssets = this._wavAllPaths.size > 0 || this._levelWavPaths.size > 0;
        const hasBase = this.vfs.baseFiles.size > 0 || this.vfs.levelFiles.size > 0;
        const inLevel = this.vfs.levelFiles.size > 0 || entry.layer === "LEVEL";

        const sscDirectives = this.ref.sscPreprocessorDirectives;
        const sscValidDests = this.ref.sscValidDests;
        const sscValidEnvelopes = this.ref.sscValidEnvelopes;
        const sscValidTriggers = this.ref.sscValidTriggers;
        const sscValidStops = this.ref.sscValidStops;

        const stripped = BF42Analyzer._stripCCommentsPreserveLines(rawText);
        const effectStack = [];
        let currentTemplateLevel = "";
        let inMapBlock = false;
        let inSkipBlock = false;
        let seenPatch = false;
        let seenInclude = false;
        let hasNewPatch = false;
        let prePatchCmd = null;

        const lines = splitLinesPython(stripped);
        for (let i = 0; i < lines.length; i++) {
            const lineNo = i + 1;
            let s = lines[i].trim();
            if (!s) continue;

            if (s.includes("***")) {
                let inQ = false;
                let cut = -1;
                for (let idx = 0; idx < s.length; idx++) {
                    if (s[idx] === '"') {
                        inQ = !inQ;
                    } else if (!inQ && s.slice(idx, idx + 3) === "***") {
                        cut = idx;
                        break;
                    }
                }
                if (cut !== -1) {
                    s = s.slice(0, cut).trim();
                    if (!s) continue;
                }
            }

            if (s.startsWith(";")) continue;
            if (/^rem(?:\s|$)/i.test(s)) continue;

            const parts = splitWsPython(s);
            if (parts.length === 0) continue;
            const kwLow = parts[0].toLowerCase();

            if (kwLow === "endskip") {
                inSkipBlock = false;
                continue;
            }
            if (inSkipBlock) continue;
            if (kwLow === "beginskip") {
                inSkipBlock = true;
                continue;
            }

            if (kwLow === "#endmap") {
                inMapBlock = false;
                continue;
            }
            if (inMapBlock) continue;
            if (kwLow === "#beginmap") {
                inMapBlock = true;
                continue;
            }

            if (kwLow.startsWith("#")) {
                if (!sscDirectives.has(kwLow)) continue;
                if (kwLow === "#templatelevel") {
                    currentTemplateLevel = parts.length > 1 ? parts[1].toUpperCase() : "";
                    continue;
                }
                if (kwLow === "#include") {
                    seenInclude = true;
                    const mInc = /^#include\s+("[^"]+"|\S+)/i.exec(s);
                    if (!mInc) {
                        this.diagnostics.push(
                            new Diagnostic("SSC_MISSING_INCLUDE", "ERROR", disp, lineNo, "'#include' directive is missing a target path.", absStr, rfaStr, rfaMem)
                        );
                        continue;
                    }
                    const rawInc = stripDoubleQuotes(mInc[1]);
                    let resolved = this.vfs.resolveRelativeEntry(entry, rawInc, inLevel, false);
                    if (!resolved && inLevel) {
                        const strippedRel = entry.relPath.replace(RE_LEVEL_RFA_PREFIX, "");
                        if (strippedRel !== entry.relPath) {
                            const altEnt = new VFSEntry("LEVEL", strippedRel, entry.sourceKind, {
                                diskPath: entry.diskPath,
                                rfaPath: entry.rfaPath,
                                rfaMember: entry.rfaMember
                            });
                            resolved = this.vfs.resolveRelativeEntry(altEnt, rawInc, true, false);
                        }
                    }
                    if (!resolved) {
                        if (hasBase || entry.sourceKind === "disk") {
                            const isLowTier = currentTemplateLevel === "LOW";
                            const sev = (isLowTier || !hasBase) ? "WARN" : "ERROR";
                            const lowNote = isLowTier ? " (under #templateLevel LOW — BF1942 falls back if LOW is absent)" : "";
                            this.diagnostics.push(
                                new Diagnostic(
                                    "SSC_MISSING_INCLUDE",
                                    sev,
                                    disp,
                                    lineNo,
                                    `Included sound script '${rawInc}' not found in VFS${lowNote}.`,
                                    absStr,
                                    rfaStr,
                                    rfaMem
                                )
                            );
                        }
                    } else {
                        this._recordFileCallerEntry(resolved, entry, lineNo, "#include");
                    }
                }
                continue;
            }

            if (kwLow === "newpatch") {
                seenPatch = true;
                hasNewPatch = true;
                continue;
            }

            if (SSC_PATCH_COMMANDS.has(kwLow) && !seenPatch && !seenInclude && prePatchCmd === null) {
                prePatchCmd = [lineNo, parts[0]];
            }

            if (kwLow === "begineffect") {
                effectStack.push(lineNo);
            } else if (kwLow === "endeffect") {
                if (effectStack.length === 0) {
                    this.diagnostics.push(
                        new Diagnostic("SSC_UNEXPECTED_END_EFFECT", "INFO", disp, lineNo, "'endEffect' without a matching 'beginEffect'.", absStr, rfaStr, rfaMem)
                    );
                } else {
                    effectStack.pop();
                }
            } else if (kwLow === "controldestination") {
                const val = parts.length > 1 ? parts[1] : "";
                if (!sscValidDests.has(val.toLowerCase())) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "SSC_INVALID_EFFECT_DEST",
                            "WARN",
                            disp,
                            lineNo,
                            `Invalid controlDestination '${val}' (expected 'Volume' or 'Pitch'; asserts in BF1942_r.exe, does not CTD retail).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            } else if (kwLow === "envelope") {
                const val = parts.length > 1 ? parts[1] : "";
                if (!sscValidEnvelopes.has(val.toLowerCase())) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "SSC_INVALID_ENVELOPE",
                            "WARN",
                            disp,
                            lineNo,
                            `Invalid envelope '${val}' (expected 'Ramp' or 'Linear'; asserts in BF1942_r.exe, does not CTD retail).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            } else if (kwLow === "trigger") {
                const val = parts.length > 1 ? parts[1] : "";
                if (!sscValidTriggers.has(val.toLowerCase())) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "SSC_INVALID_TRIGGER",
                            "WARN",
                            disp,
                            lineNo,
                            `Invalid trigger '${val}' (expected 'Volume' or 'Release'; asserts in BF1942_r.exe, does not CTD retail).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            } else if (kwLow === "stop") {
                const val = parts.length > 1 ? parts[1] : "";
                if (!sscValidStops.has(val.toLowerCase())) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "SSC_INVALID_STOP",
                            "WARN",
                            disp,
                            lineNo,
                            `Invalid stop mode '${val}' (expected 'FinishSample', 'Immediate', or 'ImmediateReset'; silently ignored by engine).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            } else if (kwLow === "randomstartpitch") {
                const rest = s.slice(parts[0].length).trim();
                if (!/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*\/\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))$/.test(rest)) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "SSC_INVALID_RANDOM_PITCH",
                            "WARN",
                            disp,
                            lineNo,
                            `Malformed randomStartPitch '${rest}' (expected '<down> / <up>', e.g. '0.05 / 0.0').`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            } else if (kwLow === "load") {
                const mLoad = /^load\s+("[^"]+"|\S+)/i.exec(s);
                if (mLoad && hasWavAssets) {
                    const rawWav = stripDoubleQuotes(mLoad[1]);
                    if (rawWav && !this._resolveSscWav(entry, rawWav)) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "SSC_MISSING_WAV",
                                "WARN",
                                disp,
                                lineNo,
                                `Sound file '${rawWav}' not found in VFS (checked @RTD/@Language and relative sound/ paths).`,
                                absStr,
                                rfaStr,
                                rfaMem
                            )
                        );
                    }
                }
            }
        }

        if (hasNewPatch && prePatchCmd !== null) {
            const [badLn, badKw] = prePatchCmd;
            this.diagnostics.push(
                new Diagnostic(
                    "SSC_COMMAND_BEFORE_PATCH",
                    "ERROR",
                    disp,
                    badLn,
                    `Sound command '${badKw}' appears before 'newPatch' — dereferences NULL soundTemplate and causes a retail CTD in BF1942.`,
                    absStr,
                    rfaStr,
                    rfaMem
                )
            );
        }

        for (const openLn of effectStack) {
            this.diagnostics.push(
                new Diagnostic(
                    "SSC_UNCLOSED_EFFECT",
                    "WARN",
                    disp,
                    openLn,
                    "'beginEffect' is never closed by a matching 'endEffect' (asserts in BF1942_r.exe and discards the unclosed effect; does not CTD).",
                    absStr,
                    rfaStr,
                    rfaMem
                )
            );
        }
    }

    _ensureRsTexIndex() {
        if (this._texIndexBuilt) return;
        this._texIndexBuilt = true;

        const indexTexMap = (fileMap, outAll, outAlt) => {
            for (const rel of fileMap.keys()) {
                if (!/\.(?:dds|tga|bmp|rtx|rcm)$/.test(rel)) continue;
                outAll.add(rel);
                const dotIdx = rel.lastIndexOf(".");
                const stem = dotIdx >= 0 ? rel.slice(0, dotIdx) : rel;
                outAll.add(stem);
                const parts = stem.split("/");
                if (parts.length >= 3 && (parts[0] === "texture" || parts[0] === "textures")) {
                    outAlt.add(`texture/${parts.slice(2).join("/")}`);
                }
                if (parts.length >= 2 && parts[0] === "textures") {
                    outAlt.add(`texture/${parts.slice(1).join("/")}`);
                }
                const stripped = stem.replace(RE_LEVEL_RFA_PREFIX, "");
                if (stripped !== stem) {
                    outAll.add(stripped);
                    const sParts = stripped.split("/");
                    if (sParts.length >= 2 && (sParts[0] === "texture" || sParts[0] === "textures")) {
                        outAlt.add(`texture/${sParts.slice(1).join("/")}`);
                        if (sParts.length >= 3) {
                            outAlt.add(`texture/${sParts.slice(2).join("/")}`);
                        }
                    }
                }
            }
        };

        if (this._baseSnapshot) {
            this._baseSnapshot._ensureRsTexIndex();
            this._texAllPaths = this._baseSnapshot._texAllPaths;
            this._texTheaterAltPaths = this._baseSnapshot._texTheaterAltPaths;
            if (this.vfs.levelFiles.size > 0) {
                indexTexMap(this.vfs.levelFiles, this._levelTexPaths, this._levelTexPaths);
            }
        } else {
            for (const fileMap of [this.vfs.baseFiles, this.vfs.levelFiles]) {
                indexTexMap(fileMap, this._texAllPaths, this._texTheaterAltPaths);
            }
        }
    }

    static _bf42CollapseDir(pathNorm) {
        const slash = pathNorm.lastIndexOf("/");
        if (slash < 0) return "";
        let s = pathNorm.slice(0, slash + 1);
        while (true) {
            if (s.startsWith("/")) s = s.slice(1);
            const idx = s.indexOf("/../");
            if (idx < 0) break;
            const prev = idx > 0 ? s.lastIndexOf("/", idx - 1) : -1;
            const start = prev < 0 ? 0 : prev;
            s = s.slice(0, start) + s.slice(idx + 3);
        }
        return s;
    }

    static _classifyRsTextureTraversal(texNorm) {
        if (!/(?:^|\/)\.\.(?:\/|$)/.test(texNorm)) {
            return ["none", texNorm];
        }
        const lastSlash = texNorm.lastIndexOf("/");
        const lastDot = texNorm.lastIndexOf(".");
        const tail = texNorm.slice(lastSlash + 1);
        if (lastDot <= lastSlash || tail === "." || tail === "..") {
            const stem = lastDot >= 0 ? texNorm.slice(0, lastDot) : texNorm;
            return ["dot_trunc", stem];
        }
        const collapsedDir = BF42Analyzer._bf42CollapseDir(texNorm);
        if (collapsedDir === "") {
            return ["ctd", ""];
        }
        return ["safe", collapsedDir + tail];
    }

    _resolveRsTexture(entry, rawTex) {
        this._ensureRsTexIndex();
        const cleaned = String(rawTex || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
        if (!cleaned || cleaned.endsWith("/")) return false;

        let low = cleaned.toLowerCase();
        if (/(?:^|\/)\.\.(?:\/|$)/.test(low)) {
            const [kind, collapsed] = BF42Analyzer._classifyRsTextureTraversal(low);
            if (kind === "safe" && collapsed) {
                low = collapsed.replace(/^\/+/, "");
            }
        }
        const cacheKey = `${entry.layer === "FILE" ? entry.parentRel : ""}\0${low}`;
        const cached = this._rsTexResolveCache.get(cacheKey);
        if (cached !== undefined) return cached;

        const lowStem = low.replace(/\.(?:dds|tga|bmp|rtx|rcm)$/, "");
        const strippedLvl = low.replace(/^(?:\.\.\/)*bf1942\/levels\/[^/]+\//i, "");
        const strippedLvlStem = strippedLvl.replace(/\.(?:dds|tga|bmp|rtx|rcm)$/, "");

        const cands = [low, lowStem];
        if (strippedLvl !== low) {
            cands.push(strippedLvl, strippedLvlStem);
        }
        if (!lowStem.startsWith("texture/")) {
            cands.push(`texture/${low}`, `texture/${lowStem}`);
        }
        if (!strippedLvlStem.startsWith("texture/")) {
            cands.push(`texture/${strippedLvl}`, `texture/${strippedLvlStem}`);
        }

        let found = false;
        for (const cand of cands) {
            if (this._texAllPaths.has(cand) || this._texTheaterAltPaths.has(cand) || this._levelTexPaths.has(cand)) {
                found = true;
                break;
            }
        }

        if (!found && lowStem.includes("bf1942/levels/")) {
            for (const ext of ["", ".dds", ".tga", ".bmp"]) {
                if (this._resolveVfsAsset(`${lowStem}${ext}`) !== null) {
                    found = true;
                    break;
                }
            }
        }

        if (!found && this._resolveLooseDiskBik(low) !== null) {
            found = true;
        }

        if (!found && entry.layer === "FILE" && entry.sourceKind === "disk" && entry.diskPath) {
            for (const ext of ["", ".dds", ".tga", ".bmp"]) {
                try {
                    const directP = path.join(path.dirname(entry.diskPath), `${lowStem}${ext}`);
                    if (fs.existsSync(directP) && fs.statSync(directP).isFile()) {
                        found = true;
                        break;
                    }
                } catch (_err) { /* ignore */ }
            }
        }

        this._rsTexResolveCache.set(cacheKey, found);
        return found;
    }

    validateRsEntry(entry) {
        const disp = entry.displayPath();
        const absStr = entry.absPathStr();
        const rfaStr = entry.rfaPathStr();
        const rfaMem = entry.rfaMember || "";
        let rawText;
        try {
            rawText = this.vfs.readEntryText(entry);
        } catch (err) {
            this.diagnostics.push(
                new Diagnostic("UNREADABLE_FILE", "ERROR", disp, 1, `Could not read shader file: ${err.message || err}`, absStr, rfaStr, rfaMem)
            );
            return;
        }

        this._ensureRsTexIndex();
        const hasTexAssets = this._texAllPaths.size > 0 || this._levelTexPaths.size > 0;
        const stripped = BF42Analyzer._stripCCommentsPreserveLines(rawText);

        // 1. Brace balance check
        const braceStack = [];
        let curLine = 1;
        let inStr = false;
        for (let idx = 0; idx < stripped.length; idx++) {
            const ch = stripped[idx];
            if (ch === "\n") {
                curLine++;
                inStr = false;
                continue;
            }
            if (ch === '"' && (idx === 0 || stripped[idx - 1] !== "\\")) {
                inStr = !inStr;
                continue;
            }
            if (inStr) continue;
            if (ch === "{") {
                braceStack.push(curLine);
            } else if (ch === "}") {
                if (braceStack.length === 0) {
                    this.diagnostics.push(
                        new Diagnostic("RS_UNBALANCED_BRACES", "ERROR", disp, curLine, "Unexpected closing brace '}' with no matching '{'.", absStr, rfaStr, rfaMem)
                    );
                } else {
                    braceStack.pop();
                }
            }
        }
        for (const openLn of braceStack) {
            this.diagnostics.push(
                new Diagnostic("RS_UNBALANCED_BRACES", "ERROR", disp, openLn, "Unclosed opening brace '{' — missing matching '}'.", absStr, rfaStr, rfaMem)
            );
        }

        // 2. Walk lines tracking block depth & current subshader/legacy shader context
        const seenSubshaders = new Map();
        let depth = 0;
        let pendingBlock = null;
        let activeBlock = null;
        let activeBlockDepth = 0;
        let legacyReported = false;
        const isWaterFile = entry.relPath.toLowerCase().includes("water");

        const splitRsStmts = (textChunk) => {
            const stmts = [];
            let buf = [];
            let q = false;
            for (let i = 0; i < textChunk.length; i++) {
                const c = textChunk[i];
                if (c === '"') {
                    q = !q;
                    buf.push(c);
                } else if (c === ";" && !q) {
                    const seg = buf.join("").trim();
                    if (seg) stmts.push(seg);
                    buf = [];
                } else {
                    buf.push(c);
                }
            }
            const tail = buf.join("").trim();
            if (tail) stmts.push(tail);
            return stmts;
        };

        const validateRsStmt = (stmt, lineNo, blockClsLow) => {
            const mProp = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$/.exec(stmt);
            if (!mProp) return;
            const propOrig = mProp[1];
            const propLow = propOrig.toLowerCase();
            const valRaw = (mProp[2] || "").trim();

            if (propLow === "texture") {
                const mTex = /^"([^"]*)"$/.exec(valRaw);
                const texVal = mTex ? mTex[1] : stripDoubleQuotes(valRaw);
                const texNorm = texVal.replace(/\\/g, "/");
                const [travKind, travInfo] = BF42Analyzer._classifyRsTextureTraversal(texNorm);
                if (travKind === "ctd") {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_TEXTURE_PARENT_TRAVERSAL",
                            "ERROR",
                            disp,
                            lineNo,
                            `Texture path '${texVal}' collapses its directory to empty via '../', triggering a FileManager size()-1 underflow crash-to-desktop (CTD) in BF1942.`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                    return;
                }
                if (travKind === "dot_trunc") {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_TEXTURE_PARENT_TRAVERSAL",
                            "WARN",
                            disp,
                            lineNo,
                            `Texture path '${texVal}' contains '../' without a file extension — BF1942's TextureManager (find_last_of('.')) truncates it to '${travInfo}' and falls back to defaultTexture (no CTD). Start from mod root (e.g. 'texture/...' or 'bf1942/levels/...').`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                    return;
                }
                if (hasTexAssets && !this._resolveRsTexture(entry, texVal)) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_MISSING_TEXTURE",
                            "WARN",
                            disp,
                            lineNo,
                            `Texture '${texVal}' not found in VFS (checked .dds/.tga/.bmp, theater texture/ subfolders, and loose .bik).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
                return;
            }

            if (RS_BLEND_PROPS.has(propLow)) {
                if (!RS_VALID_BLEND_MODES.has(valRaw.toLowerCase())) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_INVALID_BLEND_MODE",
                            "WARN",
                            disp,
                            lineNo,
                            `Invalid ${propOrig} mode '${valRaw}' (expected zero, one, sourceAlpha, invSourceAlpha, sourceColor, invSourceColor, destColor, invDestColor, destAlpha, invDestAlpha, or sourceAlphaSat; leaves blend enum corrupted without crashing).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
                return;
            }

            if (RS_BOOL_PROPS.has(propLow)) {
                const vl = valRaw.toLowerCase();
                if (vl !== "true" && vl !== "false") {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_INVALID_BOOL",
                            "WARN",
                            disp,
                            lineNo,
                            `Property '${propOrig}' expects boolean 'true' or 'false' (got '${valRaw}').`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
                return;
            }

            if (RS_FLOAT_PROPS.has(propLow)) {
                const fval = parseFloatPython(valRaw);
                if (Number.isNaN(fval)) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_INVALID_NUMBER",
                            "WARN",
                            disp,
                            lineNo,
                            `Property '${propOrig}' expects a numeric value (got '${valRaw}').`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                    return;
                }
                if (propLow === "alphatestref" && (fval < 0.0 || fval > 1.0)) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_ALPHATEST_OUT_OF_RANGE",
                            "WARN",
                            disp,
                            lineNo,
                            `alphaTestRef value '${valRaw}' is outside the valid [0.0, 1.0] range.`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
                return;
            }

            if (RS_COLOR_PROPS.has(propLow)) {
                const nums = splitWsPython(valRaw);
                let okColor = nums.length === 3 || nums.length === 4;
                if (okColor) {
                    for (const tok of nums) {
                        if (Number.isNaN(parseFloatPython(tok))) {
                            okColor = false;
                            break;
                        }
                    }
                }
                if (!okColor) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "RS_INVALID_COLOR",
                            "WARN",
                            disp,
                            lineNo,
                            `Property '${propOrig}' expects 3 numeric RGB values (got '${valRaw}').`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
                return;
            }

            if (blockClsLow === "standardmesh/default" && !RS_KNOWN_STANDARDMESH_PROPS.has(propLow)) {
                this.diagnostics.push(
                    new Diagnostic(
                        "RS_UNKNOWN_PROPERTY",
                        "WARN",
                        disp,
                        lineNo,
                        `Unknown StandardMesh/Default shader property '${propOrig}'.`,
                        absStr,
                        rfaStr,
                        rfaMem
                    )
                );
            }
        };

        const lines = splitLinesPython(stripped);
        for (let idx = 0; idx < lines.length; idx++) {
            const lineNo = idx + 1;
            let s = lines[idx].trim();
            if (!s) continue;

            if (depth === 0) {
                const mSub = /^subshader\s+"([^"]*)"\s+"([^"]*)"\s*(.*)$/i.exec(s);
                if (mSub) {
                    const matName = mSub[1];
                    const clsName = mSub[2];
                    const rest = mSub[3].trim();
                    const matKey = matName.toLowerCase();
                    if (seenSubshaders.has(matKey)) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "RS_DUPLICATE_SUBSHADER",
                                "WARN",
                                disp,
                                lineNo,
                                `Duplicate subshader '${matName}' (already defined at line ${seenSubshaders.get(matKey)}).`,
                                absStr,
                                rfaStr,
                                rfaMem
                            )
                        );
                    } else {
                        seenSubshaders.set(matKey, lineNo);
                    }
                    const clsLow = clsName.toLowerCase();
                    if (!RS_VALID_CLASSES.has(clsLow)) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "RS_UNKNOWN_SHADER_CLASS",
                                "WARN",
                                disp,
                                lineNo,
                                `Unknown subshader class '${clsName}' (BF1942 supports 'StandardMesh/Default' and 'PatchTerrain/Water').`,
                                absStr,
                                rfaStr,
                                rfaMem
                            )
                        );
                    } else if (clsLow === "patchterrain/water" && !isWaterFile) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "RS_WATER_SHADER_ON_MESH",
                                "WARN",
                                disp,
                                lineNo,
                                "Subshader class 'PatchTerrain/Water' is only valid for terrain WaterShader.rs; using it on a StandardMesh corrupts rendering.",
                                absStr,
                                rfaStr,
                                rfaMem
                            )
                        );
                    }
                    pendingBlock = ["subshader", matName, clsLow, lineNo];
                    s = rest;
                    if (!s) continue;
                } else {
                    const mLeg = /^shader\s+"([^"]*)"\s*(.*)$/i.exec(s);
                    if (mLeg) {
                        if (!legacyReported) {
                            legacyReported = true;
                            this.diagnostics.push(
                                new Diagnostic(
                                    "RS_LEGACY_SHADER_SYNTAX",
                                    "INFO",
                                    disp,
                                    lineNo,
                                    "Legacy pre-release 'shader { technique { pass { ... } } }' syntax — unsupported by active StandardMesh rendering; use 'subshader \"<MatName>\" \"StandardMesh/Default\" { ... }'.",
                                    absStr,
                                    rfaStr,
                                    rfaMem
                                )
                            );
                        }
                        pendingBlock = ["legacy", mLeg[1], "", lineNo];
                        s = mLeg[2].trim();
                        if (!s) continue;
                    }
                }
            }

            let segBuf = [];
            let q = false;
            for (let ci = 0; ci < s.length; ci++) {
                const ch = s[ci];
                if (ch === '"' && (ci === 0 || s[ci - 1] !== "\\")) {
                    q = !q;
                    segBuf.push(ch);
                    continue;
                }
                if (q) {
                    segBuf.push(ch);
                    continue;
                }
                if (ch === "{") {
                    if (activeBlock !== null && activeBlock[0] === "subshader" && depth === activeBlockDepth) {
                        const chunk = segBuf.join("").trim();
                        for (const stmt of splitRsStmts(chunk)) {
                            validateRsStmt(stmt, lineNo, activeBlock[2]);
                        }
                    }
                    segBuf = [];
                    depth++;
                    if (pendingBlock !== null && activeBlock === null) {
                        activeBlock = pendingBlock;
                        activeBlockDepth = depth;
                        pendingBlock = null;
                    }
                } else if (ch === "}") {
                    if (activeBlock !== null && activeBlock[0] === "subshader" && depth === activeBlockDepth) {
                        const chunk = segBuf.join("").trim();
                        for (const stmt of splitRsStmts(chunk)) {
                            validateRsStmt(stmt, lineNo, activeBlock[2]);
                        }
                    }
                    segBuf = [];
                    if (depth > 0) {
                        if (activeBlock !== null && depth === activeBlockDepth) {
                            activeBlock = null;
                            activeBlockDepth = 0;
                        }
                        depth--;
                    }
                } else {
                    segBuf.push(ch);
                }
            }

            const remChunk = segBuf.join("").trim();
            if (remChunk && activeBlock !== null && activeBlock[0] === "subshader" && depth === activeBlockDepth) {
                for (const stmt of splitRsStmts(remChunk)) {
                    validateRsStmt(stmt, lineNo, activeBlock[2]);
                }
            }
        }
    }

    loadLevel() {
        if (this.vfs.levelFiles.size === 0) return;

        if (this.vfs.pollutingLevelEntries.length > 0) {
            const byRfa = new Map();
            for (const [rpStr, orig] of this.vfs.pollutingLevelEntries) {
                if (!byRfa.has(rpStr)) byRfa.set(rpStr, []);
                byRfa.get(rpStr).push(orig);
            }
            const sortedRfaEntries = Array.from(byRfa.entries())
                .sort((a, b) => cmpCodepoint(path.basename(a[0]).toLowerCase(), path.basename(b[0]).toLowerCase()));
            for (const [rpStr, badPaths] of sortedRfaEntries) {
                const rpName = path.basename(rpStr);
                const rpStem = rpName.toLowerCase().endsWith(".rfa") ? rpName.slice(0, -4) : rpName;
                const sample = badPaths.slice(0, 5).join(", ");
                const more = badPaths.length > 5 ? ` (+${badPaths.length - 5} more)` : "";
                this.diagnostics.push(
                    new Diagnostic(
                        "POLLUTING_LEVEL_ARCHIVE",
                        "WARN",
                        `[LEVEL:${rpName}]`,
                        1,
                        `Level archive '${rpName}' contains ${badPaths.length} file(s) outside 'bf1942/levels/${this.vfs.levelName || rpStem}/' (${sample}${more}). Because Refractor 1 mounts all level .rfa archives in one merged VFS, these paths can silently overwrite other maps or base files.`,
                        rpStr,
                        rpStr,
                        badPaths[0]
                    )
                );
            }
        }

        const visitedRuns = new Set();
        const entryList = [];

        for (const entryName of LEVEL_ENTRY_FILES) {
            if (this.vfs.levelFiles.has(entryName)) {
                entryList.push(this.vfs.levelFiles.get(entryName));
            }
        }

        const sortedLevelEntries = Array.from(this.vfs.levelFiles.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
        for (const [rel, entry] of sortedLevelEntries) {
            if (rel.startsWith("gametypes/") && rel.endsWith(".con")) {
                entryList.push(entry);
            }
        }

        if (entryList.length === 0) {
            const lvlLabel = this.vfs.levelDir || (this.vfs.levelRfas.length > 0 ? this.vfs.levelRfas[0] : "level");
            this.diagnostics.push(
                new Diagnostic(
                    "MISSING_LEVEL_ENTRY",
                    "ERROR",
                    String(lvlLabel),
                    1,
                    "No Init.con or gamemode entry file found in level.",
                    this.vfs.levelDir ? String(this.vfs.levelDir) : ""
                )
            );
            return;
        }

        for (const entry of entryList) {
            this.entryFiles.push(entry);
            this._executeRecursive(entry, visitedRuns, true);
        }

        this.validateWavSampleRates({ inLevel: true });
        for (const [rel, entry] of sortedLevelEntries) {
            if (entry.suffix === ".ssc") {
                this.validateSscEntry(entry);
                continue;
            }
            if (entry.suffix === ".rs") {
                this.validateRsEntry(entry);
                continue;
            }
            if ((entry.suffix === ".con" || entry.suffix === ".inc") && !this.executedLevelFiles.has(entry.uniqueId())) {
                if (rel.includes("/ai/") || rel.startsWith("ai/")) continue;
                const isObjDir = rel.startsWith("objects/");
                const code = isObjDir ? "UNWIRED_LEVEL_OBJECT" : "ORPHAN_FILE";
                const sev = isObjDir ? "WARN" : "INFO";
                const msg = isObjDir
                    ? "Unwired level object script: never reached by any 'run' chain from Init.con."
                    : "Orphan file: never reached by any 'run' or 'include' from level entry points.";
                this.diagnostics.push(
                    new Diagnostic(
                        code,
                        sev,
                        entry.displayPath(),
                        1,
                        msg,
                        entry.absPathStr(),
                        entry.rfaPathStr(),
                        entry.rfaMember || ""
                    )
                );
            }
        }
    }

    _executeRecursive(entry, visited, recordWarnings) {
        const uid = entry.uniqueId();
        if (visited.has(uid)) return;
        visited.add(uid);
        if (entry.layer === "LEVEL") {
            this.executedLevelFiles.add(uid);
        }

        const runTargets = this._parseEntry(
            entry,
            true,
            Boolean(recordWarnings && (entry.layer === "LEVEL" || entry.layer === "FILE"))
        );
        for (const targetEntry of runTargets) {
            this._executeRecursive(
                targetEntry,
                visited,
                targetEntry.layer === "LEVEL" || targetEntry.layer === "FILE"
            );
        }
    }

    _replayConIr(entry, ops, followRuns, recordSyntaxWarnings) {
        if (recordSyntaxWarnings) {
            for (const op of ops) {
                const t = op[0];
                if (t === "OC") {
                    const ex = this.objectTemplates.get(op[4].toLowerCase());
                    if (ex && ex.templateType && ex.templateType.toLowerCase() !== op[3].toLowerCase()) {
                        return null;
                    }
                } else if (t === "GC") {
                    const ex = this.geometryTemplates.get(op[4].toLowerCase());
                    if (ex && ex.templateType && ex.templateType.toLowerCase() !== op[3].toLowerCase()) {
                        return null;
                    }
                }
            }
        }

        const layer = entry.layer;
        const disp = entry.displayPath();
        const absStr = entry.absPathStr();
        const rfaStr = entry.rfaPathStr();
        const rfaMem = entry.rfaMember || "";
        const curLvlLower = (layer === "LEVEL" && this.vfs.levelName) ? this.vfs.levelName.toLowerCase() : "";

        let currentObj = null;
        let activeAddSlot = null;
        let currentGeom = null;
        const discoveredRuns = [];

        for (const op of ops) {
            const tag = op[0];
            if (tag === "D") {
                if (recordSyntaxWarnings) {
                    this.diagnostics.push(new Diagnostic(op[1], op[2], disp, op[3], op[4], absStr, rfaStr, rfaMem));
                }
            } else if (tag === "DC") {
                if (recordSyntaxWarnings && this.checkClassMethods && this.ref.loadedMdt) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "UNKNOWN_CLASS_METHOD",
                            "WARN",
                            disp,
                            op[1],
                            `Unknown command '${op[2]}.${op[3]}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            } else if (tag === "PA") {
                if (recordSyntaxWarnings) {
                    const [, isGeom, lineNo, clsOrig, methodOrig, methodName] = op;
                    if (!isGeom && currentObj !== null) {
                        if (currentObj.templateType) {
                            const [propStatus, propHint] = this.ref.checkPropertyForType("objectTemplate", currentObj.templateType, methodName);
                            if (propStatus === "missing_set_prefix") {
                                this.diagnostics.push(
                                    new Diagnostic(
                                        "UNKNOWN_ENGINE_PROPERTY",
                                        "WARN",
                                        disp,
                                        lineNo,
                                        `Property 'ObjectTemplate.${methodOrig}' requires the 'set' prefix in BF1942_r.exe — use 'ObjectTemplate.${propHint}' instead (bare form fails with 'Unknown object or method!').`,
                                        absStr,
                                        rfaStr,
                                        rfaMem
                                    )
                                );
                            } else if (propStatus === "wrong_type") {
                                this.diagnostics.push(
                                    new Diagnostic(
                                        "PROPERTY_TYPE_MISMATCH",
                                        "WARN",
                                        disp,
                                        lineNo,
                                        `Property 'ObjectTemplate.${methodOrig}' is not supported on '${currentObj.templateType}' in BF1942_r.exe (likely a silent no-op).`,
                                        absStr,
                                        rfaStr,
                                        rfaMem
                                    )
                                );
                            } else if (propStatus === "unknown") {
                                const [uCode, uSev, uMsg] = this.ref.classifyUnknownProperty("ObjectTemplate", methodOrig, methodName);
                                this.diagnostics.push(new Diagnostic(uCode, uSev, disp, lineNo, uMsg, absStr, rfaStr, rfaMem));
                            }
                        } else if (
                            this.checkClassMethods &&
                            this.ref.loadedMdt &&
                            this.ref.mdtClasses.has("objecttemplate") &&
                            !this.ref.isKnownMdtProperty("objecttemplate", methodName)
                        ) {
                            this.diagnostics.push(
                                new Diagnostic(
                                    "UNKNOWN_CLASS_METHOD",
                                    "WARN",
                                    disp,
                                    lineNo,
                                    `Unknown command '${clsOrig}.${methodOrig}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).`,
                                    absStr,
                                    rfaStr,
                                    rfaMem
                                )
                            );
                        }
                    } else if (isGeom && currentGeom !== null) {
                        if (currentGeom.templateType) {
                            const [propStatus, propHint] = this.ref.checkPropertyForType("geometryTemplate", currentGeom.templateType, methodName);
                            if (propStatus === "missing_set_prefix") {
                                this.diagnostics.push(
                                    new Diagnostic(
                                        "UNKNOWN_ENGINE_PROPERTY",
                                        "WARN",
                                        disp,
                                        lineNo,
                                        `Property 'GeometryTemplate.${methodOrig}' requires the 'set' prefix in BF1942_r.exe — use 'GeometryTemplate.${propHint}' instead.`,
                                        absStr,
                                        rfaStr,
                                        rfaMem
                                    )
                                );
                            } else if (propStatus === "wrong_type") {
                                this.diagnostics.push(
                                    new Diagnostic(
                                        "PROPERTY_TYPE_MISMATCH",
                                        "WARN",
                                        disp,
                                        lineNo,
                                        `Property 'GeometryTemplate.${methodOrig}' is not supported on '${currentGeom.templateType}' in BF1942_r.exe (likely a silent no-op).`,
                                        absStr,
                                        rfaStr,
                                        rfaMem
                                    )
                                );
                            } else if (propStatus === "unknown") {
                                const [uCode, uSev, uMsg] = this.ref.classifyUnknownProperty("GeometryTemplate", methodOrig, methodName);
                                this.diagnostics.push(new Diagnostic(uCode, uSev, disp, lineNo, uMsg, absStr, rfaStr, rfaMem));
                            }
                        } else if (
                            this.checkClassMethods &&
                            this.ref.loadedMdt &&
                            this.ref.mdtClasses.has("geometrytemplate") &&
                            !this.ref.isKnownMdtProperty("geometrytemplate", methodName)
                        ) {
                            this.diagnostics.push(
                                new Diagnostic(
                                    "UNKNOWN_CLASS_METHOD",
                                    "WARN",
                                    disp,
                                    lineNo,
                                    `Unknown command '${clsOrig}.${methodOrig}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).`,
                                    absStr,
                                    rfaStr,
                                    rfaMem
                                )
                            );
                        }
                    }
                }
            } else if (tag === "CL") {
                if (recordSyntaxWarnings && curLvlLower) {
                    const [, lineNo, rawRefPath, refLvlName] = op;
                    if (refLvlName.toLowerCase() !== curLvlLower) {
                        const isVanillaTex = isVanillaTextureCrossDep(refLvlName, rawRefPath);
                        const clSev = isVanillaTex ? "INFO" : "WARN";
                        const clMsg = isVanillaTex
                            ? `Cross-level reference to vanilla BF1942 texture in '${refLvlName}': path '${rawRefPath}' (always present in base BF1942).`
                            : `Cross-level dependency on '{${refLvlName}}':`
                                .replace(`{${refLvlName}}`, refLvlName) +
                              ` path '${rawRefPath}' points to another level's archive and will fail if '${refLvlName}.rfa' is not installed.`;
                        this.diagnostics.push(new Diagnostic("CROSS_LEVEL_DEPENDENCY", clSev, disp, lineNo, clMsg, absStr, rfaStr, rfaMem));
                    }
                }
            } else if (tag === "RUN") {
                if (followRuns) {
                    const [, lineNo, isInclude, rawTarget] = op;
                    const resolvedTarget = this.vfs.resolveRelativeEntry(entry, rawTarget, layer === "LEVEL", true);
                    if (!resolvedTarget) {
                        if (recordSyntaxWarnings) {
                            const tokParts = splitWsPython(stripDoubleQuotes(rawTarget));
                            const targetToken = tokParts.length > 0 ? tokParts[0].toLowerCase() : "";
                            const srcBasename = path.posix.basename(entry.relPath.replace(/\\/g, "/")).toLowerCase();
                            const isOptionalMpAi =
                                layer === "LEVEL" &&
                                (targetToken === "ai" || targetToken === "ai.con") &&
                                (srcBasename === "conquest.con" || srcBasename === "tdm.con" || srcBasename === "ctf.con" || srcBasename === "objectivemode.con");
                            if (!isOptionalMpAi) {
                                this.diagnostics.push(
                                    new Diagnostic("UNRESOLVED_RUN", "ERROR", disp, lineNo, `Unresolved 'run'/'include' target: '${rawTarget}'.`, absStr, rfaStr, rfaMem)
                                );
                            }
                        }
                    } else {
                        this._recordFileCallerEntry(resolvedTarget, entry, lineNo, isInclude ? "include" : "run");
                        discoveredRuns.push(resolvedTarget);
                    }
                }
            } else if (tag === "OC") {
                const [, lineNo, endLine, tType, tName] = op;
                const tKey = tName.toLowerCase();
                if (recordSyntaxWarnings) {
                    this._checkDuplicateCreate("ObjectTemplate", tKey, tName, tType, layer, entry.relPath, disp, lineNo, absStr, rfaStr, rfaMem);
                } else {
                    this._appendCreatedSite("ObjectTemplate", tKey, [layer, BF42Analyzer._gamemodeBucket(entry.relPath), disp, lineNo, tType]);
                }
                const rec = this._getOrCreateTemplate(this.objectTemplates, tKey, tName, "ObjectTemplate", tType, layer, disp);
                currentObj = rec;
                activeAddSlot = null;
                currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "OA") {
                const [, lineNo, endLine, tName] = op;
                const tKey = tName.toLowerCase();
                const rec = this._getOrCreateTemplate(this.objectTemplates, tKey, tName, "ObjectTemplate", null, layer, disp);
                currentObj = rec;
                activeAddSlot = null;
                currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "active", [], absStr, rfaStr, rfaMem));
            } else if (tag === "AT") {
                if (currentObj !== null) {
                    currentObj.children.push([op[2], disp, op[1], "addTemplate", absStr, rfaStr, rfaMem]);
                    currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                    activeAddSlot = currentObj.children.length - 1;
                }
            } else if (tag === "SAT") {
                if (currentObj !== null) {
                    const slotI = op[1];
                    const addIndices = [];
                    for (let ci = 0; ci < currentObj.children.length; ci++) {
                        if (currentObj.children[ci][3] === "addTemplate") addIndices.push(ci);
                    }
                    activeAddSlot = (slotI >= 0 && slotI < addIndices.length) ? addIndices[slotI] : null;
                }
            } else if (tag === "POS") {
                if (currentObj !== null && activeAddSlot !== null && activeAddSlot >= 0 && activeAddSlot < currentObj.childXforms.length) {
                    currentObj.childXforms[activeAddSlot] = [op[1].slice(), currentObj.childXforms[activeAddSlot][1]];
                }
            } else if (tag === "ROT") {
                if (currentObj !== null && activeAddSlot !== null && activeAddSlot >= 0 && activeAddSlot < currentObj.childXforms.length) {
                    currentObj.childXforms[activeAddSlot] = [currentObj.childXforms[activeAddSlot][0], op[1].slice()];
                }
            } else if (tag === "ER") {
                if (currentObj !== null) currentObj.entryRadius = op[1];
            } else if (tag === "RG") {
                if (currentObj !== null) {
                    const count = op[1];
                    for (let idx = currentObj.children.length - 1; idx >= 0; idx--) {
                        if (currentObj.children[idx][3] === "addTemplate") {
                            const [baseKey, cDisp, cLn, , cAbs, cRfa, cMem] = currentObj.children[idx];
                            const [cPos, cRot] = idx < currentObj.childXforms.length
                                ? currentObj.childXforms[idx]
                                : [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]];
                            const expanded = [];
                            const expandedXf = [];
                            for (let k = 1; k <= count; k++) {
                                expanded.push([`${baseKey}${k}`, cDisp, cLn, `addTemplate(random ${k}/${count})`, cAbs, cRfa, cMem]);
                                expandedXf.push([cPos.slice(), cRot.slice()]);
                            }
                            currentObj.children.splice(idx, 1, ...expanded);
                            if (idx < currentObj.childXforms.length) {
                                currentObj.childXforms.splice(idx, 1, ...expandedXf);
                            } else {
                                currentObj.childXforms.push(...expandedXf);
                            }
                            activeAddSlot = null;
                            break;
                        }
                    }
                }
            } else if (tag === "RT") {
                if (currentObj !== null) {
                    const idx = op[1];
                    const addIndices = [];
                    for (let ci = 0; ci < currentObj.children.length; ci++) {
                        if (currentObj.children[ci][3] === "addTemplate") addIndices.push(ci);
                    }
                    if (idx >= 0 && idx < addIndices.length) {
                        const popI = addIndices[idx];
                        currentObj.children.splice(popI, 1);
                        if (popI < currentObj.childXforms.length) currentObj.childXforms.splice(popI, 1);
                        activeAddSlot = null;
                    }
                }
            } else if (tag === "CH") {
                if (currentObj !== null) {
                    currentObj.children.push([op[2], disp, op[1], op[3], absStr, rfaStr, rfaMem]);
                    currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                }
            } else if (tag === "GM") {
                if (currentObj !== null) currentObj.geometries.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "NT") {
                if (currentObj !== null) currentObj.networkables.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "LD") {
                if (currentObj !== null) currentObj.lodSelectors.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "SC") {
                if (currentObj !== null) currentObj.soundScripts.push([op[2], disp, op[1], entry]);
            } else if (tag === "AI") {
                if (currentObj !== null) currentObj.aiTemplates.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "MU") {
                if (currentObj !== null) {
                    this.materialUsers.push([op[2], currentObj.name, currentObj.templateType || "", op[3], layer, op[1], absStr, rfaStr, rfaMem]);
                }
            } else if (tag === "GC") {
                const [, lineNo, endLine, gType, gName] = op;
                const gKey = gName.toLowerCase();
                if (recordSyntaxWarnings) {
                    this._checkDuplicateCreate("GeometryTemplate", gKey, gName, gType, layer, entry.relPath, disp, lineNo, absStr, rfaStr, rfaMem);
                } else {
                    this._appendCreatedSite("GeometryTemplate", gKey, [layer, BF42Analyzer._gamemodeBucket(entry.relPath), disp, lineNo, gType]);
                }
                const rec = this._getOrCreateTemplate(this.geometryTemplates, gKey, gName, "GeometryTemplate", gType, layer, disp);
                currentGeom = rec;
                currentObj = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "GA") {
                const [, lineNo, endLine, gName] = op;
                const gKey = gName.toLowerCase();
                const rec = this._getOrCreateTemplate(this.geometryTemplates, gKey, gName, "GeometryTemplate", null, layer, disp);
                currentGeom = rec;
                currentObj = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "active", [], absStr, rfaStr, rfaMem));
            } else if (tag === "MF") {
                if (currentGeom !== null) currentGeom.meshFiles.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "NC") {
                const [, lineNo, endLine, nName] = op;
                const rec = this._getOrCreateTemplate(this.networkableInfos, nName.toLowerCase(), nName, "NetworkableInfo", "NetworkableInfo", layer, disp);
                currentObj = currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "LC") {
                const [, lineNo, endLine, lType, lName] = op;
                const rec = this._getOrCreateTemplate(this.lodSelectors, lName.toLowerCase(), lName, "LodSelectorTemplate", lType, layer, disp);
                currentObj = currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "AC") {
                const [, lineNo, endLine, aName] = op;
                const rec = this._getOrCreateTemplate(this.aiTemplates, aName.toLowerCase(), aName, "aiTemplate", "aiTemplate", layer, disp);
                currentObj = currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "AP") {
                const [, lineNo, endLine, apType, apName] = op;
                const rec = this._getOrCreateTemplate(this.aiPlugins, apName.toLowerCase(), apName, "aiTemplatePlugIn", apType, layer, disp);
                currentObj = currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "AS") {
                const [, lineNo, endLine, stType, stName] = op;
                const rec = this._getOrCreateTemplate(this.aiStrategies, stName.toLowerCase(), stName, "aiStrategy", stType, layer, disp);
                currentObj = currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "AB") {
                const [, lineNo, endLine, bmName] = op;
                const rec = this._getOrCreateTemplate(this.aiStrategies, bmName.toLowerCase(), bmName, "aiSettings", "BehaviourModifiers", layer, disp);
                currentObj = currentGeom = null;
                rec.blocks.push(new CodeBlock(layer, disp, lineNo, endLine, "create", [], absStr, rfaStr, rfaMem));
            } else if (tag === "APL") {
                this.aiPluginRefs.push([op[2], op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "ASR") {
                this.aiStrategyRefs.push([op[2], op[1], absStr, rfaStr, rfaMem]);
            } else if (tag === "MM") {
                const [, mk, a1, a2, lineNo] = op;
                if (mk === 0) {
                    this.definedMaterialIds.add(a1);
                    this.definedAttGroups.add(a1);
                    this.definedDefGroups.add(a1);
                } else if (mk === 1) {
                    this.definedAttGroups.add(a1);
                } else if (mk === 2) {
                    this.definedDefGroups.add(a1);
                } else if (mk === 3) {
                    if (recordSyntaxWarnings) this.materialGroupRefs.push(["attGroup", a1, disp, lineNo, absStr, rfaStr, rfaMem]);
                } else if (mk === 4) {
                    if (recordSyntaxWarnings) this.materialGroupRefs.push(["defGroup", a1, disp, lineNo, absStr, rfaStr, rfaMem]);
                } else if (mk === 5) {
                    this.materialEffectRefs.push([a1, lineNo, absStr, rfaStr, rfaMem]);
                } else if (mk === 6) {
                    if (recordSyntaxWarnings) {
                        if (a1 !== null) this.materialGroupRefs.push(["attGroup", a1, disp, lineNo, absStr, rfaStr, rfaMem]);
                        if (a2 !== null) this.materialGroupRefs.push(["defGroup", a2, disp, lineNo, absStr, rfaStr, rfaMem]);
                    }
                }
            } else if (tag === "SS") {
                this.materialSounds.set(op[1], op[2]);
            } else if (tag === "PO") {
                if (layer === "LEVEL" || layer === "FILE") {
                    this.placedObjects.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
                }
            } else if (tag === "MT") {
                if (recordSyntaxWarnings) {
                    this.menuTexRefs.push([op[2], op[3], disp, op[1], absStr, rfaStr, rfaMem]);
                }
            } else if (tag === "ES") {
                if (recordSyntaxWarnings) {
                    this.envSoundRefs.push([op[2], disp, op[1], entry]);
                }
            } else if (tag === "TP") {
                if (recordSyntaxWarnings) {
                    this.altTexturePaths.push([op[2], disp, op[1], absStr, rfaStr, rfaMem]);
                }
            } else if (tag === "EM") {
                if (recordSyntaxWarnings) {
                    this.envmapRefs.push([op[2], disp, op[1], absStr, rfaStr, rfaMem, entry]);
                }
            }
        }

        return discoveredRuns;
    }

    _parseEntry(entry, followRuns, recordSyntaxWarnings) {
        if (entry.sourceKind === "disk" && entry.diskPath && this.vfs.cacheMgr.enabled) {
            let irOps;
            try {
                irOps = this.vfs.cacheMgr.getOrParseDiskCon(
                    entry.diskPath,
                    this.ref,
                    entry.absPathStr(),
                    entry._statCache
                );
            } catch (err) {
                this.diagnostics.push(
                    new Diagnostic("FILE_READ_ERROR", "ERROR", entry.displayPath(), 1, `Could not read file: ${err.message || err}`, entry.absPathStr(), entry.rfaPathStr(), entry.rfaMember || "")
                );
                return [];
            }
            const replayed = this._replayConIr(entry, irOps, followRuns, recordSyntaxWarnings);
            if (replayed !== null) return replayed;
        }

        const layer = entry.layer;
        const disp = entry.displayPath();
        const absStr = entry.absPathStr();
        const rfaStr = entry.rfaPathStr();
        const rfaMem = entry.rfaMember || "";

        let inBlockComment = false;
        let blockCommentStart = 0;
        const ifStack = [];

        let currentObj = null;
        let activeAddSlot = null;
        let currentGeom = null;
        let currentNet = null;
        let currentLod = null;
        let currentAi = null;
        let activeBlock = null;
        const discoveredRuns = [];

        let rawLines;
        try {
            rawLines = splitLinesPython(this.vfs.readEntryText(entry));
        } catch (err) {
            this.diagnostics.push(new Diagnostic("FILE_READ_ERROR", "ERROR", disp, 1, `Could not read file: ${err.message || err}`, absStr, rfaStr, rfaMem));
            return discoveredRuns;
        }

        for (let i = 0; i < rawLines.length; i++) {
            const lineNo = i + 1;
            const rawLine = rawLines[i];
            const stripped = rawLine.trim();

            if (inBlockComment) {
                if (RE_END_REM.test(stripped)) inBlockComment = false;
                continue;
            }
            if (!stripped) continue;

            if (RE_BEGIN_REM.test(stripped)) {
                inBlockComment = true;
                blockCommentStart = lineNo;
                continue;
            }

            if (RE_END_REM.test(stripped)) {
                if (recordSyntaxWarnings) {
                    this.diagnostics.push(
                        new Diagnostic("SYNTAX_UNEXPECTED_ENDREM", "INFO", disp, lineNo, "Unexpected 'endrem' without matching 'beginrem' (harmless single-line no-op in BF1942.exe).", absStr, rfaStr, rfaMem)
                    );
                }
                continue;
            }

            if (RE_LINE_COMMENT.test(stripped)) continue;

            if (recordSyntaxWarnings) {
                for (const [pattern, msg] of BF2_CONTAMINATION_RULES) {
                    if (pattern.test(stripped)) {
                        this.diagnostics.push(new Diagnostic("BF2_CONTAMINATION", "ERROR", disp, lineNo, msg, absStr, rfaStr, rfaMem));
                    }
                }
                const cMatches = stripped.match(RE_CONST_C_G);
                if (cMatches) {
                    for (const cTok of cMatches) {
                        if (!this.ref.isKnownConstant(cTok)) {
                            this.diagnostics.push(
                                new Diagnostic("UNKNOWN_CONSTANT", "WARN", disp, lineNo, `Unknown engine constant '${cTok}' (not found in reference/constants.txt).`, absStr, rfaStr, rfaMem)
                            );
                        }
                    }
                }
            }

            if (RE_IF.test(stripped)) {
                ifStack.push(lineNo);
                if (activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
                continue;
            }

            if (RE_ELSEIF.test(stripped)) {
                if (ifStack.length === 0 && recordSyntaxWarnings) {
                    this.diagnostics.push(new Diagnostic("SYNTAX_UNEXPECTED_ELSEIF", "WARN", disp, lineNo, "Unexpected 'elseif' without matching 'if'.", absStr, rfaStr, rfaMem));
                }
                if (activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
                continue;
            }

            if (RE_ELSE.test(stripped)) {
                if (ifStack.length === 0 && recordSyntaxWarnings) {
                    this.diagnostics.push(new Diagnostic("SYNTAX_UNEXPECTED_ELSE", "WARN", disp, lineNo, "Unexpected 'else' without matching 'if'.", absStr, rfaStr, rfaMem));
                }
                if (activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
                continue;
            }

            if (RE_ENDIF.test(stripped)) {
                if (ifStack.length > 0) {
                    ifStack.pop();
                } else if (recordSyntaxWarnings) {
                    this.diagnostics.push(new Diagnostic("SYNTAX_UNEXPECTED_ENDIF", "INFO", disp, lineNo, "Unexpected 'endif' without matching 'if' (harmless single-line no-op in BF1942.exe).", absStr, rfaStr, rfaMem));
                }
                if (activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
                continue;
            }

            if (RE_VAR_DECL.test(stripped)) {
                if (activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
                continue;
            }

            if (recordSyntaxWarnings && layer === "LEVEL" && this.vfs.levelName) {
                const curLvlLower = this.vfs.levelName.toLowerCase();
                for (const mCl of stripped.matchAll(RE_CROSS_LEVEL_REF_G)) {
                    const rawRefPath = mCl[1];
                    const refLvlName = mCl[2];
                    if (refLvlName.toLowerCase() !== curLvlLower) {
                        const isVanillaTex = isVanillaTextureCrossDep(refLvlName, rawRefPath);
                        const clSev = isVanillaTex ? "INFO" : "WARN";
                        const clMsg = isVanillaTex
                            ? `Cross-level reference to vanilla BF1942 texture in '${refLvlName}': path '${rawRefPath}' (always present in base BF1942).`
                            : `Cross-level dependency on '${refLvlName}': path '${rawRefPath}' points to another level's archive and will fail if '${refLvlName}.rfa' is not installed.`;
                        this.diagnostics.push(new Diagnostic("CROSS_LEVEL_DEPENDENCY", clSev, disp, lineNo, clMsg, absStr, rfaStr, rfaMem));
                    }
                }
            }

            const mRun = RE_RUN.exec(stripped);
            if (mRun) {
                const rawTarget = mRun[1];
                if (followRuns) {
                    const resolvedTarget = this.vfs.resolveRelativeEntry(entry, rawTarget, layer === "LEVEL", true);
                    if (!resolvedTarget) {
                        if (recordSyntaxWarnings) {
                            const tokParts = splitWsPython(stripDoubleQuotes(rawTarget));
                            const targetToken = tokParts.length > 0 ? tokParts[0].toLowerCase() : "";
                            const srcBasename = path.posix.basename(entry.relPath.replace(/\\/g, "/")).toLowerCase();
                            const isOptionalMpAi =
                                layer === "LEVEL" &&
                                (targetToken === "ai" || targetToken === "ai.con") &&
                                (srcBasename === "conquest.con" || srcBasename === "tdm.con" || srcBasename === "ctf.con" || srcBasename === "objectivemode.con");
                            if (!isOptionalMpAi) {
                                this.diagnostics.push(
                                    new Diagnostic("UNRESOLVED_RUN", "ERROR", disp, lineNo, `Unresolved 'run'/'include' target: '${rawTarget}'.`, absStr, rfaStr, rfaMem)
                                );
                            }
                        }
                    } else {
                        const directive = stripped.toLowerCase().startsWith("include") ? "include" : "run";
                        this._recordFileCallerEntry(resolvedTarget, entry, lineNo, directive);
                        discoveredRuns.push(resolvedTarget);
                    }
                }
                continue;
            }

            const stmtText = stripped.replace(RE_RETURN_BIND, "");
            const mStmt = RE_STATEMENT.exec(stmtText);
            if (!mStmt) {
                if (recordSyntaxWarnings) {
                    const wsTokens = splitWsPython(stmtText);
                    const tok0 = wsTokens.length > 0 ? wsTokens[0].toLowerCase() : "";
                    const isDottedCmd = /^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+$/.test(tok0);
                    if (
                        tok0 &&
                        !isDottedCmd &&
                        !CON_DOTLESS_KEYWORDS.has(tok0) &&
                        !tok0.startsWith("v_") &&
                        !tok0.startsWith("c_") &&
                        !tok0.startsWith("pb_")
                    ) {
                        const preview = stripped.length <= 72 ? stripped : `${stripped.slice(0, 69)}...`;
                        const msg = (tok0.startsWith("rem") && tok0.length > 3)
                            ? `Missing space after 'rem' in '${preview}' — Refractor 1 splits tokens on whitespace, so 'rem...' without a space is rejected as 'Unknown object or method!'.`
                            : `Unrecognized statement '${preview}' — expected 'Class.method' or a keyword/'rem ' comment (BF1942_r.exe logs 'Unknown object or method!').`;
                        this.diagnostics.push(new Diagnostic("UNKNOWN_CON_STATEMENT", "INFO", disp, lineNo, msg, absStr, rfaStr, rfaMem));
                    }
                }
                continue;
            }

            const clsOrig = mStmt[1];
            const methodOrig = mStmt[2];
            const clsName = clsOrig.toLowerCase();
            const methodName = methodOrig.toLowerCase();
            const argsStr = (mStmt[3] || "").trim();
            const args = splitWsPython(argsStr);

            if (recordSyntaxWarnings && args.length === 1 && RE_FLOAT.test(args[0])) {
                if (this.ref.isVec3Property(clsName, methodName)) {
                    const val = args[0];
                    this.diagnostics.push(
                        new Diagnostic(
                            "VEC3_SCALAR_SHORTHAND",
                            "INFO",
                            disp,
                            lineNo,
                            `Property '${clsOrig}.{${methodOrig}}'`.replace(`{${methodOrig}}`, methodOrig) +
                            ` expects a Vec3 (x/y/z), got single number '${val}'. BF1942 accepts this shorthand, but '${val}/${val}/${val}' is explicit and enables the color picker.`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            }

            if (recordSyntaxWarnings && this.checkClassMethods && this.ref.loadedMdt) {
                const handledByMatrix =
                    (clsName === "objecttemplate" && currentObj !== null && Boolean(currentObj.templateType) && methodName !== "create" && methodName !== "active") ||
                    (clsName === "geometrytemplate" && currentGeom !== null && Boolean(currentGeom.templateType) && methodName !== "create" && methodName !== "active" && methodName !== "setactive");
                if (!handledByMatrix && this.ref.mdtClasses.has(clsName) && !this.ref.isKnownMdtProperty(clsName, methodName)) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "UNKNOWN_CLASS_METHOD",
                            "WARN",
                            disp,
                            lineNo,
                            `Unknown command '${clsOrig}.${methodOrig}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).`,
                            absStr,
                            rfaStr,
                            rfaMem
                        )
                    );
                }
            }

            if (clsName === "objecttemplate") {
                if (methodName === "create" && args.length >= 2) {
                    const tType = args[0];
                    const tName = args[1];
                    const tTypeL = tType.toLowerCase();
                    if (recordSyntaxWarnings) {
                        if (BFV_ONLY_OBJECT_TYPES.has(tTypeL)) {
                            this.diagnostics.push(new Diagnostic("BFV_ONLY_TYPE", "ERROR", disp, lineNo, `ObjectTemplate type '${tType}' is Battlefield Vietnam-only and not supported in BF1942.`, absStr, rfaStr, rfaMem));
                        } else if (tTypeL !== "genericfirearm" && !this.ref.objectTypes.has(tTypeL)) {
                            this.diagnostics.push(new Diagnostic("UNKNOWN_TEMPLATE_TYPE", "WARN", disp, lineNo, `Unknown ObjectTemplate type '${tType}'.`, absStr, rfaStr, rfaMem));
                        }
                    }

                    const tKey = tName.toLowerCase();
                    if (recordSyntaxWarnings) {
                        this._checkDuplicateCreate("ObjectTemplate", tKey, tName, tType, layer, entry.relPath, disp, lineNo, absStr, rfaStr, rfaMem);
                    } else {
                        this._appendCreatedSite("ObjectTemplate", tKey, [layer, BF42Analyzer._gamemodeBucket(entry.relPath), disp, lineNo, tType]);
                    }
                    const rec = this._getOrCreateTemplate(this.objectTemplates, tKey, tName, "ObjectTemplate", tType, layer, disp);
                    currentObj = rec;
                    activeAddSlot = null;
                    currentGeom = currentNet = currentLod = currentAi = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }

                if (methodName === "active" && args.length >= 1) {
                    const tName = args[0];
                    const rec = this._getOrCreateTemplate(this.objectTemplates, tName.toLowerCase(), tName, "ObjectTemplate", null, layer, disp);
                    currentObj = rec;
                    activeAddSlot = null;
                    currentGeom = currentNet = currentLod = currentAi = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "active", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }

                if (currentObj !== null) {
                    if (activeBlock) {
                        activeBlock.lines.push(rawLine);
                        activeBlock.endLine = lineNo;
                    }
                    if (recordSyntaxWarnings && currentObj.templateType) {
                        const [propStatus, propHint] = this.ref.checkPropertyForType("objectTemplate", currentObj.templateType, methodName);
                        if (propStatus === "missing_set_prefix") {
                            this.diagnostics.push(
                                new Diagnostic(
                                    "UNKNOWN_ENGINE_PROPERTY",
                                    "WARN",
                                    disp,
                                    lineNo,
                                    `Property 'ObjectTemplate.${methodOrig}' requires the 'set' prefix in BF1942_r.exe — use 'ObjectTemplate.${propHint}' instead (bare form fails with 'Unknown object or method!').`,
                                    absStr,
                                    rfaStr,
                                    rfaMem
                                )
                            );
                        } else if (propStatus === "wrong_type") {
                            this.diagnostics.push(
                                new Diagnostic(
                                    "PROPERTY_TYPE_MISMATCH",
                                    "WARN",
                                    disp,
                                    lineNo,
                                    `Property 'ObjectTemplate.${methodOrig}' is not supported on '${currentObj.templateType}' in BF1942_r.exe (likely a silent no-op).`,
                                    absStr,
                                    rfaStr,
                                    rfaMem
                                )
                            );
                        } else if (propStatus === "unknown") {
                            const [uCode, uSev, uMsg] = this.ref.classifyUnknownProperty("ObjectTemplate", methodOrig, methodName);
                            this.diagnostics.push(new Diagnostic(uCode, uSev, disp, lineNo, uMsg, absStr, rfaStr, rfaMem));
                        }
                    }

                    if (methodName === "addtemplate" && args.length >= 1) {
                        currentObj.children.push([args[0].toLowerCase(), disp, lineNo, "addTemplate", absStr, rfaStr, rfaMem]);
                        currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                        activeAddSlot = currentObj.children.length - 1;
                    } else if (methodName === "setactivetemplate" && args.length >= 1 && RE_INT.test(args[0])) {
                        const slotI = parseInt(args[0], 10);
                        const addIndices = [];
                        for (let ci = 0; ci < currentObj.children.length; ci++) {
                            if (currentObj.children[ci][3] === "addTemplate") addIndices.push(ci);
                        }
                        activeAddSlot = (slotI >= 0 && slotI < addIndices.length) ? addIndices[slotI] : null;
                    } else if ((methodName === "setposition" || methodName === "position") && args.length >= 1) {
                        const vec = parseVec3Slash(args[0]);
                        if (vec !== null && activeAddSlot !== null && activeAddSlot >= 0 && activeAddSlot < currentObj.childXforms.length) {
                            currentObj.childXforms[activeAddSlot] = [vec, currentObj.childXforms[activeAddSlot][1]];
                        }
                    } else if ((methodName === "setrotation" || methodName === "rotation") && args.length >= 1) {
                        const vec = parseVec3Slash(args[0]);
                        if (vec !== null && activeAddSlot !== null && activeAddSlot >= 0 && activeAddSlot < currentObj.childXforms.length) {
                            currentObj.childXforms[activeAddSlot] = [currentObj.childXforms[activeAddSlot][0], vec];
                        }
                    } else if ((methodName === "setentryradius" || methodName === "entryradius") && args.length >= 1) {
                        const fv = parseFloatPython(args[0]);
                        if (!Number.isNaN(fv)) currentObj.entryRadius = pythonRound(fv, 4);
                    } else if ((methodName === "setrandomgeometries" || methodName === "randomgeometries") && args.length >= 1 && RE_INT.test(args[0])) {
                        const count = parseInt(args[0], 10);
                        if (count >= 2 && count <= 64) {
                            for (let idx = currentObj.children.length - 1; idx >= 0; idx--) {
                                if (currentObj.children[idx][3] === "addTemplate") {
                                    const [baseKey, cDisp, cLn, , cAbs, cRfa, cMem] = currentObj.children[idx];
                                    const [cPos, cRot] = idx < currentObj.childXforms.length
                                        ? currentObj.childXforms[idx]
                                        : [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]];
                                    const expanded = [];
                                    const expandedXf = [];
                                    for (let k = 1; k <= count; k++) {
                                        expanded.push([`${baseKey}${k}`, cDisp, cLn, `addTemplate(random ${k}/${count})`, cAbs, cRfa, cMem]);
                                        expandedXf.push([cPos.slice(), cRot.slice()]);
                                    }
                                    currentObj.children.splice(idx, 1, ...expanded);
                                    if (idx < currentObj.childXforms.length) {
                                        currentObj.childXforms.splice(idx, 1, ...expandedXf);
                                    } else {
                                        currentObj.childXforms.push(...expandedXf);
                                    }
                                    activeAddSlot = null;
                                    break;
                                }
                            }
                        }
                    } else if (methodName === "removetemplate" && args.length >= 1 && RE_INT.test(args[0])) {
                        const idx = parseInt(args[0], 10);
                        const addIndices = [];
                        for (let ci = 0; ci < currentObj.children.length; ci++) {
                            if (currentObj.children[ci][3] === "addTemplate") addIndices.push(ci);
                        }
                        if (idx >= 0 && idx < addIndices.length) {
                            const popI = addIndices[idx];
                            currentObj.children.splice(popI, 1);
                            if (popI < currentObj.childXforms.length) currentObj.childXforms.splice(popI, 1);
                            activeAddSlot = null;
                        }
                    } else if (methodName === "setobjecttemplate" && args.length >= 2) {
                        currentObj.children.push([args[1].toLowerCase(), disp, lineNo, `setObjectTemplate(team ${args[0]})`, absStr, rfaStr, rfaMem]);
                        currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                    } else if ((methodName === "template" || methodName === "settemplate") && args.length >= 1) {
                        currentObj.children.push([args[0].toLowerCase(), disp, lineNo, "template(Emitter)", absStr, rfaStr, rfaMem]);
                        currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                    } else if ((methodName === "projectiletemplate" || methodName === "setprojectiletemplate") && args.length >= 1) {
                        currentObj.children.push([args[0].toLowerCase(), disp, lineNo, "projectileTemplate", absStr, rfaStr, rfaMem]);
                        currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                    } else if (methodName === "addarmoreffect" && args.length >= 2) {
                        currentObj.children.push([args[1].toLowerCase(), disp, lineNo, `addArmorEffect(${args[0]})`, absStr, rfaStr, rfaMem]);
                        currentObj.childXforms.push([[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                    } else if ((methodName === "geometry" || methodName === "setgeometry") && args.length >= 1) {
                        currentObj.geometries.push([args[0].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                    } else if (methodName === "setteamgeometry" && args.length >= 2) {
                        currentObj.geometries.push([args[1].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                    } else if ((methodName === "networkableinfo" || methodName === "setnetworkableinfo") && args.length >= 1) {
                        currentObj.networkables.push([args[0].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                    } else if ((methodName === "lodselector" || methodName === "setlodselector") && args.length >= 1) {
                        currentObj.lodSelectors.push([args[0].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                    } else if (methodName === "loadsoundscript" && args.length >= 1) {
                        currentObj.soundScripts.push([argsStr, disp, lineNo, entry]);
                    } else if ((methodName === "aitemplate" || methodName === "setaitemplate") && args.length >= 1) {
                        currentObj.aiTemplates.push([args[0].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                    } else if ((methodName === "material" || methodName === "setmaterial") && args.length >= 1 && RE_INT.test(args[0])) {
                        const mid = parseInt(args[0], 10);
                        if (mid >= 0) this.materialUsers.push([mid, currentObj.name, currentObj.templateType || "", "direct", layer, lineNo, absStr, rfaStr, rfaMem]);
                    } else if ((methodName === "material2" || methodName === "setmaterial2") && args.length >= 1 && RE_INT.test(args[0])) {
                        const mid = parseInt(args[0], 10);
                        if (mid >= 0) this.materialUsers.push([mid, currentObj.name, currentObj.templateType || "", "splash", layer, lineNo, absStr, rfaStr, rfaMem]);
                    } else if (methodName === "addworkonmaterial" && args.length >= 1 && RE_INT.test(args[0])) {
                        const mid = parseInt(args[0], 10);
                        if (mid >= 0) this.materialUsers.push([mid, currentObj.name, currentObj.templateType || "", "emitter", layer, lineNo, absStr, rfaStr, rfaMem]);
                    }
                }
            } else if (clsName === "geometrytemplate") {
                if (methodName === "create" && args.length >= 2) {
                    const gType = args[0];
                    const gName = args[1];
                    const gKey = gName.toLowerCase();
                    if (recordSyntaxWarnings) {
                        this._checkDuplicateCreate("GeometryTemplate", gKey, gName, gType, layer, entry.relPath, disp, lineNo, absStr, rfaStr, rfaMem);
                    } else {
                        this._appendCreatedSite("GeometryTemplate", gKey, [layer, BF42Analyzer._gamemodeBucket(entry.relPath), disp, lineNo, gType]);
                    }
                    const rec = this._getOrCreateTemplate(this.geometryTemplates, gKey, gName, "GeometryTemplate", gType, layer, disp);
                    currentGeom = rec;
                    currentObj = currentNet = currentLod = currentAi = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }

                if ((methodName === "active" || methodName === "setactive") && args.length >= 1) {
                    const gName = args[0];
                    const rec = this._getOrCreateTemplate(this.geometryTemplates, gName.toLowerCase(), gName, "GeometryTemplate", null, layer, disp);
                    currentGeom = rec;
                    currentObj = currentNet = currentLod = currentAi = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "active", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }

                if (currentGeom !== null) {
                    if (activeBlock) {
                        activeBlock.lines.push(rawLine);
                        activeBlock.endLine = lineNo;
                    }
                    if (recordSyntaxWarnings && currentGeom.templateType) {
                        const [propStatus, propHint] = this.ref.checkPropertyForType("geometryTemplate", currentGeom.templateType, methodName);
                        if (propStatus === "missing_set_prefix") {
                            this.diagnostics.push(
                                new Diagnostic("UNKNOWN_ENGINE_PROPERTY", "WARN", disp, lineNo, `Property 'GeometryTemplate.${methodOrig}' requires the 'set' prefix in BF1942_r.exe — use 'GeometryTemplate.${propHint}' instead.`, absStr, rfaStr, rfaMem)
                            );
                        } else if (propStatus === "wrong_type") {
                            this.diagnostics.push(
                                new Diagnostic("PROPERTY_TYPE_MISMATCH", "WARN", disp, lineNo, `Property 'GeometryTemplate.${methodOrig}' is not supported on '${currentGeom.templateType}' in BF1942_r.exe (likely a silent no-op).`, absStr, rfaStr, rfaMem)
                            );
                        } else if (propStatus === "unknown") {
                            const [uCode, uSev, uMsg] = this.ref.classifyUnknownProperty("GeometryTemplate", methodOrig, methodName);
                            this.diagnostics.push(new Diagnostic(uCode, uSev, disp, lineNo, uMsg, absStr, rfaStr, rfaMem));
                        }
                    }
                    if ((methodName === "file" || methodName === "setfile") && args.length >= 1) {
                        currentGeom.meshFiles.push([args[0], disp, lineNo, absStr, rfaStr, rfaMem]);
                    }
                }
            } else if (clsName === "networkableinfo") {
                if (methodName === "createnewinfo" && args.length >= 1) {
                    const nName = args[0];
                    const rec = this._getOrCreateTemplate(this.networkableInfos, nName.toLowerCase(), nName, "NetworkableInfo", "NetworkableInfo", layer, disp);
                    currentNet = rec;
                    currentObj = currentGeom = currentLod = currentAi = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }
                if (currentNet !== null && activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
            } else if (clsName === "lodselectortemplate") {
                if (methodName === "create" && args.length >= 2) {
                    const rec = this._getOrCreateTemplate(this.lodSelectors, args[1].toLowerCase(), args[1], "LodSelectorTemplate", args[0], layer, disp);
                    currentLod = rec;
                    currentObj = currentGeom = currentNet = currentAi = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }
                if (currentLod !== null && activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
            } else if (clsName === "aitemplate") {
                if (methodName === "create" && args.length >= 1) {
                    const rec = this._getOrCreateTemplate(this.aiTemplates, args[0].toLowerCase(), args[0], "aiTemplate", "aiTemplate", layer, disp);
                    currentAi = rec;
                    currentObj = currentGeom = currentNet = currentLod = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }
                if (methodName === "addplugin" && args.length >= 1) {
                    this.aiPluginRefs.push([args[0].toLowerCase(), lineNo, absStr, rfaStr, rfaMem]);
                }
                if (currentAi !== null && activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
            } else if (clsName === "aitemplateplugin") {
                if (methodName === "create" && args.length >= 2) {
                    const rec = this._getOrCreateTemplate(this.aiPlugins, args[1].toLowerCase(), args[1], "aiTemplatePlugIn", args[0], layer, disp);
                    currentAi = rec;
                    currentObj = currentGeom = currentNet = currentLod = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }
                if (currentAi !== null && activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
            } else if (clsName === "aistrategy") {
                if ((AI_CONDITION_CREATORS.has(methodName) || methodName === "createprerequisite" || methodName === "createstrategy") && args.length >= 1) {
                    const stName = args[0];
                    const stType = methodName === "createprerequisite" ? "Prerequisite" : (methodName === "createstrategy" ? "Strategy" : "Condition");
                    const rec = this._getOrCreateTemplate(this.aiStrategies, stName.toLowerCase(), stName, "aiStrategy", stType, layer, disp);
                    currentAi = rec;
                    currentObj = currentGeom = currentNet = currentLod = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }
                if (AI_STRATEGY_REF_METHODS.has(methodName) && args.length >= 1) {
                    this.aiStrategyRefs.push([args[0].toLowerCase(), lineNo, absStr, rfaStr, rfaMem]);
                }
                if (currentAi !== null && activeBlock) {
                    activeBlock.lines.push(rawLine);
                    activeBlock.endLine = lineNo;
                }
            } else if (clsName === "aisettings") {
                if (methodName === "createbehaviourmodifiers" && args.length >= 1) {
                    const bmName = args[0];
                    const rec = this._getOrCreateTemplate(this.aiStrategies, bmName.toLowerCase(), bmName, "aiSettings", "BehaviourModifiers", layer, disp);
                    currentAi = rec;
                    currentObj = currentGeom = currentNet = currentLod = null;
                    activeBlock = new CodeBlock(layer, disp, lineNo, lineNo, "create", [rawLine], absStr, rfaStr, rfaMem);
                    rec.blocks.push(activeBlock);
                    continue;
                }
                if ((methodName === "setbasicbotweights" || methodName === "activebehaviourmodifiers") && args.length >= 1) {
                    this.aiStrategyRefs.push([args[0].toLowerCase(), lineNo, absStr, rfaStr, rfaMem]);
                }
            } else if (clsName === "ai" && methodName === "addsaistrategy" && args.length >= 2) {
                this.aiStrategyRefs.push([args[1].toLowerCase(), lineNo, absStr, rfaStr, rfaMem]);
            } else if (clsName === "materialmanager") {
                if (methodName === "material" && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    this.definedMaterialIds.add(mid);
                    this.definedAttGroups.add(mid);
                    this.definedDefGroups.add(mid);
                } else if (methodName === "materialattgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                    this.definedAttGroups.add(parseInt(args[0], 10));
                } else if (methodName === "materialdefgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                    this.definedDefGroups.add(parseInt(args[0], 10));
                } else if (methodName === "attgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                    if (recordSyntaxWarnings) this.materialGroupRefs.push(["attGroup", parseInt(args[0], 10), disp, lineNo, absStr, rfaStr, rfaMem]);
                } else if (methodName === "defgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                    if (recordSyntaxWarnings) this.materialGroupRefs.push(["defGroup", parseInt(args[0], 10), disp, lineNo, absStr, rfaStr, rfaMem]);
                } else if (methodName === "seteffecttemplate" && args.length >= 1) {
                    this.materialEffectRefs.push([args[0].toLowerCase(), lineNo, absStr, rfaStr, rfaMem]);
                } else if (methodName === "setcell" && args.length >= 2) {
                    if (recordSyntaxWarnings) {
                        if (RE_INT.test(args[0])) this.materialGroupRefs.push(["attGroup", parseInt(args[0], 10), disp, lineNo, absStr, rfaStr, rfaMem]);
                        if (RE_INT.test(args[1])) this.materialGroupRefs.push(["defGroup", parseInt(args[1], 10), disp, lineNo, absStr, rfaStr, rfaMem]);
                    }
                    if (args.length >= 3) {
                        this.materialEffectRefs.push([args[2].toLowerCase(), lineNo, absStr, rfaStr, rfaMem]);
                    }
                }
            } else if (clsName === "soldiersound" && methodName === "addmaterialtosound" && args.length >= 2 && RE_INT.test(args[0])) {
                const mid = parseInt(args[0], 10);
                if (mid >= 0) this.materialSounds.set(mid, args[1]);
            } else if (clsName === "game" && methodName === "setkit" && args.length >= 3) {
                if (layer === "LEVEL" || layer === "FILE") {
                    this.placedObjects.push([args[2].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                }
            } else if (clsName === "game" && MENU_TEX_METHODS.has(methodName) && args.length >= 1) {
                if (recordSyntaxWarnings) {
                    const rawTex = stripQuotesBoth(argsStr);
                    if (rawTex) this.menuTexRefs.push([methodOrig, rawTex, disp, lineNo, absStr, rfaStr, rfaMem]);
                }
            } else if (clsName === "environmentsound" && methodName === "load" && args.length >= 1) {
                if (recordSyntaxWarnings) {
                    const rawSsc = stripQuotesBoth(argsStr);
                    if (rawSsc) this.envSoundRefs.push([rawSsc, disp, lineNo, entry]);
                }
            } else if (clsName === "texturemanager" && ALT_TEX_METHODS.has(methodName) && args.length >= 1) {
                if (recordSyntaxWarnings) {
                    const rawAlt = stripQuotesBoth(argsStr);
                    if (rawAlt) this.altTexturePaths.push([rawAlt, disp, lineNo, absStr, rfaStr, rfaMem]);
                }
            } else if (clsName === "shadermanager" && methodName === "settextureparam" && args.length >= 2) {
                if (recordSyntaxWarnings && args[0].toLowerCase() === "envmap") {
                    const rawEnv = stripQuotesBoth(argsStr.slice(args[0].length));
                    if (rawEnv) this.envmapRefs.push([rawEnv, disp, lineNo, absStr, rfaStr, rfaMem, entry]);
                }
            } else if (clsName === "object" && methodName === "create" && args.length >= 1) {
                if (layer === "LEVEL" || layer === "FILE") {
                    this.placedObjects.push([args[0].toLowerCase(), disp, lineNo, absStr, rfaStr, rfaMem]);
                }
                activeBlock = null;
            }
        }

        if (recordSyntaxWarnings) {
            if (inBlockComment) {
                this.diagnostics.push(
                    new Diagnostic("SYNTAX_UNCLOSED_REM", "WARN", disp, blockCommentStart, "Unclosed 'beginrem' block comment (eats remaining lines in this file; does not crash or leak to callers).", absStr, rfaStr, rfaMem)
                );
            }
            for (const openIfLine of ifStack) {
                this.diagnostics.push(
                    new Diagnostic("SYNTAX_UNCLOSED_IF", "WARN", disp, openIfLine, "Unclosed 'if' statement (missing 'endif'; cleaned up at EOF without crashing).", absStr, rfaStr, rfaMem)
                );
            }
        }

        return discoveredRuns;
    }

    static _gamemodeBucket(relPath) {
        let norm = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase().replace(RE_LEVEL_RFA_PREFIX, "");
        if (norm.startsWith("gametypes/")) norm = norm.slice("gametypes/".length);
        const head = norm.split("/")[0];
        if (head === "conquest" || head === "conquest.con") return "conquest";
        if (head === "coop" || head === "coop.con") return "coop";
        if (head === "ctf" || head === "ctf.con") return "ctf";
        if (head === "tdm" || head === "tdm.con") return "tdm";
        if (head === "singleplayer" || head === "singleplayer.con" || head === "singleplayerallied.con" || head === "singleplayeraxis.con") {
            return "singleplayer";
        }
        if (head === "objectivemode" || head === "objectivemode.con") return "objectivemode";
        return "common";
    }

    _checkDuplicateCreate(kind, key, displayName, tType, layer, relPath, disp, lineNo, absStr, rfaStr, rfaMem) {
        const bucket = layer === "LEVEL" ? BF42Analyzer._gamemodeBucket(relPath) : "common";
        const sk = BF42Analyzer._siteKey(kind, key);
        let sites = this._createdSites.get(sk);
        if (!sites) {
            sites = [];
            this._createdSites.set(sk, sites);
        }
        for (const [prevLayer, prevBucket, prevDisp, prevLine, prevType] of sites) {
            if (layer === "LEVEL" && prevLayer === "LEVEL" && bucket !== "common" && prevBucket !== "common" && bucket !== prevBucket) {
                continue;
            }
            if (prevDisp === disp && prevLine === lineNo) {
                return;
            }
            const typeConflict = Boolean(prevType && tType && prevType.toLowerCase() !== tType.toLowerCase());
            const sev = typeConflict ? "ERROR" : "WARN";
            const activeCmd = kind === "ObjectTemplate" ? `${kind}.active` : `${kind}.setActive`;
            const relBase = path.posix.basename(String(relPath || "").replace(/\\/g, "/")).toLowerCase();
            const isInitLevelPreempt =
                layer === "LEVEL" &&
                prevLayer !== "LEVEL" &&
                !typeConflict &&
                bucket === "common" &&
                relBase !== "staticobjects.con" &&
                relBase !== "cullradius.con";
            if (isInitLevelPreempt) {
                const msg =
                    `Level Init.con pre-empts ${prevLayer} ${kind} '${displayName}' (${prevType || "unknown"} at ${prevDisp}:${prevLine}): ` +
                    `because BF1942 runs level Init.con before Objects.rfa, this level definition wins on this map while the ${prevLayer} copy logs ` +
                    "'create fails.' in BF1942_r.exe. Verify this override is intentional and not a stale copy.";
                this.diagnostics.push(new Diagnostic("LEVEL_TEMPLATE_OVERRIDE", "INFO", disp, lineNo, msg, absStr, rfaStr, rfaMem));
                break;
            }
            let msg;
            if (typeConflict && prevLayer !== layer) {
                msg =
                    `Duplicate ${kind}.create '${displayName}' with conflicting type '${tType}' ` +
                    `(already created as '${prevType}' in ${prevLayer} at ${prevDisp}:${prevLine}) — ` +
                    `type mismatch across layers can break scripts, spawners, or child attachments expecting '${prevType}'.`;
            } else if (prevLayer !== layer) {
                msg =
                    `Duplicate ${kind}.create '${displayName}' (type '${tType}') collides with existing ${prevLayer} template ` +
                    `(${prevType || "unknown"} at ${prevDisp}:${prevLine}) — BF1942_r.exe fails 'create' on existing names ('create fails.'); ` +
                    `use '${activeCmd} ${displayName}' to edit it.`;
            } else if (typeConflict) {
                msg =
                    `Duplicate ${kind}.create '${displayName}' with conflicting type '${tType}' (already created as '${prevType}' at ${prevDisp}:${prevLine}) — ` +
                    "BF1942_r.exe fails 'create' on existing names and drops the active cursor.";
            } else {
                msg =
                    `Duplicate ${kind}.create '${displayName}' (already created at ${prevDisp}:${prevLine}) — ` +
                    `BF1942_r.exe fails 'create' on existing names ('create fails.'); use '${activeCmd} ${displayName}' instead.`;
            }
            this.diagnostics.push(new Diagnostic("DUPLICATE_TEMPLATE_CREATE", sev, disp, lineNo, msg, absStr, rfaStr, rfaMem));
            break;
        }
        sites.push([layer, bucket, disp, lineNo, tType]);
    }

    validateWavSampleRates({ inLevel = false, targetLayers = null } = {}) {
        const pool = inLevel ? this.vfs.levelFiles : this.vfs.baseFiles;
        const diskChecks = [];
        const rfaChecks = [];
        const sortedPool = Array.from(pool.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));

        for (const [rel, entry] of sortedPool) {
            if (targetLayers !== null && !targetLayers.has(entry.layer)) continue;
            const tierInfo = wavFolderExpectedRate(rel);
            if (!tierInfo) continue;
            const [tier, expectedHz] = tierInfo;
            if (entry.sourceKind === "disk" && entry.diskPath) {
                diskChecks.push([entry, tier, expectedHz]);
            } else if (entry.sourceKind === "rfa" && entry.rfaPath && entry.rfaMember) {
                rfaChecks.push([entry, tier, expectedHz, entry.rfaPathStr(), rfaArchive.normalizeRfaMember(entry.rfaMember)]);
            }
        }

        const emitMismatch = (entry, tier, expectedHz, actualHz) => {
            this.diagnostics.push(
                new Diagnostic(
                    "WAV_SAMPLE_RATE_MISMATCH",
                    "INFO",
                    entry.displayPath(),
                    1,
                    `WAV sample rate is ${actualHz} Hz inside '${tier}/' folder (expected ${expectedHz} Hz; BF1942_r.exe logs 'has different sample rate').`,
                    entry.absPathStr(),
                    entry.rfaPathStr(),
                    entry.rfaMember || ""
                )
            );
        };

        for (const [entry, tier, expectedHz] of diskChecks) {
            if (!entry.diskPath) continue;
            const actual = readWavSampleRateFile(entry.diskPath);
            if (actual !== null && actual !== expectedHz) {
                emitMismatch(entry, tier, expectedHz, actual);
            }
        }

        if (rfaChecks.length > 0) {
            const preloaded = inLevel ? this.vfs._preloadedLevelWavRates : null;
            const missingJobs = {};
            for (const [, , , rfaStr, normM] of rfaChecks) {
                if (preloaded && Object.prototype.hasOwnProperty.call(preloaded, rfaStr)) continue;
                if (!missingJobs[rfaStr]) missingJobs[rfaStr] = [];
                missingJobs[rfaStr].push(normM);
            }
            let scanned = {};
            if (Object.keys(missingJobs).length > 0) {
                try {
                    scanned = rfaArchive.scanRfaWavSampleRatesMulti(missingJobs);
                } catch (_err) {
                    scanned = {};
                }
            }
            for (const [entry, tier, expectedHz, rfaStr, normM] of rfaChecks) {
                const rateMap = (preloaded && Object.prototype.hasOwnProperty.call(preloaded, rfaStr) ? preloaded[rfaStr] : scanned[rfaStr]) || {};
                const actual = Object.prototype.hasOwnProperty.call(rateMap, normM) ? rateMap[normM] : null;
                if (actual !== null && actual !== expectedHz) {
                    emitMismatch(entry, tier, expectedHz, actual);
                }
            }
        }
    }

    _getOrCreateTemplate(registry, key, displayName, kind, tType, layer, dispFile) {
        let rec = registry.get(key);
        if (!rec) {
            rec = new TemplateRecord(displayName, kind, tType);
            registry.set(key, rec);
        } else if (this._sharedRecords.has(rec)) {
            rec = rec.cloneShallow();
            registry.set(key, rec);
        }
        if (tType && !rec.templateType) {
            rec.templateType = tType;
        }
        if (layer === "LEVEL" && rec.definedLayers.some((ly) => ly !== "LEVEL" && ly !== "FILE")) {
            let ov = this.overrides.get(key);
            if (!ov) {
                ov = [];
                this.overrides.set(key, ov);
            }
            if (!ov.includes(dispFile)) ov.push(dispFile);
        }
        if (!rec.definedLayers.includes(layer)) {
            rec.definedLayers.push(layer);
        }
        return rec;
    }

    validateReferences(targetLayers = ["LEVEL", "FILE"]) {
        const hasBase = this.vfs.baseFiles.size > 0;
        const missingRefSev = hasBase ? "ERROR" : "WARN";
        const targetLayerSet = new Set(targetLayers);
        const targetPrefixes = [];
        for (const ly of targetLayers) {
            targetPrefixes.push(`[${ly}]`, `[${ly}:`);
        }

        const inTargetLayer = (dispPath) => {
            if (targetPrefixes.length === 0) return true;
            for (const p of targetPrefixes) {
                if (dispPath.startsWith(p)) return true;
            }
            return false;
        };

        for (const [tplKey, disp, lineNo, absStr, rfaStr, rfaMem] of this.placedObjects) {
            if (!this.objectTemplates.has(tplKey) && inTargetLayer(disp)) {
                this.diagnostics.push(
                    new Diagnostic("MISSING_TEMPLATE", missingRefSev, disp, lineNo, `Placed object references unknown ObjectTemplate '${tplKey}'.`, absStr, rfaStr, rfaMem)
                );
            }
        }

        for (const rec of this.objectTemplates.values()) {
            if (!rec.definedLayers.some((ly) => targetLayerSet.has(ly))) continue;

            for (const [childKey, disp, lineNo, rel, absStr, rfaStr, rfaMem] of rec.children) {
                if (!this.objectTemplates.has(childKey) && inTargetLayer(disp)) {
                    this.diagnostics.push(
                        new Diagnostic("MISSING_TEMPLATE", missingRefSev, disp, lineNo, `Missing template '${childKey}' referenced via ${rel} in '${rec.name}'.`, absStr, rfaStr, rfaMem)
                    );
                }
            }

            for (const [geomKey, disp, lineNo, absStr, rfaStr, rfaMem] of rec.geometries) {
                if (!this.geometryTemplates.has(geomKey) && inTargetLayer(disp)) {
                    this.diagnostics.push(
                        new Diagnostic("MISSING_GEOMETRY", "WARN", disp, lineNo, `GeometryTemplate '${geomKey}' not found in indexed .con files (used by '${rec.name}').`, absStr, rfaStr, rfaMem)
                    );
                }
            }

            for (const [netKey, disp, lineNo, absStr, rfaStr, rfaMem] of rec.networkables) {
                if (!this.networkableInfos.has(netKey) && inTargetLayer(disp)) {
                    this.diagnostics.push(
                        new Diagnostic("MISSING_NETWORKABLE", "WARN", disp, lineNo, `NetworkableInfo '${netKey}' not found via NetworkableInfo.createNewInfo (used by '${rec.name}').`, absStr, rfaStr, rfaMem)
                    );
                }
            }

            for (const [lodKey, disp, lineNo, absStr, rfaStr, rfaMem] of rec.lodSelectors) {
                if (!this.lodSelectors.has(lodKey) && inTargetLayer(disp)) {
                    this.diagnostics.push(
                        new Diagnostic("MISSING_LOD_SELECTOR", "WARN", disp, lineNo, `LodSelectorTemplate '${lodKey}' not found (used by '${rec.name}').`, absStr, rfaStr, rfaMem)
                    );
                }
            }

            for (const [rawSsc, disp, lineNo, srcEntry] of rec.soundScripts) {
                if (!srcEntry) continue;
                const inLevel = srcEntry.layer === "LEVEL";
                const resolved = this.vfs.resolveRelativeEntry(srcEntry, rawSsc, inLevel, false);
                if (!resolved) {
                    if (targetLayerSet.has(srcEntry.layer)) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "MISSING_SOUND_SCRIPT",
                                "WARN",
                                disp,
                                lineNo,
                                `Sound script '${rawSsc}' not found in VFS (used by '${rec.name}').`,
                                srcEntry.absPathStr(),
                                srcEntry.rfaPathStr(),
                                srcEntry.rfaMember || ""
                            )
                        );
                    }
                } else {
                    this._recordFileCallerEntry(resolved, srcEntry, lineNo, "loadSoundScript");
                }
            }
        }

        for (const [rawSsc, disp, lineNo, srcEntry] of this.envSoundRefs) {
            const inLevel = srcEntry.layer === "LEVEL";
            const resolved = this.vfs.resolveRelativeEntry(srcEntry, rawSsc, inLevel, false);
            if (!resolved) {
                if (targetLayerSet.has(srcEntry.layer)) {
                    this.diagnostics.push(
                        new Diagnostic(
                            "MISSING_SOUND_SCRIPT",
                            "WARN",
                            disp,
                            lineNo,
                            `Environment sound script '${rawSsc}' not found in VFS (EnvironmentSound.load).`,
                            srcEntry.absPathStr(),
                            srcEntry.rfaPathStr(),
                            srcEntry.rfaMember || ""
                        )
                    );
                }
            } else {
                this._recordFileCallerEntry(resolved, srcEntry, lineNo, "EnvironmentSound.load");
            }
        }

        if (this.vfs.meshStems.size > 0 || this.vfs.levelMeshStems.size > 0) {
            for (const rec of this.geometryTemplates.values()) {
                if (!rec.definedLayers.some((ly) => targetLayerSet.has(ly))) continue;
                if ((rec.templateType || "").toLowerCase() === "patchterrain") continue;
                for (const [meshRef, disp, lineNo, absStr, rfaStr, rfaMem] of rec.meshFiles) {
                    if (!this.vfs.hasMesh(meshRef)) {
                        if (inTargetLayer(disp)) {
                            this.diagnostics.push(
                                new Diagnostic("MISSING_MESH", "WARN", disp, lineNo, `Mesh file '${meshRef}' not found in standardmesh/treemesh/aimeshes (used by GeometryTemplate '${rec.name}').`, absStr, rfaStr, rfaMem)
                            );
                        }
                    } else {
                        const normMesh = meshRef.replace(/\\/g, "/").replace(/^\/+/, "");
                        const ext = path.posix.extname(normMesh);
                        const stem = (ext ? normMesh.slice(0, -ext.length) : normMesh).toLowerCase();
                        for (const rc of [`standardmesh/${stem}.rs`, `${stem}.rs`]) {
                            const rsEnt = this.vfs.levelFiles.get(rc) || this.vfs.baseFiles.get(rc);
                            if (rsEnt) {
                                const shortDisp = disp.replace(/^\[[^\]]+\]\//, "");
                                const callerLy = disp.includes("[LEVEL") ? "LEVEL" : (disp.includes("[FILE") ? "FILE" : "BASE");
                                this._recordFileCaller(rsEnt, lineNo, "GeometryTemplate.file", absStr, rfaStr, rfaMem, shortDisp, callerLy);
                                break;
                            }
                        }
                    }
                }
            }
        }

        this._validateEnvmapsAndRcms();
        this._validateMenuTextures();
        this._validateAlternativePaths();
        this._validateSmColMaterials(targetLayerSet);
        this._validateMaterialGroups();
    }

    _validateAlternativePaths() {
        if (this.altTexturePaths.length === 0) return;
        if (this.vfs.levelFiles.size === 0 && this.vfs.baseFiles.size === 0) return;

        for (const [rawAlt, disp, lineNo, absStr, rfaStr, rfaMem] of this.altTexturePaths) {
            const norm = rawAlt.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
            const low = norm.toLowerCase();
            if (!low || KNOWN_THEATERS.has(low) || low === "." || low === ".." || low === "bf1942" || low === "bf1942/levels") {
                continue;
            }
            const mLvl = RE_EXPLICIT_LEVEL_PATH_MATCH.exec(low);
            if (!mLvl) continue;
            const targetLvl = mLvl[1];
            const subRel = mLvl[2].replace(/^\/+|\/+$/g, "");
            if (this.vfs.levelName && targetLvl.toLowerCase() !== this.vfs.levelName.toLowerCase()) {
                continue;
            }
            const subPrefix = subRel ? `${subRel}/` : "";
            const fullPrefix = `${low}/`;
            let texCount = 0;
            for (const [rel, ent] of this.vfs.levelFiles.entries()) {
                const suf = ent.suffix;
                if ((suf === ".dds" || suf === ".tga" || suf === ".rcm") && (!subPrefix || rel.startsWith(subPrefix))) {
                    texCount++;
                    break;
                }
            }
            if (texCount === 0) {
                for (const [rel, ent] of this.vfs.baseFiles.entries()) {
                    const suf = ent.suffix;
                    if ((suf === ".dds" || suf === ".tga" || suf === ".rcm") && rel.startsWith(fullPrefix)) {
                        texCount++;
                        break;
                    }
                }
            }
            if (texCount === 0) {
                this.diagnostics.push(
                    new Diagnostic(
                        "EMPTY_ALTERNATIVE_PATH",
                        "INFO",
                        disp,
                        lineNo,
                        `Alternative texture path '${rawAlt}' contains 0 textures in the active VFS (check folder spelling or packed files).`,
                        absStr,
                        rfaStr,
                        rfaMem
                    )
                );
            }
        }
    }

    _validateSmColMaterials(targetLayerSet) {
        if (this.definedMaterialIds.size === 0) return;

        const checkSmColMap = (entryMap, colMap) => {
            const sortedCols = Array.from(colMap.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
            for (const [rel, cols] of sortedCols) {
                const ent = entryMap.get(rel);
                if (!ent || !targetLayerSet.has(ent.layer)) continue;
                const badParts = [];
                for (let ci = 0; ci < cols.length; ci++) {
                    const missingIds = cols[ci].filter((mid) => !this.definedMaterialIds.has(mid));
                    if (missingIds.length > 0) {
                        badParts.push(`COL${ci}: ${missingIds.map((m) => `#${m}`).join(", ")}`);
                    }
                }
                if (badParts.length > 0) {
                    const sev = ent.layer === "BF1942" ? "INFO" : "WARN";
                    this.diagnostics.push(
                        new Diagnostic(
                            "UNDEFINED_COL_MATERIAL",
                            sev,
                            ent.displayPath(),
                            1,
                            `Collision mesh uses material ID(s) not defined in Game.rfa (${badParts.join("; ")}) — faces are solid but take 0 damage with no FX/sound.`,
                            ent.absPathStr(),
                            ent.rfaPathStr(),
                            ent.rfaMember || ""
                        )
                    );
                }
            }
        };

        checkSmColMap(this.vfs.baseFiles, this.vfs.smColMats);
        if (targetLayerSet.has("LEVEL") && this.vfs.levelSmColMats.size > 0) {
            checkSmColMap(this.vfs.levelFiles, this.vfs.levelSmColMats);
        }
    }

    _validateMaterialGroups() {
        if (this.materialGroupRefs.length === 0 || (this.definedAttGroups.size === 0 && this.definedDefGroups.size === 0)) {
            return;
        }
        const grouped = new Map();
        for (const [kind, gid, disp, lineNo, absStr, rfaStr, rfaMem] of this.materialGroupRefs) {
            const known = kind === "attGroup" ? this.definedAttGroups : this.definedDefGroups;
            if (known.has(gid)) continue;
            const k = `${disp}\0${kind}\0${gid}`;
            const ex = grouped.get(k);
            if (!ex) {
                grouped.set(k, { kind, gid, cnt: 1, disp, lineNo, absStr, rfaStr, rfaMem });
            } else {
                ex.cnt++;
            }
        }
        const sortedItems = Array.from(grouped.values()).sort((a, b) => {
            const c = cmpCodepoint(a.disp, b.disp);
            return c !== 0 ? c : (a.lineNo - b.lineNo);
        });
        for (const item of sortedItems) {
            const roleLabel = item.kind === "attGroup" ? "attack group" : "defense group";
            const propName = item.kind === "attGroup" ? "materialAttGroup" : "materialDefGroup";
            const cntNote = item.cnt > 1 ? ` (referenced ${item.cnt}x in this file)` : "";
            this.diagnostics.push(
                new Diagnostic(
                    "UNDEFINED_MATERIAL_GROUP",
                    "WARN",
                    item.disp,
                    item.lineNo,
                    `MaterialManager.${item.kind} ${item.gid} references undefined ${roleLabel} #${item.gid}${cntNote} — no MaterialManager.material / ${propName} ${item.gid} defined in Game.rfa (rule will deal 0 damage / never match).`,
                    item.absStr,
                    item.rfaStr,
                    item.rfaMem
                )
            );
        }
    }

    _resolveLooseDiskBik(resolvedNorm) {
        const norm = String(resolvedNorm || "").replace(/\\/g, "/").replace(/^\/+/, "");
        if (!norm) return null;
        const cacheKey = norm.toLowerCase();
        if (this._looseBikCache.has(cacheKey)) {
            return this._looseBikCache.get(cacheKey);
        }
        const cands = cacheKey.endsWith(".bik")
            ? [norm]
            : [`${norm.replace(/\.(?:dds|tga|rcm|bmp|rtx)$/i, "")}.bik`];

        const walkCi = (baseDir, relPath) => {
            let cur = baseDir;
            const parts = relPath.split("/").filter(Boolean);
            if (parts.length === 0) return null;
            for (let idx = 0; idx < parts.length; idx++) {
                const part = parts[idx];
                const wantDir = idx < parts.length - 1;
                const direct = path.join(cur, part);
                try {
                    const st = fs.statSync(direct);
                    if (wantDir ? st.isDirectory() : st.isFile()) {
                        cur = direct;
                        continue;
                    }
                } catch (_e) { /* fall back to case-insensitive dir scan */ }
                let dirMap = this._ciDirCache.get(cur);
                if (!dirMap) {
                    dirMap = new Map();
                    try {
                        for (const de of fs.readdirSync(cur, { withFileTypes: true })) {
                            const fullP = path.join(cur, de.name);
                            let isDir = de.isDirectory();
                            if (de.isSymbolicLink()) {
                                try { isDir = fs.statSync(fullP).isDirectory(); } catch (_err) { continue; }
                            }
                            dirMap.set(de.name.toLowerCase(), [fullP, isDir]);
                        }
                    } catch (_err) { /* ignore */ }
                    this._ciDirCache.set(cur, dirMap);
                }
                const hitPair = dirMap.get(part.toLowerCase());
                if (!hitPair || hitPair[1] !== wantDir) return null;
                cur = hitPair[0];
            }
            return cur;
        };

        const modLow = (this.vfs.modName || "").toLowerCase();
        let resPath = null;
        for (const cand of cands) {
            const lowCand = cand.toLowerCase();
            if (modLow && lowCand.startsWith(`mods/${modLow}/`)) {
                const sub = cand.slice(`mods/${modLow}/`.length);
                for (const [lbl, bdir] of this.vfs.baseDirLayers) {
                    if (lbl.startsWith("MOD_DEV:") || lbl === "BASE") {
                        const hit = walkCi(bdir, sub);
                        if (hit !== null) {
                            resPath = hit;
                            break;
                        }
                    }
                }
                if (resPath !== null) break;
            }
            if (this.vfs.gameDir) {
                const hit = walkCi(this.vfs.gameDir, cand);
                if (hit !== null) {
                    resPath = hit;
                    break;
                }
            }
        }
        this._looseBikCache.set(cacheKey, resPath);
        return resPath;
    }

    _validateMenuTextures() {
        if (this.menuTexRefs.length === 0) return;
        if (this.vfs.levelFiles.size === 0 && this.vfs.baseFiles.size === 0) return;

        for (const [methodOrig, rawTex, disp, lineNo, absStr, rfaStr, rfaMem] of this.menuTexRefs) {
            const rawClean = rawTex.replace(/\\/g, "/").replace(/^\/+/, "");
            if (!rawClean) continue;
            const resolvedNorm = posixNormpath(`menu/texture/${rawClean}`).replace(/^\/+/, "").toLowerCase();
            const mX = RE_EXPLICIT_LEVEL_PATH_SEARCH.exec(resolvedNorm);
            if (mX && this.vfs.levelName && mX[1].toLowerCase() !== this.vfs.levelName.toLowerCase()) {
                continue;
            }

            const baseCands = [resolvedNorm];
            if (resolvedNorm.endsWith(".tga")) {
                baseCands.push(`${resolvedNorm.slice(0, -4)}.dds`);
            } else if (resolvedNorm.endsWith(".dds")) {
                baseCands.push(`${resolvedNorm.slice(0, -4)}.tga`);
            } else if (!/\.(?:bmp|rtx|bik)$/.test(resolvedNorm)) {
                baseCands.push(`${resolvedNorm}.dds`, `${resolvedNorm}.tga`);
            }

            let found = false;
            for (const cand of baseCands) {
                if (this.vfs.baseFiles.has(cand)) {
                    found = true;
                    break;
                }
                if (cand.startsWith("bf1942/levels/")) {
                    const mLvl = RE_EXPLICIT_LEVEL_PATH_MATCH.exec(cand);
                    if (mLvl && (!this.vfs.levelName || mLvl[1].toLowerCase() === this.vfs.levelName.toLowerCase())) {
                        const subRel = mLvl[2].replace(/^\/+/, "");
                        if (this.vfs.levelFiles.has(subRel)) {
                            found = true;
                            break;
                        }
                    }
                } else if (this.vfs.levelFiles.has(cand)) {
                    found = true;
                    break;
                }
            }

            if (!found) {
                const bikHit = this._resolveLooseDiskBik(resolvedNorm);
                if (bikHit !== null) {
                    found = true;
                    if (/(?:^|\/)music\//.test(resolvedNorm)) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "BINK_MUSIC_PATH_BLOCKED",
                                "WARN",
                                disp,
                                lineNo,
                                `Bink video texture '${rawTex}' contains 'music/' — BF1942's TextureHandlerBink treats 'music/' paths as audio-only and will not create a render texture.`,
                                absStr,
                                rfaStr,
                                rfaMem
                            )
                        );
                    }
                }
            }

            if (!found) {
                const forgotPrefix = rawClean.toLowerCase().startsWith("bf1942/levels/");
                const looksLikeBik = resolvedNorm.endsWith(".bik") || resolvedNorm.startsWith("mods/") || resolvedNorm.startsWith("movies/");
                let hint = "";
                if (forgotPrefix) {
                    hint = " (did you forget the leading '../../' prefix? Menu textures resolve relative to 'Menu/Texture/')";
                } else if (looksLikeBik) {
                    hint = " (Bink .bik video textures must be loose files on disk under the BF1942 install root, never packed inside .rfa)";
                }
                this.diagnostics.push(
                    new Diagnostic(
                        "MISSING_MENU_TEXTURE",
                        "WARN",
                        disp,
                        lineNo,
                        `Menu texture '${rawTex}' in 'game.${methodOrig}' (resolved to '${resolvedNorm}') not found in VFS${hint}.`,
                        absStr,
                        rfaStr,
                        rfaMem
                    )
                );
            }
        }
    }

    _resolveVfsAsset(rawPath) {
        let norm = stripQuotesBoth(rawPath).replace(/\\/g, "/").replace(/^\/+/, "");
        while (norm.startsWith("../")) {
            norm = norm.slice(3);
        }
        const low = norm.toLowerCase();
        const mLvl = RE_EXPLICIT_LEVEL_PATH_MATCH.exec(low);
        if (mLvl) {
            const targetLvl = mLvl[1];
            const subRel = mLvl[2].replace(/^\/+/, "");
            if (this.vfs.levelName && targetLvl.toLowerCase() !== this.vfs.levelName.toLowerCase()) {
                const foreignMap = this.vfs._loadForeignLevelIndex(targetLvl);
                return foreignMap.get(subRel) || null;
            }
            if (this.vfs.levelFiles.has(subRel)) {
                return this.vfs.levelFiles.get(subRel);
            }
            return this.vfs.baseFiles.get(low) || null;
        }
        if (this.vfs.levelFiles.has(low)) return this.vfs.levelFiles.get(low);
        if (this.vfs.baseFiles.has(low)) return this.vfs.baseFiles.get(low);
        return null;
    }

    _validateEnvmapsAndRcms() {
        const checkedRcms = new Set();
        const referencedLevelRcms = new Set();
        const hasVfsAssets = this.vfs.levelFiles.size > 0 || this.vfs.baseFiles.size > 0;

        for (const [rawEnv, disp, lineNo, absStr, rfaStr, rfaMem, srcEntry] of this.envmapRefs) {
            const norm = rawEnv.replace(/\\/g, "/").replace(/^\/+/, "");
            const mPrefix = RE_NON_BF42_LEVELS_PREFIX.exec(norm);
            if (mPrefix && mPrefix[1].toLowerCase() !== "bf1942") {
                this.diagnostics.push(
                    new Diagnostic(
                        "BAD_ENVMAP_PREFIX",
                        "WARN",
                        disp,
                        lineNo,
                        `Envmap path '${rawEnv}' uses '${mPrefix[1]}/levels/...' instead of 'bf1942/levels/...' (known Battlecraft bug; level VFS paths always start with 'bf1942/levels/').`,
                        absStr,
                        rfaStr,
                        rfaMem
                    )
                );
            }

            if (!hasVfsAssets) continue;

            const rcmEntry = this._resolveVfsAsset(rawEnv);
            if (!rcmEntry) {
                const mX = RE_CROSS_LEVEL_REF_SEARCH.exec(norm);
                if (mX && this.vfs.levelName && mX[2].toLowerCase() !== this.vfs.levelName.toLowerCase()) {
                    continue;
                }
                this.diagnostics.push(
                    new Diagnostic("MISSING_ENVMAP_RCM", "WARN", disp, lineNo, `Envmap cubemap '${rawEnv}' not found in level or base VFS.`, absStr, rfaStr, rfaMem)
                );
                continue;
            }

            const uid = rcmEntry.uniqueId();
            this._recordFileCallerEntry(rcmEntry, srcEntry, lineNo, "envmap");
            if (rcmEntry.layer === "LEVEL") referencedLevelRcms.add(uid);
            if (rcmEntry.layer.startsWith("FOREIGN_LEVEL:")) continue;
            if (checkedRcms.has(uid) || rcmEntry.suffix !== ".rcm") continue;
            checkedRcms.add(uid);

            let rcmText;
            try {
                rcmText = this.vfs.readEntryText(rcmEntry);
            } catch (_err) {
                continue;
            }

            const rcmDisp = rcmEntry.displayPath();
            const rcmAbs = rcmEntry.absPathStr();
            const rcmRfa = rcmEntry.rfaPathStr();
            const rcmMem = rcmEntry.rfaMember || "";
            const rcmLines = splitLinesPython(rcmText);

            for (let ri = 0; ri < rcmLines.length; ri++) {
                const rLn = ri + 1;
                const mFace = RE_RCM_FACE.exec(rcmLines[ri].trim());
                if (!mFace) continue;
                const facePath = stripQuotesBoth(mFace[2]);
                if (!facePath) continue;
                const faceNorm = facePath.replace(/\\/g, "/").replace(/^\/+/, "");
                const mFp = RE_NON_BF42_LEVELS_PREFIX.exec(faceNorm);
                if (mFp && mFp[1].toLowerCase() !== "bf1942") {
                    this.diagnostics.push(
                        new Diagnostic(
                            "BAD_RCM_FACE_PREFIX",
                            "WARN",
                            rcmDisp,
                            rLn,
                            `CubeMap face '${facePath}' uses '${mFp[1]}/levels/...' instead of 'bf1942/levels/...' (Battlecraft bug).`,
                            rcmAbs,
                            rcmRfa,
                            rcmMem
                        )
                    );
                } else {
                    const mX = RE_CROSS_LEVEL_REF_SEARCH.exec(faceNorm);
                    if (mX && this.vfs.levelName && mX[2].toLowerCase() !== this.vfs.levelName.toLowerCase()) {
                        const refLvl = mX[2];
                        const isVanillaTex = isVanillaTextureCrossDep(refLvl, faceNorm);
                        this.diagnostics.push(
                            new Diagnostic(
                                "CROSS_LEVEL_DEPENDENCY",
                                isVanillaTex ? "INFO" : "WARN",
                                rcmDisp,
                                rLn,
                                isVanillaTex
                                    ? `CubeMap face uses vanilla BF1942 texture from '${refLvl}': '{${facePath}}' (always present in base BF1942).`.replace(`{${facePath}}`, facePath)
                                    : `CubeMap face depends on another level '${refLvl}': '${facePath}' (loads at runtime if '${refLvl}' is installed in the mod, breaks standalone).`,
                                rcmAbs,
                                rcmRfa,
                                rcmMem
                            )
                        );
                    } else if (this._resolveVfsAsset(facePath) === null) {
                        this.diagnostics.push(
                            new Diagnostic(
                                "MISSING_RCM_FACE",
                                "WARN",
                                rcmDisp,
                                rLn,
                                `CubeMap face texture '${facePath}' referenced in '${path.posix.basename(rcmEntry.relPath)}' not found in VFS.`,
                                rcmAbs,
                                rcmRfa,
                                rcmMem
                            )
                        );
                    }
                }
            }
        }

        const sortedLevelFiles = Array.from(this.vfs.levelFiles.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
        for (const [, entry] of sortedLevelFiles) {
            if (entry.suffix === ".rcm" && !referencedLevelRcms.has(entry.uniqueId())) {
                this.diagnostics.push(
                    new Diagnostic(
                        "ORPHAN_FILE",
                        "INFO",
                        entry.displayPath(),
                        1,
                        "Unreferenced cubemap file (.rcm): never loaded by any 'ShaderManager.setTextureParam envmap' in this level.",
                        entry.absPathStr(),
                        entry.rfaPathStr(),
                        entry.rfaMember || ""
                    )
                );
            }
        }
    }

    exportSymbolsData() {
        const rfaTable = [];
        const rfaIdxMap = new Map();

        const rfaId = (rfaStr) => {
            if (!rfaStr) return -1;
            let idx = rfaIdxMap.get(rfaStr);
            if (idx === undefined) {
                idx = rfaTable.length;
                rfaIdxMap.set(rfaStr, idx);
                rfaTable.push(rfaStr);
            }
            return idx;
        };

        const objRefs = new Map();
        const geomRefs = new Map();
        const netRefs = new Map();
        const lodRefs = new Map();
        const aiRefs = new Map();
        const aipRefs = new Map();
        const aisRefs = new Map();

        const addRef = (bucket, key, lineNo, absStr, rfaStr, rfaMem) => {
            let lst = bucket.get(key);
            if (!lst) {
                lst = [];
                bucket.set(key, lst);
            }
            if (lst.length >= 60) return;
            const rid = rfaId(rfaStr);
            for (let i = 0; i < lst.length; i++) {
                const it = lst[i];
                if (it[0] === lineNo && it[1] === absStr && it[2] === rid && it[3] === rfaMem) return;
            }
            lst.push([lineNo, absStr, rid, rfaMem]);
        };

        for (const [tplKey, , lineNo, absStr, rfaStr, rfaMem] of this.placedObjects) {
            addRef(objRefs, tplKey, lineNo, absStr, rfaStr, rfaMem);
        }
        for (const [effKey, lineNo, absStr, rfaStr, rfaMem] of this.materialEffectRefs) {
            addRef(objRefs, effKey, lineNo, absStr, rfaStr, rfaMem);
        }
        for (const [apKey, lineNo, absStr, rfaStr, rfaMem] of this.aiPluginRefs) {
            addRef(aipRefs, apKey, lineNo, absStr, rfaStr, rfaMem);
        }
        for (const [stKey, lineNo, absStr, rfaStr, rfaMem] of this.aiStrategyRefs) {
            addRef(aisRefs, stKey, lineNo, absStr, rfaStr, rfaMem);
        }

        for (const onlyDisk of [true, false]) {
            for (const rec of this.objectTemplates.values()) {
                for (const [cKey, , ln, , absStr, rfaStr, rfaMem] of rec.children) {
                    if (Boolean(absStr) === onlyDisk) addRef(objRefs, cKey, ln, absStr, rfaStr, rfaMem);
                }
                for (const [gKey, , ln, absStr, rfaStr, rfaMem] of rec.geometries) {
                    if (Boolean(absStr) === onlyDisk) addRef(geomRefs, gKey, ln, absStr, rfaStr, rfaMem);
                }
                for (const [nKey, , ln, absStr, rfaStr, rfaMem] of rec.networkables) {
                    if (Boolean(absStr) === onlyDisk) addRef(netRefs, nKey, ln, absStr, rfaStr, rfaMem);
                }
                for (const [lKey, , ln, absStr, rfaStr, rfaMem] of rec.lodSelectors) {
                    if (Boolean(absStr) === onlyDisk) addRef(lodRefs, lKey, ln, absStr, rfaStr, rfaMem);
                }
                for (const [aKey, , ln, absStr, rfaStr, rfaMem] of rec.aiTemplates) {
                    if (Boolean(absStr) === onlyDisk) addRef(aiRefs, aKey, ln, absStr, rfaStr, rfaMem);
                }
            }
        }

        const packRegistry = (reg, refsMap, includeType = true) => {
            const out = {};
            for (const [key, rec] of reg.entries()) {
                const locs = [];
                const seen = new Set();
                for (let bi = rec.blocks.length - 1; bi >= 0; bi--) {
                    const blk = rec.blocks[bi];
                    const sig = `${blk.layer}\0${blk.filePath}\0${blk.startLine}`;
                    if (seen.has(sig)) continue;
                    seen.add(sig);
                    locs.push([
                        blk.layer,
                        blk.startLine,
                        blk.action,
                        blk.absPath,
                        rfaId(blk.rfaPath),
                        blk.rfaMember
                    ]);
                }
                const item = { n: rec.name, l: locs };
                if (includeType && rec.templateType) {
                    item.t = rec.templateType;
                }
                const rlist = refsMap.get(key);
                if (rlist && rlist.length > 0) {
                    item.r = rlist;
                }
                if (rec.children.length > 0) {
                    const cOut = [];
                    const cSeen = new Set();
                    for (let idxC = 0; idxC < rec.children.length; idxC++) {
                        const [cKey, , , relLbl] = rec.children[idxC];
                        const [cPos, cRot] = idxC < rec.childXforms.length
                            ? rec.childXforms[idxC]
                            : [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]];
                        const hasXf = cPos.some((v) => v !== 0.0) || cRot.some((v) => v !== 0.0);
                        const sigC = `${cKey}\0${relLbl}\0${cPos.join(",")}\0${cRot.join(",")}`;
                        if (relLbl !== "addTemplate" && cSeen.has(sigC)) continue;
                        cSeen.add(sigC);
                        if (hasXf) cOut.push([cKey, relLbl, cPos, cRot]);
                        else cOut.push([cKey, relLbl]);
                    }
                    if (cOut.length > 0) item.c = cOut;
                }
                if (rec.entryRadius !== null && rec.entryRadius > 0) {
                    item.er = pythonRound(rec.entryRadius, 4);
                }
                if (rec.geometries.length > 0) {
                    const gOut = [];
                    const gSeen = new Set();
                    for (const [gKey] of rec.geometries) {
                        if (!gSeen.has(gKey)) {
                            gSeen.add(gKey);
                            gOut.push(gKey);
                        }
                    }
                    if (gOut.length > 0) item.g = gOut;
                }
                if (rec.meshFiles.length > 0) {
                    const mOut = [];
                    const mSeen = new Set();
                    for (const [mfName] of rec.meshFiles) {
                        const ml = mfName.toLowerCase();
                        if (!mSeen.has(ml)) {
                            mSeen.add(ml);
                            mOut.push(mfName);
                        }
                    }
                    if (mOut.length > 0) item.m = mOut;
                }
                if (rec.soundScripts.length > 0) {
                    const sOut = [];
                    const sSeen = new Set();
                    for (const [rawSc, , , srcEnt] of rec.soundScripts) {
                        const srcRel = srcEnt ? srcEnt.relPath : "";
                        const sigS = `${rawSc.toLowerCase()}\0${srcRel}`;
                        if (!sSeen.has(sigS)) {
                            sSeen.add(sigS);
                            sOut.push([rawSc, srcRel]);
                        }
                    }
                    if (sOut.length > 0) item.s = sOut;
                }
                if (rec.networkables.length > 0) {
                    const ntOut = Array.from(new Set(rec.networkables.map((x) => x[0])));
                    if (ntOut.length > 0) item.nt = ntOut;
                }
                if (rec.lodSelectors.length > 0) {
                    const ldOut = Array.from(new Set(rec.lodSelectors.map((x) => x[0])));
                    if (ldOut.length > 0) item.ld = ldOut;
                }
                if (rec.aiTemplates.length > 0) {
                    const aiOut = Array.from(new Set(rec.aiTemplates.map((x) => x[0])));
                    if (aiOut.length > 0) item.ai = aiOut;
                }
                out[key] = item;
            }
            return out;
        };

        const vfsFiles = {};
        const vfsAssets = {};
        for (const fileMap of [this.vfs.baseFiles, this.vfs.levelFiles]) {
            for (const [rel, entry] of fileMap.entries()) {
                const suf = entry.suffix;
                if (TEXT_VFS_EXTS.has(suf)) {
                    vfsFiles[rel] = [
                        entry.layer,
                        entry.absPathStr(),
                        rfaId(entry.rfaPathStr()),
                        entry.rfaMember || ""
                    ];
                } else if (ASSET_VFS_EXTS.has(suf)) {
                    vfsAssets[rel] = [
                        entry.layer,
                        entry.absPathStr(),
                        rfaId(entry.rfaPathStr()),
                        entry.rfaMember || ""
                    ];
                }
            }
        }

        const targetExportKey = (ent) => {
            if (ent.sourceKind === "rfa" && ent.rfaPath) {
                const rid = rfaId(ent.rfaPathStr());
                const mem = (ent.rfaMember || ent.relPath).replace(/\\/g, "/").toLowerCase();
                return `rfa::${rid}::${mem}`;
            }
            if (ent.diskPath) {
                return `file::${ent.absPathStr().replace(/\\/g, "/").toLowerCase()}`;
            }
            return `rel::${ent.relPath.toLowerCase()}`;
        };

        const fileCallersOut = {};
        for (const [tUid, callers] of this.fileCallers.entries()) {
            const tEnt = this._fileCallerTargets.get(tUid);
            if (!tEnt) continue;
            const tk = targetExportKey(tEnt);
            const packedCallers = [];
            const slice = callers.slice(0, 50);
            for (const [ln, cAbs, cRfa, cMem, kind, cRel, cLayer] of slice) {
                packedCallers.push([ln, cAbs, rfaId(cRfa), cMem, kind, cRel, cLayer]);
            }
            if (packedCallers.length > 0) {
                fileCallersOut[tk] = packedCallers;
            }
        }

        const entryFilesOut = Array.from(new Set(this.entryFiles.map(targetExportKey))).sort(cmpCodepoint);

        const matUsersDedup = new Map();
        for (const [mid, tplName, tplType, role, uLayer, uLn, uAbs, uRfa, uMem] of this.materialUsers) {
            const tKey = tplName.toLowerCase();
            let resolvedType = tplType;
            if (!resolvedType) {
                const oRec = this.objectTemplates.get(tKey);
                if (oRec && oRec.templateType) resolvedType = oRec.templateType;
            }
            const dk = `${mid}\0${role}\0${tKey}`;
            matUsersDedup.set(dk, {
                mid,
                role,
                tKey,
                arr: [tplName, resolvedType, role, uLayer, uLn, uAbs, rfaId(uRfa), uMem]
            });
        }
        const sortedMatUsers = Array.from(matUsersDedup.values()).sort((a, b) => {
            if (a.mid !== b.mid) return a.mid - b.mid;
            const cr = cmpCodepoint(a.role, b.role);
            if (cr !== 0) return cr;
            return cmpCodepoint(a.tKey, b.tKey);
        });
        const matUsersOut = {};
        for (const item of sortedMatUsers) {
            const sk = String(item.mid);
            if (!matUsersOut[sk]) matUsersOut[sk] = [];
            matUsersOut[sk].push(item.arr);
        }

        const matSoundsOut = {};
        for (const [k, v] of Array.from(this.materialSounds.entries()).sort((a, b) => a[0] - b[0])) {
            matSoundsOut[String(k)] = v;
        }

        const smColOut = {};
        const packSmCols = (entryMap, colMap) => {
            const sortedCols = Array.from(colMap.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
            for (const [rel, cols] of sortedCols) {
                const ent = entryMap.get(rel);
                if (!ent) continue;
                const rawName = (ent.rfaMember || ent.relPath).replace(/\\/g, "/");
                const slashIdx = rawName.lastIndexOf("/");
                const meshName = slashIdx >= 0 ? rawName.slice(slashIdx + 1) : rawName;
                const absS = ent.absPathStr();
                const rid = rfaId(ent.rfaPathStr());
                const rmem = ent.rfaMember || "";
                for (let ci = 0; ci < cols.length; ci++) {
                    for (const mid of cols[ci]) {
                        const sk = String(mid);
                        if (!smColOut[sk]) smColOut[sk] = [];
                        smColOut[sk].push([meshName, ci, ent.layer, absS, rid, rmem]);
                    }
                }
            }
        };

        packSmCols(this.vfs.baseFiles, this.vfs.smColMats);
        if (this.vfs.levelSmColMats.size > 0) {
            packSmCols(this.vfs.levelFiles, this.vfs.levelSmColMats);
        }

        return {
            rfa_table: rfaTable,
            object_templates: packRegistry(this.objectTemplates, objRefs, true),
            geometry_templates: packRegistry(this.geometryTemplates, geomRefs, true),
            networkable_infos: packRegistry(this.networkableInfos, netRefs, false),
            lod_selectors: packRegistry(this.lodSelectors, lodRefs, true),
            ai_templates: packRegistry(this.aiTemplates, aiRefs, false),
            ai_plugins: packRegistry(this.aiPlugins, aipRefs, true),
            ai_strategies: packRegistry(this.aiStrategies, aisRefs, true),
            vfs_files: vfsFiles,
            vfs_assets: vfsAssets,
            file_callers: fileCallersOut,
            entry_files: entryFilesOut,
            material_users: matUsersOut,
            material_sounds: matSoundsOut,
            sm_col_materials: smColOut
        };
    }

    traceTemplateData(rootName) {
        const key = String(rootName || "").toLowerCase();
        if (!this.objectTemplates.has(key)) {
            const matches = [];
            for (const [k, r] of this.objectTemplates.entries()) {
                if (k.includes(key)) {
                    matches.push(r.name);
                    if (matches.length >= 10) break;
                }
            }
            return { found: false, query: rootName, suggestions: matches };
        }

        const visited = new Set();

        const buildNode = (tKey, relation) => {
            const rec = this.objectTemplates.get(tKey);
            if (!rec) {
                return { relation, name: tKey, missing: true };
            }
            const already = visited.has(tKey);
            const node = {
                relation,
                name: rec.name,
                type: rec.templateType || "UnknownType",
                layers: rec.definedLayers.slice(),
                already_shown: already
            };
            if (already) return node;
            visited.add(tKey);

            node.sources = rec.blocks.map((blk) => {
                const s = {
                    layer: blk.layer,
                    file: blk.filePath,
                    line: blk.startLine,
                    action: blk.action
                };
                if (blk.absPath) s.abs_path = blk.absPath;
                if (blk.rfaPath) {
                    s.rfa_path = blk.rfaPath;
                    s.rfa_member = blk.rfaMember;
                }
                return s;
            });

            node.geometries = rec.geometries.map(([geomKey]) => {
                const grec = this.geometryTemplates.get(geomKey);
                if (grec) {
                    return {
                        name: grec.name,
                        layers: grec.definedLayers.slice(),
                        meshes: grec.meshFiles.map(([mref]) => ({
                            file: mref,
                            ok: this.vfs.hasMesh(mref)
                        }))
                    };
                }
                return { name: geomKey, missing: true };
            });

            node.networkables = rec.networkables.map(([nKey]) => ({
                name: nKey,
                missing: !this.networkableInfos.has(nKey)
            }));
            node.lod_selectors = rec.lodSelectors.map(([lKey]) => ({
                name: lKey,
                missing: !this.lodSelectors.has(lKey)
            }));
            node.sound_scripts = rec.soundScripts.map(([rawSsc, , , srcE]) => ({
                path: rawSsc,
                ok: srcE ? (this.vfs.resolveRelativeEntry(srcE, rawSsc, srcE.layer === "LEVEL", false) !== null) : false
            }));
            node.children = rec.children.map(([cKey, , , cRel]) => buildNode(cKey, cRel));
            return node;
        };

        return { found: true, root: buildNode(key, "ROOT") };
    }

    traceTemplate(rootName) {
        const data = this.traceTemplateData(rootName);
        if (!data.found) {
            const matches = data.suggestions || [];
            const hint = matches.length > 0 ? ` Did you mean: ${matches.join(", ")}` : "";
            return `Template '${rootName}' not found.${hint}`;
        }

        const lines = [];
        const fmt = (node, indent) => {
            const rel = node.relation;
            if (node.missing) {
                lines.push(`${indent}${rel} -> [MISSING] ${node.name}`);
                return;
            }
            const layersTag = node.layers.join("+");
            const cycleMarker = node.already_shown ? " (already shown)" : "";
            lines.push(`${indent}${rel} [${layersTag}] ${node.name} (${node.type})${cycleMarker}`);
            if (node.already_shown) return;

            const sub = `${indent}    `;
            const seenSrc = new Set();
            for (const s of node.sources || []) {
                const tag = `[${s.layer}] ${s.file}:${s.line} (${s.action})`;
                if (!seenSrc.has(tag)) {
                    seenSrc.add(tag);
                    lines.push(`${sub}@ ${tag}`);
                }
            }
            for (const g of node.geometries || []) {
                if (g.missing) {
                    lines.push(`${sub}* Geometry [MISSING] ${g.name}`);
                } else {
                    const glayers = g.layers.join("+");
                    const meshes = (g.meshes || []).map((m) => `${m.file} (${m.ok ? "OK" : "MISSING MESH"})`);
                    const minfo = meshes.length > 0 ? ` -> ${meshes.join(", ")}` : "";
                    lines.push(`${sub}* Geometry [${glayers}] ${g.name}${minfo}`);
                }
            }
            for (const n of node.networkables || []) {
                lines.push(`${sub}* NetworkableInfo ${n.name} (${n.missing ? "MISSING" : "OK"})`);
            }
            for (const ls of node.lod_selectors || []) {
                lines.push(`${sub}* LodSelector ${ls.name} (${ls.missing ? "MISSING" : "OK"})`);
            }
            for (const sc of node.sound_scripts || []) {
                lines.push(`${sub}* SoundScript ${sc.path} (${sc.ok ? "OK" : "MISSING"})`);
            }
            for (const ch of node.children || []) {
                fmt(ch, sub);
            }
        };

        fmt(data.root, "");
        return lines.join("\n");
    }

    _hydrateBlockLines(blk) {
        if (blk.lines && blk.lines.length > 0) return blk.lines;
        if (blk.rfaPath && blk.rfaMember) {
            const entry = new VFSEntry(blk.layer, rfaArchive.normalizeRfaMember(blk.rfaMember), "rfa", {
                rfaPath: blk.rfaPath,
                rfaMember: blk.rfaMember
            });
            const allLines = splitLinesPython(this.vfs.readEntryText(entry));
            blk.lines = allLines.slice(Math.max(0, blk.startLine - 1), blk.endLine);
            return blk.lines;
        }
        if (blk.absPath && fs.existsSync(blk.absPath) && fs.statSync(blk.absPath).isFile()) {
            const allLines = splitLinesPython(fs.readFileSync(blk.absPath, "utf8"));
            blk.lines = allLines.slice(Math.max(0, blk.startLine - 1), blk.endLine);
            return blk.lines;
        }
        return [];
    }

    buildLlmBundle(rootName) {
        const key = String(rootName || "").toLowerCase();
        if (!this.objectTemplates.has(key)) {
            const err = new Error(`Template '${rootName}' not found.`);
            err.code = "KEY_ERROR";
            throw err;
        }

        const objOrder = [];
        const geomKeys = new Set();
        const netKeys = new Set();
        const lodKeys = new Set();
        const queue = [key];
        let head = 0;
        const seen = new Set();

        while (head < queue.length) {
            const cur = queue[head++];
            if (seen.has(cur) || !this.objectTemplates.has(cur)) continue;
            seen.add(cur);
            objOrder.push(cur);
            const rec = this.objectTemplates.get(cur);
            for (const [gKey] of rec.geometries) geomKeys.add(gKey);
            for (const [nKey] of rec.networkables) netKeys.add(nKey);
            for (const [lKey] of rec.lodSelectors) lodKeys.add(lKey);
            for (const [cKey] of rec.children) {
                if (!seen.has(cKey)) queue.push(cKey);
            }
        }

        const out = [
            "rem ============================================================================",
            `rem BF1942 (Refractor 1) Resolved Context Bundle for: ${this.objectTemplates.get(key).name}`,
            `rem ObjectTemplates: ${objOrder.length} | Geometries: ${geomKeys.size} | NetworkableInfos: ${netKeys.size} | LodSelectors: ${lodKeys.size}`,
            "rem STRICT TARGET: Battlefield 1942 (.con). Do NOT use BF2 syntax or Python.",
            "rem ============================================================================",
            ""
        ];

        for (const tKey of objOrder) {
            const rec = this.objectTemplates.get(tKey);
            out.push(`rem --- ObjectTemplate: ${rec.name} (${rec.templateType || "Unknown"}) ---`);
            for (const blk of rec.blocks) {
                out.push(`rem Source: [${blk.layer}] ${blk.filePath} (lines ${blk.startLine}-${blk.endLine})`);
                out.push(...this._hydrateBlockLines(blk));
                out.push("");
            }
        }

        for (const gKey of Array.from(geomKeys).sort(cmpCodepoint)) {
            const grec = this.geometryTemplates.get(gKey);
            if (grec) {
                out.push(`rem --- GeometryTemplate: ${grec.name} (${grec.templateType || "Unknown"}) ---`);
                for (const blk of grec.blocks) {
                    out.push(`rem Source: [${blk.layer}] ${blk.filePath} (lines ${blk.startLine}-${blk.endLine})`);
                    out.push(...this._hydrateBlockLines(blk));
                    out.push("");
                }
            }
        }

        for (const lKey of Array.from(lodKeys).sort(cmpCodepoint)) {
            const lrec = this.lodSelectors.get(lKey);
            if (lrec) {
                out.push(`rem --- LodSelectorTemplate: ${lrec.name} (${lrec.templateType || "Unknown"}) ---`);
                for (const blk of lrec.blocks) {
                    out.push(`rem Source: [${blk.layer}] ${blk.filePath} (lines ${blk.startLine}-${blk.endLine})`);
                    out.push(...this._hydrateBlockLines(blk));
                    out.push("");
                }
            }
        }

        for (const nKey of Array.from(netKeys).sort(cmpCodepoint)) {
            const nrec = this.networkableInfos.get(nKey);
            if (nrec) {
                out.push(`rem --- NetworkableInfo: ${nrec.name} ---`);
                for (const blk of nrec.blocks) {
                    out.push(`rem Source: [${blk.layer}] ${blk.filePath} (lines ${blk.startLine}-${blk.endLine})`);
                    out.push(...this._hydrateBlockLines(blk));
                    out.push("");
                }
            }
        }

        return out.join("\n");
    }
}

module.exports = {
    Diagnostic,
    CodeBlock,
    TemplateRecord,
    BF42Analyzer
};
