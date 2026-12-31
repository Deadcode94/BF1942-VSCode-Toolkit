"use strict";

/**
 * BF1942 (Refractor 1) CLI & Programmatic Runner.
 *
 * Clean-room 1:1 port of `Scripts/tools/bf42_tool.py:main()` supporting both
 * standalone Node.js CLI execution (`node Scripts/tools/bf42_tool.js ...`) and
 * zero-spawn `worker_threads` invocation inside the VS Code extension.
 */

const fs = require("fs");
const path = require("path");

const rfaArchive = require("../rfa_archive");
const {
    cmpCodepoint,
    resolveRealPath,
    getSharedReferenceData,
    loadLocalBasePath,
    loadLocalGameInstallPath
} = require("./reference_data");
const {
    RfaError,
    isPathUnder,
    listInstalledMods,
    discoverGameArchiveLayers,
    discoverModRootLayers,
    discoverLevelRfasReal,
    compileModXmls,
    LayerCacheManager,
    VFSIndex
} = require("./vfs_index");
const {
    BF42Analyzer
} = require("./analyzer");
const {
    runAuditLevels,
    runAuditMod,
    runFindTemplateUsages,
    extractSchema
} = require("./auditor");

const SUBCOMMANDS = new Set([
    "check",
    "symbols",
    "probe-rfa",
    "trace",
    "bundle",
    "schema",
    "rfa-list",
    "rfa-stack",
    "rfa-read",
    "rfa-read-batch",
    "rfa-diff",
    "rfa-pack",
    "mod-compile-xml",
    "mod-pack",
    "vfs-resolve",
    "list-mods",
    "audit-levels",
    "audit-mod",
    "find-usages"
]);

const GLOBAL_VAL_FLAGS = new Map([
    ["--game-dir", "gameDir"],
    ["--mod", "mod"],
    ["--level-name", "levelName"],
    ["--mod-root", "modRoot"],
    ["--level", "level"],
    ["--readout-dir", "readoutDir"],
    ["--rfa-python", "rfaPython"],
    ["--cache-dir", "cacheDir"]
]);

const GLOBAL_LIST_FLAGS = new Map([
    ["--rfa", "rfa"],
    ["--level-rfa", "levelRfa"],
    ["--base", "base"],
    ["--file", "file"],
    ["--rfa-member", "rfaMember"]
]);

function argError(msg) {
    const err = new Error(msg);
    err.exitCode = 2;
    return err;
}

