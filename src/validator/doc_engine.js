"use strict";

/**
 * Pure-JS read-only query engine & CLI for BF1942 (Refractor 1) MDT & engine docs.
 *
 * Clean-room 1:1 port of `Scripts/tools/bf42_doc.py` querying `data/mdt-docs.json`
 * with zero external dependencies and zero Python requirement.
 */

const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_MDT_DOCS_PATH = path.join(REPO_ROOT, "data", "mdt-docs.json");

function cmpCodepoint(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
}

function loadMdtDocs(mdtDocsPath = DEFAULT_MDT_DOCS_PATH) {
    let st = null;
    try {
        st = fs.statSync(mdtDocsPath);
    } catch (_err) {
        st = null;
    }
    if (!st || !st.isFile()) {
        const err = new Error(`Error: missing ${mdtDocsPath}`);
        err.exitCode = 2;
        throw err;
    }
    return JSON.parse(fs.readFileSync(mdtDocsPath, "utf8"));
}

function canonicalPropName(key, entry) {
    const cls = entry && entry.class;
    const name = entry && entry.name;
    if (cls && name) {
        return `${cls}.${name}`;
    }
    return key;
}

function formatPropEntry(key, entry) {
    const lines = [];
    const full = canonicalPropName(key, entry);
    const sig = entry.sig;
    const engine = entry.engine;
    const prov = entry.provenance;
    let header = full;
    if (sig) {
        header += `  ${sig}`;
    }
    if (prov === "retail_exe") {
        header += "  [retail_exe]";
    } else if (prov === "debug_exe_only") {
        header += "  [debug_exe_only]";
    } else if (prov === "unsupported") {
        const reason = entry.unsupportedReason || "not_in_exe";
        header += `  [UNSUPPORTED: ${reason}]`;
    } else if (engine === true) {
        header += "  [BF1942_r.exe verified]";
    }
    lines.push(header);

    if (entry.usage) {
        lines.push(`  Usage: ${entry.usage}`);
    }

    const valid = entry.validTypes;
    if (valid === "all") {
        lines.push("  Valid on: all template types");
    } else if (Array.isArray(valid) && valid.length > 0) {
        lines.push(`  Valid on (${valid.length}): ${valid.join(", ")}`);
    } else if (entry.types) {
        lines.push(`  Observed on: ${entry.types}`);
    }

    if (entry.description) {
        lines.push(`  Desc: ${entry.description}`);
    }

    if (Array.isArray(entry.args) && entry.args.length > 0) {
        for (const arg of entry.args.slice(0, 3)) {
            let text = String(arg);
            if (text.length > 160) {
                text = `${text.slice(0, 157)}...`;
            }
            lines.push(`  Arg: ${text}`);
        }
    }
    return lines.join("\n");
}

function lookupPropertyMatches(props, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return [];

    // 1. Exact full key match (e.g. "objecttemplate.settorque" or "ai.addbot")
    if (Object.prototype.hasOwnProperty.call(props, q)) {
        return [[q, props[q]]];
    }

    // 2. Exact match with set-prefix equivalence on full key
    const dotIdx = q.indexOf(".");
    if (dotIdx !== -1) {
        const ns = q.slice(0, dotIdx);
        const prop = q.slice(dotIdx + 1);
        const alt = prop.startsWith("set") ? `${ns}.${prop.slice(3)}` : `${ns}.set${prop}`;
        if (Object.prototype.hasOwnProperty.call(props, alt)) {
            return [[alt, props[alt]]];
        }
    }

    // 3. Exact suffix match on property name (with set-prefix equivalence)
    const bare = dotIdx !== -1 ? q.slice(dotIdx + 1) : q;
    const altBare = bare.startsWith("set") ? bare.slice(3) : `set${bare}`;
    const exactSuffix = [];
    for (const [k, v] of Object.entries(props)) {
        const kDot = k.indexOf(".");
        if (kDot === -1) continue;
        const p = k.slice(kDot + 1);
        if (p === bare || p === altBare) {
            exactSuffix.push([k, v]);
        }
    }
    if (exactSuffix.length > 0) {
        return exactSuffix.sort((a, b) => cmpCodepoint(a[0], b[0]));
    }

    // 4. Fallback: substring match on key
    const substr = [];
    for (const [k, v] of Object.entries(props)) {
        if (k.includes(q)) {
            substr.push([k, v]);
        }
    }
    return substr.sort((a, b) => cmpCodepoint(a[0], b[0]));
}

