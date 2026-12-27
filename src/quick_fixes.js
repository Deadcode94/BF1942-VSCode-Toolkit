"use strict";

/**
 * Deterministic Quick Fix (Ctrl+.) Code Action engine for BF1942 (.con/.inc, .ssc, .rs, .rcm).
 *
 * Pure computation (`computeQuickFixes`) is decoupled from `vscode` so every fix can be
 * unit-tested directly under Node without mocking the VS Code extension host.
 *
 * All command/type suggestions strictly filter against `provenance === "retail_exe"` in
 * `data/mdt-docs.json` so Quick Fixes can never introduce BF2, BFV, or unsupported syntax.
 */

const RS_VALID_BLEND_MODES = [
    "zero",
    "one",
    "sourceColor",
    "invSourceColor",
    "sourceAlpha",
    "invSourceAlpha",
    "sourceAlphaSat",
    "destColor",
    "invDestColor",
    "destAlpha",
    "invDestAlpha"
];

/**
 * Compute Levenshtein edit distance between two ASCII strings.
 */
function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0) return n;
    if (n === 0) return m;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        curr[0] = i;
        const ca = a.charCodeAt(i - 1);
        for (let j = 1; j <= n; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            curr[j] = Math.min(
                prev[j] + 1,
                curr[j - 1] + 1,
                prev[j - 1] + cost
            );
        }
        const tmp = prev;
        prev = curr;
        curr = tmp;
    }
    return prev[n];
}

/**
 * Extract the string code from a VS Code Diagnostic (`code` may be string, number, or `{ value }`).
 */
function getDiagCode(diag) {
    if (!diag) return "";
    if (typeof diag.code === "string") return diag.code;
    if (diag.code && typeof diag.code === "object" && diag.code.value != null) {
        return String(diag.code.value);
    }
    return "";
}

/**
 * Suggest up to `maxResults` retail-verified (`provenance === "retail_exe"`) method names
 * on `clsName` close to `badMethod` (exact `set`-prefix toggle first, then edit distance <= 2).
 */
function suggestRetailMethods(docs, clsName, badMethod, activeTemplateCtx, isPropertyValidForType, maxResults = 3) {
    if (!docs || !docs.properties || !clsName || !badMethod) return [];
    const clsLow = clsName.toLowerCase();
    const badLow = badMethod.toLowerCase();

    const matchesActiveType = (propName) => {
        if (!activeTemplateCtx || typeof isPropertyValidForType !== "function") return true;
        if (
            (clsLow === "objecttemplate" && activeTemplateCtx.kind === "objectTemplate") ||
            (clsLow === "geometrytemplate" && activeTemplateCtx.kind === "geometryTemplate")
        ) {
            const ok = isPropertyValidForType(docs, activeTemplateCtx.kind, activeTemplateCtx.type, propName);
            return ok !== false;
        }
        return true;
    };

    const scored = [];
    const seen = new Set();

    // 1. Exact set/get prefix toggle (distance 0 priority)
    const toggleKeys = [];
    if (badLow.startsWith("set") && badLow.length > 3) toggleKeys.push(badLow.slice(3));
    if (badLow.startsWith("get") && badLow.length > 3) toggleKeys.push(badLow.slice(3));
    if (!badLow.startsWith("set")) toggleKeys.push(`set${badLow}`);

    for (const tk of toggleKeys) {
        const entry = docs.properties[`${clsLow}.${tk}`];
        if (entry && entry.provenance === "retail_exe" && matchesActiveType(entry.name)) {
            const nm = entry.name;
            if (!seen.has(nm.toLowerCase()) && nm.toLowerCase() !== badLow) {
                seen.add(nm.toLowerCase());
                scored.push({ name: nm, dist: 0 });
            }
        }
    }

    // 2. Levenshtein <= 2 over all retail_exe methods of the same class
    const maxDist = badLow.length <= 4 ? 1 : 2;
    for (const [k, entry] of Object.entries(docs.properties)) {
        if (!entry || entry.provenance !== "retail_exe") continue;
        if (!k.startsWith(`${clsLow}.`)) continue;
        const candName = entry.name || k.slice(clsLow.length + 1);
        const candLow = candName.toLowerCase();
        if (candLow === badLow || seen.has(candLow)) continue;
        if (Math.abs(candLow.length - badLow.length) > maxDist) continue;
        const d = levenshtein(badLow, candLow);
        if (d <= maxDist && matchesActiveType(candName)) {
            seen.add(candLow);
            scored.push({ name: candName, dist: d });
        }
    }

    scored.sort((a, b) => (a.dist - b.dist) || a.name.localeCompare(b.name));
    return scored.slice(0, maxResults).map((s) => s.name);
}

