"use strict";

/**
 * BF1942 (Refractor 1) Constants, Regexes, Engine Rules, and Ground-Truth Reference Loader.
 *
 * Clean-room 1:1 port of the constants, regex definitions, and `ReferenceData` class
 * from `Scripts/tools/bf42_tool.py`. Zero external dependencies.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

const CACHE_SCHEMA_VERSION = 15;
const FILE_PARSE_CACHE_VERSION = 8;

// Expected PCM sample rates for BF1942's three audio quality tier folders (verified in BF1942_r.exe)
const WAV_TIER_SAMPLE_RATES = Object.freeze({
    "11khz": 11025,
    "22khz": 22050,
    "44khz": 44100
});

// Valid dotless keywords / directives in Refractor 1 .con scripts (verified in BF1942.exe FUN_0059D950)
const CON_DOTLESS_KEYWORDS = new Set([
    "rem", "beginrem", "endrem", "beginnoexecution", "endnoexecution",
    "if", "elseif", "else", "endif", "while", "endwhile",
    "var", "const", "run", "include", "return", "quit", "exit",
    "alias", "unalias", "listalias", "echo"
]);

// --- Python-Exact String, Path & Math Helpers ---

const RE_PY_LINE_SPLIT = /\r\n|\r|\n|\x0b|\x0c|\x1c|\x1d|\x1e|\x85|\u2028|\u2029/;

/**
 * Exact equivalent of Python's `str.splitlines()` (keepends=False):
 * splits on universal line boundaries and omits a trailing empty element
 * when the string ends with a line break.
 */
function splitLinesPython(text) {
    if (!text) return [];
    const lines = String(text).split(RE_PY_LINE_SPLIT);
    if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines;
}

/**
 * Exact equivalent of Python's `str.split()` with no separator:
 * trims leading/trailing whitespace and returns `[]` on empty/whitespace-only strings.
 */
function splitWsPython(text) {
    const trimmed = String(text || "").trim();
    return trimmed ? trimmed.split(/\s+/) : [];
}

function cmpCodepoint(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
}

/**
 * Strip leading/trailing `"` then `'` matching Python `.strip().strip('"').strip("'")`.
 */
function stripQuotesBoth(raw) {
    return String(raw || "").trim().replace(/^"+|"+$/g, "").replace(/^'+|'+$/g, "");
}

function stripDoubleQuotes(raw) {
    return String(raw || "").trim().replace(/^"+|"+$/g, "");
}

/**
 * Exact equivalent of Python `posixpath.normpath(p)`.
 */
function posixNormpath(p) {
    const str = String(p || "");
    if (!str) return ".";
    let initialSlashes = str.startsWith("/") ? 1 : 0;
    if (initialSlashes && str.startsWith("//") && !str.startsWith("///")) {
        initialSlashes = 2;
    }
    const comps = str.split("/");
    const newComps = [];
    for (const comp of comps) {
        if (!comp || comp === ".") continue;
        if (
            comp !== ".." ||
            (!initialSlashes && newComps.length === 0) ||
            (newComps.length > 0 && newComps[newComps.length - 1] === "..")
        ) {
            newComps.push(comp);
        } else if (newComps.length > 0) {
            newComps.pop();
        }
    }
    let out = newComps.join("/");
    if (initialSlashes) {
        out = "/".repeat(initialSlashes) + out;
    }
    return out || ".";
}

/**
 * Equivalent of Python `os.path.normpath(s).replace("\\", "/").lstrip("./")`
 * used throughout `VFSIndex.resolve_relative_entry`.
 */
function normVfsLookupRel(s) {
    const posixStr = String(s || "").replace(/\\/g, "/");
    const normed = posixNormpath(posixStr);
    return normed.replace(/^[./]+/, "");
}

const _roundBuf = Buffer.allocUnsafe(8);

/**
 * Exact IEEE-754 double -> decimal round-half-to-even matching CPython's `round(float, ndigits)`.
 * Uses exact BigInt dyadic rational arithmetic (zero intermediate float-multiplication drift).
 */