function findTypeMatrixEntry(data, typeName) {
    const target = String(typeName || "").trim().toLowerCase();
    const matrices = (data && data.typeMatrices) || {};
    for (const [matrixName, table] of Object.entries(matrices)) {
        if (table && Object.prototype.hasOwnProperty.call(table, target)) {
            return [matrixName, table[target]];
        }
    }
    return null;
}

function cmdDoc(args, data, out) {
    const props = (data && data.properties) || {};
    const matches = lookupPropertyMatches(props, args.query);
    if (matches.length === 0) {
        out.writeLine(`No property found matching '${args.query}'.`);
        return 1;
    }

    const limit = Number.isFinite(args.limit) ? args.limit : 5;
    const limited = limit >= 0 ? matches.slice(0, limit) : matches.slice(0, matches.length + limit);
    if (args.json) {
        const obj = {};
        for (const [k, v] of limited) obj[k] = v;
        out.writeLine(JSON.stringify(obj, null, 2));
        return 0;
    }

    for (let idx = 0; idx < limited.length; idx++) {
        if (idx > 0) out.writeLine("");
        out.writeLine(formatPropEntry(limited[idx][0], limited[idx][1]));
    }
    if (matches.length > limit) {
        out.writeLine(`\n... (${matches.length - limit} more matches; pass --limit to show more)`);
    }
    return 0;
}

function cmdType(args, data, out) {
    const matrices = (data && data.typeMatrices) || {};
    if (args.list || !args.name) {
        if (args.json) {
            const summary = {};
            for (const [m, tbl] of Object.entries(matrices)) {
                summary[m] = Object.entries(tbl || {})
                    .map(([k, v]) => (v && v.name) || k)
                    .sort(cmpCodepoint);
            }
            out.writeLine(JSON.stringify(summary, null, 2));
            return 0;
        }
        for (const [m, tbl] of Object.entries(matrices)) {
            const names = Object.entries(tbl || {})
                .map(([k, v]) => (v && v.name) || k)
                .sort(cmpCodepoint);
            out.writeLine(`${m} (${names.length} types):`);
            out.writeLine(`  ${names.join(", ")}`);
        }
        return 0;
    }

    const found = findTypeMatrixEntry(data, args.name);
    if (!found) {
        const tdict = (data && data.types) || {};
        const key = String(args.name).trim().toLowerCase();
        const entry = Object.prototype.hasOwnProperty.call(tdict, key) ? tdict[key] : null;
        if (entry) {
            if (args.json) {
                out.writeLine(JSON.stringify(entry, null, 2));
            } else {
                out.writeLine(`${entry.class || ""}.${entry.name || args.name}`);
                if (entry.description) {
                    out.writeLine(`  ${entry.description}`);
                }
            }
            return 0;
        }
        out.writeLine(`Unknown template type '${args.name}'. Run \`type --list\` to see all types.`);
        return 1;
    }

    const [matrixName, entry] = found;
    let propList = Array.isArray(entry.props) ? entry.props.slice() : [];
    if (args.filter) {
        const f = String(args.filter).trim().toLowerCase();
        propList = propList.filter((p) => String(p).toLowerCase().includes(f));
    }

    if (args.json) {
        out.writeLine(JSON.stringify({
            matrix: matrixName,
            name: entry.name || args.name,
            count: propList.length,
            props: propList
        }, null, 2));
        return 0;
    }

    const typesDb = (data && data.types) || {};
    const typeMeta = typesDb[String(args.name).trim().toLowerCase()] || {};
    out.writeLine(`${matrixName} :: ${entry.name || args.name} (${propList.length} properties)`);
    if (typeMeta.description) {
        out.writeLine(`  ${typeMeta.description}`);
    }
    if (propList.length > 0) {
        out.writeLine(`  ${propList.join(", ")}`);
    }
    return 0;
}

