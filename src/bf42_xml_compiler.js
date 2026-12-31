"use strict";

/**
 * Clean-room MIT pure-JavaScript compilers for Battlefield 1942 binary UI & localization assets:
 *   1. `lexiconAll.xml` -> binary UTF-16LE `lexiconAll.dat` (with official DICE `cols * 4` column-pool trailer)
 *   2. `Menu/*.meme.xml` -> binary `MemeFile 2.0` (`dice::meme::*` UI scene graphs)
 *
 * Zero external dependencies: uses only built-in Node.js modules (`fs`, `path`).
 */

const fs = require("fs");
const path = require("path");
const {
    RfaError,
    atomicReplaceFile,
    discoverModXmlTargets
} = require("./rfa_archive");

const DEFAULT_LEXICON_LANGUAGES = [
    "English",
    "French",
    "Italian",
    "Spanish",
    "German",
    "Japanese",
    "Korean",
    "Chinese"
];

function decodeXmlEntities(text) {
    return String(text || "")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&amp;/g, "&");
}

/**
 * Lightweight deterministic XML element tree parser for `lexiconAll.xml` and `*.meme.xml`.
 */
function parseXmlDocument(xmlText) {
    const cleanXml = String(xmlText || "").replace(/^\uFEFF/, "");
    const root = { tag: "__doc__", attrs: {}, children: [], text: "" };
    const stack = [root];

    const tokenRe = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z0-9_:-]+)\s*>|<([A-Za-z0-9_:-]+)([^>]*?)(\/?)>|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(cleanXml)) !== null) {
        if (m[1] !== undefined) {
            const top = stack[stack.length - 1];
            top._rawText = (top._rawText || "") + m[1];
            top._hasCdata = true;
        } else if (m[2] !== undefined) {
            const closeTag = m[2];
            if (stack.length <= 1) {
                throw new RfaError("XML_PARSE_ERROR", `Unexpected closing tag </${closeTag}>.`);
            }
            const popped = stack.pop();
            if (popped.tag !== closeTag) {
                throw new RfaError(
                    "XML_PARSE_ERROR",
                    `Mismatched closing tag </${closeTag}> (expected </${popped.tag}>).`
                );
            }
        } else if (m[3] !== undefined) {
            const tag = m[3];
            const attrStr = m[4] || "";
            const selfClosing = m[5] === "/";
            const attrs = {};
            const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
            let am;
            while ((am = attrRe.exec(attrStr)) !== null) {
                attrs[am[1]] = decodeXmlEntities(am[2] !== undefined ? am[2] : am[3]);
            }
            const node = { tag, attrs, children: [], text: "" };
            stack[stack.length - 1].children.push(node);
            if (!selfClosing) {
                stack.push(node);
            }
        } else if (m[6] !== undefined) {
            const top = stack[stack.length - 1];
            top._rawText = (top._rawText || "") + m[6];
        }
    }

    if (stack.length !== 1) {
        throw new RfaError("XML_PARSE_ERROR", `Unclosed XML tag <${stack[stack.length - 1].tag}>.`);
    }
    if (root.children.length === 0) {
        throw new RfaError("XML_PARSE_ERROR", "XML document contains no root element.");
    }

    function finalizeNode(n) {
        if (n.children.length === 0) {
            n.text = n._hasCdata ? (n._rawText || "") : decodeXmlEntities(n._rawText || "");
        }
        delete n._rawText;
        delete n._hasCdata;
        for (const c of n.children) finalizeNode(c);
    }
    finalizeNode(root);
    return root.children[0];
}

// ============================================================================
// 1. Lexicon Compiler (`lexiconAll.xml` -> binary UTF-16LE `lexiconAll.dat`)
// ============================================================================

