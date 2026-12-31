"use strict";

/**
 * BF1942 (Refractor 1) Two-Phase `.con`/`.inc` Summary & IR Compiler.
 *
 * Clean-room 1:1 port of `parse_con_text_to_summary` and `compile_con_text_to_ir`
 * from `Scripts/tools/bf42_tool.py`.
 */

const {
    CON_DOTLESS_KEYWORDS,
    splitLinesPython,
    splitWsPython,
    stripQuotesBoth,
    pythonRound,
    parseFloatPython,
    parseVec3Slash,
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
    RE_CROSS_LEVEL_REF_G,
    BF2_CONTAMINATION_RULES,
    BFV_ONLY_OBJECT_TYPES
} = require("./reference_data");

const AI_STRATEGY_REF_METHODS = new Set([
    "addcondition",
    "setprerequisite",
    "setactivecondition",
    "setactiveprerequisite",
    "setactivestrategy",
    "addrequiredprecedingstrategy",
    "addprohibitedprecedingstrategy",
    "forcestrategy"
]);

const AI_CONDITION_CREATORS = new Set([
    "createconstantcondition",
    "createhomogenouscondition",
    "createheterogeneouscondition",
    "createareacondition"
]);

const MENU_TEX_METHODS = new Set([
    "setloadpicture",
    "loadpicture",
    "setserverinfoicon",
    "serverinfoicon"
]);

const ALT_TEX_METHODS = new Set([
    "alternativepath",
    "setalternativepath",
    "addalternativepath"
]);

/**
 * Parse a base/mod .con/.inc file into a compact JSON-serializable summary
 * for per-layer `.rfa` caching (`CACHE_SCHEMA_VERSION = 15`).
 */