function pythonRound(val, ndigits = 0) {
    if (!Number.isFinite(val) || val === 0) return 0;
    const d = Math.max(0, Math.trunc(ndigits));
    const neg = val < 0;
    _roundBuf.writeDoubleBE(Math.abs(val), 0);
    const hi = _roundBuf.readUInt32BE(0);
    const lo = _roundBuf.readUInt32BE(4);
    const rawExp = (hi >>> 20) & 0x7ff;
    const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
    let m;
    let e;
    if (rawExp === 0) {
        m = frac;
        e = -1074;
    } else {
        m = (1n << 52n) | frac;
        e = rawExp - 1075;
    }

    const pow5 = 5n ** BigInt(d);
    const n = m * pow5;
    const shift = e + d;
    let q;
    if (shift >= 0) {
        q = n << BigInt(shift);
    } else {
        const k = BigInt(-shift);
        q = n >> k;
        const half = 1n << (k - 1n);
        const rem = n & ((1n << k) - 1n);
        if (rem > half || (rem === half && (q & 1n) === 1n)) {
            q += 1n;
        }
    }

    if (q === 0n) return 0;
    let decStr;
    if (d === 0) {
        decStr = q.toString();
    } else {
        const s = q.toString().padStart(d + 1, "0");
        decStr = `${s.slice(0, s.length - d)}.${s.slice(s.length - d)}`;
    }
    return neg ? -Number(decStr) : Number(decStr);
}

function parseFloatPython(str) {
    const t = String(str || "").trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) {
        return NaN;
    }
    return Number(t);
}

function parseVec3Slash(tok) {
    const parts = String(tok || "").trim().split("/");
    if (parts.length !== 3) return null;
    const x = parseFloatPython(parts[0]);
    const y = parseFloatPython(parts[1]);
    const z = parseFloatPython(parts[2]);
    if (Number.isNaN(x) || Number.isNaN(y) || Number.isNaN(z)) return null;
    return [pythonRound(x, 5), pythonRound(y, 5), pythonRound(z, 5)];
}

/**
 * Resolve canonical Windows/POSIX path matching Python `Path(p).resolve()` casing.
 */
const _realPathCache = new Map();
function resolveRealPath(inputPath) {
    const raw = String(inputPath || "");
    if (!raw) return "";
    const abs = path.resolve(raw);
    const cached = _realPathCache.get(abs);
    if (cached !== undefined) return cached;
    let out = abs;
    try {
        out = fs.realpathSync.native(abs);
    } catch (_err) {
        if (process.platform === "win32" && /^[a-z]:/.test(out)) {
            out = out[0].toUpperCase() + out.slice(1);
        }
    }
    if (_realPathCache.size > 50000) _realPathCache.clear();
    _realPathCache.set(abs, out);
    return out;
}

function wavFolderExpectedRate(relPath) {
    const norm = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
    if (!norm.endsWith(".wav")) return null;
    const parts = norm.split("/");
    for (let i = 0; i < parts.length - 2; i++) {
        if (parts[i] === "sound" && Object.prototype.hasOwnProperty.call(WAV_TIER_SAMPLE_RATES, parts[i + 1])) {
            const tier = parts[i + 1];
            return [tier, WAV_TIER_SAMPLE_RATES[tier]];
        }
    }
    return null;
}

function parseWavSampleRateBuffer(buf) {
    if (!buf || buf.length < 28) return null;
    if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
        return null;
    }
    let off = 12;
    const nlen = buf.length;
    while (off + 8 <= nlen) {
        const cid = buf.toString("ascii", off, off + 4);
        const csz = buf.readUInt32LE(off + 4);
        if (cid === "fmt " && off + 16 <= nlen) {
            return buf.readUInt32LE(off + 12);
        }
        off += 8 + csz + (csz & 1);
    }
    return null;
}

function readWavSampleRateFile(filePath) {
    let fd = null;
    try {
        fd = fs.openSync(filePath, "r");
        const hdr = Buffer.allocUnsafe(256);
        const n1 = fs.readSync(fd, hdr, 0, 256, 0);
        const slice1 = hdr.subarray(0, n1);
        const rate = parseWavSampleRateBuffer(slice1);
        if (rate !== null) {
            fs.closeSync(fd);
            return rate;
        }
        if (n1 === 256 && slice1.toString("ascii", 0, 4) === "RIFF" && slice1.toString("ascii", 8, 12) === "WAVE") {
            const hdr4k = Buffer.allocUnsafe(4096);
            const n2 = fs.readSync(fd, hdr4k, 0, 4096, 0);
            fs.closeSync(fd);
            return parseWavSampleRateBuffer(hdr4k.subarray(0, n2));
        }
        fs.closeSync(fd);
        return null;
    } catch (_err) {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch (_e) { /* ignore */ }
        }
        return null;
    }
}

