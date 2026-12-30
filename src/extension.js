"use strict";

const fs = require("fs");
const path = require("path");
const scaffold = require("./scaffold");
const quickFixes = require("./quick_fixes");
const vfsIntegration = require("./vfs_integration");
const rfaInspector = require("./rfa_inspector");
const rfaPacker = require("./rfa_packer");
const debugRunner = require("./debug_runner");
const modExplorer = require("./mod_explorer");
const sidebarToolbar = require("./sidebar_toolbar");

let cachedDocs = null;
let cachedSscDocs = null;
let cachedConSnippets = null;

// Grounded in scanned BF1942 .rs shader/material files (StandardMesh/*.rs, Watershader.rs)
const RS_DOCS = {
    subshader: { usage: 'subshader "<MaterialName>" "<BaseShader>" { ... }', desc: "Defines a named material subshader for a StandardMesh or terrain water (commonly `StandardMesh/Default` or `PatchTerrain/Water`)." },
    shader: { usage: 'shader "<MaterialName>" { ... }', desc: "Defines a custom multi-technique/pass Refractor shader block." },
    technique: { usage: "technique { ... }", desc: "Defines a rendering technique inside a `shader` block." },
    pass: { usage: "pass { ... }", desc: "Defines a single rendering pass inside a `technique` block." },
    stage: { usage: "stage { ... }", desc: "Defines a texture/blending stage inside a `pass` block." },
    lighting: { usage: "lighting <true|false>;", desc: "Enables or disables dynamic/directional vertex lighting on this material." },
    lightingspecular: { usage: "lightingSpecular <true|false>;", desc: "Enables or disables specular highlight reflection on this material." },
    texture: { usage: 'texture "<path>";', desc: "Path to the diffuse texture (without extension, e.g. `\"texture/britt1_sleeve_T\"`)." },
    texturefade: { usage: "textureFade <true|false>;", desc: "Enables distance-based texture alpha fading." },
    materialdiffuse: { usage: "materialDiffuse <r> <g> <b>;", desc: "Base diffuse RGB color multiplier (0.0 to 1.0 per channel)." },
    materialspecular: { usage: "materialSpecular <r> <g> <b>;", desc: "Specular highlight RGB color (0.0 to 1.0 per channel)." },
    materialspecularpower: { usage: "materialSpecularPower <number>;", desc: "Specular shininess exponent (higher values produce tighter, sharper highlights)." },
    materialambient: { usage: "materialAmbient <r> <g> <b>;", desc: "Ambient light RGB color multiplier (0.0 to 1.0 per channel)." },
    envmap: { usage: "envmap <true|false>;", desc: "Enables cube/environment map reflection on this material." },
    transparent: { usage: "transparent <true|false>;", desc: "Enables alpha transparency blending for this material." },
    twosided: { usage: "twosided <true|false>;", desc: "Renders both front and back faces (disables backface culling; common on foliage/glass/thin metal)." },
    combine: { usage: "combine <color|alpha> <mul|add> <texture|diffuse> <texture|diffuse>;", desc: "Specifies texture stage color/alpha combine operation." },
    alphatest: { usage: "alphaTest <greater|less|equal> <threshold>;", desc: "Enables alpha testing to discard pixels failing the threshold comparison." },
    alphatestref: { usage: "alphaTestRef <0.0..1.0>;", desc: "Alpha reference cutoff value for alpha-tested transparency (e.g. fences, leaves)." },
    depthwrite: { usage: "depthWrite <true|false>;", desc: "Controls whether pixels from this material write to the depth (Z) buffer." },
    cullmode: { usage: "cullMode <none|cw|ccw>;", desc: "Face culling mode (`none` renders both sides)." },
    blendsrc: { usage: "blendSrc <sourceAlpha|one|zero|invSourceAlpha|...>;", desc: "Source blend factor for transparent rendering." },
    blenddest: { usage: "blendDest <invSourceAlpha|one|zero|sourceAlpha|...>;", desc: "Destination blend factor for transparent rendering." }
};

/**
 * Load bundled MDT documentation index (data/mdt-docs.json) once.
 * @param {string} extensionPath
 */
function loadDocs(extensionPath) {
    if (cachedDocs) {
        return cachedDocs;
    }
    const docsPath = path.join(extensionPath, "data", "mdt-docs.json");
    try {
        cachedDocs = JSON.parse(fs.readFileSync(docsPath, "utf8"));
    } catch (_err) {
        cachedDocs = { properties: {}, types: {}, constants: {}, enums: {}, prefixes: [] };
    }
    return cachedDocs;
}

/**
 * Load bundled SoundScript documentation index (data/ssc-docs.json) once.
 * Single source of truth shared with Scripts/tools/bf42_tool.py.
 * @param {string} [extensionPath]
 */
function loadSscDocs(extensionPath) {
    if (cachedSscDocs) {
        return cachedSscDocs;
    }
    const rootDir = extensionPath || path.resolve(__dirname, "..");
    const sscPath = path.join(rootDir, "data", "ssc-docs.json");
    try {
        cachedSscDocs = JSON.parse(fs.readFileSync(sscPath, "utf8"));
    } catch (_err) {
        cachedSscDocs = { directives: {}, macros: {}, enums: {} };
    }
    return cachedSscDocs;
}

/**
 * Look up an MDT property entry with case-insensitive matching and
 * Refractor 1 `set`-prefix equivalence (e.g., `geometry` <-> `setGeometry`).
 */
function findPropertyDoc(docs, className, propName) {
    if (!docs || !docs.properties) {
        return null;
    }
    const cls = className.toLowerCase();
    const prop = propName.toLowerCase();
    const direct = docs.properties[`${cls}.${prop}`];
    if (direct) {
        return direct;
    }
    if (prop.startsWith("set") && prop.length > 3) {
        const withoutSet = docs.properties[`${cls}.${prop.slice(3)}`];
        if (withoutSet) {
            return withoutSet;
        }
    } else {
        const withSet = docs.properties[`${cls}.set${prop}`];
        if (withSet) {
            return withSet;
        }
    }
    return null;
}

/**
 * Load .con/.inc snippets (snippets/bf1942.code-snippets) once so they can be
 * served dynamically only on fresh lines (never cluttering `Class.` or argument menus).
 * @param {string} extensionPath
 */
function loadConSnippets(extensionPath) {
    if (cachedConSnippets) {
        return cachedConSnippets;
    }
    const snipPath = path.join(extensionPath, "snippets", "bf1942.code-snippets");
    const parsed = [];
    try {
        const raw = JSON.parse(fs.readFileSync(snipPath, "utf8"));
        for (const [title, entry] of Object.entries(raw)) {
            const prefixes = Array.isArray(entry.prefix) ? entry.prefix : [entry.prefix];
            const body = Array.isArray(entry.body) ? entry.body.join("\n") : String(entry.body || "");
            const description = entry.description || title;
            for (const pfx of prefixes) {
                if (!pfx) continue;
                parsed.push({
                    prefix: pfx,
                    title,
                    body,
                    description
                });
            }
        }
    } catch (_err) {
        // Fallback to empty list if snippets file is unavailable
    }
    cachedConSnippets = parsed;
    return cachedConSnippets;
}

/**
 * Find the active ObjectTemplate.create <Type> or GeometryTemplate.create <Type> above currentLine.
 * Also resolves same-file `ObjectTemplate.active <Name>` / `GeometryTemplate.active <Name>` back to its create <Type>.
 * Returns { kind: "objectTemplate" | "geometryTemplate", type: string } or null.
 */