function cmdConst(args, data, out) {
    const enums = (data && data.enums) || {};
    const constants = (data && data.constants) || {};
    const merged = {};
    for (const [k, v] of Object.entries(constants)) {
        merged[k] = Object.assign({}, v);
    }
    for (const [k, v] of Object.entries(enums)) {
        merged[k] = Object.assign({}, merged[k] || {}, v);
    }

    const q = String(args.query || "").trim().toLowerCase();
    let matches = [];
    if (args.list || !q) {
        matches = Object.entries(merged).sort((a, b) => cmpCodepoint(a[0], b[0]));
    } else {
        for (const [k, v] of Object.entries(merged)) {
            if (
                k.includes(q) ||
                String(v.name || "").toLowerCase().includes(q) ||
                String(v.acronym || "").toLowerCase().includes(q) ||
                String(v.description || "").toLowerCase().includes(q)
            ) {
                matches.push([k, v]);
            }
        }
        matches.sort((a, b) => cmpCodepoint(a[0], b[0]));
    }

    if (matches.length === 0) {
        out.writeLine(`No constants or enums found matching '${args.query}'.`);
        return 1;
    }

    const limit = Number.isFinite(args.limit) ? args.limit : 30;
    const limited = limit >= 0 ? matches.slice(0, limit) : matches.slice(0, matches.length + limit);
    if (args.json) {
        const obj = {};
        for (const [k, v] of limited) obj[k] = v;
        out.writeLine(JSON.stringify(obj, null, 2));
        return 0;
    }

    for (const [, v] of limited) {
        const name = v.name !== undefined ? String(v.name) : "?";
        const val = v.value !== undefined && v.value !== null ? String(v.value) : "";
        const acro = v.acronym || "";
        const desc = v.description || "";
        let line = `  ${name.padEnd(34, " ")} = ${val.padEnd(6, " ")}`;
        if (acro) line += `  [${acro}]`;
        if (desc) line += `  ${desc}`;
        out.writeLine(line);
    }
    if (matches.length > limit) {
        out.writeLine(`... (${matches.length - limit} more; pass --limit to show more)`);
    }
    return 0;
}

function cmdSearch(args, data, out) {
    const props = (data && data.properties) || {};
    const q = String(args.query || "").trim().toLowerCase();
    const clsFilter = args.cls ? String(args.cls).trim().toLowerCase() : null;
    const typeFilter = args.typeName ? String(args.typeName).trim().toLowerCase() : null;

    let allowedProps = null;
    let allowedClass = null;
    if (typeFilter) {
        const found = findTypeMatrixEntry(data, typeFilter);
        if (!found) {
            out.writeLine(`Unknown template type '${args.typeName}'.`);
            return 1;
        }
        allowedClass = found[0].toLowerCase();
        allowedProps = new Set((found[1].props || []).map((p) => String(p).toLowerCase()));
    }

    const matches = [];
    for (const [k, v] of Object.entries(props)) {
        if (clsFilter && String((v && v.class) || "").toLowerCase() !== clsFilter) {
            continue;
        }
        if (allowedProps !== null) {
            const dotIdx = k.indexOf(".");
            const clsName = dotIdx !== -1 ? k.slice(0, dotIdx) : "";
            if (clsName !== allowedClass) continue;
            const bare = dotIdx !== -1 ? k.slice(dotIdx + 1) : k;
            const altBare = bare.startsWith("set") ? bare.slice(3) : `set${bare}`;
            if (!allowedProps.has(bare) && !allowedProps.has(altBare)) continue;
        }
        const haystack = [
            k,
            String((v && v.description) || ""),
            String((v && v.usage) || "")
        ].join(" ").toLowerCase();
        if (haystack.includes(q)) {
            matches.push([k, v]);
        }
    }

    matches.sort((a, b) => {
        const rankA = a[0].includes(q) ? 0 : 1;
        const rankB = b[0].includes(q) ? 0 : 1;
        if (rankA !== rankB) return rankA - rankB;
        return cmpCodepoint(a[0], b[0]);
    });

    if (matches.length === 0) {
        out.writeLine(`No properties matched search '${args.query}'.`);
        return 1;
    }

    const limit = Number.isFinite(args.limit) ? args.limit : 20;
    const limited = limit >= 0 ? matches.slice(0, limit) : matches.slice(0, matches.length + limit);
    if (args.json) {
        const obj = {};
        for (const [k, v] of limited) obj[k] = v;
        out.writeLine(JSON.stringify(obj, null, 2));
        return 0;
    }

    for (const [k, v] of limited) {
        const full = canonicalPropName(k, v);
        const sig = String((v && v.sig) || "");
        let desc = String((v && v.description) || "").replace(/\n/g, " ");
        if (desc.length > 90) {
            desc = `${desc.slice(0, 87)}...`;
        }
        out.writeLine(`  ${full.padEnd(42, " ")} ${sig.padEnd(26, " ")} ${desc}`);
    }
    if (matches.length > limit) {
        out.writeLine(`... (${matches.length - limit} more; pass --limit to show more)`);
    }
    return 0;
}