// --- Regex Patterns ---

const RE_LINE_COMMENT = /^rem(?:\s|$)/i;
const RE_BEGIN_REM = /^beginrem(?:\s|$)/i;
const RE_END_REM = /^endrem(?:\s|$)/i;
const RE_IF = /^if(?:\s|$)/i;
const RE_ELSEIF = /^elseif(?:\s|$)/i;
const RE_ELSE = /^else(?:\s|$)/i;
const RE_ENDIF = /^endif(?:\s|$)/i;
const RE_VAR_DECL = /^(?:var|const)\s+([A-Za-z_][A-Za-z0-9_]*)/i;
const RE_RETURN_BIND = /\s*->\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/;
const RE_RUN = /^(?:run|include)\s+(.+)$/i;
const RE_STATEMENT = /^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$/;
const RE_CONST_C_G = /\bc_[A-Za-z0-9_]+\b/g;
const RE_VEC3 = /^-?(?:\d+(?:\.\d+)?|\.\d+)\/-?(?:\d+(?:\.\d+)?|\.\d+)\/-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const RE_VEC2 = /^-?(?:\d+(?:\.\d+)?|\.\d+)\/-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const RE_INT = /^-?\d+$/;
const RE_FLOAT = /^-?(?:\d+\.\d+|\.\d+)(?:[eE][+-]?\d+)?$/;
const RE_LEVEL_RFA_PREFIX = /^bf1942\/levels\/[^/]+\//i;
const RE_NON_BF42_LEVELS_PREFIX = /^(?:\.\.\/)*([A-Za-z0-9_-]+)\/levels\/([^/]+)\/(.+)$/i;
const RE_RCM_FACE = /^(Positive|Negative)[XYZ]\s*=\s*(.+)$/i;
const RE_CROSS_LEVEL_REF_SEARCH = /(?:^|[\s"'(=])((?:\.\.[/\\])*bf1942[/\\]levels[/\\]([^/\\"'\s]+)[/\\][^\s"']+)/i;
const RE_CROSS_LEVEL_REF_G = /(?:^|[\s"'(=])((?:\.\.[/\\])*bf1942[/\\]levels[/\\]([^/\\"'\s]+)[/\\][^\s"']+)/gi;
const RE_EXPLICIT_LEVEL_PATH_MATCH = /^\/?bf1942\/levels\/([^/]+)\/(.+)$/i;
const RE_EXPLICIT_LEVEL_PATH_SEARCH = /(?:^|\/)bf1942\/levels\/([^/]+)\/(.+)$/i;

// Patterns indicating Battlefield 2 (Refractor 2) contamination
const BF2_CONTAMINATION_RULES = Object.freeze([
    [/\bObjectTemplate\.activeSafe\b/i, "BF2 syntax 'activeSafe' does not exist in BF1942; use 'ObjectTemplate.active'."],
    [/\bETNewCar2\b|\bnewCar2\./i, "BF2 physics engine 'ETNewCar2/newCar2' does not exist in BF1942; use 'c_ETCar'."],
    [/\bGenericFireArm\b/i, "BF2 template type 'GenericFireArm' does not exist in BF1942; use 'FireArms'."],
    [/\.tweak\b/i, "BF2 '.tweak' files are not used in BF1942."],
    [/\bimport\s+bf2\b|\bhost\.registerHandler\b/i, "BF2 Python scripting is not natively supported in BF1942 .con files."]
]);

// BF Vietnam-only ObjectTemplate types present in MDT AllTypes.htm
const BFV_ONLY_OBJECT_TYPES = new Set([
    "clusterprojectile",
    "hook",
    "musicplayer",
    "turbulence",
    "winch",
    "wirelink"
]);