function findActiveTemplateContext(lines, currentLine, externalTypeLookup = null) {
    const resolveSameFileActive = (kind, nameLower, upToLine) => {
        const re = kind === "objectTemplate"
            ? /^\s*ObjectTemplate\.create\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i
            : /^\s*GeometryTemplate\.create\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i;
        for (let j = upToLine; j >= 0; j--) {
            const cm = re.exec(lines[j]);
            if (cm && cm[2].toLowerCase() === nameLower) {
                return { kind, type: cm[1] };
            }
        }
        if (typeof externalTypeLookup === "function") {
            const extType = externalTypeLookup(kind, nameLower);
            if (extType) {
                return { kind, type: extType };
            }
        }
        return null;
    };

    for (let i = currentLine; i >= 0; i--) {
        const line = lines[i];
        let m = /^\s*ObjectTemplate\.create\s+([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(line);
        if (m) {
            return { kind: "objectTemplate", type: m[1] };
        }
        m = /^\s*ObjectTemplate\.active\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i.exec(line);
        if (m) {
            return resolveSameFileActive("objectTemplate", m[1].toLowerCase(), i - 1);
        }
        m = /^\s*GeometryTemplate\.create\s+([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(line);
        if (m) {
            return { kind: "geometryTemplate", type: m[1] };
        }
        m = /^\s*GeometryTemplate\.active\s+([A-Za-z_][A-Za-z0-9_-]*)\b/i.exec(line);
        if (m) {
            return resolveSameFileActive("geometryTemplate", m[1].toLowerCase(), i - 1);
        }
    }
    return null;
}

/**
 * Find the active ObjectTemplate.create <Type> above the given line index (if any).
 */
function findActiveObjectTemplateType(lines, currentLine) {
    const ctx = findActiveTemplateContext(lines, currentLine);
    return ctx && ctx.kind === "objectTemplate" ? ctx.type : null;
}

/**
 * Check whether a property name is valid on a given ObjectTemplate/GeometryTemplate type
 * according to the BF1942_r.exe typeMatrices (with set-prefix equivalence).
 * Returns true (supported), false (not supported), or null (unknown type/matrix).
 */
function isPropertyValidForType(docs, kind, typeName, propName) {
    const matrix = docs && docs.typeMatrices && docs.typeMatrices[kind];
    if (!matrix || !typeName) {
        return null;
    }
    const tEntry = matrix[typeName.toLowerCase()];
    if (!tEntry || !Array.isArray(tEntry.props)) {
        return null;
    }
    const pLower = propName.toLowerCase();
    if (tEntry.props.includes(pLower)) {
        return true;
    }
    if (pLower.startsWith("set") && pLower.length > 3 && tEntry.props.includes(pLower.slice(3))) {
        return true;
    }
    if (tEntry.props.includes(`set${pLower}`)) {
        return true;
    }
    return false;
}

const DEV_DEBUG_CLASSES = new Set([
    "debug",
    "objecteditor",
    "wpart",
    "portal",
    "consoleprofiler",
    "toolhandler",
    "editor2",
    "terraineditor",
    "texturelist",
    "bitstream",
    "inputdevices",
    "objectassembler"
]);

const DEV_DEBUG_COMMANDS = new Set([
    "ai.aimeshrendering",
    "ai.compileaimeshes",
    "ai.attachcamera",
    "ai.attachcameracycle",
    "aibotmanager.enablebotscriptdebugger",
    "shadow.showboundingvolumes",
    "game.showversion",
    "game.debugdamage",
    "game.drawdebug",
    "game.cleardebuglines",
    "game.showaistats",
    "game.shownetworkinfo",
    "game.aipathfindingdebuggingactive",
    "game.aisensingdebuggingactive",
    "game.writeprecache"
]);

/**
 * Identify engine dev/debug/editor console commands so autocomplete & hover
 * can style them distinctly without blocking users who need them.
 */
function isBfvOnlyDoc(doc) {
    if (!doc || typeof doc !== "object") return false;
    if (doc.provenance === "retail_exe" || doc.provenance === "debug_exe_only" || doc.engine === true) return false;
    if (doc.unsupportedReason === "bfv") return true;
    const desc = String(doc.description || "");
    return /exclusively in \*?Battlefield Vietnam\*?|\*\[Vietnam\]\*/i.test(desc) ||
        String(doc.class || "").toLowerCase() === "musicmanager";
}

function isObsoleteDoc(doc) {
    if (!doc || typeof doc !== "object") return false;
    if (doc.provenance === "retail_exe" || doc.provenance === "debug_exe_only" || doc.engine === true) return false;
    if (doc.provenance === "unsupported" && !isBfvOnlyDoc(doc)) return true;
    const desc = String(doc.description || "");
    return /^\s*\*\*(?:OBSOLETE|DEPRECATED)!\*\*/i.test(desc);
}

function formatProvenanceNotice(doc) {
    if (!doc || typeof doc !== "object") return { banner: "", footer: "" };
    const prov = doc.provenance;
    if (prov === "debug_exe_only") {
        return {
            banner: "> **Debug-Only (`BF1942_r.exe`):** Registered only in the debug executable — not available in retail `BF1942.exe`.",
            footer: ""
        };
    }
    if (prov === "retail_exe") {
        return { banner: "", footer: "*Verified in retail `BF1942.exe`*" };
    }
    if (prov === "unsupported") {
        if (doc.unsupportedReason === "bfv") {
            return {
                banner: "> **Warning (Battlefield Vietnam only):** This command is not supported in BF1942 (Refractor 1).",
                footer: ""
            };
        }
        if (doc.unsupportedReason === "obsolete") {
            return {
                banner: "> **Warning (Obsolete/Deprecated):** This legacy command is not supported in retail `BF1942.exe`.",
                footer: ""
            };
        }
        return {
            banner: "> **Warning (Unsupported in `BF1942.exe`):** Not registered in retail `BF1942.exe` (removed pre-release command or typo — ignored by the engine).",
            footer: ""
        };
    }
    return { banner: "", footer: "" };
}

function isDevDebugCommand(clsName, propName) {
    const clsLower = String(clsName || "").toLowerCase();
    if (DEV_DEBUG_CLASSES.has(clsLower)) {
        return true;
    }
    if (propName) {
        return DEV_DEBUG_COMMANDS.has(`${clsLower}.${String(propName).toLowerCase()}`);
    }
    return false;
}

/**
 * Resolve hover markdown for a line and character offset in a .con/.inc file.
 * Returns { markdown: string, start: number, end: number } or null.
 */
function resolveConHover(docs, lineText, charIndex, activeTemplateCtx) {
    if (!docs || /^\s*rem\b/i.test(lineText)) {
        return null;
    }

    // 1. Hovering on a Class.property or Class.sub.property token (e.g. ObjectTemplate.setTorque, rayTracer.light.direction)
    const cmdMatch = /^(\s*)([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(lineText);
    if (cmdMatch) {
        const cmdStart = cmdMatch[1].length;
        const cmdEnd = cmdStart + cmdMatch[2].length + 1 + cmdMatch[3].length;
        if (charIndex >= cmdStart && charIndex <= cmdEnd) {
            const propDoc = findPropertyDoc(docs, cmdMatch[2], cmdMatch[3]);
            if (propDoc) {
                const header = propDoc.sig
                    ? `\`${propDoc.class}.${propDoc.name} ${propDoc.sig}\``
                    : `\`${propDoc.usage}\``;
                const parts = [header];

                const provInfo = formatProvenanceNotice(propDoc);
                if (provInfo.banner) {
                    parts.push(provInfo.banner);
                } else if (isBfvOnlyDoc(propDoc)) {
                    parts.push("> **Warning (Battlefield Vietnam only):** This command is not supported in BF1942 (Refractor 1).");
                } else if (isObsoleteDoc(propDoc)) {
                    parts.push("> **Warning (Obsolete/Deprecated):** This legacy command has no effect in retail BF1942.exe.");
                } else if (isDevDebugCommand(propDoc.class, propDoc.name)) {
                    parts.push("> **Dev/Debug Command:** Engine console or editor/debugging tool — rarely used in shipping map scripts.");
                }

                // Warn inline if hovering a property that doesn't belong to the active create <Type>
                const clsLower = cmdMatch[2].toLowerCase();
                if (activeTemplateCtx &&
                    ((clsLower === "objecttemplate" && activeTemplateCtx.kind === "objectTemplate") ||
                     (clsLower === "geometrytemplate" && activeTemplateCtx.kind === "geometryTemplate"))) {
                    const ok = isPropertyValidForType(docs, activeTemplateCtx.kind, activeTemplateCtx.type, cmdMatch[3]);
                    if (ok === false) {
                        const validHint = Array.isArray(propDoc.validTypes) && propDoc.validTypes.length <= 8
                            ? ` (valid on: ${propDoc.validTypes.join(", ")})`
                            : "";
                        parts.push(`> **Warning:** Not supported on \`${activeTemplateCtx.type}\` in BF1942_r.exe${validHint}.`);
                    }
                }

                if (propDoc.usage && propDoc.sig && propDoc.usage.toLowerCase() !== `${propDoc.class}.${propDoc.name}`.toLowerCase()) {
                    parts.push(`**MDT usage:** \`${propDoc.usage}\``);
                }
                if (propDoc.description) {
                    parts.push(propDoc.description);
                }
                if (Array.isArray(propDoc.args) && propDoc.args.length > 0) {
                    parts.push("**Arguments**\n" + propDoc.args.map((a) => `- ${a}`).join("\n"));
                }
                if (propDoc.validTypes === "all") {
                    parts.push(`**Engine types:** All ${propDoc.class} types`);
                } else if (Array.isArray(propDoc.validTypes) && propDoc.validTypes.length > 0) {
                    const summary = propDoc.validTypes.length <= 10
                        ? propDoc.validTypes.join(", ")
                        : `${propDoc.validTypes.slice(0, 8).join(", ")} (+${propDoc.validTypes.length - 8} more)`;
                    parts.push(`**Engine types:** ${summary}`);
                } else if (propDoc.types) {
                    parts.push(`**Used in:** ${propDoc.types}`);
                }
                if (provInfo.footer) {
                    parts.push(provInfo.footer);
                }
                return { markdown: parts.join("\n\n"), start: cmdStart, end: cmdEnd };
            }
        }
    }

    // 2. Hovering on the <Type> token in *.create <Type> <Name>
    const createMatch = /^(\s*(?:ObjectTemplate|GeometryTemplate|LodSelectorTemplate|aiTemplatePlugin)\.create\s+)([A-Za-z_][A-Za-z0-9_]*)/i.exec(lineText);
    if (createMatch) {
        const typeStart = createMatch[1].length;
        const typeEnd = typeStart + createMatch[2].length;
        if (charIndex >= typeStart && charIndex <= typeEnd) {
            const typeDoc = docs.types && docs.types[createMatch[2].toLowerCase()];
            if (typeDoc) {
                const provInfo = formatProvenanceNotice(typeDoc);
                const warn = provInfo.banner
                    ? `\n\n${provInfo.banner.replace("This command", "This type")}`
                    : "";
                const foot = provInfo.footer ? `\n\n${provInfo.footer}` : "";
                const md = `**${typeDoc.class} Type: \`${typeDoc.name}\`**${warn}\n\n${typeDoc.description}${foot}`;
                return { markdown: md, start: typeStart, end: typeEnd };
            }
        }
    }

    // 3. Hovering on the `|` pipe in a Percentage Series (*OverTime curve)
    if (lineText[charIndex] === "|" || (charIndex > 0 && lineText[charIndex - 1] === "|")) {
        const pipeIdx = lineText[charIndex] === "|" ? charIndex : charIndex - 1;
        if (/\d\s*\|\s*\d/.test(lineText.slice(Math.max(0, pipeIdx - 3), pipeIdx + 4))) {
            const md = [
                "**Percentage Series Keyframe Separator (`|`)**",
                "Splits lifetime keyframes from `0%` (start) to `100%` (end of `TimeToLive`), linearly interpolated between entries.",
                "- Scalar: `time%/value` (e.g. `0/0.2|30/0.66|100/0`)\n- Color: `time%/R/G/B/A` (e.g. `0/255/255/255/255|100/128/128/0/0`)"
            ].join("\n\n");
            return { markdown: md, start: pipeIdx, end: pipeIdx + 1 };
        }
    }

    // 4. Hovering on any engine constant, CRD_* distribution, or named enum
    const wordRegex = /\b[A-Za-z][A-Za-z0-9_]+\b/g;
    let m;
    while ((m = wordRegex.exec(lineText)) !== null) {
        const wStart = m.index;
        const wEnd = m.index + m[0].length;
        if (charIndex < wStart || charIndex > wEnd) {
            continue;
        }
        const rawTok = m[0];
        const key = rawTok.toLowerCase();
        const enumDoc = (docs.enums && docs.enums[key]) || (docs.constants && docs.constants[key]);
        if (enumDoc) {
            const header = enumDoc.value !== undefined
                ? `\`${enumDoc.name} = ${enumDoc.value}\``
                : `\`${enumDoc.name}\``;
            const parts = [enumDoc.acronym ? `${header} — **${enumDoc.acronym}**` : header];
            if (enumDoc.format) {
                parts.push(`**Format:** \`${enumDoc.format}\``);
            }
            if (enumDoc.description) {
                parts.push(enumDoc.description);
            }
            if (enumDoc.property) {
                parts.push(`**Used with:** \`${enumDoc.property}\``);
            }
            return { markdown: parts.join("\n\n"), start: wStart, end: wEnd };
        }

        // Context-safe prefix fallback for custom/mod-specific enum names
        if (Array.isArray(docs.prefixes)) {
            const cmdLower = cmdMatch ? `${cmdMatch[2]}.${cmdMatch[3]}`.toLowerCase() : "";
            const alwaysSafe = new Set([
                "CRD_", "c_PGF", "c_ET", "c_PI", "c_GI", "c_CG", "c_Seat",
                "c_Asm", "c_Sst", "c_BfSoldier", "c_DT", "c_NI", "c_CM", "c_EM_", "GPM_", "CHT"
            ]);
            const contextPropByPrefix = {
                VC: "objecttemplate.setvehiclecategory",
                VT: "objecttemplate.setvehicletype",
                TT: "objecttemplate.settooltiptype",
                AB: "ammobar",
                BM: "blendmode",
                PM: "networkableinfo.setpredictionmode",
                GM: "gamemode"
            };
            for (const p of docs.prefixes) {
                if (!rawTok.startsWith(p.prefix) || rawTok.length <= p.prefix.length) {
                    continue;
                }
                const ctxHint = contextPropByPrefix[p.prefix];
                if (alwaysSafe.has(p.prefix) || (ctxHint && cmdLower.includes(ctxHint))) {
                    const md = `\`${rawTok}\` — **${p.acronym}** (\`${p.prefix}*\`)\n\n${p.summary}`;
                    return { markdown: md, start: wStart, end: wEnd };
                }
            }
        }
        break;
    }

    return null;
}

// Dead internal-editor/dev classes excluded from fresh-line Ctrl+Space suggestions
// (still complete if a user explicitly types `<Class>.` to inspect legacy scripts).
const HIDDEN_FRESH_LINE_CLASSES = new Set([
    "objecteditor",
    "terraineditor",
    "editor",
    "editor2",
    "wpart",
    "toolhandler",
    "consoleprofiler",
    "bitstream",
    "inputdevices",
    "objectassembler",
    "toolbenchmark",
    "filechangemanager"
]);

const CORE_CLASS_META = {
    objecttemplate: { label: "ObjectTemplate", category: "template", tier: "0" },
    geometrytemplate: { label: "GeometryTemplate", category: "template", tier: "0" },
    lodselectortemplate: { label: "LodSelectorTemplate", category: "template", tier: "0" },
    networkableinfo: { label: "NetworkableInfo", category: "mod/objects", tier: "0" },
    object: { label: "Object", category: "map/level", tier: "0" },
    game: { label: "Game", category: "game/level", tier: "0" },
    texturemanager: { label: "TextureManager", category: "map/level", tier: "0" },
    terrain: { label: "Terrain", category: "map/level", tier: "0" },
    water: { label: "Water", category: "map/level", tier: "0" },
    sky: { label: "Sky", category: "map/level", tier: "0" },
    cloud: { label: "Cloud", category: "map/level", tier: "0" },
    weather: { label: "Weather", category: "map/level", tier: "0" },
    sound: { label: "Sound", category: "audio", tier: "0" },
    environmentsound: { label: "EnvironmentSound", category: "audio", tier: "0" },
    soldiersound: { label: "SoldierSound", category: "audio", tier: "0" },
    spawnpointmanager: { label: "SpawnPointManager", category: "map/level", tier: "0" },
    objectivemanager: { label: "ObjectiveManager", category: "map/level", tier: "0" },
    shadermanager: { label: "ShaderManager", category: "rendering", tier: "0" },
    materialmanager: { label: "MaterialManager", category: "mod/objects", tier: "0" },
    animationstatemachine: { label: "AnimationStateMachine", category: "animations", tier: "0" },
    renderer: { label: "Renderer", category: "rendering", tier: "0" },
    shadow: { label: "Shadow", category: "rendering", tier: "0" },
    weapontemplate: { label: "WeaponTemplate", category: "ai/weapons", tier: "0" },
    kittemplate: { label: "KitTemplate", category: "ai/kits", tier: "0" },
    ai: { label: "AI", category: "ai", tier: "0" },
    aisettings: { label: "aiSettings", category: "ai", tier: "0" },
    aistrategy: { label: "aiStrategy", category: "ai", tier: "0" },
    aistrategicarea: { label: "AIStrategicArea", category: "ai", tier: "0" },
    aitemplate: { label: "AITemplate", category: "ai", tier: "0" },
    aitemplateplugin: { label: "AITemplatePlugIn", category: "ai", tier: "0" },
    aibotmanager: { label: "AIBotManager", category: "ai", tier: "0" },
    ailandingzone: { label: "AILandingZone", category: "ai", tier: "0" },
    menu: { label: "Menu", category: "menu/hud", tier: "1" },
    hud: { label: "Hud", category: "menu/hud", tier: "1" },
    controlmap: { label: "ControlMap", category: "controls", tier: "1" },
    admin: { label: "Admin", category: "server", tier: "1" },
    chat: { label: "Chat", category: "server", tier: "1" },
    player: { label: "Player", category: "gameplay", tier: "1" },
    playerstats: { label: "playerStats", category: "gameplay", tier: "1" },
    scoremanager: { label: "ScoreManager", category: "gameplay", tier: "1" },
    vars: { label: "Vars", category: "config", tier: "1" },
    lensflare: { label: "LensFlare", category: "rendering", tier: "1" },
    standardmesh: { label: "StandardMesh", category: "rendering", tier: "1" },
    treerenderer: { label: "TreeRenderer", category: "rendering", tier: "1" },
    skidmark: { label: "SkidMark", category: "rendering", tier: "1" },
    particlesystem: { label: "ParticleSystem", category: "rendering", tier: "1" },
    physics: { label: "Physics", category: "physics", tier: "1" },
    airadio: { label: "AiRadio", category: "ai", tier: "1" },
    aicheats: { label: "aiCheats", category: "ai", tier: "1" },
    aitools: { label: "aITools", category: "ai", tier: "1" },
    soldier: { label: "Soldier", category: "gameplay", tier: "1" },
    filemanager: { label: "FileManager", category: "engine", tier: "1" },
    resourcemanager: { label: "ResourceManager", category: "engine", tier: "1" },
    objectgrid: { label: "ObjectGrid", category: "engine", tier: "1" },
    raytracer: { label: "RayTracer", category: "lightmaps", tier: "1" },
    console: { label: "Console", category: "dev/debug", tier: "3" },
    debug: { label: "Debug", category: "dev/debug", tier: "3" },
    portal: { label: "Portal", category: "dev/debug", tier: "3" },
    texturelist: { label: "textureList", category: "dev/debug", tier: "3" },
    memory: { label: "Memory", category: "dev/debug", tier: "3" },
    profiler: { label: "Profiler", category: "dev/debug", tier: "3" }
};

const _baseClassCatalogCache = new WeakMap();

/**
 * Build a deduplicated, categorized list of top-level BF1942 console classes
 * from mdt-docs.json for fresh-line Ctrl+Space suggestions.
 */
function getBaseClassCatalog(docs) {
    if (!docs || !docs.properties) {
        return [];
    }
    const cached = _baseClassCatalogCache.get(docs);
    if (cached) {
        return cached;
    }
    const byLower = new Map();
    for (const key of Object.keys(docs.properties)) {
        const pdoc = docs.properties[key];
        if (!pdoc || isBfvOnlyDoc(pdoc) || isObsoleteDoc(pdoc)) {
            continue;
        }
        const rawCls = String((pdoc && pdoc.class) || key.split(".")[0] || "").split(".")[0];
        if (!rawCls) {
            continue;
        }
        const clsLow = rawCls.toLowerCase();
        if (HIDDEN_FRESH_LINE_CLASSES.has(clsLow)) {
            continue;
        }
        let rec = byLower.get(clsLow);
        if (!rec) {
            const meta = CORE_CLASS_META[clsLow];
            const isDev = Boolean((meta && meta.tier === "3") || DEV_DEBUG_CLASSES.has(clsLow));
            rec = {
                clsLow,
                label: meta ? meta.label : rawCls,
                category: meta ? meta.category : (isDev ? "dev/debug" : "engine"),
                tier: meta ? meta.tier : (isDev ? "3" : "1"),
                isDev,
                count: 0
            };
            byLower.set(clsLow, rec);
        }
        rec.count += 1;
    }
    const list = Array.from(byLower.values()).sort((a, b) => {
        if (a.tier !== b.tier) {
            return a.tier.localeCompare(b.tier);
        }
        return a.clsLow.localeCompare(b.clsLow);
    });
    _baseClassCatalogCache.set(docs, list);
    return list;
}

/**
 * Resolve MDT + engine-matrix-driven completion items for a .con/.inc line prefix.
 * activeTemplateCtx can be { kind: "objectTemplate"|"geometryTemplate", type: string } or a string (legacy ObjectTemplate type).
 */
function resolveConCompletions(docs, linePrefix, activeTemplateCtx, conSnippets) {
    if (!docs || /^\s*rem\b/i.test(linePrefix)) {
        return [];
    }

    const activeCtx = typeof activeTemplateCtx === "string"
        ? { kind: "objectTemplate", type: activeTemplateCtx }
        : (activeTemplateCtx || null);

    // 0. Fresh line (no dot, no completed command yet) -> suggest base BF1942 classes + bf-* snippets
    const freshLineMatch = /^\s*([A-Za-z0-9_-]*)$/.exec(linePrefix);
    if (freshLineMatch) {
        const typedLower = freshLineMatch[1].toLowerCase();
        const items = [];
        const baseClasses = getBaseClassCatalog(docs);
        for (const cls of baseClasses) {
            if (typedLower && !cls.clsLow.includes(typedLower)) {
                continue;
            }
            const startsBonus = typedLower && cls.clsLow.startsWith(typedLower) ? "0" : "1";
            items.push({
                label: cls.label,
                labelDescription: cls.category,
                insertText: `${cls.label}.`,
                isSnippet: false,
                kind: cls.isDev ? "Event" : "Class",
                detail: `${cls.label}.* (${cls.count} commands)`,
                documentation: cls.isDev
                    ? `Engine dev/debug class \`${cls.label}\` (${cls.count} commands — console/debugging tool).`
                    : `BF1942 class \`${cls.label}\` (${cls.count} commands). Press Enter to insert \`${cls.label}.\` and browse its methods.`,
                sortText: `${cls.tier}_${startsBonus}_cls_${cls.clsLow}`,
                retriggerSuggest: true
            });
        }
        if (Array.isArray(conSnippets)) {
            const snipTier = typedLower.startsWith("bf") ? "0" : "2";
            for (const s of conSnippets) {
                if (typedLower && !s.prefix.toLowerCase().includes(typedLower)) {
                    continue;
                }
                items.push({
                    label: s.prefix,
                    labelDescription: s.title,
                    insertText: s.body,
                    isSnippet: true,
                    kind: "Snippet",
                    detail: s.title,
                    documentation: s.description,
                    sortText: `${snipTier}_snip_${s.prefix.toLowerCase()}`
                });
            }
        }
        return items;
    }

    // 1. After `<Class>.` or `<Class>.<sub>.` -> suggest engine-verified & MDT properties for that class
    const dotMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z0-9_]*)$/.exec(linePrefix);
    if (dotMatch) {
        const clsLower = dotMatch[1].toLowerCase();
        const prefixLower = dotMatch[2].toLowerCase();
        const matrixKind = clsLower === "objecttemplate"
            ? "objectTemplate"
            : (clsLower === "geometrytemplate" ? "geometryTemplate" : null);
        const useMatrix = Boolean(matrixKind && activeCtx && activeCtx.kind === matrixKind);
        const activeLower = useMatrix ? activeCtx.type.toLowerCase() : null;
        const specificCutoff = matrixKind === "geometryTemplate" ? 3 : 12;

        const items = [];
        const seenSubNamespaces = new Set();
        for (const key of Object.keys(docs.properties || {})) {
            const pdoc = docs.properties[key];
            if (!pdoc || isBfvOnlyDoc(pdoc) || isObsoleteDoc(pdoc)) {
                continue;
            }
            const pClsLower = String(pdoc.class || "").toLowerCase();
            if (pClsLower !== clsLower) {
                // Also suggest sub-namespaces (e.g. `light.` after `rayTracer.`, `geometry.` after `object.`)
                if (pClsLower.startsWith(`${clsLower}.`)) {
                    const sub = pdoc.class.slice(clsLower.length + 1).split(".")[0];
                    const subLow = sub.toLowerCase();
                    if (!seenSubNamespaces.has(subLow) && (!prefixLower || subLow.startsWith(prefixLower))) {
                        seenSubNamespaces.add(subLow);
                        items.push({
                            label: sub,
                            labelDescription: "sub-object",
                            insertText: `${sub}.`,
                            isSnippet: false,
                            kind: "Class",
                            detail: `${dotMatch[1]}.${sub}.*`,
                            documentation: `Sub-object commands under \`${dotMatch[1]}.${sub}.*\``,
                            sortText: `0_sub_${subLow}`,
                            retriggerSuggest: true
                        });
                    }
                }
                continue;
            }
            if (prefixLower && !pdoc.name.toLowerCase().startsWith(prefixLower)) {
                continue;
            }

            let rank = "2";
            let itemKind = "Method";
            let labelDescription = "";
            const isDevDebug = isDevDebugCommand(pdoc.class, pdoc.name);

            if (useMatrix) {
                const validOnType = isPropertyValidForType(docs, matrixKind, activeCtx.type, pdoc.name);
                if (validOnType === false) {
                    // Strictly hide properties not supported on this template type
                    continue;
                }
                const mdtMentioned = Boolean(activeLower && pdoc.types && new RegExp(`\\b${activeLower}\\b`, "i").test(pdoc.types));
                const isSpecific = Array.isArray(pdoc.validTypes) && pdoc.validTypes.length > 0 && pdoc.validTypes.length <= specificCutoff;
                if (isSpecific) {
                    rank = "0";
                    itemKind = "Property";
                    labelDescription = activeCtx.type;
                } else if (mdtMentioned) {
                    rank = "1";
                    itemKind = "Property";
                    labelDescription = activeCtx.type;
                } else if (validOnType === true) {
                    rank = "2";
                    itemKind = "Method";
                    labelDescription = "common";
                }
            } else if (isDevDebug) {
                rank = "5";
                itemKind = "Event";
                labelDescription = "dev/debug";
            }

            const docParts = [];
            if (pdoc.sig) {
                docParts.push(`\`${pdoc.class}.${pdoc.name} ${pdoc.sig}\``);
            }
            if (isDevDebug) {
                docParts.push("*Engine dev/debug command (console or editor tool).*");
            }
            if (pdoc.description) {
                docParts.push(pdoc.description);
            }
            if (Array.isArray(pdoc.args) && pdoc.args.length > 0) {
                docParts.push("**Possible values / arguments**\n" + pdoc.args.map((a) => `- ${a}`).join("\n"));
            }
            if (pdoc.validTypes === "all") {
                docParts.push(`**Engine types:** All ${pdoc.class} types`);
            } else if (Array.isArray(pdoc.validTypes) && pdoc.validTypes.length > 0) {
                const summary = pdoc.validTypes.length <= 10
                    ? pdoc.validTypes.join(", ")
                    : `${pdoc.validTypes.slice(0, 8).join(", ")} (+${pdoc.validTypes.length - 8} more)`;
                docParts.push(`**Engine types:** ${summary}`);
            } else if (pdoc.types) {
                docParts.push(`**Used in:** ${pdoc.types}`);
            }

            const takesNoArgs = Boolean(
                pdoc.engine &&
                (!pdoc.reqArgs || pdoc.reqArgs.length === 0) &&
                (!pdoc.optArgs || pdoc.optArgs.length === 0)
            );
            const sigDetail = pdoc.sig ? `${pdoc.class}.${pdoc.name} ${pdoc.sig}` : pdoc.usage;

            items.push({
                label: pdoc.name,
                labelDescription,
                insertText: takesNoArgs ? pdoc.name : `${pdoc.name} `,
                isSnippet: false,
                kind: itemKind,
                detail: sigDetail,
                documentation: docParts.join("\n\n"),
                sortText: `${rank}_${pdoc.name.toLowerCase()}`,
                retriggerSuggest: !takesNoArgs
            });
        }
        return items;
    }

    // 2. After `<TemplateClass>.create ` -> suggest valid <Type> names for that class
    const createMatch = /^\s*(ObjectTemplate|GeometryTemplate|LodSelectorTemplate|aiTemplatePlugin)\.create\s+([A-Za-z0-9_]*)$/i.exec(linePrefix);
    if (createMatch) {
        const clsLower = createMatch[1].toLowerCase();
        const items = [];
        for (const tdoc of Object.values(docs.types || {})) {
            if (!tdoc || isBfvOnlyDoc(tdoc) || isObsoleteDoc(tdoc) || tdoc.class.toLowerCase() !== clsLower) {
                continue;
            }
            items.push({
                label: tdoc.name,
                insertText: tdoc.name,
                isSnippet: false,
                kind: "Class",
                detail: `${tdoc.class} Type`,
                documentation: tdoc.description || "",
                sortText: `0_${tdoc.name.toLowerCase()}`
            });
        }
        return items;
    }

    // 3. After `<Class>.<property> <argPrefix>` -> suggest CRD fourplets, vectors, curves, booleans, or enums
    const argMatch = /^(\s*([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s+)([^\s]*)$/.exec(linePrefix);
    if (argMatch) {
        const clsName = argMatch[2];
        const propName = argMatch[3];
        const propLower = propName.toLowerCase();
        const pdoc = findPropertyDoc(docs, clsName, propName);
        if (!pdoc) {
            return [];
        }

        const usageArgs = (pdoc.usage || "").split(/\s+/).slice(1).join(" ");
        const engineArgList = [].concat(pdoc.reqArgs || [], pdoc.optArgs || []);
        const engineArgsJoined = engineArgList.join(" ");
        const items = [];
        const seen = new Set();

        const pushItem = (item) => {
            const k = item.label.toLowerCase();
            if (!seen.has(k)) {
                seen.add(k);
                items.push(item);
            }
        };

        // 3a. CRD fourplets (Continuous Random Distribution)
        if (/\bCRD\b/i.test(usageArgs) || /RandomDistribution/i.test(engineArgsJoined)) {
            pushItem({
                label: "CRD_NONE/1/0/0",
                insertText: "CRD_NONE/${1:1}/0/0",
                isSnippet: true,
                kind: "Constant",
                detail: "CRD — fixed value (no random variation)",
                documentation: (docs.enums && docs.enums.crd_none && docs.enums.crd_none.description) || "",
                sortText: "0_crd_1"
            });
            pushItem({
                label: "CRD_UNIFORM/0/1/0",
                insertText: "CRD_UNIFORM/${1:0}/${2:1}/${3|0,1|}",
                isSnippet: true,
                kind: "Constant",
                detail: "CRD — uniform random range [val1, val2] + symmetry",
                documentation: (docs.enums && docs.enums.crd_uniform && docs.enums.crd_uniform.description) || "",
                sortText: "0_crd_2"
            });
            pushItem({
                label: "CRD_EXPONENTIAL/1/0/0",
                insertText: "CRD_EXPONENTIAL/${1:1}/0/${2|0,1|}",
                isSnippet: true,
                kind: "Constant",
                detail: "CRD — exponential distribution (mean = val1) + symmetry",
                documentation: (docs.enums && docs.enums.crd_exponential && docs.enums.crd_exponential.description) || "",
                sortText: "0_crd_3"
            });
            pushItem({
                label: "CRD_NORMAL/1/0.5/0",
                insertText: "CRD_NORMAL/${1:1}/${2:0.5}/${3|0,1|}",
                isSnippet: true,
                kind: "Constant",
                detail: "CRD — normal bell curve (mean = val1, variance = val2)",
                documentation: (docs.enums && docs.enums.crd_normal && docs.enums.crd_normal.description) || "",
                sortText: "0_crd_4"
            });
        }

        // 3b. Percentage Series (*OverTime curves)
        if (/time\//i.test(usageArgs) || propLower.endsWith("overtime")) {
            if (propLower.includes("colorrgba")) {
                pushItem({
                    label: "0/255/255/255/255|100/255/255/255/0",
                    insertText: "0/${1:255}/${2:255}/${3:255}/${4:255}|100/${5:255}/${6:255}/${7:255}/${8:0}",
                    isSnippet: true,
                    kind: "Value",
                    detail: "Percentage Series RGBA (time%/R/G/B/A)",
                    documentation: "Fade RGBA color/alpha from 0% to 100% of TimeToLive.",
                    sortText: "0_series_1"
                });
            } else {
                pushItem({
                    label: "0/0.2|100/1",
                    insertText: "0/${1:0.2}|100/${2:1}",
                    isSnippet: true,
                    kind: "Value",
                    detail: "Percentage Series (2 keyframes: 0% -> 100%)",
                    documentation: "Linearly interpolates value from 0% to 100% of TimeToLive.",
                    sortText: "0_series_1"
                });
                pushItem({
                    label: "0/0.2|50/1|100/0",
                    insertText: "0/${1:0.2}|50/${2:1}|100/${3:0}",
                    isSnippet: true,
                    kind: "Value",
                    detail: "Percentage Series (3 keyframes: 0% -> 50% -> 100%)",
                    documentation: "3-point lifetime curve separated by `|`.",
                    sortText: "0_series_2"
                });
            }
        }

        // 3c. Vector triplets (x/y/z or r/g/b) and pairs (x/y) — from MDT or BF1942_r.exe types
        if (/x\/y\/z/i.test(usageArgs) || /(?:Vec3|Pos3|BaseVector3)/i.test(engineArgsJoined)) {
            pushItem({
                label: "0/0/0",
                insertText: "${1:0}/${2:0}/${3:0}",
                isSnippet: true,
                kind: "Value",
                detail: "3D Vector (X/Y/Z)",
                documentation: pdoc.args ? pdoc.args.join("\n") : "Slash-separated 3D vector.",
                sortText: "0_vec3"
            });
        } else if (/r\/g\/b/i.test(usageArgs)) {
            pushItem({
                label: "1/1/1",
                insertText: "${1:1}/${2:1}/${3:1}",
                isSnippet: true,
                kind: "Value",
                detail: "RGB Color (R/G/B)",
                documentation: pdoc.args ? pdoc.args.join("\n") : "Slash-separated RGB color.",
                sortText: "0_rgb"
            });
        } else if (/\bx\/y\b/i.test(usageArgs) || /(?:Vec2|BaseVector2)/i.test(engineArgsJoined)) {
            pushItem({
                label: "0/0",
                insertText: "${1:0}/${2:0}",
                isSnippet: true,
                kind: "Value",
                detail: "2D Vector (X/Y)",
                documentation: pdoc.args ? pdoc.args.join("\n") : "Slash-separated 2D pair.",
                sortText: "0_vec2"
            });
        }

        // 3d. Boolean values (MDT or BF1942_r.exe bool)
        if (/\bboolean\b/i.test(usageArgs) || /\bbool\b/i.test(engineArgsJoined)) {
            pushItem({ label: "1", insertText: "1", isSnippet: false, kind: "Value", detail: "True / Enabled", documentation: "", sortText: "1_bool_1" });
            pushItem({ label: "0", insertText: "0", isSnippet: false, kind: "Value", detail: "False / Disabled", documentation: "", sortText: "1_bool_0" });
        }

        // 3d-2. GamePlayMode enum from engine signature
        if (/\bGamePlayMode\b/i.test(engineArgsJoined)) {
            for (const gm of ["GPM_CQ", "GPM_COOP", "GPM_CTF", "GPM_TDM", "GPM_OBJ"]) {
                const edoc = docs.enums && docs.enums[gm.toLowerCase()];
                pushItem({
                    label: gm,
                    insertText: gm,
                    isSnippet: false,
                    kind: "EnumMember",
                    detail: "Game Play Mode",
                    documentation: (edoc && edoc.description) || "",
                    sortText: `0_gm_${gm.toLowerCase()}`
                });
            }
        }

        // 3e. Property-specific enum values parsed from MDT Argument values (c_*, VC*, VT*, TT*, AB*, CHT*, BM*, PM*, GPM_*)
        if (Array.isArray(pdoc.args) && pdoc.args.length > 0) {
            const firstArg = pdoc.args[0];
            const enumMatches = firstArg.match(/\b(?:c_[A-Za-z0-9_]+|(?:VC|VT|TT|AB|CHT|BM|PM|GPM_)[A-Za-z0-9_]+)\b/g) || [];
            for (const tok of enumMatches) {
                const edoc = (docs.enums && docs.enums[tok.toLowerCase()]) || (docs.constants && docs.constants[tok.toLowerCase()]);
                const detail = edoc
                    ? (edoc.value !== undefined ? `${edoc.acronym || "Constant"} (= ${edoc.value})` : (edoc.acronym || "Engine Enum"))
                    : "MDT Argument Value";
                pushItem({
                    label: tok,
                    insertText: tok,
                    isSnippet: false,
                    kind: "EnumMember",
                    detail,
                    documentation: (edoc && edoc.description) || "",
                    sortText: `0_enum_${tok.toLowerCase()}`
                });
            }
        }

        return items;
    }

    return [];
}

/**
 * Resolve hover markdown for a .ssc sound script line (backed by shared data/ssc-docs.json).
 */
function resolveSscHover(lineText, charIndex, sscDocsOpt = null) {
    if (/^\s*(?:##|\*{2,}|;)/.test(lineText)) {
        return null;
    }
    const sscDocs = sscDocsOpt || loadSscDocs();
    const dirs = sscDocs.directives || {};
    const macros = sscDocs.macros || {};
    const enums = sscDocs.enums || {};

    const formatHover = (usage, desc, provenance) => {
        const badge = provenance === "retail_exe" ? " *(Verified in retail `BF1942.exe`)*" : "";
        return `\`${usage}\`${badge}\n\n${desc}`;
    };

    // Match full Extern #map<Group::Var> references first when hovering inside #map<...>
    const mapRegex = /#map<([A-Za-z0-9_]+::[A-Za-z0-9_]+)>/gi;
    let mm;
    while ((mm = mapRegex.exec(lineText)) !== null) {
        const start = mm.index;
        const end = mm.index + mm[0].length;
        if (charIndex >= start && charIndex <= end) {
            const fullTarget = `extern #map<${mm[1].toLowerCase()}>`;
            const extList = (enums.controlSource && Array.isArray(enums.controlSource.extern_maps))
                ? enums.controlSource.extern_maps
                : [];
            const hit = extList.find((e) => String(e.label || "").toLowerCase() === fullTarget);
            if (hit) {
                return { markdown: formatHover(hit.label, hit.desc, "retail_exe"), start, end };
            }
            const mapDoc = dirs["#map"];
            if (mapDoc) {
                return { markdown: formatHover(mm[0], mapDoc.desc, mapDoc.provenance), start, end };
            }
        }
    }

    const tokRegex = /[#@]?[A-Za-z][A-Za-z0-9_]*/g;
    let m;
    while ((m = tokRegex.exec(lineText)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        if (charIndex < start || charIndex > end) {
            continue;
        }
        const raw = m[0];
        const lower = raw.toLowerCase();
        let entry = null;

        // Disambiguate `volume` directive at line start vs `Volume` enum after controlDestination/trigger/addGroup
        if (lower === "volume" && !/^\s*volume\b/i.test(lineText)) {
            if (/^\s*trigger\b/i.test(lineText)) {
                entry = enums.trigger && enums.trigger.values && enums.trigger.values.volume;
            } else {
                entry = enums.controlDestination && enums.controlDestination.values && enums.controlDestination.values.volume;
            }
        } else if (dirs[lower]) {
            entry = dirs[lower];
        } else if (macros[lower]) {
            entry = macros[lower];
        } else {
            // Check context-specific enum group first, then any enum group
            const lineKwMatch = /^\s*([#A-Za-z][A-Za-z0-9_]*)\b/.exec(lineText);
            const lineKw = lineKwMatch ? lineKwMatch[1].toLowerCase() : "";
            for (const [eName, eGroup] of Object.entries(enums)) {
                if (eName.toLowerCase() === lineKw && eGroup && eGroup.values && eGroup.values[lower]) {
                    entry = eGroup.values[lower];
                    break;
                }
            }
            if (!entry) {
                for (const eGroup of Object.values(enums)) {
                    if (eGroup && eGroup.values && eGroup.values[lower]) {
                        entry = eGroup.values[lower];
                        break;
                    }
                }
            }
        }
        if (entry) {
            return { markdown: formatHover(entry.usage || raw, entry.desc || "", entry.provenance), start, end };
        }
        break;
    }
    return null;
}

/**
 * Resolve context-aware completions for a .ssc sound script line (backed by shared data/ssc-docs.json).
 */
function resolveSscCompletions(linePrefix, sscDocsOpt = null) {
    if (/^\s*(?:##|\*{2,}|;)/.test(linePrefix)) {
        return [];
    }
    const sscDocs = sscDocsOpt || loadSscDocs();
    const dirs = sscDocs.directives || {};
    const enums = sscDocs.enums || {};

    // Special case: `controlSource Extern <...>` completes `#map<Group::Var>`
    if (/^\s*controlSource\s+Extern\s+\S*$/i.test(linePrefix)) {
        const extMaps = (enums.controlSource && Array.isArray(enums.controlSource.extern_maps))
            ? enums.controlSource.extern_maps
            : [];
        return extMaps.map((em, idx) => {
            const mapPart = String(em.label || "").replace(/^Extern\s+/i, "");
            return {
                label: mapPart,
                insertText: mapPart,
                isSnippet: false,
                kind: "EnumMember",
                detail: "SSC Engine Variable Map",
                documentation: em.desc || "",
                sortText: `0_${String(idx).padStart(2, "0")}_${mapPart.toLowerCase()}`
            };
        });
    }

    // `controlSource <...>` suggests retail sources + real Extern #map<...> bindings
    if (/^\s*controlSource\s+\S*$/i.test(linePrefix)) {
        const srcEnum = enums.controlSource || {};
        const valid = Array.isArray(srcEnum.valid) ? srcEnum.valid : [];
        const vals = srcEnum.values || {};
        const extMaps = Array.isArray(srcEnum.extern_maps) ? srcEnum.extern_maps : [];
        const out = valid.map((v, idx) => {
            const doc = vals[v.toLowerCase()];
            return {
                label: v,
                insertText: v,
                isSnippet: false,
                kind: "EnumMember",
                detail: "SSC Control Source",
                documentation: doc ? doc.desc : "",
                sortText: `0_${String(idx).padStart(2, "0")}_${v.toLowerCase()}`
            };
        });
        for (let i = 0; i < extMaps.length; i++) {
            const em = extMaps[i];
            out.push({
                label: em.label,
                insertText: em.label,
                isSnippet: false,
                kind: "EnumMember",
                detail: "SSC Engine Variable Map",
                documentation: em.desc || "",
                sortText: `1_${String(i).padStart(2, "0")}_${em.label.toLowerCase()}`
            });
        }
        return out;
    }

    const argRules = [
        [/^\s*controlDestination\s+\S*$/i, "controlDestination"],
        [/^\s*envelope\s+\S*$/i, "envelope"],
        [/^\s*trigger\s+\S*$/i, "trigger"],
        [/^\s*stop\s+\S*$/i, "stop"],
        [/^\s*#templateLevel\s+\S*$/i, "#templateLevel"]
    ];
    for (const [pat, enumKey] of argRules) {
        if (pat.test(linePrefix)) {
            const eGroup = enums[enumKey] || {};
            const values = Array.isArray(eGroup.valid) ? eGroup.valid : [];
            const valDocs = eGroup.values || {};
            return values.map((v, idx) => {
                const doc = valDocs[v.toLowerCase()];
                return {
                    label: v,
                    insertText: v,
                    isSnippet: false,
                    kind: "EnumMember",
                    detail: "SSC Value",
                    documentation: doc ? doc.desc : "",
                    sortText: `0_${String(idx).padStart(2, "0")}_${v.toLowerCase()}`
                };
            });
        }
    }
    if (/^\s*relativePosition\s+\S*$/i.test(linePrefix)) {
        return [{
            label: "0/0/0",
            insertText: "${1:0}/${2:0}/${3:0}",
            isSnippet: true,
            kind: "Value",
            detail: "3D Sound Offset (X/Y/Z)",
            documentation: (dirs.relativeposition && dirs.relativeposition.desc) || "",
            sortText: "0_vec3"
        }];
    }
    if (/^\s*load\s+\S*$/i.test(linePrefix)) {
        return [{
            label: "@ROOT/Sound/@RTD/",
            insertText: "@ROOT/Sound/@RTD/${1:Sound.wav}",
            isSnippet: true,
            kind: "Value",
            detail: "Standard BF1942 WAV path",
            documentation: (dirs.load && dirs.load.desc) || "",
            sortText: "0_load"
        }];
    }
    // Line-start SSC directives (driven by data/ssc-docs.json, hiding unused binary-only tokens)
    if (/^\s*[#A-Za-z]*$/.test(linePrefix)) {
        const out = [];
        for (const entry of Object.values(dirs)) {
            if (!entry || entry.hideFromCompletions) continue;
            out.push({
                label: entry.label,
                insertText: entry.snippet || entry.label,
                isSnippet: Boolean(entry.isSnippet),
                kind: "Keyword",
                detail: entry.usage || entry.label,
                documentation: entry.desc || "",
                sortText: `0_${String(entry.label || "").toLowerCase()}`
            });
        }
        return out;
    }
    return [];
}

/**
 * Resolve hover markdown for a .rs shader/material line.
 */
function resolveRsHover(lineText, charIndex) {
    if (/^\s*\/\//.test(lineText)) {
        return null;
    }
    const tokRegex = /\b[A-Za-z][A-Za-z0-9_]*\b/g;
    let m;
    while ((m = tokRegex.exec(lineText)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        if (charIndex < start || charIndex > end) {
            continue;
        }
        const entry = RS_DOCS[m[0].toLowerCase()];
        if (entry) {
            return { markdown: `\`${entry.usage}\`\n\n${entry.desc}`, start, end };
        }
        break;
    }
    return null;
}

/**
 * Resolve completions for a .rs shader/material line.
 */
function resolveRsCompletions(linePrefix) {
    if (/^\s*\/\//.test(linePrefix)) {
        return [];
    }
    const boolProps = /^\s*(?:lighting|lightingSpecular|envmap|transparent|twosided|depthWrite|textureFade)\s+\S*$/i;
    if (boolProps.test(linePrefix)) {
        return [
            { label: "true", insertText: "true;", isSnippet: false, kind: "Value", detail: "Boolean", documentation: "", sortText: "0_true" },
            { label: "false", insertText: "false;", isSnippet: false, kind: "Value", detail: "Boolean", documentation: "", sortText: "0_false" }
        ];
    }
    if (/^\s*cullMode\s+\S*$/i.test(linePrefix)) {
        return ["none", "cw", "ccw"].map((v) => ({ label: v, insertText: `${v};`, isSnippet: false, kind: "EnumMember", detail: "Cull Mode", documentation: "", sortText: `0_${v}` }));
    }
    if (/^\s*(?:blendSrc|blendDest)\s+\S*$/i.test(linePrefix)) {
        return ["sourceAlpha", "invSourceAlpha", "one", "zero", "destAlpha", "invDestAlpha"].map((v) => ({
            label: v, insertText: `${v};`, isSnippet: false, kind: "EnumMember", detail: "Blend Factor", documentation: "", sortText: `0_${v}`
        }));
    }
    if (/^\s*[A-Za-z]*$/.test(linePrefix)) {
        const props = [
            ["subshader", 'subshader "${1:Material0}" "${2|StandardMesh/Default,PatchTerrain/Water|}"\n{\n\t$0\n}', true],
            ["lighting", "lighting ${1|true,false|};", true],
            ["lightingSpecular", "lightingSpecular ${1|false,true|};", true],
            ["materialDiffuse", "materialDiffuse ${1:1} ${2:1} ${3:1};", true],
            ["materialSpecular", "materialSpecular ${1:0.5} ${2:0.5} ${3:0.5};", true],
            ["materialSpecularPower", "materialSpecularPower ${1:12.5};", true],
            ["materialAmbient", "materialAmbient ${1:1} ${2:1} ${3:1};", true],
            ["texture", 'texture "${1:texture/MyTexture}";', true],
            ["envmap", "envmap ${1|true,false|};", true],
            ["transparent", "transparent ${1|true,false|};", true],
            ["twosided", "twosided ${1|true,false|};", true],
            ["depthWrite", "depthWrite ${1|false,true|};", true],
            ["alphaTest", "alphaTest ${1|greater,less,equal|} ${2:0.8};", true],
            ["alphaTestRef", "alphaTestRef ${1:0.7};", true],
            ["cullMode", "cullMode ${1|none,cw,ccw|};", true],
            ["blendSrc", "blendSrc ${1|sourceAlpha,one,zero,invSourceAlpha|};", true],
            ["blendDest", "blendDest ${1|invSourceAlpha,one,zero,sourceAlpha|};", true],
            ["textureFade", "textureFade ${1|true,false|};", true]
        ];
        return props.map(([label, insertText, isSnippet]) => {
            const doc = RS_DOCS[label.toLowerCase()];
            return {
                label,
                insertText,
                isSnippet,
                kind: "Property",
                detail: doc ? doc.usage : label,
                documentation: doc ? doc.desc : "",
                sortText: `0_${label.toLowerCase()}`
            };
        });
    }
    return [];
}

/**
 * Extract outline entries from .con/.inc text lines.
 */
function extractConOutline(lines) {
    const rawEntries = [];
    let inBlockComment = false;
    const MAX_OBJECT_PLACEMENTS = 400;
    let objectPlacementCount = 0;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (inBlockComment) {
            if (/^\s*endrem\b/i.test(line)) {
                inBlockComment = false;
            }
            continue;
        }
        if (/^\s*beginrem\b/i.test(line)) {
            inBlockComment = true;
            continue;
        }
        if (/^\s*rem\b/i.test(line)) {
            continue;
        }

        let m;
        if ((m = /^\s*ObjectTemplate\.create\s+(\S+)\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[2], detail: m[1], kindKey: "Class", startLine: i });
        } else if ((m = /^\s*ObjectTemplate\.active\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[1], detail: "active override", kindKey: "Method", startLine: i });
        } else if ((m = /^\s*GeometryTemplate\.create\s+(\S+)\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[2], detail: `Geometry (${m[1]})`, kindKey: "Struct", startLine: i });
        } else if ((m = /^\s*LodSelectorTemplate\.create\s+(\S+)\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[2], detail: `LodSelector (${m[1]})`, kindKey: "Interface", startLine: i });
        } else if ((m = /^\s*NetworkableInfo\.createNewInfo\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[1], detail: "NetworkableInfo", kindKey: "Event", startLine: i });
        } else if ((m = /^\s*aiTemplate\.create\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[1], detail: "aiTemplate", kindKey: "Module", startLine: i });
        } else if ((m = /^\s*aiTemplatePlugIn\.create\s+(\S+)\s+(\S+)/i.exec(line))) {
            rawEntries.push({ name: m[2], detail: `aiPlugIn (${m[1]})`, kindKey: "Interface", startLine: i });
        } else if ((m = /^\s*Object\.create\s+(\S+)/i.exec(line))) {
            if (objectPlacementCount < MAX_OBJECT_PLACEMENTS) {
                rawEntries.push({ name: m[1], detail: "Object placement", kindKey: "Object", startLine: i });
                objectPlacementCount++;
            }
        }
    }

    for (let idx = 0; idx < rawEntries.length; idx++) {
        const nextStart = idx + 1 < rawEntries.length ? rawEntries[idx + 1].startLine - 1 : lines.length - 1;
        rawEntries[idx].endLine = Math.max(rawEntries[idx].startLine, nextStart);
    }
    return rawEntries;
}

/**
 * Extract outline entries from .ssc sound script lines.
 */
function extractSscOutline(lines) {
    const entries = [];
    let patchIdx = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if (/^\s*newPatch\b/i.test(line)) {
            patchIdx++;
            entries.push({ name: `Patch #${patchIdx}`, detail: "newPatch", kindKey: "Module", startLine: i });
        } else if ((m = /^\s*load\s+(\S+)/i.exec(line))) {
            const base = m[1].split(/[\\/]/).pop();
            entries.push({ name: base, detail: "load", kindKey: "File", startLine: i });
        } else if (/^\s*beginEffect\b/i.test(line)) {
            let dest = "";
            let src = "";
            let endLine = i;
            for (let j = i + 1; j < Math.min(lines.length, i + 25); j++) {
                const lm = lines[j];
                const dm = /^\s*controlDestination\s+(\S+)/i.exec(lm);
                const sm = /^\s*controlSource\s+(\S+)/i.exec(lm);
                if (dm) dest = dm[1];
                if (sm) src = sm[1];
                if (/^\s*endEffect\b/i.test(lm)) {
                    endLine = j;
                    break;
                }
            }
            const label = src && dest ? `${src} -> ${dest}` : "Effect";
            entries.push({ name: label, detail: "beginEffect", kindKey: "Function", startLine: i, endLine });
        }
    }
    for (let idx = 0; idx < entries.length; idx++) {
        if (entries[idx].endLine === undefined) {
            const nextStart = idx + 1 < entries.length ? entries[idx + 1].startLine - 1 : lines.length - 1;
            entries[idx].endLine = Math.max(entries[idx].startLine, nextStart);
        }
    }
    return entries;
}

/**
 * Extract outline entries from .rs shader/material lines.
 */
function extractRsOutline(lines) {
    const entries = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if ((m = /^\s*(subshader|shader)\s+"([^"]+)"(?:\s+"([^"]+)")?/i.exec(line))) {
            entries.push({ name: m[2], detail: m[3] || m[1], kindKey: "Class", startLine: i });
        } else if ((m = /^\s*(technique|pass|stage)\b/i.exec(line))) {
            entries.push({ name: m[1], detail: "shader block", kindKey: "Struct", startLine: i });
        }
    }
    for (let idx = 0; idx < entries.length; idx++) {
        const nextStart = idx + 1 < entries.length ? entries[idx + 1].startLine - 1 : lines.length - 1;
        entries[idx].endLine = Math.max(entries[idx].startLine, nextStart);
    }
    return entries;
}

/**
 * Resolve floating Signature Help (Ctrl+Shift+Space or after space) for a .con/.inc command line.
 * Shows the MDT usage signature, possible argument values/ranges, and description even after a value is typed.
 */
function resolveConSignatureHelp(docs, lineText, charIndex) {
    if (!docs || /^\s*rem\b/i.test(lineText)) {
        return null;
    }
    const cmdMatch = /^(\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z_][A-Za-z0-9_]*)\s+)/.exec(lineText);
    if (!cmdMatch || charIndex < cmdMatch[1].length) {
        return null;
    }
    const pdoc = findPropertyDoc(docs, cmdMatch[2], cmdMatch[3]);
    if (!pdoc) {
        return null;
    }

    const beforeCursor = lineText.slice(cmdMatch[1].length, charIndex);
    const tokens = beforeCursor.trim().length === 0 ? [] : beforeCursor.trim().split(/\s+/);
    const activeParameter = /\s$/.test(beforeCursor) ? tokens.length : Math.max(0, tokens.length - 1);

    const engineParamLabels = []
        .concat(pdoc.reqArgs || [])
        .concat((pdoc.optArgs || []).map((a) => `[${a}]`));
    const usageParts = (pdoc.usage || `${pdoc.class}.${pdoc.name}`).split(/\s+/);
    const paramLabels = engineParamLabels.length > 0 ? engineParamLabels : usageParts.slice(1);
    const sigLabel = pdoc.sig
        ? `${pdoc.class}.${pdoc.name} ${pdoc.sig}`
        : (pdoc.usage || `${pdoc.class}.${pdoc.name}`);

    const parameters = paramLabels.map((lbl, idx) => ({
        label: lbl,
        documentation: Array.isArray(pdoc.args) && pdoc.args[idx] ? pdoc.args[idx] : ""
    }));

    const docLines = [];
    if (pdoc.description) {
        docLines.push(pdoc.description);
    }
    if (Array.isArray(pdoc.args) && pdoc.args.length > 0 && parameters.length === 0) {
        docLines.push(pdoc.args.map((a) => `- ${a}`).join("\n"));
    }

    return {
        label: sigLabel,
        documentation: docLines.join("\n\n"),
        parameters,
        activeParameter: parameters.length > 0 ? Math.min(activeParameter, parameters.length - 1) : 0
    };
}

/**
 * Extract template/control/comment folding ranges for .con/.inc files.
 * Returns array of { start, end, kind } where kind is "Region" | "Comment".
 */
function extractConFoldingRanges(lines) {
    const ranges = [];
    const blockStarts = [];
    const ifStack = [];
    let remStart = -1;

    const headerRe = /^\s*(?:ObjectTemplate\.(?:create|active)|GeometryTemplate\.(?:create|active)|LodSelectorTemplate\.create|NetworkableInfo\.createNewInfo|aiTemplate\.create|aiTemplatePlugIn\.create)\b/i;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (remStart >= 0) {
            if (/^\s*endrem\b/i.test(line)) {
                if (i > remStart) {
                    ranges.push({ start: remStart, end: i, kind: "Comment" });
                }
                remStart = -1;
            }
            continue;
        }
        if (/^\s*beginrem\b/i.test(line)) {
            remStart = i;
            continue;
        }
        if (/^\s*rem\b/i.test(line)) {
            continue;
        }
        if (/^\s*if\b/i.test(line)) {
            ifStack.push(i);
            continue;
        }
        if (/^\s*endif\b/i.test(line)) {
            if (ifStack.length > 0) {
                const s = ifStack.pop();
                if (i > s) {
                    ranges.push({ start: s, end: i, kind: "Region" });
                }
            }
            continue;
        }
        if (headerRe.test(line)) {
            blockStarts.push(i);
        }
    }

    for (let idx = 0; idx < blockStarts.length; idx++) {
        const start = blockStarts[idx];
        let end = idx + 1 < blockStarts.length ? blockStarts[idx + 1] - 1 : lines.length - 1;
        // Trim trailing blank lines and decorative separator comments before next header
        while (end > start && (lines[end].trim() === "" || /^\s*rem\s+\*{3}/i.test(lines[end]))) {
            end--;
        }
        if (end > start) {
            ranges.push({ start, end, kind: "Region" });
        }
    }

    return ranges;
}

/**
 * Extract folding ranges for .ssc sound script files (newPatch, beginEffect..endEffect, beginSkip..endSkip).
 */
function extractSscFoldingRanges(lines) {
    const ranges = [];
    const patchStarts = [];
    let effectStart = -1;
    let skipStart = -1;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*newPatch\b/i.test(line)) {
            patchStarts.push(i);
        } else if (/^\s*beginEffect\b/i.test(line)) {
            effectStart = i;
        } else if (/^\s*endEffect\b/i.test(line) && effectStart >= 0) {
            if (i > effectStart) ranges.push({ start: effectStart, end: i, kind: "Region" });
            effectStart = -1;
        } else if (/^\s*beginSkip\b/i.test(line)) {
            skipStart = i;
        } else if (/^\s*endSkip\b/i.test(line) && skipStart >= 0) {
            if (i > skipStart) ranges.push({ start: skipStart, end: i, kind: "Region" });
            skipStart = -1;
        }
    }

    for (let idx = 0; idx < patchStarts.length; idx++) {
        const start = patchStarts[idx];
        let end = idx + 1 < patchStarts.length ? patchStarts[idx + 1] - 1 : lines.length - 1;
        while (end > start && lines[end].trim() === "") {
            end--;
        }
        if (end > start) {
            ranges.push({ start, end, kind: "Region" });
        }
    }

    return ranges;
}