function cmdCheck(args, data, out) {
    const found = findTypeMatrixEntry(data, args.typeName);
    if (!found) {
        out.writeLine(`Unknown template type '${args.typeName}'.`);
        return 2;
    }

    const [matrixName, entry] = found;
    const validProps = new Set((entry.props || []).map((p) => String(p).toLowerCase()));
    const rawProp = String(args.prop || "").trim();
    const dotIdx = rawProp.indexOf(".");
    const bare = (dotIdx !== -1 ? rawProp.slice(dotIdx + 1) : rawProp).toLowerCase();
    const alt = bare.startsWith("set") ? bare.slice(3) : `set${bare}`;

    let matchedForm = null;
    if (validProps.has(bare)) {
        matchedForm = bare;
    } else if (validProps.has(alt)) {
        matchedForm = alt;
    }

    if (matchedForm) {
        const result = {
            valid: true,
            matrix: matrixName,
            type: entry.name || args.typeName,
            property: rawProp,
            matchedForm
        };
        if (args.json) {
            out.writeLine(JSON.stringify(result, null, 2));
        } else {
            const note = matchedForm !== bare ? ` (via set-prefix equivalent '${matchedForm}')` : "";
            out.writeLine(`VALID: '${rawProp}' is supported on ${entry.name || args.typeName}${note}.`);
        }
        return 0;
    }

    // Find which types DO support this property
    const supporting = [];
    for (const tbl of Object.values((data && data.typeMatrices) || {})) {
        for (const tEntry of Object.values(tbl || {})) {
            const tprops = new Set(((tEntry && tEntry.props) || []).map((p) => String(p).toLowerCase()));
            if (tprops.has(bare) || tprops.has(alt)) {
                supporting.push((tEntry && tEntry.name) || "?");
            }
        }
    }
    supporting.sort(cmpCodepoint);

    let mdtNote = null;
    if (supporting.length === 0) {
        const propsDb = (data && data.properties) || {};
        const prefix = matrixName.toLowerCase();
        for (const candidate of [`${prefix}.${bare}`, `${prefix}.${alt}`]) {
            if (propsDb[candidate] && propsDb[candidate].description) {
                const desc = String(propsDb[candidate].description).replace(/\n/g, " ").trim();
                mdtNote = desc.length > 180 ? `${desc.slice(0, 180)}...` : desc;
                break;
            }
        }
    }

    const result = {
        valid: false,
        matrix: matrixName,
        type: entry.name || args.typeName,
        property: rawProp,
        supportedOn: supporting
    };
    if (mdtNote) {
        result.mdtNote = mdtNote;
    }
    if (args.json) {
        out.writeLine(JSON.stringify(result, null, 2));
    } else {
        out.writeLine(`INVALID: '${rawProp}' is NOT supported on ${entry.name || args.typeName} in BF1942_r.exe.`);
        if (supporting.length > 0) {
            out.writeLine(`  Supported on (${supporting.length}): ${supporting.join(", ")}`);
        } else {
            out.writeLine("  Not found on any ObjectTemplate or GeometryTemplate type.");
            if (mdtNote) {
                out.writeLine(`  MDT note: ${mdtNote}`);
            }
        }
    }
    return 1;
}

const HELP_TEXT = [
    "usage: bf42_doc.js {doc,type,const,search,check} ...",
    "",
    "Read-only CLI lookup for BF1942 MDT & BF1942_r.exe docs (data/mdt-docs.json).",
    "",
    "subcommands:",
    "  doc <query> [--limit N] [--json]",
    "  type [name] [--filter STR] [--list] [--json]",
    "  const [query] [--list] [--limit N] [--json]",
    "  search <query> [--class CLS] [--type TYPE] [--limit N] [--json]",
    "  check <type_name> <prop> [--json]"
].join("\n");