/**
 * Compile `lexiconAll.xml` text into a binary BF1942 `lexiconAll.dat` Buffer:
 *   - `uint32 LE rows` (1 header row + N entries)
 *   - `uint32 LE cols` (1 "LANGUAGE" key col + M language cols, default 9)
 *   - `rows * cols` sequential null-terminated (`0x0000`) UTF-16LE cells
 *   - Official DICE `cols * 4`-byte column-pool trailer:
 *       `col[0]` = UTF-16 code-unit count (char count incl. NUL)
 *       `col[1..cols-1]` = UTF-16LE byte count (incl. 2-byte NUL)
 */
function compileLexiconXmlToBuffer(xmlText, { includeTrailer = true } = {}) {
    const root = parseXmlDocument(xmlText);
    if (root.tag.toLowerCase() !== "lexicon") {
        throw new RfaError("XML_COMPILE_ERROR", `Expected <lexicon> root tag, got <${root.tag}>.`);
    }

    const languages = DEFAULT_LEXICON_LANGUAGES.slice();
    const langIndexByLower = new Map();
    for (let i = 0; i < languages.length; i++) {
        langIndexByLower.set(languages[i].toLowerCase(), i);
    }

    // First pass: discover any additional language columns (e.g. XPack2 10-column lexicons)
    const entries = [];
    for (const child of root.children) {
        if (child.tag.toLowerCase() !== "entry") continue;
        const word = String(child.attrs.word !== undefined ? child.attrs.word : (child.attrs.id || ""));
        const colsByLower = new Map();
        for (const colEl of child.children) {
            if (colEl.tag.toLowerCase() !== "col") continue;
            const lang = String(colEl.attrs.language || colEl.attrs.name || "").trim();
            if (!lang) continue;
            const low = lang.toLowerCase();
            if (!langIndexByLower.has(low)) {
                langIndexByLower.set(low, languages.length);
                languages.push(lang);
            }
            colsByLower.set(low, colEl.text || "");
        }
        entries.push({ word, colsByLower });
    }

    const totalRows = 1 + entries.length;
    const totalCols = 1 + languages.length;

    const colUnits = new Array(totalCols).fill(0);
    const colBytes = new Array(totalCols).fill(0);
    const cellBuffers = [];

    function pushRow(cells) {
        for (let c = 0; c < totalCols; c++) {
            const str = String(cells[c] || "");
            const encoded = Buffer.from(`${str}\0`, "utf16le");
            cellBuffers.push(encoded);
            colBytes[c] += encoded.length;
            colUnits[c] += encoded.length >>> 1;
        }
    }

    // Row 0: Header row ("LANGUAGE", "English", "French", ...)
    pushRow(["LANGUAGE", ...languages]);

    // Rows 1..N: Localization entries
    const langLowers = languages.map((l) => l.toLowerCase());
    for (const entry of entries) {
        const row = [entry.word];
        for (const low of langLowers) {
            row.push(entry.colsByLower.get(low) || "");
        }
        pushRow(row);
    }

    const headerBuf = Buffer.allocUnsafe(8);
    headerBuf.writeUInt32LE(totalRows >>> 0, 0);
    headerBuf.writeUInt32LE(totalCols >>> 0, 4);

    if (!includeTrailer) {
        return Buffer.concat([headerBuf, ...cellBuffers]);
    }

    const trailerBuf = Buffer.allocUnsafe(totalCols * 4);
    trailerBuf.writeUInt32LE(colUnits[0] >>> 0, 0);
    for (let c = 1; c < totalCols; c++) {
        trailerBuf.writeUInt32LE(colBytes[c] >>> 0, c * 4);
    }
    return Buffer.concat([headerBuf, ...cellBuffers, trailerBuf]);
}

// ============================================================================
// 2. MemeFile 2.0 Compiler (`Menu/*.meme.xml` -> binary `dice::meme::*`)
// ============================================================================

function isMemeNodeTag(tag) {
    return /Node(?:2|Int|Size)?$/.test(tag);
}

function isMemeStyleTag(tag) {
    return /Style2?$/.test(tag);
}

function encodeU16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v >>> 0, 0);
    return b;
}

function encodeU32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v >>> 0, 0);
    return b;
}