function parseConTextToSummary(text) {
    const objs = [];
    const geoms = [];
    const nets = [];
    const lods = [];
    const ais = [];
    const aiPlugins = [];
    const aiPluginRefs = [];
    const aiStrats = [];
    const aiStratRefs = [];
    const matEffRefs = [];
    const matRefs = [];
    const matSounds = [];
    const matDefs = [];
    const matAttDefs = [];
    const matDefDefs = [];

    let inBlockComment = false;
    let curObj = null;
    let curAddSlot = null;
    let curGeom = null;
    let curOther = null;

    const lines = splitLinesPython(text);
    for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const stripped = lines[i].trim();
        if (inBlockComment) {
            if (RE_END_REM.test(stripped)) {
                inBlockComment = false;
            }
            continue;
        }
        if (!stripped) continue;
        if (RE_BEGIN_REM.test(stripped)) {
            inBlockComment = true;
            continue;
        }
        if (RE_END_REM.test(stripped) || RE_LINE_COMMENT.test(stripped)) {
            continue;
        }
        if (
            RE_IF.test(stripped) ||
            RE_ELSEIF.test(stripped) ||
            RE_ELSE.test(stripped) ||
            RE_ENDIF.test(stripped) ||
            RE_VAR_DECL.test(stripped)
        ) {
            if (curObj !== null) curObj.end = lineNo;
            else if (curGeom !== null) curGeom.end = lineNo;
            else if (curOther !== null) curOther.end = lineNo;
            continue;
        }
        if (RE_RUN.test(stripped)) continue;

        const stmtText = stripped.replace(RE_RETURN_BIND, "");
        const mStmt = RE_STATEMENT.exec(stmtText);
        if (!mStmt) continue;

        const clsName = mStmt[1].toLowerCase();
        const methodName = mStmt[2].toLowerCase();
        const argsStr = (mStmt[3] || "").trim();
        const args = splitWsPython(argsStr);

        if (clsName === "objecttemplate") {
            if (methodName === "create" && args.length >= 2) {
                curObj = {
                    name: args[1],
                    type: args[0],
                    action: "create",
                    start: lineNo,
                    end: lineNo,
                    ch: [],
                    gm: [],
                    nt: [],
                    ld: [],
                    sc: [],
                    ai: []
                };
                objs.push(curObj);
                curAddSlot = null;
                curGeom = curOther = null;
                continue;
            }
            if (methodName === "active" && args.length >= 1) {
                curObj = {
                    name: args[0],
                    type: null,
                    action: "active",
                    start: lineNo,
                    end: lineNo,
                    ch: [],
                    gm: [],
                    nt: [],
                    ld: [],
                    sc: [],
                    ai: []
                };
                objs.push(curObj);
                curAddSlot = null;
                curGeom = curOther = null;
                continue;
            }
            if (curObj !== null) {
                curObj.end = lineNo;
                if (methodName === "addtemplate" && args.length >= 1) {
                    curObj.ch.push([args[0].toLowerCase(), lineNo, "addTemplate", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                    curAddSlot = curObj.ch.length - 1;
                } else if (methodName === "setactivetemplate" && args.length >= 1 && RE_INT.test(args[0])) {
                    const slotI = parseInt(args[0], 10);
                    const addIndices = [];
                    for (let ci = 0; ci < curObj.ch.length; ci++) {
                        if (curObj.ch[ci][2] === "addTemplate") addIndices.push(ci);
                    }
                    if (slotI >= 0 && slotI < addIndices.length) {
                        curAddSlot = addIndices[slotI];
                    } else {
                        curAddSlot = null;
                        if (!curObj.xf) curObj.xf = [];
                        curObj.xf.push(["act", slotI]);
                    }
                } else if ((methodName === "setposition" || methodName === "position") && args.length >= 1) {
                    const vec = parseVec3Slash(args[0]);
                    if (vec !== null) {
                        if (curAddSlot !== null && curAddSlot >= 0 && curAddSlot < curObj.ch.length) {
                            curObj.ch[curAddSlot][3] = vec;
                        } else if (curObj.xf && curObj.xf.length > 0) {
                            curObj.xf.push(["pos", vec]);
                        }
                    }
                } else if ((methodName === "setrotation" || methodName === "rotation") && args.length >= 1) {
                    const vec = parseVec3Slash(args[0]);
                    if (vec !== null) {
                        if (curAddSlot !== null && curAddSlot >= 0 && curAddSlot < curObj.ch.length) {
                            curObj.ch[curAddSlot][4] = vec;
                        } else if (curObj.xf && curObj.xf.length > 0) {
                            curObj.xf.push(["rot", vec]);
                        }
                    }
                } else if ((methodName === "setentryradius" || methodName === "entryradius") && args.length >= 1) {
                    const fv = parseFloatPython(args[0]);
                    if (!Number.isNaN(fv)) {
                        curObj.er = pythonRound(fv, 4);
                    }
                } else if ((methodName === "setrandomgeometries" || methodName === "randomgeometries") && args.length >= 1 && RE_INT.test(args[0])) {
                    const count = parseInt(args[0], 10);
                    if (count >= 2 && count <= 64) {
                        for (let idx = curObj.ch.length - 1; idx >= 0; idx--) {
                            if (curObj.ch[idx][2] === "addTemplate") {
                                const entryC = curObj.ch[idx];
                                const baseKey = entryC[0];
                                const addLn = entryC[1];
                                const cPos = entryC.length > 3 ? entryC[3] : [0.0, 0.0, 0.0];
                                const cRot = entryC.length > 4 ? entryC[4] : [0.0, 0.0, 0.0];
                                const expanded = [];
                                for (let k = 1; k <= count; k++) {
                                    expanded.push([`${baseKey}${k}`, addLn, `addTemplate(random ${k}/${count})`, cPos.slice(), cRot.slice()]);
                                }
                                curObj.ch.splice(idx, 1, ...expanded);
                                curAddSlot = null;
                                break;
                            }
                        }
                    }
                } else if (methodName === "removetemplate" && args.length >= 1 && RE_INT.test(args[0])) {
                    const idx = parseInt(args[0], 10);
                    const addIndices = [];
                    for (let ci = 0; ci < curObj.ch.length; ci++) {
                        if (curObj.ch[ci][2] === "addTemplate") addIndices.push(ci);
                    }
                    if (idx >= 0 && idx < addIndices.length) {
                        curObj.ch.splice(addIndices[idx], 1);
                        curAddSlot = null;
                    }
                } else if (methodName === "setobjecttemplate" && args.length >= 2) {
                    curObj.ch.push([args[1].toLowerCase(), lineNo, `setObjectTemplate(team ${args[0]})`, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                } else if ((methodName === "template" || methodName === "settemplate") && args.length >= 1) {
                    curObj.ch.push([args[0].toLowerCase(), lineNo, "template(Emitter)", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                } else if ((methodName === "projectiletemplate" || methodName === "setprojectiletemplate") && args.length >= 1) {
                    curObj.ch.push([args[0].toLowerCase(), lineNo, "projectileTemplate", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                } else if (methodName === "addarmoreffect" && args.length >= 2) {
                    curObj.ch.push([args[1].toLowerCase(), lineNo, `addArmorEffect(${args[0]})`, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]);
                } else if ((methodName === "geometry" || methodName === "setgeometry") && args.length >= 1) {
                    curObj.gm.push([args[0].toLowerCase(), lineNo]);
                } else if (methodName === "setteamgeometry" && args.length >= 2) {
                    curObj.gm.push([args[1].toLowerCase(), lineNo]);
                } else if ((methodName === "networkableinfo" || methodName === "setnetworkableinfo") && args.length >= 1) {
                    curObj.nt.push([args[0].toLowerCase(), lineNo]);
                } else if ((methodName === "lodselector" || methodName === "setlodselector") && args.length >= 1) {
                    curObj.ld.push([args[0].toLowerCase(), lineNo]);
                } else if (methodName === "loadsoundscript" && args.length >= 1) {
                    curObj.sc.push([argsStr, lineNo]);
                } else if ((methodName === "aitemplate" || methodName === "setaitemplate") && args.length >= 1) {
                    curObj.ai.push([args[0].toLowerCase(), lineNo]);
                } else if ((methodName === "material" || methodName === "setmaterial") && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    if (mid >= 0) matRefs.push([mid, curObj.name, curObj.type || "", "direct", lineNo]);
                } else if ((methodName === "material2" || methodName === "setmaterial2") && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    if (mid >= 0) matRefs.push([mid, curObj.name, curObj.type || "", "splash", lineNo]);
                } else if (methodName === "addworkonmaterial" && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    if (mid >= 0) matRefs.push([mid, curObj.name, curObj.type || "", "emitter", lineNo]);
                }
            }
        } else if (clsName === "geometrytemplate") {
            if (methodName === "create" && args.length >= 2) {
                curGeom = { name: args[1], type: args[0], action: "create", start: lineNo, end: lineNo, mf: [] };
                geoms.push(curGeom);
                curObj = curOther = null;
                continue;
            }
            if (methodName === "active" && args.length >= 1) {
                curGeom = { name: args[0], type: null, action: "active", start: lineNo, end: lineNo, mf: [] };
                geoms.push(curGeom);
                curObj = curOther = null;
                continue;
            }
            if (curGeom !== null) {
                curGeom.end = lineNo;
                if ((methodName === "file" || methodName === "setfile") && args.length >= 1) {
                    curGeom.mf.push([args[0], lineNo]);
                }
            }
        } else if (clsName === "networkableinfo") {
            if (methodName === "createnewinfo" && args.length >= 1) {
                curOther = { name: args[0], start: lineNo, end: lineNo };
                nets.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (curOther !== null) curOther.end = lineNo;
        } else if (clsName === "lodselectortemplate") {
            if (methodName === "create" && args.length >= 2) {
                curOther = { name: args[1], type: args[0], start: lineNo, end: lineNo };
                lods.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (curOther !== null) curOther.end = lineNo;
        } else if (clsName === "aitemplate") {
            if (methodName === "create" && args.length >= 1) {
                curOther = { name: args[0], start: lineNo, end: lineNo };
                ais.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (methodName === "addplugin" && args.length >= 1) {
                aiPluginRefs.push([args[0].toLowerCase(), lineNo]);
            }
            if (curOther !== null) curOther.end = lineNo;
        } else if (clsName === "aitemplateplugin") {
            if (methodName === "create" && args.length >= 2) {
                curOther = { name: args[1], type: args[0], start: lineNo, end: lineNo };
                aiPlugins.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (curOther !== null) curOther.end = lineNo;
        } else if (clsName === "aistrategy") {
            if (AI_CONDITION_CREATORS.has(methodName) && args.length >= 1) {
                curOther = { name: args[0], type: "Condition", start: lineNo, end: lineNo };
                aiStrats.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (methodName === "createprerequisite" && args.length >= 1) {
                curOther = { name: args[0], type: "Prerequisite", start: lineNo, end: lineNo };
                aiStrats.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (methodName === "createstrategy" && args.length >= 1) {
                curOther = { name: args[0], type: "Strategy", start: lineNo, end: lineNo };
                aiStrats.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if (AI_STRATEGY_REF_METHODS.has(methodName) && args.length >= 1) {
                aiStratRefs.push([args[0].toLowerCase(), lineNo]);
            }
            if (curOther !== null) curOther.end = lineNo;
        } else if (clsName === "aisettings") {
            if (methodName === "createbehaviourmodifiers" && args.length >= 1) {
                curOther = { name: args[0], type: "BehaviourModifiers", start: lineNo, end: lineNo };
                aiStrats.push(curOther);
                curObj = curGeom = null;
                continue;
            }
            if ((methodName === "setbasicbotweights" || methodName === "activebehaviourmodifiers") && args.length >= 1) {
                aiStratRefs.push([args[0].toLowerCase(), lineNo]);
            }
        } else if (clsName === "ai" && methodName === "addsaistrategy" && args.length >= 2) {
            aiStratRefs.push([args[1].toLowerCase(), lineNo]);
        } else if (clsName === "materialmanager") {
            if (methodName === "material" && args.length >= 1 && RE_INT.test(args[0])) {
                const mid = parseInt(args[0], 10);
                matDefs.push(mid);
                matAttDefs.push(mid);
                matDefDefs.push(mid);
            } else if (methodName === "materialattgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                matAttDefs.push(parseInt(args[0], 10));
            } else if (methodName === "materialdefgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                matDefDefs.push(parseInt(args[0], 10));
            } else if (methodName === "seteffecttemplate" && args.length >= 1) {
                matEffRefs.push([args[0].toLowerCase(), lineNo]);
            } else if (methodName === "setcell" && args.length >= 3) {
                matEffRefs.push([args[2].toLowerCase(), lineNo]);
            }
        } else if (clsName === "soldiersound" && methodName === "addmaterialtosound" && args.length >= 2 && RE_INT.test(args[0])) {
            const mid = parseInt(args[0], 10);
            if (mid >= 0) matSounds.push([mid, args[1]]);
        }
    }

    const out = {};
    if (objs.length > 0) out.obj = objs;
    if (geoms.length > 0) out.geom = geoms;
    if (nets.length > 0) out.net = nets;
    if (lods.length > 0) out.lod = lods;
    if (ais.length > 0) out.ai = ais;
    if (aiPlugins.length > 0) out.aip = aiPlugins;
    if (aiPluginRefs.length > 0) out.aip_ref = aiPluginRefs;
    if (aiStrats.length > 0) out.ais = aiStrats;
    if (aiStratRefs.length > 0) out.ais_ref = aiStratRefs;
    if (matEffRefs.length > 0) out.meff_ref = matEffRefs;
    if (matRefs.length > 0) out.mr = matRefs;
    if (matSounds.length > 0) out.ms = matSounds;
    if (matDefs.length > 0) out.md = Array.from(new Set(matDefs)).sort((a, b) => a - b);
    if (matAttDefs.length > 0) out.mag = Array.from(new Set(matAttDefs)).sort((a, b) => a - b);
    if (matDefDefs.length > 0) out.mdg = Array.from(new Set(matDefDefs)).sort((a, b) => a - b);
    return out;
}

/**
 * Phase-1 whole-file compiler for a single disk `.con`/`.inc` script.
 * Produces a V8-serializable array of op arrays preserving 100% exact diagnostic
 * order, CodeBlock start/end lines, and semantic mutations.
 */
function compileConTextToIr(text, ref) {
    const ops = [];
    let inBlockComment = false;
    let blockCommentStart = 0;
    const ifStack = [];

    let curKind = "";
    let curType = "";
    let activeBlockIdx = -1;
    const localObjTypes = new Map();
    const localGeomTypes = new Map();

    const touchBlock = (ln) => {
        if (activeBlockIdx >= 0) {
            ops[activeBlockIdx][2] = ln;
        }
    };

    const lines = splitLinesPython(text);
    for (let i = 0; i < lines.length; i++) {
        const lineNo = i + 1;
        const stripped = lines[i].trim();

        if (inBlockComment) {
            if (RE_END_REM.test(stripped)) {
                inBlockComment = false;
            }
            continue;
        }

        if (!stripped) continue;

        if (RE_BEGIN_REM.test(stripped)) {
            inBlockComment = true;
            blockCommentStart = lineNo;
            continue;
        }

        if (RE_END_REM.test(stripped)) {
            ops.push(["D", "SYNTAX_UNEXPECTED_ENDREM", "INFO", lineNo, "Unexpected 'endrem' without matching 'beginrem' (harmless single-line no-op in BF1942.exe)."]);
            continue;
        }

        if (RE_LINE_COMMENT.test(stripped)) {
            continue;
        }

        for (const [pattern, msg] of BF2_CONTAMINATION_RULES) {
            if (pattern.test(stripped)) {
                ops.push(["D", "BF2_CONTAMINATION", "ERROR", lineNo, msg]);
            }
        }

        const cMatches = stripped.match(RE_CONST_C_G);
        if (cMatches) {
            for (const cTok of cMatches) {
                if (!ref.isKnownConstant(cTok)) {
                    ops.push([
                        "D",
                        "UNKNOWN_CONSTANT",
                        "WARN",
                        lineNo,
                        `Unknown engine constant '${cTok}' (not found in reference/constants.txt).`
                    ]);
                }
            }
        }

        if (RE_IF.test(stripped)) {
            ifStack.push(lineNo);
            touchBlock(lineNo);
            continue;
        }

        if (RE_ELSEIF.test(stripped)) {
            if (ifStack.length === 0) {
                ops.push(["D", "SYNTAX_UNEXPECTED_ELSEIF", "WARN", lineNo, "Unexpected 'elseif' without matching 'if'."]);
            }
            touchBlock(lineNo);
            continue;
        }

        if (RE_ELSE.test(stripped)) {
            if (ifStack.length === 0) {
                ops.push(["D", "SYNTAX_UNEXPECTED_ELSE", "WARN", lineNo, "Unexpected 'else' without matching 'if'."]);
            }
            touchBlock(lineNo);
            continue;
        }

        if (RE_ENDIF.test(stripped)) {
            if (ifStack.length > 0) {
                ifStack.pop();
            } else {
                ops.push(["D", "SYNTAX_UNEXPECTED_ENDIF", "INFO", lineNo, "Unexpected 'endif' without matching 'if' (harmless single-line no-op in BF1942.exe)."]);
            }
            touchBlock(lineNo);
            continue;
        }

        if (RE_VAR_DECL.test(stripped)) {
            touchBlock(lineNo);
            continue;
        }

        for (const mCl of stripped.matchAll(RE_CROSS_LEVEL_REF_G)) {
            ops.push(["CL", lineNo, mCl[1], mCl[2]]);
        }

        const mRun = RE_RUN.exec(stripped);
        if (mRun) {
            ops.push(["RUN", lineNo, stripped.toLowerCase().startsWith("include"), mRun[1]]);
            continue;
        }

        const stmtText = stripped.replace(RE_RETURN_BIND, "");
        const mStmt = RE_STATEMENT.exec(stmtText);
        if (!mStmt) {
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
                let msg;
                if (tok0.startsWith("rem") && tok0.length > 3) {
                    msg =
                        `Missing space after 'rem' in '${preview}' — Refractor 1 splits tokens on whitespace, ` +
                        "so 'rem...' without a space is rejected as 'Unknown object or method!'.";
                } else {
                    msg =
                        `Unrecognized statement '${preview}' — expected 'Class.method' or a keyword/'rem ' comment ` +
                        "(BF1942_r.exe logs 'Unknown object or method!').";
                }
                ops.push(["D", "UNKNOWN_CON_STATEMENT", "INFO", lineNo, msg]);
            }
            continue;
        }

        const clsOrig = mStmt[1];
        const methodOrig = mStmt[2];
        const clsName = clsOrig.toLowerCase();
        const methodName = methodOrig.toLowerCase();
        const argsStr = (mStmt[3] || "").trim();
        const args = splitWsPython(argsStr);

        if (args.length === 1 && RE_FLOAT.test(args[0])) {
            if (ref.isVec3Property(clsName, methodName)) {
                const val = args[0];
                ops.push([
                    "D",
                    "VEC3_SCALAR_SHORTHAND",
                    "INFO",
                    lineNo,
                    `Property '${clsOrig}.${methodOrig}' expects a Vec3 (x/y/z), got single number '${val}'. BF1942 accepts this shorthand, but '${val}/${val}/${val}' is explicit and enables the color picker.`
                ]);
            }
        }

        const isDeferredActiveProp =
            (clsName === "objecttemplate" && curKind === "obj" && !curType && methodName !== "create" && methodName !== "active") ||
            (clsName === "geometrytemplate" && curKind === "geom" && !curType && methodName !== "create" && methodName !== "active" && methodName !== "setactive");
        const handledByMatrixKnown =
            (clsName === "objecttemplate" && curKind === "obj" && Boolean(curType) && methodName !== "create" && methodName !== "active") ||
            (clsName === "geometrytemplate" && curKind === "geom" && Boolean(curType) && methodName !== "create" && methodName !== "active" && methodName !== "setactive");

        if (!isDeferredActiveProp && !handledByMatrixKnown && ref.loadedMdt) {
            if (ref.mdtClasses.has(clsName) && !ref.isKnownMdtProperty(clsName, methodName)) {
                ops.push(["DC", lineNo, clsOrig, methodOrig]);
            }
        }

        if (clsName === "objecttemplate") {
            if (methodName === "create" && args.length >= 2) {
                const tType = args[0];
                const tName = args[1];
                const tTypeL = tType.toLowerCase();
                if (BFV_ONLY_OBJECT_TYPES.has(tTypeL)) {
                    ops.push(["D", "BFV_ONLY_TYPE", "ERROR", lineNo, `ObjectTemplate type '${tType}' is Battlefield Vietnam-only and not supported in BF1942.`]);
                } else if (tTypeL !== "genericfirearm" && !ref.objectTypes.has(tTypeL)) {
                    ops.push(["D", "UNKNOWN_TEMPLATE_TYPE", "WARN", lineNo, `Unknown ObjectTemplate type '${tType}'.`]);
                }
                const tKey = tName.toLowerCase();
                if (!localObjTypes.has(tKey)) localObjTypes.set(tKey, tType);
                curKind = "obj";
                curType = localObjTypes.get(tKey);
                activeBlockIdx = ops.length;
                ops.push(["OC", lineNo, lineNo, tType, tName]);
                continue;
            }

            if (methodName === "active" && args.length >= 1) {
                const tName = args[0];
                const tKey = tName.toLowerCase();
                curKind = "obj";
                curType = localObjTypes.get(tKey) || "";
                activeBlockIdx = ops.length;
                ops.push(["OA", lineNo, lineNo, tName]);
                continue;
            }

            if (curKind === "obj") {
                touchBlock(lineNo);
                if (curType) {
                    const [propStatus, propHint] = ref.checkPropertyForType("objectTemplate", curType, methodName);
                    if (propStatus === "missing_set_prefix") {
                        ops.push([
                            "D",
                            "UNKNOWN_ENGINE_PROPERTY",
                            "WARN",
                            lineNo,
                            `Property 'ObjectTemplate.${methodOrig}' requires the 'set' prefix in BF1942_r.exe — use 'ObjectTemplate.${propHint}' instead (bare form fails with 'Unknown object or method!').`
                        ]);
                    } else if (propStatus === "wrong_type") {
                        ops.push([
                            "D",
                            "PROPERTY_TYPE_MISMATCH",
                            "WARN",
                            lineNo,
                            `Property 'ObjectTemplate.${methodOrig}' is not supported on '${curType}' in BF1942_r.exe (likely a silent no-op).`
                        ]);
                    } else if (propStatus === "unknown") {
                        const [uCode, uSev, uMsg] = ref.classifyUnknownProperty("ObjectTemplate", methodOrig, methodName);
                        ops.push(["D", uCode, uSev, lineNo, uMsg]);
                    }
                } else {
                    ops.push(["PA", false, lineNo, clsOrig, methodOrig, methodName]);
                }

                if (methodName === "addtemplate" && args.length >= 1) {
                    ops.push(["AT", lineNo, args[0].toLowerCase()]);
                } else if (methodName === "setactivetemplate" && args.length >= 1 && RE_INT.test(args[0])) {
                    ops.push(["SAT", parseInt(args[0], 10)]);
                } else if ((methodName === "setposition" || methodName === "position") && args.length >= 1) {
                    const vec = parseVec3Slash(args[0]);
                    if (vec !== null) ops.push(["POS", vec]);
                } else if ((methodName === "setrotation" || methodName === "rotation") && args.length >= 1) {
                    const vec = parseVec3Slash(args[0]);
                    if (vec !== null) ops.push(["ROT", vec]);
                } else if ((methodName === "setentryradius" || methodName === "entryradius") && args.length >= 1) {
                    const fv = parseFloatPython(args[0]);
                    if (!Number.isNaN(fv)) ops.push(["ER", pythonRound(fv, 4)]);
                } else if ((methodName === "setrandomgeometries" || methodName === "randomgeometries") && args.length >= 1 && RE_INT.test(args[0])) {
                    const count = parseInt(args[0], 10);
                    if (count >= 2 && count <= 64) ops.push(["RG", count]);
                } else if (methodName === "removetemplate" && args.length >= 1 && RE_INT.test(args[0])) {
                    ops.push(["RT", parseInt(args[0], 10)]);
                } else if (methodName === "setobjecttemplate" && args.length >= 2) {
                    ops.push(["CH", lineNo, args[1].toLowerCase(), `setObjectTemplate(team ${args[0]})`]);
                } else if ((methodName === "template" || methodName === "settemplate") && args.length >= 1) {
                    ops.push(["CH", lineNo, args[0].toLowerCase(), "template(Emitter)"]);
                } else if ((methodName === "projectiletemplate" || methodName === "setprojectiletemplate") && args.length >= 1) {
                    ops.push(["CH", lineNo, args[0].toLowerCase(), "projectileTemplate"]);
                } else if (methodName === "addarmoreffect" && args.length >= 2) {
                    ops.push(["CH", lineNo, args[1].toLowerCase(), `addArmorEffect(${args[0]})`]);
                } else if ((methodName === "geometry" || methodName === "setgeometry") && args.length >= 1) {
                    ops.push(["GM", lineNo, args[0].toLowerCase()]);
                } else if (methodName === "setteamgeometry" && args.length >= 2) {
                    ops.push(["GM", lineNo, args[1].toLowerCase()]);
                } else if ((methodName === "networkableinfo" || methodName === "setnetworkableinfo") && args.length >= 1) {
                    ops.push(["NT", lineNo, args[0].toLowerCase()]);
                } else if ((methodName === "lodselector" || methodName === "setlodselector") && args.length >= 1) {
                    ops.push(["LD", lineNo, args[0].toLowerCase()]);
                } else if (methodName === "loadsoundscript" && args.length >= 1) {
                    ops.push(["SC", lineNo, argsStr]);
                } else if ((methodName === "aitemplate" || methodName === "setaitemplate") && args.length >= 1) {
                    ops.push(["AI", lineNo, args[0].toLowerCase()]);
                } else if ((methodName === "material" || methodName === "setmaterial") && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    if (mid >= 0) ops.push(["MU", lineNo, mid, "direct"]);
                } else if ((methodName === "material2" || methodName === "setmaterial2") && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    if (mid >= 0) ops.push(["MU", lineNo, mid, "splash"]);
                } else if (methodName === "addworkonmaterial" && args.length >= 1 && RE_INT.test(args[0])) {
                    const mid = parseInt(args[0], 10);
                    if (mid >= 0) ops.push(["MU", lineNo, mid, "emitter"]);
                }
            }
        } else if (clsName === "geometrytemplate") {
            if (methodName === "create" && args.length >= 2) {
                const gType = args[0];
                const gName = args[1];
                const gKey = gName.toLowerCase();
                if (!localGeomTypes.has(gKey)) localGeomTypes.set(gKey, gType);
                curKind = "geom";
                curType = localGeomTypes.get(gKey);
                activeBlockIdx = ops.length;
                ops.push(["GC", lineNo, lineNo, gType, gName]);
                continue;
            }

            if ((methodName === "active" || methodName === "setactive") && args.length >= 1) {
                const gName = args[0];
                const gKey = gName.toLowerCase();
                curKind = "geom";
                curType = localGeomTypes.get(gKey) || "";
                activeBlockIdx = ops.length;
                ops.push(["GA", lineNo, lineNo, gName]);
                continue;
            }

            if (curKind === "geom") {
                touchBlock(lineNo);
                if (curType) {
                    const [propStatus, propHint] = ref.checkPropertyForType("geometryTemplate", curType, methodName);
                    if (propStatus === "missing_set_prefix") {
                        ops.push([
                            "D",
                            "UNKNOWN_ENGINE_PROPERTY",
                            "WARN",
                            lineNo,
                            `Property 'GeometryTemplate.${methodOrig}' requires the 'set' prefix in BF1942_r.exe — use 'GeometryTemplate.${propHint}' instead.`
                        ]);
                    } else if (propStatus === "wrong_type") {
                        ops.push([
                            "D",
                            "PROPERTY_TYPE_MISMATCH",
                            "WARN",
                            lineNo,
                            `Property 'GeometryTemplate.${methodOrig}' is not supported on '${curType}' in BF1942_r.exe (likely a silent no-op).`
                        ]);
                    } else if (propStatus === "unknown") {
                        const [uCode, uSev, uMsg] = ref.classifyUnknownProperty("GeometryTemplate", methodOrig, methodName);
                        ops.push(["D", uCode, uSev, lineNo, uMsg]);
                    }
                } else {
                    ops.push(["PA", true, lineNo, clsOrig, methodOrig, methodName]);
                }

                if ((methodName === "file" || methodName === "setfile") && args.length >= 1) {
                    ops.push(["MF", lineNo, args[0]]);
                }
            }
        } else if (clsName === "networkableinfo") {
            if (methodName === "createnewinfo" && args.length >= 1) {
                curKind = "net";
                curType = "";
                activeBlockIdx = ops.length;
                ops.push(["NC", lineNo, lineNo, args[0]]);
                continue;
            }
            if (curKind === "net") touchBlock(lineNo);
        } else if (clsName === "lodselectortemplate") {
            if (methodName === "create" && args.length >= 2) {
                curKind = "lod";
                curType = "";
                activeBlockIdx = ops.length;
                ops.push(["LC", lineNo, lineNo, args[0], args[1]]);
                continue;
            }
            if (curKind === "lod") touchBlock(lineNo);
        } else if (clsName === "aitemplate") {
            if (methodName === "create" && args.length >= 1) {
                curKind = "ai";
                curType = "";
                activeBlockIdx = ops.length;
                ops.push(["AC", lineNo, lineNo, args[0]]);
                continue;
            }
            if (methodName === "addplugin" && args.length >= 1) {
                ops.push(["APL", lineNo, args[0].toLowerCase()]);
            }
            if (curKind === "ai") touchBlock(lineNo);
        } else if (clsName === "aitemplateplugin") {
            if (methodName === "create" && args.length >= 2) {
                curKind = "ai";
                curType = "";
                activeBlockIdx = ops.length;
                ops.push(["AP", lineNo, lineNo, args[0], args[1]]);
                continue;
            }
            if (curKind === "ai") touchBlock(lineNo);
        } else if (clsName === "aistrategy") {
            if ((AI_CONDITION_CREATORS.has(methodName) || methodName === "createprerequisite" || methodName === "createstrategy") && args.length >= 1) {
                const stType = methodName === "createprerequisite"
                    ? "Prerequisite"
                    : (methodName === "createstrategy" ? "Strategy" : "Condition");
                curKind = "ai";
                curType = "";
                activeBlockIdx = ops.length;
                ops.push(["AS", lineNo, lineNo, stType, args[0]]);
                continue;
            }
            if (AI_STRATEGY_REF_METHODS.has(methodName) && args.length >= 1) {
                ops.push(["ASR", lineNo, args[0].toLowerCase()]);
            }
            if (curKind === "ai") touchBlock(lineNo);
        } else if (clsName === "aisettings") {
            if (methodName === "createbehaviourmodifiers" && args.length >= 1) {
                curKind = "ai";
                curType = "";
                activeBlockIdx = ops.length;
                ops.push(["AB", lineNo, lineNo, args[0]]);
                continue;
            }
            if ((methodName === "setbasicbotweights" || methodName === "activebehaviourmodifiers") && args.length >= 1) {
                ops.push(["ASR", lineNo, args[0].toLowerCase()]);
            }
        } else if (clsName === "ai" && methodName === "addsaistrategy" && args.length >= 2) {
            ops.push(["ASR", lineNo, args[1].toLowerCase()]);
        } else if (clsName === "materialmanager") {
            if (methodName === "material" && args.length >= 1 && RE_INT.test(args[0])) {
                ops.push(["MM", 0, parseInt(args[0], 10), null, lineNo]);
            } else if (methodName === "materialattgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                ops.push(["MM", 1, parseInt(args[0], 10), null, lineNo]);
            } else if (methodName === "materialdefgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                ops.push(["MM", 2, parseInt(args[0], 10), null, lineNo]);
            } else if (methodName === "attgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                ops.push(["MM", 3, parseInt(args[0], 10), null, lineNo]);
            } else if (methodName === "defgroup" && args.length >= 1 && RE_INT.test(args[0])) {
                ops.push(["MM", 4, parseInt(args[0], 10), null, lineNo]);
            } else if (methodName === "seteffecttemplate" && args.length >= 1) {
                ops.push(["MM", 5, args[0].toLowerCase(), null, lineNo]);
            } else if (methodName === "setcell" && args.length >= 2) {
                const a0 = RE_INT.test(args[0]) ? parseInt(args[0], 10) : null;
                const a1 = RE_INT.test(args[1]) ? parseInt(args[1], 10) : null;
                ops.push(["MM", 6, a0, a1, lineNo]);
                if (args.length >= 3) {
                    ops.push(["MM", 5, args[2].toLowerCase(), null, lineNo]);
                }
            }
        } else if (clsName === "soldiersound" && methodName === "addmaterialtosound" && args.length >= 2 && RE_INT.test(args[0])) {
            const mid = parseInt(args[0], 10);
            if (mid >= 0) ops.push(["SS", mid, args[1]]);
        } else if (clsName === "game" && methodName === "setkit" && args.length >= 3) {
            ops.push(["PO", lineNo, args[2].toLowerCase()]);
        } else if (clsName === "game" && MENU_TEX_METHODS.has(methodName) && args.length >= 1) {
            const rawTex = stripQuotesBoth(argsStr);
            if (rawTex) ops.push(["MT", lineNo, methodOrig, rawTex]);
        } else if (clsName === "environmentsound" && methodName === "load" && args.length >= 1) {
            const rawSsc = stripQuotesBoth(argsStr);
            if (rawSsc) ops.push(["ES", lineNo, rawSsc]);
        } else if (clsName === "texturemanager" && ALT_TEX_METHODS.has(methodName) && args.length >= 1) {
            const rawAlt = stripQuotesBoth(argsStr);
            if (rawAlt) ops.push(["TP", lineNo, rawAlt]);
        } else if (clsName === "shadermanager" && methodName === "settextureparam" && args.length >= 2) {
            if (args[0].toLowerCase() === "envmap") {
                const rawEnv = stripQuotesBoth(argsStr.slice(args[0].length));
                if (rawEnv) ops.push(["EM", lineNo, rawEnv]);
            }
        } else if (clsName === "object" && methodName === "create" && args.length >= 1) {
            ops.push(["PO", lineNo, args[0].toLowerCase()]);
            activeBlockIdx = -1;
        }
    }

    if (inBlockComment) {
        ops.push(["D", "SYNTAX_UNCLOSED_REM", "WARN", blockCommentStart, "Unclosed 'beginrem' block comment (eats remaining lines in this file; does not crash or leak to callers)."]);
    }
    for (const openIfLine of ifStack) {
        ops.push(["D", "SYNTAX_UNCLOSED_IF", "WARN", openIfLine, "Unclosed 'if' statement (missing 'endif'; cleaned up at EOF without crashing)."]);
    }

    return ops;
}

module.exports = {
    AI_STRATEGY_REF_METHODS,
    AI_CONDITION_CREATORS,
    MENU_TEX_METHODS,
    ALT_TEX_METHODS,
    parseConTextToSummary,
    compileConTextToIr
};