/**
 * Suggest closest retail-verified template types for `ObjectTemplate.create` / `GeometryTemplate.create`.
 */
function suggestRetailTypes(docs, clsName, badType, maxResults = 3) {
    if (!docs || !docs.types || !badType) return [];
    const clsLow = String(clsName || "").toLowerCase();
    const badLow = badType.toLowerCase();
    const maxDist = badLow.length <= 4 ? 1 : 3;
    const scored = [];

    for (const entry of Object.values(docs.types)) {
        if (!entry || entry.provenance !== "retail_exe") continue;
        if (clsLow && String(entry.class || "").toLowerCase() !== clsLow) continue;
        const candName = entry.name;
        const candLow = candName.toLowerCase();
        if (candLow === badLow) continue;
        const d = levenshtein(badLow, candLow);
        if (d <= maxDist) {
            scored.push({ name: candName, dist: d });
        }
    }

    scored.sort((a, b) => (a.dist - b.dist) || a.name.localeCompare(b.name));
    return scored.slice(0, maxResults).map((s) => s.name);
}

/**
 * Pure Quick Fix computation.
 *
 * @param {object} ctx
 * @param {string} ctx.languageId - "bf1942" | "bf1942-ssc" | "bf1942-rs" | "rcm"
 * @param {string} ctx.filePath - File path or basename
 * @param {string[]} ctx.lines - Document lines
 * @param {Array<{code: string, message: string, line: number}>} ctx.diagnostics - Overlapping diagnostics
 * @param {object|null} ctx.docs - Loaded mdt-docs.json object
 * @param {function|null} [ctx.findActiveTemplateContext]
 * @param {function|null} [ctx.isPropertyValidForType]
 * @returns {Array<{title: string, isPreferred: boolean, diagIndex: number, edits: Array<{startLine: number, startChar: number, endLine: number, endChar: number, newText: string}>}>}
 */