// Official 21 shipped vanilla Battlefield 1942 maps
const VANILLA_BF1942_LEVELS = new Set([
    "aberdeen",
    "battle_of_britain",
    "battle_of_the_bulge",
    "battleaxe",
    "berlin",
    "bocage",
    "coral_sea",
    "el_alamein",
    "gazala",
    "guadalcanal",
    "invasion_of_the_philippines",
    "iwo_jima",
    "kharkov",
    "kursk",
    "liberation_of_caen",
    "market_garden",
    "midway",
    "omaha_beach",
    "stalingrad",
    "tobruk",
    "wake"
]);

// Pre-release lens-flare commands copied into vanilla & Battlecraft SkyAndSun.con files
const OBSOLETE_VANILLA_FLARE_PROPERTIES = new Set([
    "setbackflarecount",
    "setvisibilityangledeg",
    "setflaresrcblend",
    "setflaredestblend",
    "setflarescale",
    "setflaredistfadescale",
    "setcoronasrcblend",
    "setcoronadestblend",
    "setcoronascale",
    "setflarefadeall",
    "setcoronafadeall"
]);

function isVanillaTextureCrossDep(refLevel, rawPath) {
    if (!refLevel || !VANILLA_BF1942_LEVELS.has(String(refLevel).trim().toLowerCase())) {
        return false;
    }
    const norm = stripDoubleQuotes(rawPath).replace(/\\/g, "/").toLowerCase();
    if (norm.includes("/textures/") || norm.includes("/texture/") || norm.endsWith("/textures") || norm.endsWith("/texture")) {
        return true;
    }
    return /\.(?:dds|tga|rcm|bmp)$/.test(norm);
}

const VALID_BF1942_OBJECT_TYPES = new Set([
    "activekitpart",
    "andcompositeobjective",
    "andcompositeobjectivetemplate",
    "animatedbundle",
    "areaobject",
    "assault",
    "assault_alt",
    "at",
    "at_alt",
    "bfsoldier",
    "bundle",
    "camera",
    "controlpoint",
    "destroytargetobjective",
    "destroytargetobjectivetemplate",
    "dummyobject",
    "effectbundle",
    "emitter",
    "engine",
    "engineer",
    "engineer_alt",
    "entrypoint",
    "firearms",
    "firearmsbundle",
    "flag",
    "flagbase",
    "flagpole",
    "floatingbundle",
    "freecamera",
    "handfirearms",
    "item",
    "kit",
    "kitpart",
    "landinggear",
    "lensflare",
    "light",
    "lodobject",
    "medic",
    "objectspawner",
    "obstacle",
    "particle",
    "playercontrolobject",
    "projectile",
    "rocketpack",
    "rotationalbundle",
    "scout",
    "scout_alt",
    "seatobject",
    "simpleobject",
    "sonarobject",
    "spawnpoint",
    "spring",
    "spriteparticle",
    "supplydepot",
    "timerobjective",
    "timerobjectivetemplate",
    "wing"
]);

const LEVEL_ENTRY_FILES = Object.freeze([
    "init.con",
    "conquest.con",
    "ctf.con",
    "tdm.con",
    "coop.con",
    "objectivemode.con",
    "singleplayer.con",
    "singleplayerallied.con",
    "singleplayeraxis.con",
    "singleplayer/bots.con",
    "singleplayer/skirmish.con",
    "staticobjects.con",
    "precache.con",
    "cullradius.con",
    "ai.con",
    "aipathfinding.con",
    "menu/init.con",
    "terrainlightmap.con",
    "objectslightmap.con"
]);

const GAME_ENTRY_FILES = Object.freeze([
    "bf1942/game/startup.con",
    "bf1942/game/startupfrench.con",
    "bf1942/game/init.con",
    "bf1942/game/materialmanagersettings.con",
    "bf1942/game/aibehaviours.con",
    "bf1942/game/aidefault.con",
    "bf1942/game/campaignmaplist.con",
    "bf1942/game/globalspawngroups.con",
    "bf1942/game/scoremanagersettings.con",
    "bf1942/game/scoremanagersettingsctf.con",
    "bf1942/game/scoremanagersettingstdm.con",
    "bf1942/game/heartbeats.ssc",
    "bf1942/game/ctf.ssc",
    "bf1942/game/gameplay.ssc"
]);