/**
 * Resolve a same-file Go-to-Definition jump (Ctrl+Click / F12) in a .con/.inc file.
 * Maps references like addTemplate / template / projectileTemplate / lodSelector / geometry /
 * setNetworkableInfo / setObjectTemplate / active to their definition line in the same file.
 * Returns { line, start, end } or null.
 */
function extractConRefTargetAtCursor(lineText, charIndex) {
    if (!lineText || /^\s*rem\b/i.test(lineText)) return null;
    const patterns = [
        /^(\s*(?:ObjectTemplate\.(?:addTemplate|(?:set)?template|(?:set)?projectileTemplate|(?:set)?lodSelector|(?:set)?geometry|(?:set)?networkableInfo|(?:set)?aiTemplate|active)|Object\.create|aiTemplate\.addPlugIn)\s+)([A-Za-z0-9_\-&]+)/i,
        /^(\s*ObjectTemplate\.(?:setObjectTemplate|setTeamGeometry|addArmorEffect)\s+\S+\s+)([A-Za-z0-9_\-&]+)/i,
        /^(\s*game\.setKit\s+\S+\s+\S+\s+)([A-Za-z0-9_\-&]+)/i
    ];
    for (const pat of patterns) {
        const m = pat.exec(lineText);
        if (!m) continue;
        const s = m[1].length;
        const e = s + m[2].length;
        if (charIndex >= s && charIndex <= e) {
            return m[2];
        }
    }
    return null;
}