function computeQuickFixes(ctx) {
    const {
        languageId,
        filePath = "",
        lines = [],
        diagnostics = [],
        docs = null,
        findActiveTemplateContext = null,
        isPropertyValidForType = null
    } = ctx || {};

    const results = [];
    const lastLineIdx = Math.max(0, lines.length - 1);
    const lastLineLen = lines.length > 0 ? lines[lastLineIdx].length : 0;

    const pushLineReplace = (diagIndex, title, lineIdx, startChar, endChar, newText, isPreferred = true) => {
        results.push({
            title,
            isPreferred,
            diagIndex,
            edits: [{ startLine: lineIdx, startChar, endLine: lineIdx, endChar, newText }]
        });
    };

    const pushAppendEof = (diagIndex, title, textToAppend, isPreferred = true) => {
        const needsNl = lastLineLen > 0;
        results.push({
            title,
            isPreferred,
            diagIndex,
            edits: [{
                startLine: lastLineIdx,
                startChar: lastLineLen,
                endLine: lastLineIdx,
                endChar: lastLineLen,
                newText: (needsNl ? "\n" : "") + textToAppend
            }]
        });
    };

    for (let di = 0; di < diagnostics.length; di++) {
        const diag = diagnostics[di];
        const code = getDiagCode(diag);
        const msg = String(diag.message || "");
        const lineIdx = typeof diag.line === "number" ? diag.line : 0;
        if (lineIdx < 0 || lineIdx >= lines.length) continue;
        const lineText = lines[lineIdx];

        // --- .con / .inc / .rcm shared prefix fix ---
        if (code === "BAD_ENVMAP_PREFIX" || code === "BAD_RCM_FACE_PREFIX") {
            const m = /([A-Za-z0-9_-]+)([\\/])levels([\\/])/i.exec(lineText);
            if (m && m[1].toLowerCase() !== "bf1942") {
                const start = m.index;
                const end = m.index + m[1].length;
                pushLineReplace(
                    di,
                    `Replace '${m[1]}/levels/' with 'bf1942/levels/'`,
                    lineIdx,
                    start,
                    end,
                    "bf1942",
                    true
                );
            }
            continue;
        }

        // --- .con / .inc fixes ---
        if (languageId === "bf1942") {
            if (code === "DUPLICATE_TEMPLATE_CREATE") {
                // Only offer `.create -> .active` when types match (never on type-conflict ERRORs,
                // where switching to `.active` would mutate the wrong template class).
                const isTypeConflict = di.severity === 0 || /conflicting type/i.test(msg);
                const m = !isTypeConflict
                    ? /^(\s*)(ObjectTemplate|GeometryTemplate)\.create\s+[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_-]*)(.*)$/i.exec(lineText)
                    : null;
                if (m) {
                    const cls = m[2];
                    const activeCmd = cls.toLowerCase() === "objecttemplate" ? "ObjectTemplate.active" : "GeometryTemplate.setActive";
                    pushLineReplace(
                        di,
                        `Convert to '${activeCmd} ${m[3]}'`,
                        lineIdx,
                        0,
                        lineText.length,
                        `${m[1]}${activeCmd} ${m[3]}${m[4]}`,
                        true
                    );
                }
                continue;
            }

            if (code === "BF2_CONTAMINATION") {
                const mSafe = /^(\s*)(ObjectTemplate|GeometryTemplate)\.activeSafe\s+[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_-]*)(.*)$/i.exec(lineText);
                if (mSafe) {
                    const activeCmd = mSafe[2].toLowerCase() === "objecttemplate" ? "ObjectTemplate.active" : "GeometryTemplate.setActive";
                    pushLineReplace(
                        di,
                        `Convert BF2 'activeSafe' to Refractor 1 '${activeCmd} ${mSafe[3]}'`,
                        lineIdx,
                        0,
                        lineText.length,
                        `${mSafe[1]}${activeCmd} ${mSafe[3]}${mSafe[4]}`,
                        true
                    );
                }
                const mGfa = /\bGenericFireArm\b/i.exec(lineText);
                if (mGfa) {
                    pushLineReplace(
                        di,
                        "Replace BF2 'GenericFireArm' with 'HandFireArms'",
                        lineIdx,
                        mGfa.index,
                        mGfa.index + mGfa[0].length,
                        "HandFireArms",
                        true
                    );
                    pushLineReplace(
                        di,
                        "Replace BF2 'GenericFireArm' with 'FireArms' (mounted weapon)",
                        lineIdx,
                        mGfa.index,
                        mGfa.index + mGfa[0].length,
                        "FireArms",
                        false
                    );
                }
                const mCar2 = /\b(?:c_)?ETNewCar2\b/i.exec(lineText);
                if (mCar2) {
                    pushLineReplace(
                        di,
                        "Replace BF2 'ETNewCar2' with Refractor 1 'c_ETCar'",
                        lineIdx,
                        mCar2.index,
                        mCar2.index + mCar2[0].length,
                        "c_ETCar",
                        true
                    );
                }
                continue;
            }

            if (code === "VEC3_SCALAR_SHORTHAND") {
                const m = /^(\s*[A-Za-z_][A-Za-z0-9_.]*\s+)([+-]?(?:\d+(?:\.\d*)?|\.\d+))(\s*(?:rem\b.*)?)$/i.exec(lineText);
                if (m) {
                    const val = m[2];
                    const start = m[1].length;
                    const end = start + val.length;
                    pushLineReplace(
                        di,
                        `Expand scalar '${val}' to Vec3 '${val}/${val}/${val}'`,
                        lineIdx,
                        start,
                        end,
                        `${val}/${val}/${val}`,
                        true
                    );
                }
                continue;
            }

            if (code === "MISSING_MENU_TEXTURE" && msg.includes("leading '../../'")) {
                const m = /^(\s*game\.(?:setLoadPicture|setServerInfoIcon)\s+)("?)([^"\s]+)("?)/i.exec(lineText);
                if (m && !m[3].startsWith("../../")) {
                    const pathStart = m[1].length + m[2].length;
                    pushLineReplace(
                        di,
                        "Prepend '../../' (menu textures resolve relative to Menu/Texture/)",
                        lineIdx,
                        pathStart,
                        pathStart,
                        "../../",
                        true
                    );
                }
                continue;
            }

            if (code === "UNKNOWN_ENGINE_PROPERTY" || code === "UNKNOWN_CLASS_METHOD") {
                const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(lineText);
                if (m && docs) {
                    const clsName = m[2];
                    const badMethod = m[3];
                    const activeCtx = typeof findActiveTemplateContext === "function"
                        ? findActiveTemplateContext(lines, lineIdx)
                        : null;
                    const cands = suggestRetailMethods(docs, clsName, badMethod, activeCtx, isPropertyValidForType, 3);
                    const methStart = m[1].length + clsName.length + 1;
                    const methEnd = methStart + badMethod.length;
                    cands.forEach((cand, idx) => {
                        pushLineReplace(
                            di,
                            `Replace with '${clsName}.${cand}' (retail BF1942.exe)`,
                            lineIdx,
                            methStart,
                            methEnd,
                            cand,
                            idx === 0
                        );
                    });
                }
                continue;
            }

            if (code === "UNKNOWN_TEMPLATE_TYPE") {
                const m = /^(\s*(ObjectTemplate|GeometryTemplate|LodSelectorTemplate|aiTemplatePlugin)\.create\s+)([A-Za-z_][A-Za-z0-9_]*)/i.exec(lineText);
                if (m && docs) {
                    const cands = suggestRetailTypes(docs, m[2], m[3], 3);
                    const typeStart = m[1].length;
                    const typeEnd = typeStart + m[3].length;
                    cands.forEach((cand, idx) => {
                        pushLineReplace(
                            di,
                            `Replace unknown type '${m[3]}' with '${cand}'`,
                            lineIdx,
                            typeStart,
                            typeEnd,
                            cand,
                            idx === 0
                        );
                    });
                }
                continue;
            }

            if (code === "SYNTAX_UNCLOSED_IF") {
                pushAppendEof(di, "Insert matching 'endif' at end of file", "endif", true);
                continue;
            }

            if (code === "SYNTAX_UNCLOSED_REM") {
                pushAppendEof(di, "Insert matching 'endrem' at end of file", "endrem", true);
                continue;
            }

            if (
                code === "SYNTAX_UNEXPECTED_ENDIF" ||
                code === "SYNTAX_UNEXPECTED_ENDREM" ||
                code === "SYNTAX_UNEXPECTED_ELSE" ||
                code === "SYNTAX_UNEXPECTED_ELSEIF"
            ) {
                const indent = (/^(\s*)/.exec(lineText) || ["", ""])[1];
                pushLineReplace(
                    di,
                    `Comment out stray '${lineText.trim().split(/\s+/)[0]}'`,
                    lineIdx,
                    indent.length,
                    indent.length,
                    "rem ",
                    true
                );
                continue;
            }
        }

        // --- .ssc fixes ---
        if (languageId === "bf1942-ssc") {
            if (code === "SSC_UNCLOSED_EFFECT") {
                // Check if there is a typo'd endEffec line below this beginEffect
                let foundTypo = false;
                for (let j = lineIdx + 1; j < lines.length; j++) {
                    const mt = /^(\s*)(endEffec|endEfect|endeffe)\b/i.exec(lines[j]);
                    if (mt) {
                        foundTypo = true;
                        pushLineReplace(
                            di,
                            `Fix typo '${mt[2]}' -> 'endEffect' (line ${j + 1})`,
                            j,
                            mt[1].length,
                            mt[1].length + mt[2].length,
                            "endEffect",
                            true
                        );
                        break;
                    }
                }
                pushAppendEof(di, "Insert matching 'endEffect' at end of file", "endEffect", !foundTypo);
                continue;
            }

            if (code === "SSC_UNEXPECTED_END_EFFECT") {
                const indent = (/^(\s*)/.exec(lineText) || ["", ""])[1];
                pushLineReplace(di, "Comment out stray 'endEffect'", lineIdx, indent.length, indent.length, "# ", true);
                continue;
            }

            if (code === "SSC_INVALID_EFFECT_DEST") {
                const m = /^(\s*controlDestination\s+)(\S*)/i.exec(lineText);
                if (m) {
                    const start = m[1].length;
                    const end = start + m[2].length;
                    pushLineReplace(di, "Replace controlDestination with 'Volume'", lineIdx, start, end, "Volume", true);
                    pushLineReplace(di, "Replace controlDestination with 'Pitch'", lineIdx, start, end, "Pitch", false);
                }
                continue;
            }

            if (code === "SSC_INVALID_ENVELOPE") {
                const m = /^(\s*envelope\s+)(\S*)/i.exec(lineText);
                if (m) {
                    const start = m[1].length;
                    const end = start + m[2].length;
                    pushLineReplace(di, "Replace envelope with 'Ramp'", lineIdx, start, end, "Ramp", true);
                    pushLineReplace(di, "Replace envelope with 'Linear'", lineIdx, start, end, "Linear", false);
                }
                continue;
            }

            if (code === "SSC_INVALID_TRIGGER") {
                const m = /^(\s*trigger\s+)(\S*)/i.exec(lineText);
                if (m) {
                    const start = m[1].length;
                    const end = start + m[2].length;
                    pushLineReplace(di, "Replace trigger with 'Volume'", lineIdx, start, end, "Volume", true);
                    pushLineReplace(di, "Replace trigger with 'Release'", lineIdx, start, end, "Release", false);
                }
                continue;
            }

            if (code === "SSC_INVALID_RANDOM_PITCH") {
                const m = /^(\s*randomStartPitch\s+)([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*$/i.exec(lineText);
                if (m) {
                    const val = m[2];
                    const start = m[1].length;
                    const end = start + val.length;
                    pushLineReplace(
                        di,
                        `Expand to '${val} / ${val}'`,
                        lineIdx,
                        start,
                        end,
                        `${val} / ${val}`,
                        true
                    );
                }
                continue;
            }
        }

        // --- .rs fixes ---
        if (languageId === "bf1942-rs") {
            if (code === "RS_TEXTURE_PARENT_TRAVERSAL") {
                const m = /^(\s*texture\s+")([^"]+)(")/i.exec(lineText);
                if (m) {
                    const norm = m[2].replace(/\\/g, "/");
                    // Strip leading ../ segments or collapse interior dir/../ segments to mod-root path
                    let cleaned = norm.replace(/^(?:\.\.\/)+/, "");
                    if (/(?:^|\/)\.\.(?:\/|$)/.test(cleaned)) {
                        const segs = [];
                        for (const seg of cleaned.split("/")) {
                            if (seg === "..") {
                                if (segs.length > 0) segs.pop();
                            } else if (seg && seg !== ".") {
                                segs.push(seg);
                            }
                        }
                        cleaned = segs.join("/");
                    }
                    if (cleaned && !/(?:^|\/)\.\.(?:\/|$)/.test(cleaned)) {
                        const start = m[1].length;
                        const end = start + m[2].length;
                        const isCtd = (di.severity === 0) || /\bCTD\b/i.test(di.message || "");
                        const reason = isCtd ? "fixes BF1942 CTD" : "fixes TextureManager dot-truncation";
                        pushLineReplace(
                            di,
                            `Remove '../' traversal -> "${cleaned}" (${reason})`,
                            lineIdx,
                            start,
                            end,
                            cleaned,
                            true
                        );
                    }
                }
                continue;
            }

            if (code === "RS_INVALID_BLEND_MODE") {
                const m = /^(\s*(?:blendSrc|blendDest)\s+)([^\s;]+)/i.exec(lineText);
                if (m) {
                    const bad = m[2].toLowerCase();
                    const ranked = RS_VALID_BLEND_MODES
                        .map((mode) => ({ mode, dist: levenshtein(bad, mode.toLowerCase()) }))
                        .sort((a, b) => (a.dist - b.dist) || a.mode.localeCompare(b.mode))
                        .slice(0, 3);
                    const start = m[1].length;
                    const end = start + m[2].length;
                    ranked.forEach((r, idx) => {
                        pushLineReplace(
                            di,
                            `Replace blend mode with '${r.mode}'`,
                            lineIdx,
                            start,
                            end,
                            r.mode,
                            idx === 0
                        );
                    });
                }
                continue;
            }

            if (code === "RS_INVALID_BOOL") {
                const m = /^(\s*[A-Za-z_][A-Za-z0-9_]*\s+)([^\s;]+)/i.exec(lineText);
                if (m) {
                    const rawLow = m[2].toLowerCase();
                    const start = m[1].length;
                    const end = start + m[2].length;
                    if (rawLow === "1" || rawLow === "yes" || rawLow === "on") {
                        pushLineReplace(di, "Replace with 'true'", lineIdx, start, end, "true", true);
                    } else if (rawLow === "0" || rawLow === "no" || rawLow === "off") {
                        pushLineReplace(di, "Replace with 'false'", lineIdx, start, end, "false", true);
                    } else {
                        pushLineReplace(di, "Replace with 'true'", lineIdx, start, end, "true", true);
                        pushLineReplace(di, "Replace with 'false'", lineIdx, start, end, "false", false);
                    }
                }
                continue;
            }

            if (code === "RS_ALPHATEST_OUT_OF_RANGE") {
                const m = /^(\s*alphaTestRef\s+)([^\s;]+)/i.exec(lineText);
                if (m) {
                    const num = parseFloat(m[2]);
                    if (!Number.isNaN(num)) {
                        const start = m[1].length;
                        const end = start + m[2].length;
                        const clamped = num < 0 ? "0.0" : "1.0";
                        if (num > 1 && num <= 255) {
                            const norm = (num / 255).toFixed(3).replace(/0+$/, "").replace(/\.$/, ".0");
                            pushLineReplace(di, `Normalize ${m[2]}/255 -> ${norm}`, lineIdx, start, end, norm, true);
                            pushLineReplace(di, `Clamp alphaTestRef to ${clamped}`, lineIdx, start, end, clamped, false);
                        } else {
                            pushLineReplace(di, `Clamp alphaTestRef to ${clamped}`, lineIdx, start, end, clamped, true);
                        }
                    }
                }
                continue;
            }

            if (code === "RS_INVALID_COLOR") {
                const m = /^(\s*material(?:Diffuse|Ambient|Specular)\s+)([^;]+)/i.exec(lineText);
                if (m) {
                    const toks = m[2].trim().split(/\s+/).filter(Boolean);
                    const allNum = toks.length > 0 && toks.every((t) => !Number.isNaN(parseFloat(t)));
                    const start = m[1].length;
                    const end = start + m[2].trimEnd().length;
                    if (allNum && toks.length === 1) {
                        const v = toks[0];
                        pushLineReplace(di, `Expand to RGB '${v} ${v} ${v}'`, lineIdx, start, end, `${v} ${v} ${v}`, true);
                    } else if (allNum && toks.length === 2) {
                        pushLineReplace(di, `Complete RGB '${toks[0]} ${toks[1]} 0'`, lineIdx, start, end, `${toks[0]} ${toks[1]} 0`, true);
                    }
                }
                continue;
            }

            if (code === "RS_WATER_SHADER_ON_MESH" || code === "RS_UNKNOWN_SHADER_CLASS") {
                const m = /^(\s*subshader\s+"[^"]*"\s+")([^"]*)(")/i.exec(lineText);
                if (m) {
                    const start = m[1].length;
                    const end = start + m[2].length;
                    const isWaterFile = /water/i.test(filePath);
                    pushLineReplace(
                        di,
                        'Replace subshader class with "StandardMesh/Default"',
                        lineIdx,
                        start,
                        end,
                        "StandardMesh/Default",
                        !isWaterFile
                    );
                    if (code === "RS_UNKNOWN_SHADER_CLASS" && isWaterFile) {
                        pushLineReplace(
                            di,
                            'Replace subshader class with "PatchTerrain/Water"',
                            lineIdx,
                            start,
                            end,
                            "PatchTerrain/Water",
                            true
                        );
                    }
                }
                continue;
            }

            if (code === "RS_UNBALANCED_BRACES" && msg.includes("Unclosed opening brace")) {
                pushAppendEof(di, "Insert closing '}' at end of file", "}", true);
                continue;
            }
        }
    }

    return results;
}

