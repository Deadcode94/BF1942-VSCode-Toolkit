"use strict";

const fs = require("fs");
const path = require("path");

let cachedDocs = null;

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
        cachedDocs = { properties: {}, types: {}, constants: {} };
    }
    return cachedDocs;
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
 * Resolve hover markdown for a line and character offset in a .con/.inc file.
 * Returns { markdown: string, start: number, end: number } or null.
 */
function resolveConHover(docs, lineText, charIndex) {
    if (!docs || /^\s*rem\b/i.test(lineText)) {
        return null;
    }

    // 1. Hovering on a Class.property token (e.g. ObjectTemplate.setTorque)
    const cmdMatch = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(lineText);
    if (cmdMatch) {
        const cmdStart = cmdMatch[1].length;
        const cmdEnd = cmdStart + cmdMatch[2].length + 1 + cmdMatch[3].length;
        if (charIndex >= cmdStart && charIndex <= cmdEnd) {
            const propDoc = findPropertyDoc(docs, cmdMatch[2], cmdMatch[3]);
            if (propDoc) {
                const parts = [`\`${propDoc.usage}\``];
                if (propDoc.description) {
                    parts.push(propDoc.description);
                }
                if (Array.isArray(propDoc.args) && propDoc.args.length > 0) {
                    parts.push("**Arguments**\n" + propDoc.args.map((a) => `- ${a}`).join("\n"));
                }
                if (propDoc.types) {
                    parts.push(`**Used in:** ${propDoc.types}`);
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
                const md = `**${typeDoc.class} Type: \`${typeDoc.name}\`**\n\n${typeDoc.description}`;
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

    // 4. Hovering on any engine constant, CRD_* distribution, or named enum (VC*, VT*, TT*, AB*, CHT*, BM*, PM*, GPM_*, c_*)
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

        // Context-safe prefix fallback for custom/mod-specific enum names (e.g., VTStratos on setVehicleType)
        if (Array.isArray(docs.prefixes)) {
            const cmdLower = cmdMatch ? `${cmdMatch[2]}.${cmdMatch[3]}`.toLowerCase() : "";
            const alwaysSafe = new Set(["CRD_", "c_PGF", "c_ET", "c_PI", "c_GI", "c_CG", "c_Seat", "c_Asm", "c_Sst", "c_BfSoldier", "c_DT", "c_NI", "c_CM", "c_EM_", "GPM_", "CHT"]);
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

/**
 * Extract outline entries from .con/.inc text lines (skipping comments and beginrem blocks).
 * Returns an array of { name, detail, kindKey, startLine, endLine }.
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

    // Compute endLine for each block so breadcrumbs and Outline selection stay accurate
    for (let idx = 0; idx < rawEntries.length; idx++) {
        const nextStart = idx + 1 < rawEntries.length ? rawEntries[idx + 1].startLine - 1 : lines.length - 1;
        rawEntries[idx].endLine = Math.max(rawEntries[idx].startLine, nextStart);
    }

    return rawEntries;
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
 * VS Code extension activation entrypoint.
 */
function activate(context) {
    const vscode = require("vscode");
    const docs = loadDocs(context.extensionPath);

    // 1. MDT Hover Documentation for .con / .inc
    const hoverProvider = vscode.languages.registerHoverProvider("bf1942", {
        provideHover(document, position) {
            const lineText = document.lineAt(position.line).text;
            const hit = resolveConHover(docs, lineText, position.character);
            if (!hit) {
                return null;
            }
            const range = new vscode.Range(position.line, hit.start, position.line, hit.end);
            return new vscode.Hover(new vscode.MarkdownString(hit.markdown), range);
        }
    });

    // 2. Document Outline & Ctrl+Shift+O Go-to-Symbol for .con / .inc
    const symbolProvider = vscode.languages.registerDocumentSymbolProvider("bf1942", {
        provideDocumentSymbols(document) {
            const lines = [];
            for (let i = 0; i < document.lineCount; i++) {
                lines.push(document.lineAt(i).text);
            }
            const entries = extractConOutline(lines);
            return entries.map((e) => {
                const kind = vscode.SymbolKind[e.kindKey] ?? vscode.SymbolKind.Class;
                const fullRange = new vscode.Range(
                    e.startLine,
                    0,
                    e.endLine,
                    document.lineAt(e.endLine).text.length
                );
                const selRange = new vscode.Range(
                    e.startLine,
                    0,
                    e.startLine,
                    document.lineAt(e.startLine).text.length
                );
                return new vscode.DocumentSymbol(e.name, e.detail, kind, fullRange, selRange);
            });
        }
    });

    // 3. Smart .rs BF1942 Shader Auto-Detection (leaves real Rust .rs files untouched)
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

    context.subscriptions.push(hoverProvider, symbolProvider, openListener);
}

function deactivate() {}

module.exports = {
    activate,
    deactivate,
    loadDocs,
    findPropertyDoc,
    resolveConHover,
    extractConOutline,
    isBf1942ShaderText
};