function findConDefinitionInLines(lines, wantLower) {
    let inBlock = false;
    let m;
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (inBlock) {
            if (/^\s*endrem\b/i.test(l)) inBlock = false;
            continue;
        }
        if (/^\s*beginrem\b/i.test(l)) {
            inBlock = true;
            continue;
        }
        if (/^\s*rem\b/i.test(l)) {
            continue;
        }
        // Match ObjectTemplate/GeometryTemplate/LodSelectorTemplate/aiTemplatePlugin .create <Type> <Name>
        if ((m = /^(\s*(?:ObjectTemplate|GeometryTemplate|LodSelectorTemplate|aiTemplatePlugin)\.create\s+\S+\s+)([A-Za-z0-9_\-&]+)/i.exec(l))) {
            if (m[2].toLowerCase() === wantLower) {
                return { line: i, start: m[1].length, end: m[1].length + m[2].length };
            }
        }
        // Match NetworkableInfo.createNewInfo <Name> or aiTemplate.create <Name>
        if ((m = /^(\s*(?:NetworkableInfo\.createNewInfo|aiTemplate\.create)\s+)([A-Za-z0-9_\-&]+)/i.exec(l))) {
            if (m[2].toLowerCase() === wantLower) {
                return { line: i, start: m[1].length, end: m[1].length + m[2].length };
            }
        }
    }
    return null;
}