function encodeI32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeInt32LE(Number(v) | 0, 0);
    return b;
}

function encodeF32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatLE(Number(v), 0);
    return b;
}

function encodeStr8(s) {
    const raw = Buffer.from(String(s || ""), "latin1");
    if (raw.length > 255) {
        throw new RfaError("XML_COMPILE_ERROR", `MemeFile 8-bit string exceeds 255 bytes (${raw.length}): '${s.slice(0, 40)}...'`);
    }
    const b = Buffer.allocUnsafe(1 + raw.length);
    b[0] = raw.length;
    raw.copy(b, 1);
    return b;
}

function encodeStr32(s) {
    const raw = Buffer.from(String(s || ""), "latin1");
    const b = Buffer.allocUnsafe(4 + raw.length);
    b.writeUInt32LE(raw.length >>> 0, 0);
    raw.copy(b, 4);
    return b;
}

function encodeWstr32(s) {
    const raw = Buffer.from(String(s || ""), "utf16le");
    const b = Buffer.allocUnsafe(4 + raw.length);
    b.writeUInt32LE((raw.length >>> 1) >>> 0, 0);
    raw.copy(b, 4);
    return b;
}

/**
 * Compile a `Menu/*.meme.xml` UI scene graph into a binary `MemeFile 2.0` Buffer.
 * Supports both MemeEdit/Henk `<g>` flattened XML and nested `Next node` XML dialects.
 */