function parseDocArgs(argv) {
    const tokens = Array.isArray(argv) ? argv.map(String) : [];
    if (tokens.length === 0) {
        const err = new Error("the following arguments are required: command");
        err.exitCode = 2;
        throw err;
    }
    if (tokens[0] === "-h" || tokens[0] === "--help") {
        return { help: true };
    }

    const command = tokens[0];
    if (!["doc", "type", "const", "search", "check"].includes(command)) {
        const err = new Error(`invalid choice: '${command}' (choose from 'doc', 'type', 'const', 'search', 'check')`);
        err.exitCode = 2;
        throw err;
    }

    const rest = tokens.slice(1);
    const positionals = [];
    const parsed = {
        command,
        json: false,
        list: false,
        limit: command === "doc" ? 5 : (command === "const" ? 30 : 20),
        filter: null,
        cls: null,
        typeName: null
    };

    const takeValue = (flag, idx) => {
        if (idx + 1 >= rest.length) {
            const err = new Error(`argument ${flag}: expected one argument`);
            err.exitCode = 2;
            throw err;
        }
        return rest[idx + 1];
    };

    for (let i = 0; i < rest.length; i++) {
        const tok = rest[i];
        if (tok === "-h" || tok === "--help") {
            return { help: true };
        }
        if (tok === "--json") {
            parsed.json = true;
            continue;
        }
        if (tok === "--list" && (command === "type" || command === "const")) {
            parsed.list = true;
            continue;
        }
        if ((tok === "--limit" || tok.startsWith("--limit=")) && ["doc", "const", "search"].includes(command)) {
            const rawVal = tok.includes("=") ? tok.slice("--limit=".length) : takeValue("--limit", i++);
            const num = Number.parseInt(rawVal, 10);
            if (!Number.isFinite(num) || String(num) !== rawVal.trim()) {
                const err = new Error(`argument --limit: invalid int value: '${rawVal}'`);
                err.exitCode = 2;
                throw err;
            }
            parsed.limit = num;
            continue;
        }
        if ((tok === "--filter" || tok.startsWith("--filter=")) && command === "type") {
            parsed.filter = tok.includes("=") ? tok.slice("--filter=".length) : takeValue("--filter", i++);
            continue;
        }
        if ((tok === "--class" || tok.startsWith("--class=")) && command === "search") {
            parsed.cls = tok.includes("=") ? tok.slice("--class=".length) : takeValue("--class", i++);
            continue;
        }
        if ((tok === "--type" || tok.startsWith("--type=")) && command === "search") {
            parsed.typeName = tok.includes("=") ? tok.slice("--type=".length) : takeValue("--type", i++);
            continue;
        }
        if (tok.startsWith("-")) {
            const err = new Error(`unrecognized arguments: ${tok}`);
            err.exitCode = 2;
            throw err;
        }
        positionals.push(tok);
    }

    if (command === "doc") {
        if (positionals.length !== 1) {
            const err = new Error(positionals.length === 0 ? "the following arguments are required: query" : `unrecognized arguments: ${positionals.slice(1).join(" ")}`);
            err.exitCode = 2;
            throw err;
        }
        parsed.query = positionals[0];
    } else if (command === "type") {
        if (positionals.length > 1) {
            const err = new Error(`unrecognized arguments: ${positionals.slice(1).join(" ")}`);
            err.exitCode = 2;
            throw err;
        }
        parsed.name = positionals[0] || null;
    } else if (command === "const") {
        if (positionals.length > 1) {
            const err = new Error(`unrecognized arguments: ${positionals.slice(1).join(" ")}`);
            err.exitCode = 2;
            throw err;
        }
        parsed.query = positionals[0] || null;
    } else if (command === "search") {
        if (positionals.length !== 1) {
            const err = new Error(positionals.length === 0 ? "the following arguments are required: query" : `unrecognized arguments: ${positionals.slice(1).join(" ")}`);
            err.exitCode = 2;
            throw err;
        }
        parsed.query = positionals[0];
    } else if (command === "check") {
        if (positionals.length !== 2) {
            const err = new Error(positionals.length < 2 ? "the following arguments are required: type_name, prop" : `unrecognized arguments: ${positionals.slice(2).join(" ")}`);
            err.exitCode = 2;
            throw err;
        }
        parsed.typeName = positionals[0];
        parsed.prop = positionals[1];
    }

    return parsed;
}

function runBf42DocCli(argv, io = {}) {
    const stdoutFn = io.stdout || ((s) => process.stdout.write(s));
    const stderrFn = io.stderr || ((s) => process.stderr.write(s));
    const out = {
        writeLine: (line = "") => stdoutFn(`${line}\n`)
    };

    let args;
    try {
        args = parseDocArgs(argv);
    } catch (err) {
        stderrFn(`bf42_doc: error: ${err.message}\n`);
        return err.exitCode || 2;
    }

    if (args.help) {
        out.writeLine(HELP_TEXT);
        return 0;
    }

    let data = io.data || null;
    if (!data) {
        try {
            data = loadMdtDocs(io.mdtDocsPath || DEFAULT_MDT_DOCS_PATH);
        } catch (err) {
            stderrFn(`${err.message}\n`);
            return err.exitCode || 2;
        }
    }

    switch (args.command) {
        case "doc":
            return cmdDoc(args, data, out);
        case "type":
            return cmdType(args, data, out);
        case "const":
            return cmdConst(args, data, out);
        case "search":
            return cmdSearch(args, data, out);
        case "check":
            return cmdCheck(args, data, out);
        default:
            return 2;
    }
}

module.exports = {
    DEFAULT_MDT_DOCS_PATH,
    loadMdtDocs,
    canonicalPropName,
    formatPropEntry,
    lookupPropertyMatches,
    findTypeMatrixEntry,
    cmdDoc,
    cmdType,
    cmdConst,
    cmdSearch,
    cmdCheck,
    parseDocArgs,
    runBf42DocCli
};