function findConSameFileDefinition(lines, lineIndex, charIndex) {
    if (lineIndex < 0 || lineIndex >= lines.length) {
        return null;
    }
    const targetName = extractConRefTargetAtCursor(lines[lineIndex], charIndex);
    if (!targetName) {
        return null;
    }
    return findConDefinitionInLines(lines, targetName.toLowerCase());
}

/**
 * Instant (<1 ms) Tier 1 fallback: when a referenced template/NetworkableInfo/Geometry/aiTemplate
 * lives in a sibling script inside the same object folder (e.g. Network.con, Geometries.con,
 * Objects.con, Physics.con, Weapons.con, AI/Objects.con), jump straight to it even before Python loads.
 */
function findConSiblingDefinition(currentFilePath, lineText, charIndex) {
    if (!currentFilePath) return null;
    const targetName = extractConRefTargetAtCursor(lineText, charIndex);
    if (!targetName) return null;
    const wantLower = targetName.toLowerCase();
    const dir = path.dirname(currentFilePath);
    const curNorm = path.resolve(currentFilePath).toLowerCase();
    const candidates = [];
    try {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isFile() && /\.(con|inc)$/i.test(e.name)) {
                const full = path.join(dir, e.name);
                if (path.resolve(full).toLowerCase() !== curNorm) candidates.push(full);
            } else if (e.isDirectory() && e.name.toLowerCase() === "ai") {
                const aiDir = path.join(dir, e.name);
                for (const ae of fs.readdirSync(aiDir, { withFileTypes: true })) {
                    if (ae.isFile() && /\.(con|inc)$/i.test(ae.name)) {
                        candidates.push(path.join(aiDir, ae.name));
                    }
                }
            }
        }
    } catch (_err) {
        return null;
    }
    for (const fpath of candidates) {
        try {
            const lines = fs.readFileSync(fpath, "utf8").split(/\r?\n/);
            const hit = findConDefinitionInLines(lines, wantLower);
            if (hit) {
                return { fsPath: fpath, line: hit.line, start: hit.start, end: hit.end };
            }
        } catch (_err) {
            // ignore unreadable sibling
        }
    }
    return null;
}

/**
 * Format a float channel (0..1) cleanly without ugly floating-point noise (e.g. 0.6, 1, 0.7686).
 */
function fmtColorFloat(n) {
    const clamped = Math.max(0, Math.min(1, n));
    const rounded = Math.round(clamped * 10000) / 10000;
    return String(rounded);
}

/**
 * Extract color swatches from .con/.inc lines:
 *  - `colorRGBAOverTime` keyframes: `time/R/G/B/A` (0..255) -> swatch covers `R/G/B/A`
 *  - Float RGB `r/g/b` commands (e.g. fogColorVec, ambientColor, water.color) -> swatch covers `R/G/B`
 * Returns array of { line, start, end, r, g, b, a, format: "rgba255" | "rgbSlash" }.
 */