function compileMemeXmlToBuffer(xmlText) {
    const tree = parseXmlDocument(xmlText);
    if (tree.tag !== "MemeFile") {
        throw new RfaError("XML_COMPILE_ERROR", `Expected <MemeFile> root tag, got <${tree.tag}>.`);
    }

    const strings = ["MemeFile 2.0"];
    const strMap = new Map([["MemeFile 2.0", 0]]);

    function intern(s) {
        if (!s) return 0;
        if (strMap.has(s)) return strMap.get(s);
        const id = strings.length;
        strings.push(s);
        strMap.set(s, id);
        return id;
    }

    function splitInlineNextSiblings(n, hasXmlNextSibling) {
        // 1. Explicit nested `description="Next node"` dialect (Readout Scripts style)
        if (
            !hasXmlNextSibling &&
            n.children.length >= 1 &&
            String(n.children[0].attrs.description || "").toLowerCase() === "next node"
        ) {
            const c0 = n.children[0];
            const inlineSibs = c0.tag === "g" ? c0.children : [c0];
            return { inlineSibs, ownChildren: n.children.slice(1) };
        }
        // 2. <NameNode> with 1 child in nested dialect (since NameNode has 0 own fields)
        if (!hasXmlNextSibling && n.tag === "NameNode" && n.children.length === 1) {
            const c0 = n.children[0];
            const inlineSibs = c0.tag === "g" ? c0.children : [c0];
            return { inlineSibs, ownChildren: [] };
        }
        // 3. <VariableEffectNode> in MemeEdit/Henk dialect wraps its inherited Node::m_nextSibling
        //    target list inside its first child (<g description="Button">)
        if (!hasXmlNextSibling && n.tag === "VariableEffectNode" && n.children.length === 3) {
            const c0 = n.children[0];
            const inlineSibs = c0.tag === "g" ? c0.children : [c0];
            return { inlineSibs, ownChildren: n.children.slice(1) };
        }
        return { inlineSibs: null, ownChildren: n.children };
    }

    function encodeNodePtr(nodes, idx) {
        if (!nodes || idx >= nodes.length) {
            return Buffer.concat([encodeU32(8), encodeU16(0), encodeU16(0)]);
        }
        const n = nodes[idx];
        if (n.tag === "NodePlaceholder") {
            const nameId = n.attrs.name ? intern(n.attrs.name) : 0;
            return Buffer.concat([encodeU32(8), encodeU16(nameId), encodeU16(0)]);
        }
        const nameId = n.attrs.name ? intern(n.attrs.name) : 0;
        const classId = intern(`dice::meme::${n.tag}`);
        const { inlineSibs, ownChildren } = splitInlineNextSiblings(n, idx + 1 < nodes.length);
        const nextPtrBytes = inlineSibs ? encodeNodePtr(inlineSibs, 0) : encodeNodePtr(nodes, idx + 1);
        const ownBytes = encodeNodeOwnFields(n, ownChildren);
        return Buffer.concat([
            encodeU32(8 + nextPtrBytes.length + ownBytes.length),
            encodeU16(nameId),
            encodeU16(classId),
            nextPtrBytes,
            ownBytes
        ]);
    }

    function encodeRootNodeChain(nodes) {
        if (!nodes || nodes.length === 0) {
            return encodeU16(0);
        }
        const first = nodes[0];
        if (first.tag === "NodePlaceholder") {
            return encodeU16(0);
        }
        const classId = intern(`dice::meme::${first.tag}`);
        const { inlineSibs, ownChildren } = splitInlineNextSiblings(first, nodes.length > 1);
        const nextPtrBytes = inlineSibs ? encodeNodePtr(inlineSibs, 0) : encodeNodePtr(nodes, 1);
        const ownBytes = encodeNodeOwnFields(first, ownChildren);
        return Buffer.concat([encodeU16(classId), nextPtrBytes, ownBytes]);
    }

    function encodeNodeOwnFields(n, childrenList) {
        if (n.tag === "PictureNode" && childrenList.length === 0) {
            return encodeStr8(n.text);
        }
        if (n.tag === "PathNode" && childrenList.length === 0) {
            return Buffer.alloc(0);
        }
        if (childrenList.length === 0) {
            return Buffer.alloc(0);
        }
        const parts = new Array(childrenList.length);
        for (let i = 0; i < childrenList.length; i++) {
            parts[i] = encodeFieldElement(childrenList[i]);
        }
        return Buffer.concat(parts);
    }

    function encodeFieldElement(el) {
        const t = el.tag;

        // 1. Raw primitives
        if (t === "Float") return encodeF32(el.text.trim() || "0");
        if (t === "Int32") return encodeI32(el.text.trim() || "0");
        if (t === "Byte") return Buffer.from([Number(el.text.trim() || "0") & 0xff]);
        if (t === "Boolean") {
            const low = el.text.trim().toLowerCase();
            return Buffer.from([low === "true" || low === "1" ? 1 : 0]);
        }
        if (t === "String8" || t === "FontString" || t === "SoundString") {
            return encodeStr8(el.text);
        }
        if (t === "String" || t === "String32") {
            return encodeStr32(el.text);
        }
        if (t === "Wstring" || t === "Wstring32") {
            return encodeWstr32(el.text);
        }

        // 2. Child NodePtr slot inside a parent Node
        if (t === "g") {
            return encodeNodePtr(el.children, 0);
        }
        if (t === "NodePlaceholder" || isMemeNodeTag(t)) {
            return encodeNodePtr([el], 0);
        }

        // 3. Typed NULL Object* placeholders (ActionPlaceholder, DataPlaceholder, EffectPlaceholder, etc.)
        if (t.endsWith("Placeholder")) {
            const nameId = el.attrs.name ? intern(el.attrs.name) : 0;
            return Buffer.concat([encodeU32(8), encodeU16(nameId), encodeU16(0)]);
        }

        // 4. Non-Node dice::meme::* Object* pointer ([u32 8 + body.len][u16 nameId][u16 classId][body])
        const nameId = el.attrs.name ? intern(el.attrs.name) : 0;
        const classId = intern(`dice::meme::${t}`);
        let body;

        if (el.children.length === 0) {
            if (t === "BoolData") {
                const low = el.text.trim().toLowerCase();
                body = Buffer.from([low === "true" || low === "1" ? 1 : 0]);
            } else if (t === "FloatData") {
                body = encodeF32(el.text.trim() || "0");
            } else if (t === "IntData") {
                body = encodeI32(el.text.trim() || "0");
            } else if (t === "StringData") {
                body = encodeStr32(el.text);
            } else if (t === "WstringData") {
                body = encodeWstr32(el.text);
            } else if (isMemeStyleTag(t)) {
                body = encodeStr8(el.text);
            } else {
                body = Buffer.alloc(0);
            }
        } else {
            body = Buffer.concat(el.children.map((ch) => encodeFieldElement(ch)));
        }

        return Buffer.concat([encodeU32(8 + body.length), encodeU16(nameId), encodeU16(classId), body]);
    }

    const bodyBuf = encodeRootNodeChain(tree.children);
    const headerParts = new Array(strings.length + 2);
    for (let i = 0; i < strings.length; i++) {
        headerParts[i] = encodeStr8(strings[i]);
    }
    headerParts[strings.length] = Buffer.from([0]);
    headerParts[strings.length + 1] = bodyBuf;
    return Buffer.concat(headerParts);
}