const BASE_ASSET_SUBDIRS = new Set([
    "objects",
    "standardmesh",
    "treemesh",
    "texture",
    "textures",
    "sound",
    "sounds",
    "ai",
    "animations",
    "menu",
    "aimeshes"
]);

function isBaseScriptRel(relLower) {
    if (!relLower.endsWith(".con") && !relLower.endsWith(".inc")) {
        return false;
    }
    return (
        relLower.startsWith("objects/") ||
        relLower.startsWith("ai/") ||
        relLower.startsWith("bf1942/game/") ||
        relLower.startsWith("animations/")
    );
}

function isBaseAuxScriptRel(relLower) {
    if (relLower.endsWith(".ssc")) {
        return (
            relLower.startsWith("objects/") ||
            relLower.startsWith("bf1942/game/") ||
            relLower.startsWith("menu/") ||
            relLower.startsWith("sound/") ||
            relLower.startsWith("sounds/")
        );
    }
    if (relLower.endsWith(".rs")) {
        return (
            relLower.startsWith("standardmesh/") ||
            relLower.startsWith("objects/") ||
            relLower.startsWith("treemesh/") ||
            relLower.startsWith("aimeshes/") ||
            relLower.startsWith("bf1942/game/")
        );
    }
    return false;
}

// --- Reference Knowledge Loader ---

class ReferenceData {
    constructor(repoRoot = null) {
        this.repoRoot = repoRoot ? path.resolve(repoRoot) : REPO_ROOT;
        this.constants = new Set();
        this.mdtProperties = new Set();
        this.mdtPropNames = new Map();
        this.mdtClasses = new Set();
        this.objectTypes = new Set(VALID_BF1942_OBJECT_TYPES);
        this.objTypeProps = new Map();
        this.geomTypeProps = new Map();
        this.objTypePropsOrig = new Map();
        this.geomTypePropsOrig = new Map();
        this.allMatrixObjProps = new Set();
        this.allMatrixGeomProps = new Set();
        this.vec3Properties = new Set();
        this.obsoleteProperties = new Set(
            Array.from(OBSOLETE_VANILLA_FLARE_PROPERTIES, (p) => `objecttemplate.${p}`)
        );
        this.bfvOnlyProperties = new Set();
        this.sscPreprocessorDirectives = new Set([
            "#include", "#templatelevel", "#beginmap", "#endmap", "#map",
            "#define", "#ifdef", "#ifndef", "#else", "#endif", "#undef", "#pragma"
        ]);
        this.sscValidDests = new Set(["volume", "pitch"]);
        this.sscValidEnvelopes = new Set(["ramp", "linear"]);
        this.sscValidTriggers = new Set(["volume", "release"]);
        this.sscValidStops = new Set(["finishsample", "immediate", "immediatereset"]);
        this.loadedConstants = false;
        this._cacheFp = null;
        this.loadedMdt = false;
        this.loadedSsc = false;
        this._load();
    }