function parseToolArgs(argv) {
    const tokens = Array.isArray(argv) ? argv.map(String) : [];
    const args = {
        help: false,
        command: null,
        gameDir: null,
        mod: null,
        levelName: null,
        rfa: [],
        levelRfa: [],
        base: [],
        modRoot: null,
        useLocalPaths: false,
        level: null,
        file: [],
        rfaMember: [],
        readoutDir: null,
        rfaPython: null,
        cacheDir: null,
        noCache: false,
        checkClassMethods: true,
        // Subcommand options
        asJson: false,
        includeSymbols: false,
        template: null,
        output: null,
        archive: null,
        internalPath: null,
        asBase64: false,
        prefix: "",
        ext: [],
        sourceDir: null,
        baseRfa: [],
        uncompressed: false,
        modDir: null,
        modNameOpt: null,
        compileAll: false,
        plan: false,
        only: [],
        noLevels: false,
        noManifest: false,
        noHybridRfas: false,
        skipXml: false,
        forceXml: false,
        relPath: null,
        mode: null,
        levelsDir: null,
        onlyLevel: [],
        includeLevels: false
    };

    if (tokens.length === 0) {
        throw argError("the following arguments are required: command");
    }

    const positionals = [];
    const takeNext = (flag, idxRef) => {
        if (idxRef.i + 1 >= tokens.length) {
            throw argError(`argument ${flag}: expected one argument`);
        }
        idxRef.i++;
        return tokens[idxRef.i];
    };

    for (const ref = { i: 0 }; ref.i < tokens.length; ref.i++) {
        let tok = tokens[ref.i];
        let inlineVal = null;
        if (tok.startsWith("--") && tok.includes("=")) {
            const eq = tok.indexOf("=");
            inlineVal = tok.slice(eq + 1);
            tok = tok.slice(0, eq);
        }

        const getVal = () => (inlineVal !== null ? inlineVal : takeNext(tok, ref));

        if (tok === "-h" || tok === "--help") {
            args.help = true;
            return args;
        }

        if (!args.command && SUBCOMMANDS.has(tok) && inlineVal === null) {
            args.command = tok;
            if (tok === "symbols") args.asJson = true;
            continue;
        }

        if (GLOBAL_VAL_FLAGS.has(tok)) {
            args[GLOBAL_VAL_FLAGS.get(tok)] = getVal();
            continue;
        }
        if (GLOBAL_LIST_FLAGS.has(tok)) {
            args[GLOBAL_LIST_FLAGS.get(tok)].push(getVal());
            continue;
        }
        if (tok === "--use-local-paths") {
            args.useLocalPaths = true;
            continue;
        }
        if (tok === "--no-cache") {
            args.noCache = true;
            continue;
        }
        if (tok === "--no-class-method-check") {
            args.checkClassMethods = false;
            continue;
        }

        // Subcommand-specific flags
        if (tok === "--json") {
            args.asJson = true;
            continue;
        }
        if (tok === "--include-symbols") {
            args.includeSymbols = true;
            continue;
        }
        if (tok === "-o" || tok === "--output") {
            args.output = getVal();
            continue;
        }
        if (tok === "--base64") {
            args.asBase64 = true;
            continue;
        }
        if (tok === "--prefix") {
            args.prefix = getVal();
            continue;
        }
        if (tok === "--ext") {
            args.ext.push(getVal());
            continue;
        }
        if (tok === "--base-rfa") {
            args.baseRfa.push(getVal());
            continue;
        }
        if (tok === "--uncompressed") {
            args.uncompressed = true;
            continue;
        }
        if (tok === "--mod-name") {
            args.modNameOpt = getVal();
            continue;
        }
        if (tok === "--all") {
            args.compileAll = true;
            continue;
        }
        if (tok === "--plan") {
            args.plan = true;
            continue;
        }
        if (tok === "--only") {
            args.only.push(getVal());
            continue;
        }
        if (tok === "--no-levels") {
            args.noLevels = true;
            continue;
        }
        if (tok === "--no-manifest") {
            args.noManifest = true;
            continue;
        }
        if (tok === "--no-hybrid-rfas") {
            args.noHybridRfas = true;
            continue;
        }
        if (tok === "--skip-xml") {
            args.skipXml = true;
            continue;
        }
        if (tok === "--force-xml") {
            args.forceXml = true;
            continue;
        }
        if (tok === "--mode") {
            args.mode = getVal();
            continue;
        }
        if (tok === "--levels-dir") {
            args.levelsDir = getVal();
            continue;
        }
        if (tok === "--only-level") {
            args.onlyLevel.push(getVal());
            continue;
        }
        if (tok === "--include-levels") {
            args.includeLevels = true;
            continue;
        }

        if (tok.startsWith("-")) {
            throw argError(`unrecognized arguments: ${tok}`);
        }
        positionals.push(tok);
    }

    if (!args.command) {
        throw argError("the following arguments are required: command");
    }

    const cmd = args.command;
    const requirePos = (count, label) => {
        if (positionals.length < count) {
            throw argError(`the following arguments are required: ${label}`);
        }
        if (positionals.length > count) {
            throw argError(`unrecognized arguments: ${positionals.slice(count).join(" ")}`);
        }
    };

    if (cmd === "trace" || cmd === "bundle" || cmd === "find-usages") {
        requirePos(1, "template");
        args.template = positionals[0];
    } else if (cmd === "rfa-list" || cmd === "rfa-read-batch") {
        requirePos(1, "archive");
        args.archive = positionals[0];
    } else if (cmd === "rfa-read") {
        requirePos(2, "archive, internal_path");
        args.archive = positionals[0];
        args.internalPath = positionals[1];
    } else if (cmd === "rfa-diff") {
        requirePos(1, "source_dir");
        args.sourceDir = positionals[0];
        if (args.baseRfa.length === 0) {
            throw argError("the following arguments are required: --base-rfa");
        }
    } else if (cmd === "rfa-pack") {
        requirePos(1, "source_dir");
        args.sourceDir = positionals[0];
        if (!args.output) {
            throw argError("the following arguments are required: -o/--output");
        }
    } else if (cmd === "mod-compile-xml" || cmd === "mod-pack") {
        requirePos(1, "mod_dir");
        args.modDir = positionals[0];
    } else if (cmd === "vfs-resolve") {
        requirePos(1, "rel_path");
        args.relPath = positionals[0];
    } else if (positionals.length > 0) {
        throw argError(`unrecognized arguments: ${positionals.join(" ")}`);
    }

    if (cmd === "schema" && !args.output) {
        args.output = "bf1942_schema.json";
    }
    if (cmd === "audit-levels") {
        args.mode = args.mode || "deps";
        if (!["deps", "errors", "all"].includes(args.mode)) {
            throw argError(`argument --mode: invalid choice: '${args.mode}' (choose from 'deps', 'errors', 'all')`);
        }
    } else if (cmd === "audit-mod") {
        args.mode = args.mode || "all";
        if (!["errors", "all"].includes(args.mode)) {
            throw argError(`argument --mode: invalid choice: '${args.mode}' (choose from 'errors', 'all')`);
        }
    }

    return args;
}

const HELP_TEXT = [
    "usage: bf42_tool.js [global options] <command> [command options]",
    "",
    "BF1942 (Refractor 1) Static Validator, Layered .rfa VFS Engine, Dependency Tracer & Bundler (Pure JS).",
    "",
    "commands:",
    "  check, symbols, probe-rfa, trace, bundle, schema, vfs-resolve, list-mods,",
    "  audit-levels, audit-mod, find-usages, rfa-list, rfa-stack, rfa-read,",
    "  rfa-read-batch, rfa-diff, rfa-pack, mod-compile-xml, mod-pack"
].join("\n");

function isDirSafe(p) {
    if (!p) return false;
    try {
        return fs.statSync(p).isDirectory();
    } catch (_err) {
        return false;
    }
}

function isFileSafe(p) {
    if (!p) return false;
    try {
        return fs.statSync(p).isFile();
    } catch (_err) {
        return false;
    }
}

// Keep a reusable process-local LayerCacheManager map per cacheDir so worker_threads keeps IR & SM caches warm
const _sharedCacheManagers = new Map();
function getCacheManager(cacheDir, enabled) {
    if (!enabled) {
        return new LayerCacheManager({ cacheDir, enabled: false });
    }
    const resolvedDir = cacheDir ? path.resolve(cacheDir) : "";
    let mgr = _sharedCacheManagers.get(resolvedDir);
    if (!mgr) {
        mgr = new LayerCacheManager({ cacheDir: resolvedDir || null, enabled: true });
        _sharedCacheManagers.set(resolvedDir, mgr);
    }
    return mgr;
}