function extractConColors(docs, lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*rem\b/i.test(line)) {
            continue;
        }
        // 1. ObjectTemplate.colorRGBAOverTime 0/255/194/0/25|35/255/194/0/70|...
        if (/^\s*ObjectTemplate\.colorRGBAOverTime\s+/i.test(line)) {
            const kfRe = /(?:^|[\s|])\d+(?:\.\d+)?\/(\d{1,3})\/(\d{1,3})\/(\d{1,3})\/(\d{1,3})(?=\s|\||$)/g;
            let m;
            while ((m = kfRe.exec(line)) !== null) {
                const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]), a = Number(m[4]);
                if (r <= 255 && g <= 255 && b <= 255 && a <= 255) {
                    const rgbaStr = `${m[1]}/${m[2]}/${m[3]}/${m[4]}`;
                    const end = m.index + m[0].length;
                    const start = end - rgbaStr.length;
                    out.push({ line: i, start, end, r: r / 255, g: g / 255, b: b / 255, a: a / 255, format: "rgba255" });
                }
            }
            continue;
        }
        // 2. 0-255 RGBA commands: ObjectTemplate.setCoronaColor / setFlareColor
        const rgba255Match = /^(\s*ObjectTemplate\.(?:set)?(?:CoronaColor|FlareColor)\s+)(\d{1,3}\/\d{1,3}\/\d{1,3}\/\d{1,3})(?=\s|$)/i.exec(line);
        if (rgba255Match) {
            const parts = rgba255Match[2].split("/").map(Number);
            if (parts.every((v) => v >= 0 && v <= 255)) {
                const start = rgba255Match[1].length;
                out.push({ line: i, start, end: start + rgba255Match[2].length, r: parts[0] / 255, g: parts[1] / 255, b: parts[2] / 255, a: parts[3] / 255, format: "rgba255" });
            }
            continue;
        }
        // 3. 0-255 RGB command: Terrain.shadowAmbient (e.g. 120/120/120)
        const rgb255Match = /^(\s*Terrain\.shadowAmbient\s+)(\d{1,3}\/\d{1,3}\/\d{1,3})(?=\s|$)/i.exec(line);
        if (rgb255Match) {
            const parts = rgb255Match[2].split("/").map(Number);
            if (parts.every((v) => v >= 0 && v <= 255)) {
                const start = rgb255Match[1].length;
                out.push({ line: i, start, end: start + rgb255Match[2].length, r: parts[0] / 255, g: parts[1] / 255, b: parts[2] / 255, a: 1, format: "rgb255" });
            }
            continue;
        }
        // 4. Float RGB slash commands (0.0-1.0, excluding direction vectors mis-tagged r/g/b in MDT)
        const cmdMatch = /^(\s*([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s+)((?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\/(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\/(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+))(?=\s|$)/.exec(line);
        if (cmdMatch) {
            const cls = cmdMatch[2], prop = cmdMatch[3];
            if (/direction/i.test(prop)) {
                continue;
            }
            const pdoc = findPropertyDoc(docs, cls, prop);
            const isRgbProp = Boolean(
                (pdoc && pdoc.usage && /r\/g\/b/i.test(pdoc.usage)) ||
                /color/i.test(prop)
            );
            if (isRgbProp) {
                const parts = cmdMatch[4].split("/").map(Number);
                if (parts.every((v) => !Number.isNaN(v) && v >= 0 && v <= 1)) {
                    const start = cmdMatch[1].length;
                    const end = start + cmdMatch[4].length;
                    out.push({ line: i, start, end, r: parts[0], g: parts[1], b: parts[2], a: 1, format: "rgbSlash" });
                }
            }
        }
    }
    return out;
}

/**
 * Extract color swatches from .rs shader lines (`materialDiffuse`, `materialSpecular`, `materialAmbient`).
 * Returns array of { line, start, end, r, g, b, a, format: "rgbSpace" }.
 */
function extractRsColors(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*\/\//.test(line)) {
            continue;
        }
        const m = /^(\s*(?:materialDiffuse|materialSpecular|materialAmbient)\s+)((?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\s+(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)\s+(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+))(?=\s*;|\s*$)/i.exec(line);
        if (m) {
            const parts = m[2].trim().split(/\s+/).map(Number);
            if (parts.every((v) => !Number.isNaN(v) && v >= 0 && v <= 1)) {
                const start = m[1].length;
                const end = start + m[2].length;
                out.push({ line: i, start, end, r: parts[0], g: parts[1], b: parts[2], a: 1, format: "rgbSpace" });
            }
        }
    }
    return out;
}

function formatColorValue(format, r, g, b, a) {
    if (format === "rgba255") {
        return `${Math.round(r * 255)}/${Math.round(g * 255)}/${Math.round(b * 255)}/${Math.round(a * 255)}`;
    }
    if (format === "rgb255") {
        return `${Math.round(r * 255)}/${Math.round(g * 255)}/${Math.round(b * 255)}`;
    }
    if (format === "rgbSpace") {
        return `${fmtColorFloat(r)} ${fmtColorFloat(g)} ${fmtColorFloat(b)}`;
    }
    return `${fmtColorFloat(r)}/${fmtColorFloat(g)}/${fmtColorFloat(b)}`;
}

/**
 * Resolve a relative BF1942 script/sound path on disk (checking current dir, up to 2 ancestor dirs
 * for level-root-relative `run` calls, and optional workspace root). Returns absolute path or null.
 */
function resolveLocalBfPath(rawTarget, currentFilePath, workspaceRoot, allowConSuffix) {
    if (!rawTarget || !currentFilePath) {
        return null;
    }
    const cleaned = rawTarget.trim().replace(/^"|"$/g, "").replace(/\\/g, "/");
    if (!cleaned) {
        return null;
    }
    const relNoLeadingSlash = cleaned.replace(/^\/+/, "");
    const candidates = [relNoLeadingSlash];
    if (allowConSuffix && !/\.[A-Za-z0-9]+$/.test(relNoLeadingSlash)) {
        candidates.push(`${relNoLeadingSlash}.con`);
    }

    const searchDirs = [];
    let dir = path.dirname(currentFilePath);
    for (let up = 0; up < 3 && dir; up++) {
        if (!searchDirs.includes(dir)) {
            searchDirs.push(dir);
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    if (workspaceRoot && !searchDirs.includes(workspaceRoot)) {
        searchDirs.push(workspaceRoot);
    }

    for (const baseDir of searchDirs) {
        for (const cand of candidates) {
            const full = path.resolve(baseDir, cand);
            try {
                if (fs.existsSync(full) && fs.statSync(full).isFile()) {
                    return full;
                }
            } catch (_err) {
                // Ignore invalid path characters
            }
        }
    }
    return null;
}

/**
 * Extract clickable local file links from .con/.inc lines (`run`, `include`, `loadSoundScript`).
 * Only emits a link when the target file actually exists locally on disk (zero dead links).
 */
function extractConFileLinks(lines, currentFilePath, workspaceRoot, vfsLinkResolver = null) {
    const links = [];
    let inBlock = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (inBlock) {
            if (/^\s*endrem\b/i.test(line)) inBlock = false;
            continue;
        }
        if (/^\s*beginrem\b/i.test(line)) {
            inBlock = true;
            continue;
        }
        if (/^\s*rem\b/i.test(line)) {
            continue;
        }

        let m;
        let allowCon = false;
        if ((m = /^(\s*(?:run|include)\s+)("[^"]+"|\S+)/i.exec(line))) {
            allowCon = true;
        } else if ((m = /^(\s*ObjectTemplate\.loadSoundScript\s+)("[^"]+"|\S+)/i.exec(line))) {
            allowCon = false;
        } else if ((m = /^(\s*EnvironmentSound\.load\s+)("[^"]+"|\S+)/i.exec(line))) {
            allowCon = false;
        } else if ((m = /^(\s*ShaderManager\.setTextureParam\s+envmap\s+)("[^"]+"|\S+)/i.exec(line))) {
            allowCon = false;
        } else {
            continue;
        }

        const rawTok = m[2];
        const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
        const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
        if (end <= start) continue;

        const targetPath = currentFilePath ? resolveLocalBfPath(rawTok, currentFilePath, workspaceRoot, allowCon) : null;
        if (targetPath) {
            links.push({ line: i, start, end, targetPath, tooltip: `Open ${path.basename(targetPath)}` });
        } else if (typeof vfsLinkResolver === "function") {
            const vfsHit = vfsLinkResolver(rawTok, allowCon);
            if (vfsHit && vfsHit.uri) {
                links.push({ line: i, start, end, targetUri: vfsHit.uri, tooltip: vfsHit.tooltip || "Open from VFS" });
            }
        }
    }
    return links;
}

/**
 * Extract clickable local file links from .ssc sound scripts (`#include`).
 */
function extractSscFileLinks(lines, currentFilePath, workspaceRoot, vfsLinkResolver = null) {
    const links = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = /^(\s*#include\s+)("[^"]+"|\S+)/i.exec(line);
        if (!m) {
            continue;
        }
        const rawTok = m[2];
        const start = m[1].length + (rawTok.startsWith('"') ? 1 : 0);
        const end = m[1].length + rawTok.length - (rawTok.endsWith('"') ? 1 : 0);
        if (end <= start) continue;

        const targetPath = currentFilePath ? resolveLocalBfPath(rawTok, currentFilePath, workspaceRoot, false) : null;
        if (targetPath) {
            links.push({ line: i, start, end, targetPath, tooltip: `Open ${path.basename(targetPath)}` });
        } else if (typeof vfsLinkResolver === "function") {
            const vfsHit = vfsLinkResolver(rawTok, false);
            if (vfsHit && vfsHit.uri) {
                links.push({ line: i, start, end, targetUri: vfsHit.uri, tooltip: vfsHit.tooltip || "Open from VFS" });
            }
        }
    }
    return links;
}

/**
 * Return true if the leading non-blank lines of a .rs file match BF1942 shader syntax
 * (`subshader "..."` or `shader "..."`) rather than Rust source code.
 */
function isBf1942ShaderText(text) {
    const lines = text.split(/\r?\n/, 20);
    for (const raw of lines) {
        const s = raw.trim();
        if (!s || s.startsWith("//") || s.startsWith("/*")) {
            continue;
        }
        return /^(?:subshader|shader)\s+"/i.test(s);
    }
    return false;
}

/**
 * Convert plain completion descriptors into vscode.CompletionItem instances.
 */
function toVsCodeCompletionItems(vscode, rawItems) {
    return rawItems.map((it) => {
        const kind = vscode.CompletionItemKind[it.kind] ?? vscode.CompletionItemKind.Text;
        const labelObj = it.labelDescription
            ? { label: it.label, description: it.labelDescription }
            : it.label;
        const ci = new vscode.CompletionItem(labelObj, kind);
        ci.insertText = it.isSnippet ? new vscode.SnippetString(it.insertText) : it.insertText;
        if (it.labelDescription) {
            ci.filterText = it.label;
        }
        if (it.detail) {
            ci.detail = it.detail;
        }
        if (it.documentation) {
            ci.documentation = new vscode.MarkdownString(it.documentation);
        }
        if (it.sortText) {
            ci.sortText = it.sortText;
        }
        if (it.retriggerSuggest) {
            ci.command = { command: "editor.action.triggerSuggest", title: "Trigger Value Suggestions" };
        }
        return ci;
    });
}

function toVsCodeSymbols(vscode, document, entries) {
    return entries.map((e) => {
        const kind = vscode.SymbolKind[e.kindKey] ?? vscode.SymbolKind.Class;
        const endLine = Math.min(e.endLine, document.lineCount - 1);
        const fullRange = new vscode.Range(e.startLine, 0, endLine, document.lineAt(endLine).text.length);
        const selRange = new vscode.Range(e.startLine, 0, e.startLine, document.lineAt(e.startLine).text.length);
        return new vscode.DocumentSymbol(e.name, e.detail, kind, fullRange, selRange);
    });
}

const WIZARD_BACK = Symbol("WIZARD_BACK");
const WIZARD_CANCEL = Symbol("WIZARD_CANCEL");

/**
 * Show a QuickPick step with native VS Code Back button (`<-`) and step counter.
 */
function pickStep(vscode, opts) {
    return new Promise((resolve) => {
        const qp = vscode.window.createQuickPick();
        qp.title = opts.title;
        qp.placeholder = opts.placeholder || "";
        qp.canSelectMany = Boolean(opts.canPickMany);
        if (opts.step && opts.totalSteps) {
            qp.step = opts.step;
            qp.totalSteps = opts.totalSteps;
        }
        qp.buttons = opts.showBack ? [vscode.QuickInputButtons.Back] : [];
        qp.items = opts.items;

        if (opts.canPickMany && Array.isArray(opts.selectedKeys)) {
            const keySet = new Set(opts.selectedKeys);
            qp.selectedItems = opts.items.filter((it) => it.key && keySet.has(it.key));
        } else if (!opts.canPickMany && opts.activePredicate) {
            const active = opts.items.find(opts.activePredicate);
            if (active) {
                qp.activeItems = [active];
            }
        }

        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            qp.hide();
            resolve(val);
        };

        qp.onDidTriggerButton((btn) => {
            if (btn === vscode.QuickInputButtons.Back) {
                finish(WIZARD_BACK);
            }
        });

        qp.onDidAccept(() => {
            if (opts.canPickMany) {
                finish(qp.selectedItems.slice());
                return;
            }
            const picked = qp.selectedItems[0] || qp.activeItems[0];
            if (!picked || picked.action === "preview") {
                return;
            }
            finish(picked);
        });

        qp.onDidHide(() => {
            if (!settled) {
                settled = true;
                resolve(WIZARD_CANCEL);
            }
            qp.dispose();
        });

        qp.show();
    });
}

/**
 * Show an InputBox step with native VS Code Back button (`<-`), preserved value, and live validation.
 */
function inputStep(vscode, opts) {
    return new Promise((resolve) => {
        const ib = vscode.window.createInputBox();
        ib.title = opts.title;
        ib.prompt = opts.prompt || "";
        ib.placeholder = opts.placeholder || "";
        ib.value = opts.value || "";
        if (opts.step && opts.totalSteps) {
            ib.step = opts.step;
            ib.totalSteps = opts.totalSteps;
        }
        ib.buttons = opts.showBack ? [vscode.QuickInputButtons.Back] : [];

        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            ib.hide();
            resolve(val);
        };

        ib.onDidChangeValue((val) => {
            ib.validationMessage = opts.validate ? (opts.validate(val) || "") : "";
        });

        ib.onDidTriggerButton((btn) => {
            if (btn === vscode.QuickInputButtons.Back) {
                finish(WIZARD_BACK);
            }
        });

        ib.onDidAccept(() => {
            const err = opts.validate ? opts.validate(ib.value) : null;
            if (err) {
                ib.validationMessage = err;
                return;
            }
            finish(ib.value);
        });

        ib.onDidHide(() => {
            if (!settled) {
                settled = true;
                resolve(WIZARD_CANCEL);
            }
            ib.dispose();
        });

        ib.show();
    });
}

/**
 * Interactive multi-step Command Palette wizard (`BF1942: New...`) with Back/Forward navigation,
 * preserved selections, and a full file preview before writing anything to disk.
 */
async function runScaffoldWizard(vscode, options = {}) {
    const activeEditor = vscode.window.activeTextEditor;
    const activeFile = activeEditor && activeEditor.document && activeEditor.document.uri.scheme === "file"
        ? activeEditor.document.uri.fsPath
        : null;
    const wsRoot = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
        ? vscode.workspace.workspaceFolders[0].uri.fsPath
        : null;

    const initialCtx = scaffold.detectBfContext(activeFile || wsRoot);
    const ctxBadge = initialCtx.kind === "level"
        ? `Level detected: ${initialCtx.levelName}`
        : initialCtx.kind === "mod"
            ? "Mod Objects tree detected"
            : "Standalone folder";

    const blueprintItems = [
        {
            label: "Mod Skeleton (Unpacked Dev Workspace)",
            description: "Mods/<MyMod>/Init.con + canonical BF1942_r.exe dev folders + optional starter map",
            value: "mod"
        },
        {
            label: "Vehicle",
            description: "PlayerControlObject + LodObject + Engine/Physics + Geometries + Network",
            value: "vehicle"
        },
        {
            label: "Static Object / Building",
            description: "SimpleObject + StandardMesh (Objects.con, Geometries.con)",
            value: "static"
        },
        {
            label: "HandWeapon",
            description: "HandFireArms + Projectile + Geometry (Objects.con, Geometries.con)",
            value: "weapon"
        },
        {
            label: "Visual / Particle Effect",
            description: "EffectBundle + Emitter + SpriteParticle (Effects.con)",
            value: "effect"
        },
        {
            label: "Sound Script Set (.ssc)",
            description: "4-file HIGH / MEDIUM / LOW .ssc LOD bundle",
            value: "sound"
        }
    ];

    const subtypeItems = [
        { label: "Land Car / Jeep", description: "c_ETCar with steering RotationalBundles and wheel Springs", value: "land" },
        { label: "Tank / Tracked", description: "c_ETTank with heavier armor and mass", value: "tank" },
        { label: "Aircraft", description: "c_ETPlane with aerodynamic Wing", value: "air" },
        { label: "Boat / Ship", description: "c_ETShip with FloatingBundle buoyancy points", value: "sea" },
        { label: "Level Override (existing vehicle)", description: "Minimal ObjectTemplate.active override (no Geometries/Physics/Network)", value: "override" }
    ];

    const startBlueprint = options && options.initialBlueprint === "mod" ? "mod" : "vehicle";
    const state = {
        blueprint: startBlueprint,
        blueprintLabel: startBlueprint === "mod" ? "Mod Skeleton" : "Vehicle",
        vehicleSubtype: "land",
        name: "",
        addons: { weapons: false, sounds: false, effects: false, ai: false },
        modOptions: { parentMod: "", version: "0.1", description: "", starterMap: "" },
        parentDir: null,
        finalCtx: null,
        levelEmbedded: false,
        loaderStyle: "dice",
        hubPath: null,
        initWired: true
    };

    const getAddonOptions = (bp) => {
        if (bp === "vehicle") {
            return [
                { label: "Weapons.con", description: "Mounted FireArms + Projectile template", key: "weapons" },
                { label: "Sounds/ (High/Mid/Low .ssc)", description: "4-file engine sound script LOD set", key: "sounds" },
                { label: "Effects.con", description: "Wreck / debris EffectBundle + Emitter + SpriteParticle", key: "effects" },
                { label: "AI/Objects.con", description: "Bot aiTemplate and Mobile/Physical/Unit plugins", key: "ai" }
            ];
        }
        if (bp === "static") {
            return [{ label: "AI/Objects.con", description: "Bot ITCover aiTemplate plugin", key: "ai" }];
        }
        if (bp === "weapon") {
            return [
                { label: "Sounds/ (High/Mid/Low .ssc)", description: "4-file weapon sound script LOD set", key: "sounds" },
                { label: "AI/Objects.con", description: "Bot Armament aiTemplate plugin", key: "ai" }
            ];
        }
        if (bp === "effect") {
            return [{ label: "Sounds/ (High/Mid/Low .ssc)", description: "4-file effect sound script LOD set", key: "sounds" }];
        }
        return [];
    };

    const computeTotalSteps = () => {
        if (state.blueprint === "mod") {
            // [blueprint] + name + modCascade + modStarterMap + destination + review
            return (options && options.initialBlueprint === "mod") ? 5 : 6;
        }
        // blueprint + [subtype] + name + [addons] + destination + [targetMode] + review
        let total = 4; // blueprint, name, destination, review
        if (state.blueprint === "vehicle") total++;
        if (getAddonOptions(state.blueprint).length > 0) total++;
        const ctxKind = state.finalCtx ? state.finalCtx.kind : initialCtx.kind;
        if (state.blueprint !== "sound" && ctxKind === "standalone") total++;
        return total;
    };

    const stepStack = (options && options.initialBlueprint === "mod") ? ["name"] : ["blueprint"];
    let confirmedPlan = null;
    let wireHub = false;

    while (stepStack.length > 0) {
        const current = stepStack[stepStack.length - 1];
        const stepNum = stepStack.length;
        const totalSteps = Math.max(stepNum, computeTotalSteps());

        if (current === "blueprint") {
            const pick = await pickStep(vscode, {
                title: `BF1942: New... (${ctxBadge})`,
                placeholder: "Choose a BF1942 blueprint to scaffold",
                items: blueprintItems,
                showBack: false,
                step: stepNum,
                totalSteps,
                activePredicate: (it) => it.value === state.blueprint
            });
            if (pick === WIZARD_CANCEL || pick === WIZARD_BACK) {
                return;
            }
            if (pick.value !== state.blueprint) {
                state.blueprint = pick.value;
                state.blueprintLabel = pick.label;
                state.addons = { weapons: false, sounds: false, effects: false, ai: false };
                state.modOptions = { parentMod: "", version: "0.1", description: "", starterMap: "" };
                state.parentDir = null;
                state.finalCtx = null;
            }
            stepStack.push(state.blueprint === "vehicle" ? "subtype" : "name");
            continue;
        }

        if (current === "subtype") {
            const pick = await pickStep(vscode, {
                title: "BF1942: New Vehicle — Subtype",
                placeholder: "Select vehicle category (click <- to go back)",
                items: subtypeItems,
                showBack: true,
                step: stepNum,
                totalSteps,
                activePredicate: (it) => it.value === state.vehicleSubtype
            });
            if (pick === WIZARD_CANCEL) return;
            if (pick === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }
            state.vehicleSubtype = pick.value;
            stepStack.push("name");
            continue;
        }

        if (current === "name") {
            const defaultPlaceholder = state.blueprint === "mod"
                ? "MyMod"
                : state.blueprint === "effect"
                    ? "e_MyEffect"
                    : state.blueprint === "sound"
                        ? "MyVehicleEngine"
                        : state.blueprint === "weapon"
                            ? "MyRifle"
                            : state.blueprint === "static"
                                ? "MyBuilding"
                                : "MyVehicle";

            const val = await inputStep(vscode, {
                title: `BF1942: New ${state.blueprintLabel} — Name`,
                prompt: state.blueprint === "mod"
                    ? "Enter the mod folder & game identifier (e.g. MyMod — letters, digits, underscores, hyphens; no spaces)"
                    : "Enter the BF1942 template / folder name (letters, digits, underscores, hyphens; no spaces)",
                placeholder: defaultPlaceholder,
                value: state.name,
                showBack: stepStack.length > 1,
                step: stepNum,
                totalSteps,
                validate: (v) => state.blueprint === "mod" ? scaffold.validateModName(v) : scaffold.validateTemplateName(v)
            });
            if (val === WIZARD_CANCEL) return;
            if (val === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }
            state.name = val.trim();
            if (state.blueprint === "mod") {
                stepStack.push("modCascade");
            } else {
                stepStack.push(getAddonOptions(state.blueprint).length > 0 ? "addons" : "destination");
            }
            continue;
        }

        if (current === "modCascade") {
            const cascadeItems = [
                {
                    label: "Standard Cascade over Vanilla BF1942 (Recommended)",
                    description: `Mods/${state.name}/ -> Mods/bf1942/`,
                    mode: "base"
                },
                {
                    label: "Sub-Mod Cascade over a Parent Mod",
                    description: `Mods/${state.name}/ -> Mods/<ParentMod>/ -> Mods/bf1942/`,
                    mode: "submod"
                }
            ];
            const pick = await pickStep(vscode, {
                title: `BF1942: New Mod '${state.name}' — Search-Path Cascade`,
                placeholder: "Choose which mod(s) this mod inherits from",
                items: cascadeItems,
                showBack: true,
                step: stepNum,
                totalSteps,
                activePredicate: (it) => it.mode === (state.modOptions.parentMod ? "submod" : "base")
            });
            if (pick === WIZARD_CANCEL) return;
            if (pick === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }
            if (pick.mode === "submod") {
                const parentVal = await inputStep(vscode, {
                    title: `BF1942: New Mod '${state.name}' — Parent Mod`,
                    prompt: "Enter the parent mod folder name under Mods/ (e.g. XPack1, DesertCombat, GCMOD)",
                    placeholder: "XPack1",
                    value: state.modOptions.parentMod,
                    showBack: true,
                    step: stepNum,
                    totalSteps,
                    validate: (v) => scaffold.validateModName(v)
                });
                if (parentVal === WIZARD_CANCEL) return;
                if (parentVal === WIZARD_BACK) continue;
                state.modOptions.parentMod = parentVal.trim();
            } else {
                state.modOptions.parentMod = "";
            }
            stepStack.push("modStarterMap");
            continue;
        }

        if (current === "modStarterMap") {
            const mapItems = [
                {
                    label: "Minimal Mod Root (No Starter Map)",
                    description: "Creates Mods/<Mod>/Init.con, README.md, and canonical dev folders",
                    mode: "none"
                },
                {
                    label: "Include Starter Map Skeleton...",
                    description: "Adds bf1942/levels/<Map>/ with valid Init.con, Menu/Init.con & ENVMAP_G_.rcm",
                    mode: "map"
                }
            ];
            const pick = await pickStep(vscode, {
                title: `BF1942: New Mod '${state.name}' — Starter Map`,
                placeholder: "Optionally generate a starter unpacked level skeleton",
                items: mapItems,
                showBack: true,
                step: stepNum,
                totalSteps,
                activePredicate: (it) => it.mode === (state.modOptions.starterMap ? "map" : "none")
            });
            if (pick === WIZARD_CANCEL) return;
            if (pick === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }
            if (pick.mode === "map") {
                const mapVal = await inputStep(vscode, {
                    title: `BF1942: New Mod '${state.name}' — Starter Map Name`,
                    prompt: "Enter starter level folder name (no spaces; e.g. TestArena)",
                    placeholder: "TestArena",
                    value: state.modOptions.starterMap || "TestArena",
                    showBack: true,
                    step: stepNum,
                    totalSteps,
                    validate: (v) => scaffold.validateTemplateName(v)
                });
                if (mapVal === WIZARD_CANCEL) return;
                if (mapVal === WIZARD_BACK) continue;
                state.modOptions.starterMap = mapVal.trim();
            } else {
                state.modOptions.starterMap = "";
            }
            stepStack.push("destination");
            continue;
        }

        if (current === "addons") {
            const addonOptions = getAddonOptions(state.blueprint);
            const selectedKeys = Object.keys(state.addons).filter((k) => state.addons[k]);
            const picked = await pickStep(vscode, {
                title: `BF1942: New ${state.name} — Optional Files`,
                placeholder: "Check optional add-ons (click or Space), then press Enter or OK",
                items: addonOptions,
                canPickMany: true,
                selectedKeys,
                showBack: true,
                step: stepNum,
                totalSteps
            });
            if (picked === WIZARD_CANCEL) return;
            if (picked === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }
            state.addons = { weapons: false, sounds: false, effects: false, ai: false };
            for (const item of picked) {
                state.addons[item.key] = true;
            }
            stepStack.push("destination");
            continue;
        }

        if (current === "destination") {
            const suggestedParent = state.blueprint === "mod"
                ? (wsRoot && !scaffold.isProtectedInstallPath(wsRoot) ? path.dirname(wsRoot) : null)
                : scaffold.resolveDefaultParentDir(initialCtx, state.blueprint, state.vehicleSubtype);
            const destItems = [];
            if (state.parentDir && state.parentDir !== suggestedParent) {
                const customPreview = state.blueprint === "sound"
                    ? state.parentDir
                    : path.join(state.parentDir, state.name);
                destItems.push({
                    label: "$(folder-opened) Keep previously chosen folder",
                    description: customPreview,
                    choice: "keep"
                });
            }
            if (suggestedParent) {
                const previewDest = state.blueprint === "sound"
                    ? suggestedParent
                    : path.join(suggestedParent, state.name);
                destItems.push({
                    label: state.blueprint === "mod" ? "$(folder) Create sibling dev folder" : "$(folder) Use detected folder",
                    description: previewDest,
                    detail: state.blueprint === "mod" ? "Writable folder outside Program Files" : ctxBadge,
                    choice: "suggested"
                });
            }
            destItems.push({
                label: "$(folder-library) Choose folder...",
                description: state.blueprint === "mod"
                    ? "Browse for any writable parent directory (never Program Files)"
                    : "Browse for a custom parent directory",
                choice: "browse"
            });

            const pick = await pickStep(vscode, {
                title: `BF1942: New ${state.name} — Destination`,
                placeholder: "Confirm where the new files will be created (click <- to go back)",
                items: destItems,
                showBack: true,
                step: stepNum,
                totalSteps
            });
            if (pick === WIZARD_CANCEL) return;
            if (pick === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }

            let chosenParent = state.parentDir;
            if (pick.choice === "suggested") {
                chosenParent = suggestedParent;
            } else if (pick.choice === "browse") {
                const defaultDir = state.parentDir || suggestedParent;
                const pickedUris = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    defaultUri: defaultDir && fs.existsSync(defaultDir) ? vscode.Uri.file(defaultDir) : undefined,
                    openLabel: "Select Parent Folder"
                });
                if (!pickedUris || pickedUris.length === 0) {
                    // Stay on Destination step if user closed the folder picker
                    continue;
                }
                chosenParent = pickedUris[0].fsPath;
            }

            if (state.blueprint === "mod") {
                const protMsg = scaffold.isProtectedInstallPath(path.join(chosenParent, state.name));
                if (protMsg) {
                    vscode.window.showWarningMessage(`BF1942: ${protMsg}`);
                    continue;
                }
                state.parentDir = chosenParent;
                state.finalCtx = { kind: "mod" };
                state.levelEmbedded = false;
                state.hubPath = null;
                state.initWired = true;
                stepStack.push("review");
                continue;
            }

            state.parentDir = chosenParent;
            const finalCtx = scaffold.detectBfContext(state.parentDir);
            state.finalCtx = finalCtx;

            if (state.blueprint === "sound") {
                state.levelEmbedded = false;
                state.hubPath = null;
                state.initWired = true;
                stepStack.push("review");
            } else if (finalCtx.kind === "level") {
                state.levelEmbedded = true;
                state.loaderStyle = finalCtx.loaderStyle;
                state.hubPath = finalCtx.hubPath;
                state.initWired = finalCtx.initWired;
                stepStack.push("review");
            } else if (finalCtx.kind === "mod") {
                state.levelEmbedded = false;
                state.hubPath = null;
                state.initWired = true;
                stepStack.push("review");
            } else {
                state.hubPath = null;
                state.initWired = true;
                stepStack.push("targetMode");
            }
            continue;
        }

        if (current === "targetMode") {
            const targetItems = [
                {
                    label: "Mod Object (Objects.rfa)",
                    description: "Auto-loaded by engine — no loader .con file",
                    key: "mod",
                    levelEmbedded: false,
                    loaderStyle: "dice"
                },
                {
                    label: `Map-Embedded Object (DICE vanilla style: ${state.name}.con)`,
                    description: `Generates ${state.name}.con calling subfiles`,
                    key: "dice",
                    levelEmbedded: true,
                    loaderStyle: "dice"
                },
                {
                    label: "Map-Embedded Object (Community style: run.con)",
                    description: "Generates run.con calling subfiles",
                    key: "run",
                    levelEmbedded: true,
                    loaderStyle: "run"
                }
            ];
            const prevKey = !state.levelEmbedded ? "mod" : state.loaderStyle;
            const pick = await pickStep(vscode, {
                title: `BF1942: New ${state.name} — Mod vs Map Target`,
                placeholder: "No Level or Mod root detected — choose how BF1942 will load this object",
                items: targetItems,
                showBack: true,
                step: stepNum,
                totalSteps,
                activePredicate: (it) => it.key === prevKey
            });
            if (pick === WIZARD_CANCEL) return;
            if (pick === WIZARD_BACK) {
                stepStack.pop();
                continue;
            }
            state.levelEmbedded = pick.levelEmbedded;
            state.loaderStyle = pick.loaderStyle;
            stepStack.push("review");
            continue;
        }

        if (current === "review") {
            const plan = scaffold.buildScaffoldPlan({
                blueprintKind: state.blueprint,
                name: state.name,
                parentDir: state.parentDir,
                vehicleSubtype: state.vehicleSubtype,
                addons: state.addons,
                modOptions: state.modOptions,
                levelEmbedded: state.levelEmbedded,
                loaderStyle: state.loaderStyle,
                hubPath: state.hubPath,
                initWired: state.initWired
            });

            const filePreviewItems = plan.files.map((f) => {
                const dest = path.join(plan.targetDir, f.relPath);
                const exists = fs.existsSync(dest);
                return {
                    label: `${exists ? "$(warning)" : "$(file)"} ${f.relPath}`,
                    description: exists ? "ALREADY EXISTS (will abort)" : "new file",
                    action: "preview"
                };
            });

            const reviewItems = [];
            if (plan.hubUpdate) {
                const hubBase = path.basename(plan.hubUpdate.filePath);
                reviewItems.push(
                    {
                        label: `$(check) Create ${plan.files.length} file(s) & wire into ${hubBase}`,
                        description: `Appends "${plan.hubUpdate.lineToAdd}"`,
                        detail: plan.targetDir,
                        action: "create",
                        wireHub: true
                    },
                    {
                        label: `$(new-file) Create ${plan.files.length} file(s) only`,
                        description: `Do not modify ${hubBase}`,
                        detail: plan.targetDir,
                        action: "create",
                        wireHub: false
                    }
                );
            } else {
                reviewItems.push({
                    label: `$(check) Create ${plan.files.length} file(s)`,
                    description: "Confirm and write files",
                    detail: plan.targetDir,
                    action: "create",
                    wireHub: false
                });
            }
            reviewItems.push({
                label: "$(arrow-left) Back",
                description: "Go back to edit previous choices",
                action: "back"
            });
            reviewItems.push({
                label: "$(close) Cancel",
                description: "Exit without writing any files",
                action: "cancel"
            });
            reviewItems.push({
                label: "Files to be created",
                kind: vscode.QuickPickItemKind.Separator
            });
            reviewItems.push(...filePreviewItems);
            if (Array.isArray(plan.dirs) && plan.dirs.length > 0) {
                reviewItems.push({
                    label: `Folders to be created (${plan.dirs.length})`,
                    kind: vscode.QuickPickItemKind.Separator
                });
                for (const d of plan.dirs) {
                    reviewItems.push({
                        label: `$(folder) ${d}/`,
                        description: "directory",
                        action: "preview"
                    });
                }
            }
            if (plan.hubUpdate) {
                reviewItems.push({
                    label: "Optional level hub edit",
                    kind: vscode.QuickPickItemKind.Separator
                });
                reviewItems.push({
                    label: `$(edit) ${path.basename(plan.hubUpdate.filePath)}`,
                    description: `+ ${plan.hubUpdate.lineToAdd} (${plan.hubUpdate.exists ? "append" : "new file"})`,
                    action: "preview"
                });
            }

            const pick = await pickStep(vscode, {
                title: `BF1942: Review — ${plan.files.length} file(s) for ${state.name}`,
                placeholder: "Review the exact files below, click <- to change earlier steps, or confirm",
                items: reviewItems,
                showBack: true,
                step: stepNum,
                totalSteps
            });
            if (pick === WIZARD_CANCEL || pick.action === "cancel") {
                return;
            }
            if (pick === WIZARD_BACK || pick.action === "back") {
                stepStack.pop();
                continue;
            }
            confirmedPlan = plan;
            wireHub = Boolean(pick.wireHub);
            break;
        }
    }

    if (!confirmedPlan) {
        return;
    }

    const plan = confirmedPlan;
    const cleanName = state.name;
    const finalCtx = state.finalCtx || initialCtx;

    const result = scaffold.applyScaffoldPlan(plan, { wireHub });
    if (!result.ok) {
        const firstConflict = path.relative(plan.targetDir, result.conflicts[0]) || result.conflicts[0];
        vscode.window.showErrorMessage(
            `BF1942 Scaffold aborted — file already exists: ${firstConflict} in ${plan.targetDir}. No files were overwritten.`
        );
        return;
    }

    // Open the primary generated file right away
    try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(plan.primaryFile));
        await vscode.window.showTextDocument(doc);
    } catch (_err) {
        // Non-fatal if editor fails to open
    }

    const hubNote = result.hubUpdated && plan.hubUpdate
        ? ` and wired into ${path.basename(plan.hubUpdate.filePath)}`
        : "";
    if (state.blueprint === "mod") {
        const pickAction = await vscode.window.showInformationMessage(
            `BF1942: Created Mod Skeleton '${cleanName}' (${result.createdFiles.length} file(s), ${(result.createdDirs || []).length} folder(s)).`,
            "Open Folder in New Window",
            "Reveal in Explorer"
        );
        if (pickAction === "Open Folder in New Window") {
            await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(plan.targetDir), true);
        } else if (pickAction === "Reveal in Explorer") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(plan.primaryFile));
        }
        return;
    }

    vscode.window.showInformationMessage(
        `BF1942: Created ${result.createdFiles.length} file(s) for '${cleanName}'${hubNote}.`
    );

    if (plan.warnings.length > 0 && finalCtx.initPath) {
        const action = await vscode.window.showWarningMessage(plan.warnings[0], "Open Init.con");
        if (action === "Open Init.con") {
            const initDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(finalCtx.initPath));
            await vscode.window.showTextDocument(initDoc);
        }
    }
}