    _load() {
        const constPath = path.join(this.repoRoot, "reference", "constants.txt");
        try {
            if (fs.existsSync(constPath) && fs.statSync(constPath).isFile()) {
                const txt = fs.readFileSync(constPath, "utf8");
                for (const line of splitLinesPython(txt)) {
                    const parts = splitWsPython(line);
                    if (parts.length > 0 && parts[0].toLowerCase().startsWith("c_")) {
                        this.constants.add(parts[0].toLowerCase());
                    }
                }
                this.loadedConstants = true;
            }
        } catch (_err) {
            // ignore
        }

        const mdtPath = path.join(this.repoRoot, "data", "mdt-docs.json");
        try {
            if (fs.existsSync(mdtPath) && fs.statSync(mdtPath).isFile()) {
                const data = JSON.parse(fs.readFileSync(mdtPath, "utf8"));
                for (const cKey of Object.keys(data.constants || {})) {
                    this.constants.add(cKey.toLowerCase());
                }
                for (const [propKey, pdoc] of Object.entries(data.properties || {})) {
                    const keyL = propKey.toLowerCase();
                    this.mdtProperties.add(keyL);
                    if (pdoc && pdoc.name) {
                        this.mdtPropNames.set(keyL, String(pdoc.name));
                    }
                    const dotIdx = keyL.indexOf(".");
                    const cls = String((pdoc && pdoc.class) || (dotIdx !== -1 ? keyL.slice(0, dotIdx) : keyL)).toLowerCase();
                    this.mdtClasses.add(cls);
                    const sig = String((pdoc && (pdoc.sig || pdoc.signature)) || "").trim();
                    if (/^\[?Vec3\]?\s*->/.test(sig)) {
                        this.vec3Properties.add(keyL);
                    }
                    if (!pdoc || pdoc.engine !== true) {
                        const descL = `${(pdoc && pdoc.description) || ""} ${(pdoc && pdoc.warning) || ""}`.toLowerCase();
                        if ((pdoc && pdoc.bfvOnly) || descL.includes("vietnam") || descL.includes("bfv")) {
                            this.bfvOnlyProperties.add(keyL);
                        } else if (
                            !descL.includes("typo") &&
                            (descL.includes("obsolete") || descL.includes("deprecated") || descL.includes("not implemented") || descL.includes("removed"))
                        ) {
                            this.obsoleteProperties.add(keyL);
                        }
                    }
                }
                const matrices = data.typeMatrices || {};
                for (const [tkey, tinfo] of Object.entries(matrices.objectTemplate || {})) {
                    const rawProps = Array.isArray(tinfo && tinfo.props) ? tinfo.props : [];
                    const pset = new Set();
                    const origObj = new Map();
                    for (const p of rawProps) {
                        const pl = String(p).toLowerCase();
                        pset.add(pl);
                        origObj.set(pl, String(p));
                        this.allMatrixObjProps.add(pl);
                    }
                    const tkl = tkey.toLowerCase();
                    this.objTypeProps.set(tkl, pset);
                    this.objTypePropsOrig.set(tkl, origObj);
                    this.objectTypes.add(tkl);
                }
                for (const [tkey, tinfo] of Object.entries(matrices.geometryTemplate || {})) {
                    const rawProps = Array.isArray(tinfo && tinfo.props) ? tinfo.props : [];
                    const pset = new Set();
                    const origObj = new Map();
                    for (const p of rawProps) {
                        const pl = String(p).toLowerCase();
                        pset.add(pl);
                        origObj.set(pl, String(p));
                        this.allMatrixGeomProps.add(pl);
                    }
                    const tkl = tkey.toLowerCase();
                    this.geomTypeProps.set(tkl, pset);
                    this.geomTypePropsOrig.set(tkl, origObj);
                }
                this.loadedMdt = true;
            }
        } catch (_err) {
            // ignore
        }

        const sscPath = path.join(this.repoRoot, "data", "ssc-docs.json");
        try {
            if (fs.existsSync(sscPath) && fs.statSync(sscPath).isFile()) {
                const sscData = JSON.parse(fs.readFileSync(sscPath, "utf8"));
                const pre = sscData && sscData.preprocessor_directives;
                if (Array.isArray(pre) && pre.length > 0) {
                    this.sscPreprocessorDirectives = new Set(pre.map((x) => String(x).toLowerCase()));
                }
                const enums = sscData && sscData.enums;
                if (enums && typeof enums === "object") {
                    const enumSet = (name, defaultSet) => {
                        const grp = enums[name];
                        const vals = grp && typeof grp === "object" ? grp.valid : null;
                        return Array.isArray(vals) && vals.length > 0
                            ? new Set(vals.map((v) => String(v).toLowerCase()))
                            : defaultSet;
                    };
                    this.sscValidDests = enumSet("controlDestination", this.sscValidDests);
                    this.sscValidEnvelopes = enumSet("envelope", this.sscValidEnvelopes);
                    this.sscValidTriggers = enumSet("trigger", this.sscValidTriggers);
                    this.sscValidStops = enumSet("stop", this.sscValidStops);
                }
                this.loadedSsc = true;
            }
        } catch (_err) {
            // ignore
        }
    }