// ============================================================================
// 3. Batch & Mod-Level XML Compilation Pipeline
// ============================================================================

/**
 * Compile a list of `{ kind: "lexicon" | "menu", source: string, output: string }` jobs atomically.
 * Returns `{ compiled: [...], errors: [...] }` matching `rfa_bridge.py` 1:1.
 */
function compileXmlJobs(jobs) {
    const compiled = [];
    const errors = [];

    for (const job of jobs || []) {
        const kind = String(job.kind || "");
        const src = String(job.source || "");
        const outPath = String(job.output || "");
        const tmpPath = `${outPath}.bf42tmp`;
        try {
            const xmlText = fs.readFileSync(src, "utf8");
            let binaryBuf;
            if (kind === "lexicon") {
                binaryBuf = compileLexiconXmlToBuffer(xmlText);
            } else if (kind === "menu") {
                binaryBuf = compileMemeXmlToBuffer(xmlText);
            } else {
                throw new RfaError("XML_COMPILE_ERROR", `Unsupported XML compile kind: '${kind}'`);
            }
            const parentDir = path.dirname(outPath);
            if (parentDir) {
                fs.mkdirSync(parentDir, { recursive: true });
            }
            fs.writeFileSync(tmpPath, binaryBuf);
            atomicReplaceFile(tmpPath, outPath);
            compiled.push({
                kind,
                source: src,
                output: outPath,
                size: binaryBuf.length
            });
        } catch (err) {
            try {
                if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch (_e) { /* ignore */ }
            errors.push({
                kind,
                source: src,
                output: outPath,
                error: err && err.message ? err.message : String(err)
            });
        }
    }

    return { compiled, errors };
}

/**
 * Discover and compile `lexiconAll.xml` and `Menu/*.meme.xml` under `modRoot`.
 * Returns payload matching `bf42_tool.py mod-compile-xml --json` 1:1.
 */
function compileModXmls(modRoot, { modName = null, onlyChanged = true } = {}) {
    const disc = discoverModXmlTargets(modRoot, modName);
    const toCompile = [];
    const skipped = [];

    for (const t of disc.targets) {
        if (onlyChanged && t.up_to_date) {
            skipped.push({
                kind: t.kind,
                name: t.name,
                source: t.source,
                output: t.output
            });
        } else {
            toCompile.push({
                kind: t.kind,
                source: t.source,
                output: t.output
            });
        }
    }

    const res = toCompile.length > 0 ? compileXmlJobs(toCompile) : { compiled: [], errors: [] };
    return {
        ok: res.errors.length === 0,
        mod_root: disc.mod_root,
        mod_name: disc.mod_name,
        only_changed: Boolean(onlyChanged),
        total_targets: disc.total_targets,
        compiled: res.compiled,
        skipped_up_to_date: skipped,
        errors: res.errors
    };
}

module.exports = {
    DEFAULT_LEXICON_LANGUAGES,
    decodeXmlEntities,
    parseXmlDocument,
    compileLexiconXmlToBuffer,
    compileMemeXmlToBuffer,
    compileXmlJobs,
    compileModXmls
};