/**
 * VS Code extension activation entrypoint.
 */
function activate(context) {
    const vscode = require("vscode");
    const docs = loadDocs(context.extensionPath);
    const conSnippets = loadConSnippets(context.extensionPath);
    const vfsCtrl = vfsIntegration.createVfsController(vscode, context);
    rfaInspector.registerRfaInspector(vscode, context, vfsCtrl);
    const packerHooks = rfaPacker.registerRfaPacker(vscode, context, vfsCtrl);
    vfsCtrl.attachPackerHooks(packerHooks);
    debugRunner.registerDebugRunner(vscode, context, vfsCtrl);
    sidebarToolbar.registerSidebarToolbar(vscode, context, vfsCtrl);
    modExplorer.registerModExplorer(vscode, context, vfsCtrl, {
        extractConOutline,
        extractSscOutline,
        extractRsOutline
    });
    const openWalkthroughCmd = vscode.commands.registerCommand("bf1942.openWalkthrough", async () => {
        try {
            await vscode.commands.executeCommand(
                "workbench.action.openWalkthrough",
                "local-dev.bf1942-toolkit#bf1942.gettingStarted",
                false
            );
        } catch (_err) {
            vscode.window.showInformationMessage(
                "BF1942 Toolkit: Use the Quick Actions bar in the BF1942 sidebar or click the bottom-left status bar pill to configure paths, validate your mod, browse symbols, or open Material Matrix."
            );
        }
    });
    context.subscriptions.push(openWalkthroughCmd);

    // --- .con / .inc providers ---
    const conHover = vscode.languages.registerHoverProvider("bf1942", {
        async provideHover(document, position) {
            const lines = [];
            for (let i = 0; i <= position.line; i++) {
                lines.push(document.lineAt(i).text);
            }
            const activeCtx = findActiveTemplateContext(lines, position.line, vfsCtrl.lookupExternalType);
            const hit = resolveConHover(docs, document.lineAt(position.line).text, position.character, activeCtx);
            if (hit) {
                return new vscode.Hover(
                    new vscode.MarkdownString(hit.markdown),
                    new vscode.Range(position.line, hit.start, position.line, hit.end)
                );
            }
            const extHit = await vfsCtrl.getExternalHover(document.lineAt(position.line).text, position.character);
            if (extHit) {
                const md = new vscode.MarkdownString(extHit.markdown);
                if (extHit.trusted) {
                    md.isTrusted = true;
                    md.supportThemeIcons = true;
                }
                if (extHit.supportHtml) md.supportHtml = true;
                const rng = (typeof extHit.start === "number" && typeof extHit.end === "number")
                    ? new vscode.Range(position.line, extHit.start, position.line, extHit.end)
                    : undefined;
                return new vscode.Hover(md, rng);
            }
            return null;
        }
    });

    const conCompletion = vscode.languages.registerCompletionItemProvider(
        "bf1942",
        {
            provideCompletionItems(document, position) {
                const fullLine = document.lineAt(position.line).text;
                const linePrefix = fullLine.slice(0, position.character);
                const lines = [];
                for (let i = 0; i <= position.line; i++) {
                    lines.push(document.lineAt(i).text);
                }
                const allLines = lines.slice();
                for (let i = position.line + 1; i < document.lineCount; i++) {
                    allLines.push(document.lineAt(i).text);
                }
                const activeCtx = findActiveTemplateContext(lines, position.line, vfsCtrl.lookupExternalType);
                const rawItems = resolveConCompletions(docs, linePrefix, activeCtx, conSnippets);
                const extRes = vfsCtrl.getExternalCompletions(linePrefix, allLines);
                const extItems = Array.isArray(extRes) ? extRes : (extRes && Array.isArray(extRes.items) ? extRes.items : []);
                const isIncomplete = Boolean(extRes && extRes.isIncomplete);
                const items = toVsCodeCompletionItems(vscode, rawItems.concat(extItems));

                // If completing a Class.property when a space already follows the word, avoid inserting a double space
                const dotPrefix = /^\s*[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z0-9_]*$/.exec(linePrefix);
                if (dotPrefix) {
                    let wordEnd = position.character;
                    while (wordEnd < fullLine.length && /[A-Za-z0-9_]/.test(fullLine[wordEnd])) {
                        wordEnd++;
                    }
                    if (fullLine[wordEnd] === " ") {
                        for (const ci of items) {
                            if (typeof ci.insertText === "string" && ci.insertText.endsWith(" ")) {
                                ci.insertText = ci.insertText.slice(0, -1);
                            }
                        }
                    }
                }

                // If completing an argument value in place (e.g. cursor inside BMInvSourceAlpha),
                // replace the full existing token cleanly on selection.
                const argPrefix = /^(\s*[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\s+)([^\s]*)$/.exec(linePrefix);
                if (argPrefix) {
                    const tokStart = argPrefix[1].length;
                    let tokEnd = position.character;
                    while (tokEnd < fullLine.length && !/\s/.test(fullLine[tokEnd])) {
                        tokEnd++;
                    }
                    const replaceRange = new vscode.Range(position.line, tokStart, position.line, tokEnd);
                    for (const ci of items) {
                        ci.range = replaceRange;
                    }
                }
                return isIncomplete ? new vscode.CompletionList(items, true) : items;
            }
        },
        ".", " ", "/"
    );

    const conSignatureHelp = vscode.languages.registerSignatureHelpProvider(
        "bf1942",
        {
            provideSignatureHelp(document, position) {
                const res = resolveConSignatureHelp(docs, document.lineAt(position.line).text, position.character);
                if (!res) return null;
                const sig = new vscode.SignatureInformation(res.label, new vscode.MarkdownString(res.documentation));
                sig.parameters = res.parameters.map(
                    (p) => new vscode.ParameterInformation(p.label, new vscode.MarkdownString(p.documentation))
                );
                const help = new vscode.SignatureHelp();
                help.signatures = [sig];
                help.activeSignature = 0;
                help.activeParameter = res.activeParameter;
                return help;
            }
        },
        " "
    );

    const conFolding = vscode.languages.registerFoldingRangeProvider("bf1942", {
        provideFoldingRanges(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return extractConFoldingRanges(lines).map((r) => new vscode.FoldingRange(
                r.start,
                r.end,
                r.kind === "Comment" ? vscode.FoldingRangeKind.Comment : vscode.FoldingRangeKind.Region
            ));
        }
    });

    const conDefinition = vscode.languages.registerDefinitionProvider("bf1942", {
        provideDefinition(document, position) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            const results = [];
            const seenKeys = new Set();

            const sameHit = findConSameFileDefinition(lines, position.line, position.character);
            if (sameHit) {
                const loc = new vscode.Location(
                    document.uri,
                    new vscode.Range(sameHit.line, sameHit.start, sameHit.line, sameHit.end)
                );
                seenKeys.add(`${document.uri.toString()}::${sameHit.line}`);
                results.push(loc);
            }

            const docRef = { uri: document.uri, _cursorLine: position.line + 1 };
            const extLocs = vfsCtrl.getExternalDefinitions(
                document.lineAt(position.line).text,
                position.character,
                docRef
            );
            for (const loc of extLocs) {
                const k = `${loc.uri.toString()}::${loc.range.start.line}`;
                if (!seenKeys.has(k)) {
                    seenKeys.add(k);
                    results.push(loc);
                }
            }

            if (results.length === 0 && document.uri.scheme === "file") {
                const sibHit = findConSiblingDefinition(
                    document.uri.fsPath,
                    document.lineAt(position.line).text,
                    position.character
                );
                if (sibHit) {
                    return new vscode.Location(
                        vscode.Uri.file(sibHit.fsPath),
                        new vscode.Range(sibHit.line, sibHit.start, sibHit.line, sibHit.end)
                    );
                }
            }

            if (results.length === 0) return null;
            return results.length === 1 ? results[0] : results;
        }
    });

    const conReferences = vscode.languages.registerReferenceProvider("bf1942", {
        provideReferences(document, position, refContext) {
            return vfsCtrl.getExternalReferences(
                document.lineAt(position.line).text,
                position.character,
                Boolean(refContext && refContext.includeDeclaration)
            );
        }
    });

    const conOutline = vscode.languages.registerDocumentSymbolProvider("bf1942", {
        provideDocumentSymbols(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return toVsCodeSymbols(vscode, document, extractConOutline(lines));
        }
    });

    const conColors = vscode.languages.registerColorProvider("bf1942", {
        provideDocumentColors(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return extractConColors(docs, lines).map((c) => new vscode.ColorInformation(
                new vscode.Range(c.line, c.start, c.line, c.end),
                new vscode.Color(c.r, c.g, c.b, c.a)
            ));
        },
        provideColorPresentations(color, context) {
            const lineText = context.document.lineAt(context.range.start.line).text;
            let format = "rgbSlash";
            if (/^\s*ObjectTemplate\.(?:colorRGBAOverTime|(?:set)?(?:CoronaColor|FlareColor))\b/i.test(lineText)) {
                format = "rgba255";
            } else if (/^\s*Terrain\.shadowAmbient\b/i.test(lineText)) {
                format = "rgb255";
            }
            const label = formatColorValue(format, color.red, color.green, color.blue, color.alpha);
            return [new vscode.ColorPresentation(label)];
        }
    });

    const conLinks = vscode.languages.registerDocumentLinkProvider("bf1942", {
        async provideDocumentLinks(document, token) {
            const isFile = document.uri.scheme === "file";
            const isRfa = document.uri.scheme === vfsIntegration.RFA_URI_SCHEME;
            if (!isFile && !isRfa) return [];
            if (typeof vfsCtrl.ensureSymbolsForDocument === "function") {
                await vfsCtrl.ensureSymbolsForDocument(document, token);
                if (token && token.isCancellationRequested) return [];
            }
            const wsFolder = isFile ? vscode.workspace.getWorkspaceFolder(document.uri) : null;
            const wsRoot = wsFolder ? wsFolder.uri.fsPath : null;
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            const resolver = (rawTok, allowCon) => vfsCtrl.resolveVfsLinkUri(document, rawTok, allowCon);
            const links = extractConFileLinks(lines, isFile ? document.uri.fsPath : null, wsRoot, resolver).map((lk) => {
                const link = new vscode.DocumentLink(
                    new vscode.Range(lk.line, lk.start, lk.line, lk.end),
                    lk.targetUri || vscode.Uri.file(lk.targetPath)
                );
                link.tooltip = lk.tooltip;
                return link;
            });
            const usedLines = new Map();
            const recordRange = (lineIdx, s, e) => {
                if (!usedLines.has(lineIdx)) usedLines.set(lineIdx, []);
                usedLines.get(lineIdx).push([s, e]);
            };
            const overlapsExisting = (lineIdx, s, e) => {
                const spans = usedLines.get(lineIdx);
                if (!spans) return false;
                return spans.some(([a, b]) => s < b && e > a);
            };
            for (const lk of links) {
                recordRange(lk.range.start.line, lk.range.start.character, lk.range.end.character);
            }
            const folderLinkFn = typeof vfsCtrl.resolveVfsFolderLink === "function"
                ? (doc, ln) => vfsCtrl.resolveVfsFolderLink(doc, ln)
                : (typeof vfsCtrl.resolveAlternativePathLink === "function"
                    ? (doc, ln) => vfsCtrl.resolveAlternativePathLink(doc, ln)
                    : null);
            if (folderLinkFn) {
                for (let i = 0; i < lines.length; i++) {
                    if (!/(?:alternativePath|texBaseName|billboardPath|addModPath|addRuntimeDirectory|addMergeDirectory|addPathOverload)/i.test(lines[i])) continue;
                    const fl = folderLinkFn(document, lines[i]);
                    if (fl && !overlapsExisting(i, fl.start, fl.end)) {
                        const link = new vscode.DocumentLink(
                            new vscode.Range(i, fl.start, i, fl.end),
                            fl.targetUri
                        );
                        link.tooltip = fl.tooltip;
                        links.push(link);
                        recordRange(i, fl.start, fl.end);
                    }
                }
            }
            if (typeof vfsCtrl.resolveConAssetLink === "function") {
                for (let i = 0; i < lines.length; i++) {
                    const al = vfsCtrl.resolveConAssetLink(document, lines[i]);
                    if (al && !overlapsExisting(i, al.start, al.end)) {
                        const link = new vscode.DocumentLink(
                            new vscode.Range(i, al.start, i, al.end),
                            al.targetUri
                        );
                        link.tooltip = al.tooltip;
                        links.push(link);
                        recordRange(i, al.start, al.end);
                    }
                }
            }
            return links;
        }
    });

    // --- .ssc providers ---
    const sscDocs = loadSscDocs(context.extensionPath);
    const sscHover = vscode.languages.registerHoverProvider("bf1942-ssc", {
        async provideHover(document, position) {
            const lineText = document.lineAt(position.line).text;
            const hit = resolveSscHover(lineText, position.character, sscDocs);
            if (hit) {
                return new vscode.Hover(
                    new vscode.MarkdownString(hit.markdown),
                    new vscode.Range(position.line, hit.start, position.line, hit.end)
                );
            }
            if (typeof vfsCtrl.getSscExternalHover === "function") {
                const extHit = await vfsCtrl.getSscExternalHover(document, lineText, position.character);
                if (extHit && extHit.markdown) {
                    const md = new vscode.MarkdownString(extHit.markdown);
                    if (extHit.trusted) md.isTrusted = true;
                    if (extHit.supportHtml) md.supportHtml = true;
                    return new vscode.Hover(
                        md,
                        new vscode.Range(position.line, extHit.start, position.line, extHit.end)
                    );
                }
            }
            return null;
        }
    });

    const sscCompletion = vscode.languages.registerCompletionItemProvider(
        "bf1942-ssc",
        {
            provideCompletionItems(document, position) {
                const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
                return toVsCodeCompletionItems(vscode, resolveSscCompletions(linePrefix, sscDocs));
            }
        },
        " ", "#", "@"
    );

    const sscOutline = vscode.languages.registerDocumentSymbolProvider("bf1942-ssc", {
        provideDocumentSymbols(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return toVsCodeSymbols(vscode, document, extractSscOutline(lines));
        }
    });

    const sscFolding = vscode.languages.registerFoldingRangeProvider("bf1942-ssc", {
        provideFoldingRanges(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return extractSscFoldingRanges(lines).map((r) => new vscode.FoldingRange(
                r.start,
                r.end,
                vscode.FoldingRangeKind.Region
            ));
        }
    });

    const sscLinks = vscode.languages.registerDocumentLinkProvider("bf1942-ssc", {
        async provideDocumentLinks(document, token) {
            const isFile = document.uri.scheme === "file";
            const isRfa = document.uri.scheme === vfsIntegration.RFA_URI_SCHEME;
            if (!isFile && !isRfa) return [];
            if (typeof vfsCtrl.ensureSymbolsForDocument === "function") {
                await vfsCtrl.ensureSymbolsForDocument(document, token);
                if (token && token.isCancellationRequested) return [];
            }
            const wsFolder = isFile ? vscode.workspace.getWorkspaceFolder(document.uri) : null;
            const wsRoot = wsFolder ? wsFolder.uri.fsPath : null;
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            const resolver = (rawTok, allowCon) => vfsCtrl.resolveVfsLinkUri(document, rawTok, allowCon);
            const links = extractSscFileLinks(lines, isFile ? document.uri.fsPath : null, wsRoot, resolver).map((lk) => {
                const link = new vscode.DocumentLink(
                    new vscode.Range(lk.line, lk.start, lk.line, lk.end),
                    lk.targetUri || vscode.Uri.file(lk.targetPath)
                );
                link.tooltip = lk.tooltip;
                return link;
            });
            if (typeof vfsCtrl.resolveSscWavLink === "function") {
                for (let i = 0; i < lines.length; i++) {
                    if (!/^\s*load\s+/i.test(lines[i])) continue;
                    const wl = vfsCtrl.resolveSscWavLink(document, lines[i]);
                    if (wl) {
                        const link = new vscode.DocumentLink(
                            new vscode.Range(i, wl.start, i, wl.end),
                            wl.targetUri
                        );
                        link.tooltip = wl.tooltip;
                        links.push(link);
                    }
                }
            }
            return links;
        }
    });

    // --- .rs providers ---
    const rsHover = vscode.languages.registerHoverProvider("bf1942-rs", {
        async provideHover(document, position) {
            const lineText = document.lineAt(position.line).text;
            const hit = resolveRsHover(lineText, position.character);
            if (hit) {
                return new vscode.Hover(
                    new vscode.MarkdownString(hit.markdown),
                    new vscode.Range(position.line, hit.start, position.line, hit.end)
                );
            }
            if (typeof vfsCtrl.getRsExternalHover === "function") {
                const extHit = await vfsCtrl.getRsExternalHover(document, lineText, position.character);
                if (extHit && extHit.markdown) {
                    const md = new vscode.MarkdownString(extHit.markdown);
                    if (extHit.trusted) md.isTrusted = true;
                    if (extHit.supportHtml) md.supportHtml = true;
                    return new vscode.Hover(
                        md,
                        new vscode.Range(position.line, extHit.start, position.line, extHit.end)
                    );
                }
            }
            return null;
        }
    });

    // --- .rcm cubemap face texture hover provider (both file:// and bf1942-rfa://) ---
    const rcmHover = vscode.languages.registerHoverProvider(
        [
            { scheme: "file", pattern: "**/*.rcm" },
            { scheme: vfsIntegration.RFA_URI_SCHEME, pattern: "**/*.rcm" }
        ],
        {
            async provideHover(document, position) {
                if (typeof vfsCtrl.getRcmExternalHover !== "function") return null;
                const lineText = document.lineAt(position.line).text;
                const extHit = await vfsCtrl.getRcmExternalHover(document, lineText, position.character);
                if (extHit && extHit.markdown) {
                    const md = new vscode.MarkdownString(extHit.markdown);
                    if (extHit.trusted) md.isTrusted = true;
                    if (extHit.supportHtml) md.supportHtml = true;
                    return new vscode.Hover(
                        md,
                        new vscode.Range(position.line, extHit.start, position.line, extHit.end)
                    );
                }
                return null;
            }
        }
    );

    const rsCompletion = vscode.languages.registerCompletionItemProvider(
        "bf1942-rs",
        {
            provideCompletionItems(document, position) {
                const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
                return toVsCodeCompletionItems(vscode, resolveRsCompletions(linePrefix));
            }
        },
        " "
    );

    const rsOutline = vscode.languages.registerDocumentSymbolProvider("bf1942-rs", {
        provideDocumentSymbols(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return toVsCodeSymbols(vscode, document, extractRsOutline(lines));
        }
    });

    const rsColors = vscode.languages.registerColorProvider("bf1942-rs", {
        provideDocumentColors(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
            return extractRsColors(lines).map((c) => new vscode.ColorInformation(
                new vscode.Range(c.line, c.start, c.line, c.end),
                new vscode.Color(c.r, c.g, c.b, c.a)
            ));
        },
        provideColorPresentations(color) {
            const label = formatColorValue("rgbSpace", color.red, color.green, color.blue, color.alpha);
            return [new vscode.ColorPresentation(label)];
        }
    });

    const rsLinks = vscode.languages.registerDocumentLinkProvider("bf1942-rs", {
        async provideDocumentLinks(document, token) {
            const isFile = document.uri.scheme === "file";
            const isRfa = document.uri.scheme === vfsIntegration.RFA_URI_SCHEME;
            if (!isFile && !isRfa) return [];
            if (typeof vfsCtrl.ensureSymbolsForDocument === "function") {
                await vfsCtrl.ensureSymbolsForDocument(document, token);
                if (token && token.isCancellationRequested) return [];
            }
            if (typeof vfsCtrl.resolveRsTextureLink !== "function") return [];
            const links = [];
            for (let i = 0; i < document.lineCount; i++) {
                const text = document.lineAt(i).text;
                if (!/^\s*texture\s+/i.test(text)) continue;
                const tl = vfsCtrl.resolveRsTextureLink(document, text);
                if (tl) {
                    const link = new vscode.DocumentLink(
                        new vscode.Range(i, tl.start, i, tl.end),
                        tl.targetUri
                    );
                    link.tooltip = tl.tooltip;
                    links.push(link);
                }
            }
            return links;
        }
    });

    const rcmLinks = vscode.languages.registerDocumentLinkProvider(
        [
            { scheme: "file", pattern: "**/*.rcm" },
            { scheme: vfsIntegration.RFA_URI_SCHEME, pattern: "**/*.rcm" }
        ],
        {
            async provideDocumentLinks(document, token) {
                const isFile = document.uri.scheme === "file";
                const isRfa = document.uri.scheme === vfsIntegration.RFA_URI_SCHEME;
                if (!isFile && !isRfa) return [];
                if (typeof vfsCtrl.ensureSymbolsForDocument === "function") {
                    await vfsCtrl.ensureSymbolsForDocument(document, token);
                    if (token && token.isCancellationRequested) return [];
                }
                if (typeof vfsCtrl.resolveRcmFaceLink !== "function") return [];
                const links = [];
                for (let i = 0; i < document.lineCount; i++) {
                    const text = document.lineAt(i).text;
                    if (!/^\s*(?:Positive|Negative)[XYZ]\s*=/i.test(text)) continue;
                    const fl = vfsCtrl.resolveRcmFaceLink(document, text);
                    if (fl) {
                        const link = new vscode.DocumentLink(
                            new vscode.Range(i, fl.start, i, fl.end),
                            fl.targetUri
                        );
                        link.tooltip = fl.tooltip;
                        links.push(link);
                    }
                }
                return links;
            }
        }
    );

    // --- Smart .rs BF1942 Shader Auto-Detection ---
    function maybeSwitchToBf1942Shader(document) {
        if (!document || document.languageId === "bf1942-rs") {
            return;
        }
        if (!document.fileName || !document.fileName.toLowerCase().endsWith(".rs")) {
            return;
        }
        const previewEnd = Math.min(document.lineCount, 20);
        const headLines = [];
        for (let i = 0; i < previewEnd; i++) {
            headLines.push(document.lineAt(i).text);
        }
        if (isBf1942ShaderText(headLines.join("\n"))) {
            vscode.languages.setTextDocumentLanguage(document, "bf1942-rs");
        }
    }

    const openListener = vscode.workspace.onDidOpenTextDocument(maybeSwitchToBf1942Shader);
    for (const doc of vscode.workspace.textDocuments) {
        maybeSwitchToBf1942Shader(doc);
    }

    const scaffoldCommand = vscode.commands.registerCommand("bf1942.scaffoldNew", () => runScaffoldWizard(vscode));
    const scaffoldModCommand = vscode.commands.registerCommand("bf1942.scaffoldNewMod", () =>
        runScaffoldWizard(vscode, { initialBlueprint: "mod" })
    );
    const quickFixDisposables = quickFixes.registerQuickFixProviders(vscode, docs, {
        findActiveTemplateContext,
        isPropertyValidForType
    });

    context.subscriptions.push(
        conHover, conCompletion, conSignatureHelp, conFolding, conDefinition, conReferences, conOutline, conColors, conLinks,
        sscHover, sscCompletion, sscFolding, sscOutline, sscLinks,
        rsHover, rcmHover, rsCompletion, rsOutline, rsColors, rsLinks, rcmLinks,
        openListener, scaffoldCommand, scaffoldModCommand, ...quickFixDisposables
    );
}

function deactivate() {}

module.exports = {
    activate,
    deactivate,
    loadDocs,
    loadSscDocs,
    loadConSnippets,
    findPropertyDoc,
    findActiveObjectTemplateType,
    findActiveTemplateContext,
    isPropertyValidForType,
    resolveConHover,
    resolveConCompletions,
    resolveConSignatureHelp,
    resolveSscHover,
    resolveSscCompletions,
    resolveRsHover,
    resolveRsCompletions,
    extractConOutline,
    extractConFoldingRanges,
    extractSscOutline,
    extractSscFoldingRanges,
    extractRsOutline,
    extractConColors,
    extractRsColors,
    formatColorValue,
    resolveLocalBfPath,
    extractConFileLinks,
    extractSscFileLinks,
    findConSameFileDefinition,
    isBf1942ShaderText,
    runScaffoldWizard
};