    checkPropertyForType(kind, typeName, methodLower) {
        if (!typeName) return ["ok", ""];
        const isObj = kind === "objectTemplate";
        const matrix = isObj ? this.objTypeProps : this.geomTypeProps;
        const origMap = isObj ? this.objTypePropsOrig : this.geomTypePropsOrig;
        const knownAll = isObj ? this.allMatrixObjProps : this.allMatrixGeomProps;
        const tLow = String(typeName).toLowerCase();
        const allowed = matrix.get(tLow);
        if (!allowed || knownAll.size === 0) return ["ok", ""];

        const directCands = [methodLower];
        if (methodLower.startsWith("set") && methodLower.length > 3) {
            directCands.push(methodLower.slice(3));
        }
        for (const c of directCands) {
            if (allowed.has(c)) return ["ok", ""];
        }

        if (!methodLower.startsWith("set")) {
            const setKey = `set${methodLower}`;
            if (allowed.has(setKey)) {
                const clsPrefix = isObj ? "objecttemplate" : "geometrytemplate";
                const origTypeMap = origMap.get(tLow);
                const exactName =
                    this.mdtPropNames.get(`${clsPrefix}.${setKey}`) ||
                    (origTypeMap && origTypeMap.get(setKey)) ||
                    setKey;
                return ["missing_set_prefix", exactName];
            }
        }

        if (
            directCands.some((c) => knownAll.has(c)) ||
            (!methodLower.startsWith("set") && knownAll.has(`set${methodLower}`))
        ) {
            return ["wrong_type", ""];
        }

        return ["unknown", ""];
    }

    classifyUnknownProperty(clsOrig, methodOrig, methodLower) {
        const clsL = clsOrig.toLowerCase();
        const cands = [`${clsL}.${methodLower}`];
        if (methodLower.startsWith("set") && methodLower.length > 3) {
            cands.push(`${clsL}.${methodLower.slice(3)}`);
        } else {
            cands.push(`${clsL}.set${methodLower}`);
        }

        if (clsL === "objecttemplate" && OBSOLETE_VANILLA_FLARE_PROPERTIES.has(methodLower)) {
            return [
                "OBSOLETE_ENGINE_PROPERTY",
                "INFO",
                `Obsolete pre-release lens-flare property '${clsOrig}.${methodOrig}' (copied by Battlecraft/vanilla SkyAndSun.con templates; ignored by BF1942.exe).`
            ];
        }
        if (cands.some((c) => this.obsoleteProperties.has(c))) {
            return [
                "OBSOLETE_ENGINE_PROPERTY",
                "INFO",
                `Obsolete/deprecated property '${clsOrig}.${methodOrig}' is not registered in BF1942.exe / BF1942_r.exe (ignored at runtime).`
            ];
        }
        if (cands.some((c) => this.bfvOnlyProperties.has(c))) {
            return [
                "BFV_ONLY_PROPERTY",
                "WARN",
                `Property '${clsOrig}.${methodOrig}' is Battlefield Vietnam-only and not registered in BF1942.exe / BF1942_r.exe.`
            ];
        }
        return [
            "UNKNOWN_ENGINE_PROPERTY",
            "WARN",
            `Unknown property '${clsOrig}.${methodOrig}' is not registered in BF1942_r.exe (typo or removed command — logs 'Unknown object or method!').`
        ];
    }

    isPropertyValidForType(kind, typeName, methodLower) {
        const [status] = this.checkPropertyForType(kind, typeName, methodLower);
        return status === "ok";
    }

    isVec3Property(clsLower, methodLower) {
        if (this.vec3Properties.size === 0) return false;
        if (this.vec3Properties.has(`${clsLower}.${methodLower}`)) return true;
        if (methodLower.startsWith("set") && methodLower.length > 3) {
            return this.vec3Properties.has(`${clsLower}.${methodLower.slice(3)}`);
        }
        return false;
    }

    isKnownConstant(token) {
        if (this.constants.size === 0) return true;
        return this.constants.has(String(token).toLowerCase());
    }

    isKnownMdtProperty(clsLower, methodLower) {
        if (this.mdtProperties.size === 0) return true;
        if (this.mdtProperties.has(`${clsLower}.${methodLower}`)) return true;
        if ((methodLower.startsWith("set") || methodLower.startsWith("get")) && methodLower.length > 3) {
            if (this.mdtProperties.has(`${clsLower}.${methodLower.slice(3)}`)) return true;
        } else if (this.mdtProperties.has(`${clsLower}.set${methodLower}`)) {
            return true;
        }
        return false;
    }