/**
 * Register VS Code CodeActionProvider(s) for BF1942 .con/.inc, .ssc, .rs, and .rcm files.
 */
function registerQuickFixProviders(vscode, docs, helpers = {}) {
    const provider = {
        provideCodeActions(document, _range, context) {
            if (!document || !context || !Array.isArray(context.diagnostics) || context.diagnostics.length === 0) {
                return [];
            }
            // Never offer text edits inside read-only packed .rfa virtual tabs
            if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled") {
                return [];
            }

            const isRcm = /\.rcm$/i.test(document.fileName || "");
            const langId = isRcm ? "rcm" : document.languageId;
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) {
                lines.push(document.lineAt(i).text);
            }

            const plainDiags = context.diagnostics.map((d) => ({
                code: getDiagCode(d),
                message: d.message || "",
                line: d.range ? d.range.start.line : 0
            }));

            const computed = computeQuickFixes({
                languageId: langId,
                filePath: document.fileName || "",
                lines,
                diagnostics: plainDiags,
                docs,
                findActiveTemplateContext: helpers.findActiveTemplateContext || null,
                isPropertyValidForType: helpers.isPropertyValidForType || null
            });

            return computed.map((fix) => {
                const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
                action.isPreferred = Boolean(fix.isPreferred);
                if (context.diagnostics[fix.diagIndex]) {
                    action.diagnostics = [context.diagnostics[fix.diagIndex]];
                }
                const edit = new vscode.WorkspaceEdit();
                for (const e of fix.edits) {
                    edit.replace(
                        document.uri,
                        new vscode.Range(e.startLine, e.startChar, e.endLine, e.endChar),
                        e.newText
                    );
                }
                action.edit = edit;
                return action;
            });
        }
    };

    const meta = { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] };
    return [
        vscode.languages.registerCodeActionsProvider(
            [
                { language: "bf1942", scheme: "file" },
                { language: "bf1942", scheme: "untitled" },
                { language: "bf1942-ssc", scheme: "file" },
                { language: "bf1942-ssc", scheme: "untitled" },
                { language: "bf1942-rs", scheme: "file" },
                { language: "bf1942-rs", scheme: "untitled" },
                { scheme: "file", pattern: "**/*.rcm" }
            ],
            provider,
            meta
        )
    ];
}

module.exports = {
    RS_VALID_BLEND_MODES,
    levenshtein,
    suggestRetailMethods,
    suggestRetailTypes,
    computeQuickFixes,
    registerQuickFixProviders
};