function runBf42ToolCli(argv, io = {}) {
    const writeOut = io.stdout || ((s) => process.stdout.write(s));
    const writeErr = io.stderr || ((s) => process.stderr.write(s));
    const print = (line = "") => writeOut(`${line}\n`);
    const printErr = (line = "") => writeErr(`${line}\n`);
    const onProgress = io.onProgress || ((line) => printErr(line));

    let args;
    try {
        args = parseToolArgs(argv);
    } catch (err) {
        printErr(`bf42_tool: error: ${err.message}`);
        return err.exitCode || 2;
    }

    if (args.help) {
        print(HELP_TEXT);
        return 0;
    }

    const emitBridgeErr = (err, indent = null) => {
        const code = (err && err.code) || "RFA_RUNTIME_ERROR";
        const message = (err && err.message) || String(err);
        if (args.asJson) {
            const obj = { ok: false, code, error: message };
            print(indent ? JSON.stringify(obj, null, indent) : JSON.stringify(obj));
        } else {
            printErr(`[${code}] ${message}`);
        }
        return 2;
    };

    // --- Fast Standalone .rfa & Mod Pack Subcommands ---

    if (args.command === "rfa-list") {
        let entries;
        try {
            entries = rfaArchive.listRfaEntries(resolveRealPath(args.archive));
        } catch (err) {
            return emitBridgeErr(err, 2);
        }
        if (args.asJson) {
            print(JSON.stringify({
                archive: resolveRealPath(args.archive),
                count: entries.length,
                entries
            }, null, 2));
        } else {
            for (const e of entries) {
                print(`${String(e.size).padStart(10, " ")}  ${e.path}`);
            }
        }
        return 0;
    }

    if (args.command === "rfa-stack") {
        let stackRfas = [];
        if (args.rfa.length > 0) {
            stackRfas = rfaArchive.sortRfaPaths(args.rfa.map((p) => resolveRealPath(p)));
        } else if (args.levelRfa.length > 0) {
            stackRfas = rfaArchive.sortRfaPaths(args.levelRfa.map((p) => resolveRealPath(p)));
        } else {
            const gdir = args.gameDir ? resolveRealPath(args.gameDir) : (args.useLocalPaths ? loadLocalGameInstallPath() : null);
            if (!gdir || !args.levelName) {
                const msg = "Pass --rfa <file...> or (--game-dir <dir> --level-name <map> [--mod <mod>]).";
                if (args.asJson) print(JSON.stringify({ ok: false, code: "STACK_ARGS_REQUIRED", error: msg }));
                else printErr(`[STACK_ARGS_REQUIRED] ${msg}`);
                return 2;
            }
            stackRfas = discoverLevelRfasReal(gdir, args.levelName, args.mod);
        }
        if (stackRfas.length === 0) {
            const msg = `No .rfa archives found for level '${args.levelName || ""}'.`;
            if (args.asJson) print(JSON.stringify({ ok: false, code: "LEVEL_RFA_NOT_FOUND", error: msg }));
            else printErr(`[LEVEL_RFA_NOT_FOUND] ${msg}`);
            return 2;
        }
        let merged;
        try {
            merged = rfaArchive.mergeRfaStackEntries(stackRfas);
        } catch (err) {
            return emitBridgeErr(err);
        }
        merged.ok = true;
        merged.level_name = args.levelName || (stackRfas.length > 0 ? rfaArchive.parseRfaPatchKey(stackRfas[0]).baseStemLower : "");
        merged.mod = args.mod || "bf1942";
        if (args.asJson) {
            print(JSON.stringify(merged));
        } else {
            const names = merged.archives.map((a) => a.name).join(" -> ");
            print(`Merged stack (${merged.archives.length} archive(s): ${names}): ${merged.total_files} files (${merged.patched_files} patched, ${merged.overridden_files} overrides)`);
        }
        return 0;
    }

    if (args.command === "rfa-read") {
        try {
            if (args.asBase64) {
                const b64 = rfaArchive.readRfaFileBytes(resolveRealPath(args.archive), args.internalPath).toString("base64");
                writeOut(b64);
            } else {
                const txt = rfaArchive.readRfaFileText(resolveRealPath(args.archive), args.internalPath);
                writeOut(txt.replace(/\r\n/g, "\n"));
            }
        } catch (err) {
            const code = (err && err.code) || "RFA_RUNTIME_ERROR";
            printErr(`[${code}] ${(err && err.message) || err}`);
            return 2;
        }
        return 0;
    }

    if (args.command === "rfa-read-batch") {
        try {
            const archRes = resolveRealPath(args.archive);
            const entries = rfaArchive.listRfaEntries(archRes);
            const pref = String(args.prefix || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
            const exts = (args.ext || []).map((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`));
            const wanted = [];
            for (const e of entries) {
                const ep = String(e.path || "").replace(/\\/g, "/").replace(/^\/+/, "");
                const epl = ep.toLowerCase();
                if (pref && !epl.startsWith(pref)) continue;
                if (exts.length > 0 && !exts.some((ext) => epl.endsWith(ext))) continue;
                wanted.push(ep);
            }
            const filesMap = wanted.length > 0 ? rfaArchive.readRfaFilesBatch(archRes, wanted) : {};
            print(JSON.stringify({
                ok: true,
                archive: archRes,
                count: Object.keys(filesMap).length,
                files: filesMap
            }));
        } catch (err) {
            print(JSON.stringify({
                ok: false,
                code: (err && err.code) || "RFA_RUNTIME_ERROR",
                error: (err && err.message) || String(err)
            }));
            return 2;
        }
        return 0;
    }

    if (args.command === "rfa-diff") {
        if (!isDirSafe(args.sourceDir)) {
            const msg = `Source directory not found: ${args.sourceDir}`;
            if (args.asJson) print(JSON.stringify({ ok: false, code: "SOURCE_NOT_FOUND", error: msg }));
            else printErr(`[SOURCE_NOT_FOUND] ${msg}`);
            return 2;
        }
        let diffRes;
        try {
            diffRes = rfaArchive.diffDirAgainstRfas(args.sourceDir, args.prefix, args.baseRfa);
        } catch (err) {
            return emitBridgeErr(err);
        }
        const sortedBase = rfaArchive.sortRfaPaths(args.baseRfa.filter(isFileSafe).map((p) => resolveRealPath(p)));
        if (args.asJson) {
            print(JSON.stringify(diffRes));
        } else {
            print(
                `Delta diff vs ${sortedBase.length} archive(s): ` +
                `${diffRes.added.length} added, ${diffRes.modified.length} modified, ` +
                `${diffRes.unchanged_count} unchanged, ${diffRes.missing_from_disk_count} missing from disk ` +
                `-> suggested: ${diffRes.suggested_patch_name}`
            );
        }
        return 0;
    }

    if (args.command === "rfa-pack") {
        if (!isDirSafe(args.sourceDir)) {
            const msg = `Source directory not found: ${args.sourceDir}`;
            if (args.asJson) print(JSON.stringify({ ok: false, code: "SOURCE_NOT_FOUND", error: msg }));
            else printErr(`[SOURCE_NOT_FOUND] ${msg}`);
            return 2;
        }
        let diffSummary = null;
        let filePairs = [];
        let skippedJunk = [];
        try {
            if (args.baseRfa.length > 0) {
                diffSummary = rfaArchive.diffDirAgainstRfas(args.sourceDir, args.prefix, args.baseRfa);
                filePairs = [...diffSummary.added, ...diffSummary.modified].map((item) => [item.internal_path, item.disk_path]);
                skippedJunk = diffSummary.skipped_junk;
            } else {
                const collected = rfaArchive.collectPackableFiles(args.sourceDir, args.prefix);
                filePairs = collected.packed;
                skippedJunk = collected.skipped;
            }
            if (filePairs.length === 0) {
                const msg = "No changed or packable files found to write into .rfa archive.";
                if (args.asJson) {
                    print(JSON.stringify({ ok: false, code: "NOTHING_TO_PACK", error: msg, diff: diffSummary }));
                } else {
                    printErr(`[NOTHING_TO_PACK] ${msg}`);
                }
                return 2;
            }
            const packRes = rfaArchive.packRfaFiles(args.output, filePairs, { compressed: !args.uncompressed });
            const outPayload = {
                ok: true,
                dest_path: packRes.dest_path,
                vfs_prefix: String(args.prefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
                file_count: packRes.file_count,
                size: packRes.size,
                compressed: !args.uncompressed,
                skipped_junk_count: skippedJunk.length,
                skipped_junk: skippedJunk.slice(0, 30),
                files: filePairs.map((p) => p[0])
            };
            if (diffSummary !== null) {
                outPayload.diff = {
                    added: diffSummary.added.length,
                    modified: diffSummary.modified.length,
                    unchanged: diffSummary.unchanged_count,
                    missing_from_disk: diffSummary.missing_from_disk_count
                };
            }
            if (args.asJson) print(JSON.stringify(outPayload));
            else print(`Packed ${packRes.file_count} file(s) (${packRes.size} bytes) -> ${packRes.dest_path}`);
        } catch (err) {
            return emitBridgeErr(err);
        }
        return 0;
    }

    if (args.command === "mod-compile-xml") {
        if (!isDirSafe(args.modDir)) {
            const msg = `Mod directory not found: ${args.modDir}`;
            if (args.asJson) print(JSON.stringify({ ok: false, code: "SOURCE_NOT_FOUND", error: msg }));
            else printErr(`[SOURCE_NOT_FOUND] ${msg}`);
            return 2;
        }
        let res;
        try {
            res = compileModXmls(args.modDir, {
                modName: args.modNameOpt || args.mod,
                onlyChanged: !args.compileAll
            });
        } catch (err) {
            return emitBridgeErr(err);
        }
        const hasErrors = Boolean(res.errors && res.errors.length > 0);
        res.ok = !hasErrors;
        if (args.asJson) {
            print(JSON.stringify(res));
        } else {
            print(`XML compile [${res.mod_name}]: ${res.compiled.length} compiled, ${res.skipped_up_to_date.length} up-to-date, ${res.errors.length} error(s).`);
            for (const err of res.errors) {
                printErr(`  ERROR (${err.kind}): ${err.source} -> ${err.error}`);
            }
        }
        return hasErrors ? 1 : 0;
    }

    if (args.command === "mod-pack") {
        if (!isDirSafe(args.modDir)) {
            const msg = `Mod directory not found: ${args.modDir}`;
            if (args.asJson) print(JSON.stringify({ ok: false, code: "SOURCE_NOT_FOUND", error: msg }));
            else printErr(`[SOURCE_NOT_FOUND] ${msg}`);
            return 2;
        }
        const effectiveMod = args.modNameOpt || args.mod;
        if (args.plan) {
            const plan = rfaArchive.planModPack(args.modDir, effectiveMod);
            plan.ok = true;
            if (args.asJson) {
                print(JSON.stringify(plan));
            } else {
                print(
                    `Mod pack plan [${plan.mod_name}]: ${plan.core_archive_count} core archive(s), ` +
                    `${plan.level_archive_count} level(s), ${plan.hybrid_rfas.length} hybrid .rfa(s), ` +
                    `${plan.manifest_file_count} manifest file(s), ${plan.xml_targets.length} XML target(s).`
                );
            }
            return 0;
        }
        if (!args.output) {
            const msg = "Pass -o/--output <dest_mod_dir> (or --plan for dry-run inspection).";
            if (args.asJson) print(JSON.stringify({ ok: false, code: "OUTPUT_REQUIRED", error: msg }));
            else printErr(`[OUTPUT_REQUIRED] ${msg}`);
            return 2;
        }
        let res;
        try {
            res = rfaArchive.packModRelease({
                modRoot: args.modDir,
                destModDir: args.output,
                modName: effectiveMod,
                onlyKeys: args.only.length > 0 ? args.only : null,
                includeLevels: !args.noLevels,
                copyManifest: !args.noManifest,
                copyHybridRfas: !args.noHybridRfas,
                compileXml: !args.skipXml,
                onlyChangedXml: !args.forceXml,
                compressed: !args.uncompressed,
                compileModXmlFn: compileModXmls
            });
        } catch (err) {
            return emitBridgeErr(err);
        }
        res.ok = true;
        if (args.asJson) {
            print(JSON.stringify(res));
        } else {
            print(
                `Packed mod '${res.mod_name}' -> ${res.dest_mod_dir}: ` +
                `${res.total_archives} archive(s) (${res.total_files_packed} files), ` +
                `${res.copied_manifest_files.length} manifest file(s), ` +
                `${res.copied_hybrid_rfas.length} hybrid .rfa(s).`
            );
        }
        return 0;
    }

    if (args.command === "probe-rfa") {
        if (args.asJson) {
            print(JSON.stringify({
                ok: true,
                ready: true,
                engine: "pure-js-lzo1x",
                node: process.execPath
            }));
        } else {
            print(`RFA engine ready (pure-js-lzo1x, node=${process.execPath})`);
        }
        return 0;
    }

    if (args.command === "list-mods") {
        const gdir = args.gameDir ? resolveRealPath(args.gameDir) : (args.useLocalPaths ? loadLocalGameInstallPath() : null);
        if (!gdir) {
            if (args.asJson) {
                print(JSON.stringify({ ok: false, code: "GAME_DIR_REQUIRED", error: "Pass --game-dir <path> or --use-local-paths." }, null, 2));
            } else {
                printErr("[GAME_DIR_REQUIRED] Pass --game-dir <path> or --use-local-paths.");
            }
            return 2;
        }
        const mods = listInstalledMods(gdir);
        if (args.asJson) {
            print(JSON.stringify({ game_dir: gdir, count: mods.length, mods }, null, 2));
        } else {
            for (const m of mods) {
                const ver = m.version ? ` v${m.version}` : "";
                const cascade = (m.cascade || []).join(" -> ");
                print(`${m.folder.padEnd(18, " ")}${ver.padEnd(16, " ")} [${m.archive_count} rfa, ${m.level_rfa_count} levels]  (${cascade})`);
            }
        }
        return 0;
    }

    if (args.command === "audit-levels") {
        const gdir = args.gameDir ? resolveRealPath(args.gameDir) : (args.useLocalPaths ? loadLocalGameInstallPath() : null);
        if (!gdir && !args.levelsDir && !args.level && args.levelRfa.length === 0) {
            const msg = "Pass --game-dir, --levels-dir, --level, --level-rfa, or --use-local-paths.";
            if (args.asJson) print(JSON.stringify({ ok: false, code: "GAME_DIR_REQUIRED", error: msg }));
            else printErr(`[GAME_DIR_REQUIRED] ${msg}`);
            return 2;
        }
        const cacheMgr = getCacheManager(args.cacheDir, !args.noCache);
        let report;
        try {
            report = runAuditLevels({
                cacheMgr,
                mode: args.mode,
                gameDir: gdir,
                modName: args.mod,
                levelsDir: args.levelsDir,
                checkClassMethods: args.checkClassMethods,
                onlyLevels: args.onlyLevel,
                singleLevelDir: args.level,
                singleLevelRfas: args.levelRfa.length > 0 ? args.levelRfa : null,
                modRoot: args.modRoot,
                onProgress
            });
        } catch (err) {
            const code = (err instanceof RfaError && err.code) ? err.code : "AUDIT_ERROR";
            const msg = (err && err.message) || String(err);
            if (args.asJson) print(JSON.stringify({ ok: false, code, error: msg }));
            else printErr(`[${code}] ${msg}`);
            return 2;
        }
        if (args.asJson) {
            print(JSON.stringify(report));
        } else {
            print(
                `Audited ${report.total_levels} level(s) [mod=${report.mod}, mode=${report.mode}]: ` +
                `${report.levels_with_issues} with findings, ${report.levels_with_cross_deps} with cross-level deps, ` +
                `${report.total_errors} error(s), ${report.total_warnings} warning(s).`
            );
            for (const item of report.dependency_graph) {
                const deps = item.depends_on
                    .map((d) => `${d.target} (${d.installed ? "OK" : "MISSING!"} x${d.count})`)
                    .join(", ");
                print(`  ${item.level} -> ${deps}`);
            }
        }
        return 0;
    }

    if (args.command === "audit-mod") {
        const gdir = args.gameDir ? resolveRealPath(args.gameDir) : (args.useLocalPaths ? loadLocalGameInstallPath() : null);
        if (!gdir && !args.modRoot) {
            const msg = "Pass --game-dir, --mod-root, or --use-local-paths.";
            if (args.asJson) print(JSON.stringify({ ok: false, code: "GAME_DIR_REQUIRED", error: msg }));
            else printErr(`[GAME_DIR_REQUIRED] ${msg}`);
            return 2;
        }
        const cacheMgr = getCacheManager(args.cacheDir, !args.noCache);
        let report;
        try {
            report = runAuditMod({
                cacheMgr,
                mode: args.mode,
                gameDir: gdir,
                modName: args.mod,
                modRoot: args.modRoot,
                checkClassMethods: args.checkClassMethods,
                includeLevels: args.includeLevels,
                onProgress
            });
        } catch (err) {
            const code = (err instanceof RfaError && err.code) ? err.code : "AUDIT_ERROR";
            const msg = (err && err.message) || String(err);
            if (args.asJson) print(JSON.stringify({ ok: false, code, error: msg }));
            else printErr(`[${code}] ${msg}`);
            return 2;
        }
        if (args.asJson) {
            print(JSON.stringify(report));
        } else {
            const lvlNote = report.audit_kind === "full-mod" ? `, ${report.total_levels} level(s)` : "";
            print(
                `Audited mod '${report.mod}' (${report.scripts_scanned} script(s)${lvlNote}, ` +
                `${report.overrides_count} vanilla override(s)): ` +
                `${report.total_errors} error(s), ${report.total_warnings} warning(s) ` +
                `across ${report.levels_with_issues} section(s).`
            );
        }
        return 0;
    }

    if (args.command === "find-usages") {
        const gdir = args.gameDir ? resolveRealPath(args.gameDir) : (args.useLocalPaths ? loadLocalGameInstallPath() : null);
        if (!gdir && !args.modRoot) {
            const msg = "Pass --game-dir, --mod-root, or --use-local-paths.";
            if (args.asJson) print(JSON.stringify({ ok: false, code: "GAME_DIR_REQUIRED", error: msg }));
            else printErr(`[GAME_DIR_REQUIRED] ${msg}`);
            return 2;
        }
        let report;
        try {
            report = runFindTemplateUsages({
                templateName: args.template,
                gameDir: gdir,
                modName: args.mod,
                modRoot: args.modRoot
            });
        } catch (err) {
            const code = (err instanceof RfaError && err.code) ? err.code : "USAGE_SEARCH_ERROR";
            const msg = (err && err.message) || String(err);
            if (args.asJson) print(JSON.stringify({ ok: false, code, error: msg }));
            else printErr(`[${code}] ${msg}`);
            return 2;
        }
        if (args.asJson) {
            print(JSON.stringify(report));
        } else {
            print(
                `Template '${report.template}' in mod '${report.mod}': ` +
                `${report.total_hits} hit(s) across mod (${report.mod_hits.length}) ` +
                `and ${report.levels_matched}/${report.levels_scanned} level(s).`
            );
            for (const h of report.mod_hits) {
                print(`  [${h.role.padEnd(9, " ")}] ${h.file}:${h.line}  ${h.snippet}`);
            }
            for (const lv of report.level_hits) {
                print(`  -- Level: ${lv.level} (${lv.count} hit(s)) --`);
                for (const h of lv.hits) {
                    print(`    [${h.role.padEnd(9, " ")}] ${h.file}:${h.line}  ${h.snippet}`);
                }
            }
        }
        return 0;
    }

    // --- Full VFS Build + Analyzer Subcommands (vfs-resolve, schema, symbols, check, trace, bundle) ---

    let gameDir = args.gameDir ? resolveRealPath(args.gameDir) : null;
    const baseDirs = args.base.map((p) => resolveRealPath(p));
    const baseDirLayers = [];
    const rfaLayers = [];
    let levelRfas = args.levelRfa.map((p) => resolveRealPath(p));
    let resolvedModRoot = null;
    let detectedModName = args.mod;

    if (args.useLocalPaths && !gameDir && (baseDirs.length === 0 || args.modRoot)) {
        const lpGame = loadLocalGameInstallPath();
        if (lpGame) {
            gameDir = lpGame;
        } else if (!args.modRoot) {
            const lpBase = loadLocalBasePath();
            if (lpBase) baseDirs.push(lpBase);
        }
    }

    if (args.modRoot) {
        const modStack = discoverModRootLayers(args.modRoot, args.mod, gameDir);
        resolvedModRoot = modStack.mod_root;
        detectedModName = modStack.mod_name;
        rfaLayers.push(...modStack.rfa_layers);
        baseDirLayers.push(...modStack.base_dir_layers);
        for (let idx = 0; idx < baseDirs.length; idx++) {
            baseDirLayers.push([baseDirs.length === 1 ? "BASE" : `BASE_${idx + 1}`, baseDirs[idx]]);
        }
    } else {
        if (gameDir) {
            rfaLayers.push(...discoverGameArchiveLayers(gameDir, args.mod));
            if (args.levelName) {
                const discoveredLvl = discoverLevelRfasReal(gameDir, args.levelName, args.mod);
                if (discoveredLvl.length === 0) {
                    printErr(`[LEVEL_RFA_NOT_FOUND] No .rfa archives found for level '${args.levelName}' under ${gameDir}.`);
                    return 2;
                }
                levelRfas.push(...discoveredLvl);
            }
        }
        for (let idx = 0; idx < baseDirs.length; idx++) {
            baseDirLayers.push([baseDirs.length === 1 ? "BASE" : `BASE_${idx + 1}`, baseDirs[idx]]);
        }
    }

    // Expand sibling base + _00x.rfa patch stack when a single --level-rfa was given
    if (levelRfas.length === 1 && !args.levelName) {
        const singleRfa = resolveRealPath(levelRfas[0]);
        const baseStem = rfaArchive.parseRfaPatchKey(singleRfa).baseStemLower;
        let expanded = [];
        if (gameDir && isPathUnder(singleRfa, gameDir)) {
            expanded = discoverLevelRfasReal(gameDir, baseStem, detectedModName || args.mod);
        }
        if (expanded.length === 0) {
            const parentDir = path.dirname(singleRfa);
            if (isDirSafe(parentDir)) {
                try {
                    for (const e of fs.readdirSync(parentDir, { withFileTypes: true })) {
                        if (e.isFile() && e.name.toLowerCase().endsWith(".rfa")) {
                            const sBase = rfaArchive.parseRfaPatchKey(e.name).baseStemLower;
                            if (sBase === baseStem) {
                                expanded.push(resolveRealPath(path.join(parentDir, e.name)));
                            }
                        }
                    }
                } catch (_err) { /* ignore */ }
            }
        }
        if (expanded.length > 0) {
            levelRfas = rfaArchive.sortRfaPaths(expanded);
        }
    }

    if (args.rfa.length > 0) {
        rfaLayers.push(["RFA", rfaArchive.sortRfaPaths(args.rfa.map((p) => resolveRealPath(p)))]);
    }

    if (
        rfaLayers.length === 0 &&
        baseDirLayers.length === 0 &&
        levelRfas.length === 0 &&
        !args.level &&
        args.file.length === 0 &&
        args.rfaMember.length === 0
    ) {
        printErr("bf42_tool: error: Provide at least one of --game-dir, --mod-root, --base, --rfa, --level-rfa, --level, --file, --rfa-member, or --use-local-paths.");
        return 2;
    }

    const cacheMgr = getCacheManager(args.cacheDir, !args.noCache);
    let vfs;
    try {
        vfs = new VFSIndex({
            baseDirLayers,
            levelDir: args.level,
            rfaLayers,
            levelRfas,
            cacheMgr,
            gameDir,
            modName: detectedModName
        });
    } catch (err) {
        return emitBridgeErr(err, 2);
    }

    if (args.command === "vfs-resolve") {
        const res = vfs.resolvePathLookup(args.relPath);
        if (args.asJson) {
            print(JSON.stringify(res, null, 2));
        } else if (!res.found) {
            print(`Not found in VFS: ${args.relPath}`);
            return 1;
        } else {
            const w = res.winner;
            print(`Winner: ${w.display}`);
            if (w.rfa_path) {
                print(`  Archive: ${w.rfa_path} :: ${w.rfa_member}`);
            } else if (w.abs_path) {
                print(`  Disk:    ${w.abs_path}`);
            }
            if (res.shadowed_layers && res.shadowed_layers.length > 0) {
                print("Shadowed lower layers:");
                for (const sh of res.shadowed_layers) {
                    print(`  - ${sh.display}`);
                }
            }
        }
        return 0;
    }

    if (args.command === "schema") {
        const schema = extractSchema(vfs);
        fs.writeFileSync(args.output, JSON.stringify(schema, null, 2), "utf8");
        print(`Schema extracted: ${schema.total_commands} commands, ${schema.total_constants} constants -> ${args.output}`);
        return 0;
    }

    const ref = getSharedReferenceData();
    const analyzer = new BF42Analyzer(vfs, { ref, checkClassMethods: args.checkClassMethods });
    const standaloneDiskPaths = args.file.length > 0
        ? new Set(args.file.map((p) => resolveRealPath(p).toLowerCase()))
        : null;

    const parsedRfaMembers = [];
    for (const spec of args.rfaMember) {
        const sepIdx = spec.indexOf("::");
        if (sepIdx !== -1) {
            const rpStr = spec.slice(0, sepIdx).trim();
            const memStr = spec.slice(sepIdx + 2).trim();
            if (rpStr && memStr) {
                parsedRfaMembers.push([resolveRealPath(rpStr), memStr]);
            }
        }
    }

    const skipRfaMembers = parsedRfaMembers.length > 0
        ? new Set(
            parsedRfaMembers.map(([rp, mem]) => `${rp.toLowerCase()}\0${mem.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase()}`)
        )
        : null;

    if (vfs.baseFiles.size > 0) {
        analyzer.loadBaseObjects({ skipDiskPaths: standaloneDiskPaths, skipRfaMembers });
    }
    if (vfs.levelFiles.size > 0) {
        analyzer.loadLevel();
    }
    if (args.file.length > 0) {
        analyzer.loadStandaloneFiles(args.file);
    }
    if (parsedRfaMembers.length > 0) {
        analyzer.loadRfaMembers(parsedRfaMembers);
    }
    if (vfs.levelFiles.size > 0 || args.file.length > 0 || parsedRfaMembers.length > 0) {
        analyzer.validateReferences();
    }
    cacheMgr.flushFileCache();

    if (args.command === "symbols") {
        const payload = {
            ok: true,
            cache: vfs.cacheStats,
            mod_root: resolvedModRoot ? String(resolvedModRoot) : "",
            detected_mod: detectedModName || "",
            symbols: analyzer.exportSymbolsData()
        };
        print(JSON.stringify(payload));
        return 0;
    }

    if (args.command === "check") {
        const errors = [];
        const warns = [];
        const infos = [];
        for (const d of analyzer.diagnostics) {
            if (d.severity === "ERROR") errors.push(d);
            else if (d.severity === "WARN") warns.push(d);
            else if (d.severity === "INFO") infos.push(d);
        }

        if (args.asJson) {
            const overridesObj = {};
            const sortedOv = Array.from(analyzer.overrides.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
            for (const [k, files] of sortedOv) {
                const rec = analyzer.objectTemplates.get(k);
                overridesObj[rec ? rec.name : k] = files;
            }
            const payload = {
                summary: {
                    object_templates: analyzer.objectTemplates.size,
                    geometry_templates: analyzer.geometryTemplates.size,
                    networkable_infos: analyzer.networkableInfos.size,
                    lod_selectors: analyzer.lodSelectors.size,
                    executed_level_files: analyzer.executedLevelFiles.size,
                    placed_objects: analyzer.placedObjects.length,
                    errors: errors.length,
                    warnings: warns.length,
                    infos: infos.length
                },
                cache: vfs.cacheStats,
                overrides: overridesObj,
                diagnostics: analyzer.diagnostics.map((d) => d.toDict())
            };
            if (args.includeSymbols) {
                payload.symbols = analyzer.exportSymbolsData();
                print(JSON.stringify(payload));
            } else {
                print(JSON.stringify(payload, null, 2));
            }
            return errors.length > 0 ? 1 : 0;
        }

        for (const cs of vfs.cacheStats) {
            const tag = cs.cache_hit ? "CACHE HIT" : "BUILT CACHE";
            print(`Layer [${cs.layer}]: ${cs.archives} .rfa(s), ${cs.files} files (${tag})`);
        }
        print(
            `Indexed ObjectTemplates: ${analyzer.objectTemplates.size} | ` +
            `GeometryTemplates: ${analyzer.geometryTemplates.size} | ` +
            `NetworkableInfos: ${analyzer.networkableInfos.size} | ` +
            `LodSelectors: ${analyzer.lodSelectors.size}`
        );
        if (vfs.levelFiles.size > 0) {
            print(`Executed level scripts: ${analyzer.executedLevelFiles.size} | Placed objects: ${analyzer.placedObjects.length}`);
            if (analyzer.overrides.size > 0) {
                print("\n--- Level Overrides over Base/Mod ---");
                const sortedOv = Array.from(analyzer.overrides.entries()).sort((a, b) => cmpCodepoint(a[0], b[0]));
                for (const [tplKey, files] of sortedOv) {
                    const rec = analyzer.objectTemplates.get(tplKey);
                    print(`  ${rec ? rec.name : tplKey}: ${files.join(", ")}`);
                }
            }
        }
        if (analyzer.diagnostics.length > 0) {
            print("\n--- Diagnostics ---");
            for (const diag of analyzer.diagnostics) {
                print(diag.format());
            }
        }
        const infoSuffix = infos.length > 0 ? `, ${infos.length} info` : "";
        print(`\nSummary: ${errors.length} error(s), ${warns.length} warning(s)${infoSuffix}.`);
        return errors.length > 0 ? 1 : 0;
    }

    if (args.command === "trace") {
        if (args.asJson) {
            print(JSON.stringify(analyzer.traceTemplateData(args.template), null, 2));
            return 0;
        }
        print(analyzer.traceTemplate(args.template));
        return 0;
    }

    if (args.command === "bundle") {
        let content;
        try {
            content = analyzer.buildLlmBundle(args.template);
        } catch (err) {
            printErr(err.message || String(err));
            return 1;
        }
        if (!args.output || String(args.output).trim() === "-") {
            writeOut(content);
            if (content && !content.endsWith("\n")) {
                writeOut("\n");
            }
        } else {
            fs.writeFileSync(args.output, content, "utf8");
            print(`Bundle written to ${args.output}`);
        }
        return 0;
    }

    return 0;
}

/**
 * Execute a `bf42_tool` CLI argument list in-memory, capturing `stdout`, `stderr`,
 * `exitCode`, and streaming live `PROGRESS ...` updates via `onProgress`.
 */
function executeCliArgs(argv, { onProgress = null } = {}) {
    const outChunks = [];
    const errChunks = [];
    const progressHandler = (line) => {
        if (typeof onProgress === "function") {
            onProgress(line);
        }
        errChunks.push(`${line}\n`);
    };
    const exitCode = runBf42ToolCli(argv, {
        stdout: (s) => outChunks.push(s),
        stderr: (s) => errChunks.push(s),
        onProgress: progressHandler
    });
    return {
        exitCode,
        stdout: outChunks.join(""),
        stderr: errChunks.join("")
    };
}

module.exports = {
    SUBCOMMANDS,
    parseToolArgs,
    runBf42ToolCli,
    executeCliArgs
};