    static computeDiskFingerprint(repoRoot = REPO_ROOT) {
        const chunkParts = [`${FILE_PARSE_CACHE_VERSION}`];
        for (const rel of [
            "reference/constants.txt",
            "data/mdt-docs.json",
            "data/ssc-docs.json",
            "src/validator/reference_data.js",
            "src/validator/con_ir.js"
        ]) {
            const p = path.join(repoRoot, ...rel.split("/"));
            try {
                const st = fs.statSync(p, { bigint: true });
                if (st.isFile()) {
                    chunkParts.push(`[${JSON.stringify(rel)},${st.size.toString()},${st.mtimeNs.toString()}]`);
                } else {
                    chunkParts.push(`[${JSON.stringify(rel)},-1,-1]`);
                }
            } catch (_err) {
                chunkParts.push(`[${JSON.stringify(rel)},-1,-1]`);
            }
        }
        const rawJson = `[${chunkParts.join(",")}]`;
        return crypto.createHash("sha256").update(rawJson, "utf8").digest("hex").slice(0, 16);
    }

    cacheFingerprint() {
        if (this._cacheFp !== null) return this._cacheFp;
        this._cacheFp = ReferenceData.computeDiskFingerprint(this.repoRoot);
        return this._cacheFp;
    }
}

let _sharedRef = null;
let _sharedRefRoot = "";
let _sharedRefFp = "";

function getSharedReferenceData(repoRoot = REPO_ROOT) {
    const root = path.resolve(repoRoot || REPO_ROOT);
    const curFp = ReferenceData.computeDiskFingerprint(root);
    if (_sharedRef && _sharedRefRoot === root && _sharedRefFp === curFp) {
        return _sharedRef;
    }
    _sharedRef = new ReferenceData(root);
    _sharedRef._cacheFp = curFp;
    _sharedRefRoot = root;
    _sharedRefFp = curFp;
    return _sharedRef;
}

function loadLocalPathsConfig(repoRoot = REPO_ROOT) {
    const lp = path.join(repoRoot || REPO_ROOT, "local-paths.json");
    try {
        if (!fs.existsSync(lp) || !fs.statSync(lp).isFile()) return {};
        const data = JSON.parse(fs.readFileSync(lp, "utf8"));
        return (data && typeof data === "object" && !Array.isArray(data)) ? data : {};
    } catch (_err) {
        return {};
    }
}

function loadLocalBasePath(repoRoot = REPO_ROOT) {
    const cfg = loadLocalPathsConfig(repoRoot);
    if (cfg["bf-dev"] && fs.existsSync(cfg["bf-dev"])) {
        return resolveRealPath(cfg["bf-dev"]);
    }
    return null;
}

function loadLocalGameInstallPath(repoRoot = REPO_ROOT) {
    const cfg = loadLocalPathsConfig(repoRoot);
    if (cfg["BF1942-Game-Install"] && fs.existsSync(cfg["BF1942-Game-Install"])) {
        return resolveRealPath(cfg["BF1942-Game-Install"]);
    }
    return null;
}

module.exports = {
    REPO_ROOT,
    CACHE_SCHEMA_VERSION,
    FILE_PARSE_CACHE_VERSION,
    WAV_TIER_SAMPLE_RATES,
    CON_DOTLESS_KEYWORDS,
    splitLinesPython,
    splitWsPython,
    cmpCodepoint,
    stripQuotesBoth,
    stripDoubleQuotes,
    posixNormpath,
    normVfsLookupRel,
    pythonRound,
    parseFloatPython,
    parseVec3Slash,
    resolveRealPath,
    wavFolderExpectedRate,
    parseWavSampleRateBuffer,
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
    RE_VEC3,
    RE_VEC2,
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
    VANILLA_BF1942_LEVELS,
    OBSOLETE_VANILLA_FLARE_PROPERTIES,
    isVanillaTextureCrossDep,
    VALID_BF1942_OBJECT_TYPES,
    LEVEL_ENTRY_FILES,
    GAME_ENTRY_FILES,
    BASE_ASSET_SUBDIRS,
    isBaseScriptRel,
    isBaseAuxScriptRel,
    ReferenceData,
    getSharedReferenceData,
    loadLocalPathsConfig,
    loadLocalBasePath,
    loadLocalGameInstallPath
};
