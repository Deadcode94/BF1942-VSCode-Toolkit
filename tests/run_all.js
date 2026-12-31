#!/usr/bin/env node
"use strict";

/**
 * Unified zero-dependency pure-JS lint & test runner for BF1942-VSCode-Toolkit.
 *
 * Usage:
 *   node tests/run_all.js              # Run JS/JSON lint + native Node JS tests (zero Python dependency)
 *   node tests/run_all.js --lint-only  # JS syntax & JSON manifest checks only
 *   node tests/run_all.js --js-only    # Native node --test suite only
 *   node tests/run_all.js --py-only    # Optional legacy Python reference unittest suite
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO_ROOT = path.resolve(__dirname, "..");

function resolvePythonExecutable() {
    if (process.env.BF1942_PYTHON && process.env.BF1942_PYTHON.trim()) {
        return process.env.BF1942_PYTHON.trim();
    }
    const localPathsFile = path.join(REPO_ROOT, "local-paths.json");
    if (fs.existsSync(localPathsFile)) {
        try {
            const lp = JSON.parse(fs.readFileSync(localPathsFile, "utf8"));
            if (lp && typeof lp["rfa-python"] === "string" && lp["rfa-python"].trim() && fs.existsSync(lp["rfa-python"].trim())) {
                return lp["rfa-python"].trim();
            }
        } catch (_err) {
            // ignore malformed local-paths.json
        }
    }
    return process.platform === "win32" ? "python" : "python3";
}

function collectFiles(dir, extFilter) {
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "__pycache__" || entry.name === "node_modules" || entry.name === ".git") continue;
            out.push(...collectFiles(full, extFilter));
        } else if (entry.isFile() && extFilter(entry.name)) {
            out.push(full);
        }
    }
    return out.sort();
}

function runCommand(cmd, args, label) {
    const res = spawnSync(cmd, args, {
        cwd: REPO_ROOT,
        stdio: "inherit",
        shell: false
    });
    if (res.error) {
        console.error(`[FAIL] ${label}: ${res.error.message}`);
        return false;
    }
    if (res.status !== 0) {
        console.error(`[FAIL] ${label} exited with code ${res.status}`);
        return false;
    }
    return true;
}

function runLint() {
    console.log("=== [1/2] Lint: JS syntax and JSON manifests ===");
    const jsFiles = [
        ...collectFiles(path.join(REPO_ROOT, "src"), (n) => n.endsWith(".js")),
        ...collectFiles(path.join(REPO_ROOT, "Scripts", "tools"), (n) => n.endsWith(".js")),
        ...collectFiles(path.join(REPO_ROOT, "tests", "js"), (n) => n.endsWith(".js")),
        path.join(REPO_ROOT, "tests", "run_all.js")
    ];
    for (const f of jsFiles) {
        const chk = spawnSync(process.execPath, ["-c", f], { cwd: REPO_ROOT, encoding: "utf8" });
        if (chk.status !== 0) {
            console.error(`[FAIL] JS syntax error in ${path.relative(REPO_ROOT, f)}:\n${chk.stderr || chk.stdout}`);
            return false;
        }
    }
    console.log(`  OK: ${jsFiles.length} JS file(s) passed node -c`);

    const jsonFiles = [
        path.join(REPO_ROOT, "package.json"),
        ...collectFiles(path.join(REPO_ROOT, "data"), (n) => n.endsWith(".json")),
        ...collectFiles(path.join(REPO_ROOT, "snippets"), (n) => n.endsWith(".code-snippets") || n.endsWith(".json")),
        ...collectFiles(path.join(REPO_ROOT, "syntaxes"), (n) => n.endsWith(".json")),
        ...collectFiles(path.join(REPO_ROOT, "language-configs"), (n) => n.endsWith(".json"))
    ].filter((f) => fs.existsSync(f));

    for (const f of jsonFiles) {
        try {
            JSON.parse(fs.readFileSync(f, "utf8"));
        } catch (err) {
            console.error(`[FAIL] Invalid JSON in ${path.relative(REPO_ROOT, f)}: ${err.message}`);
            return false;
        }
    }
    console.log(`  OK: ${jsonFiles.length} JSON file(s) parsed cleanly`);
    return true;
}

function runJsTests() {
    console.log("\n=== [2/2] Native Node Unit Tests (node --test) ===");
    const testFiles = collectFiles(path.join(REPO_ROOT, "tests", "js"), (n) => n.endsWith(".test.js"));
    if (testFiles.length === 0) {
        console.log("  (no tests/js/*.test.js files found)");
        return true;
    }
    return runCommand(process.execPath, ["--test", ...testFiles], "node --test");
}

function runPyTests() {
    const pyExe = resolvePythonExecutable();
    console.log(`\n=== Legacy Python Reference Unit Tests (${pyExe} -m unittest) ===`);
    return runCommand(pyExe, ["-m", "unittest", "discover", "-s", "tests", "-v"], "python unittest");
}

function main() {
    const argv = new Set(process.argv.slice(2));
    const lintOnly = argv.has("--lint-only");
    const jsOnly = argv.has("--js-only");
    const pyOnly = argv.has("--py-only");

    const t0 = Date.now();
    let ok = true;

    if (lintOnly) {
        ok = runLint();
    } else if (jsOnly) {
        ok = runJsTests();
    } else if (pyOnly) {
        ok = runPyTests();
    } else {
        ok = runLint() && runJsTests();
    }

    const sec = ((Date.now() - t0) / 1000).toFixed(2);
    if (!ok) {
        console.error(`\nTEST RUN FAILED in ${sec}s`);
        process.exit(1);
    }
    console.log(`\nALL CHECKS PASSED in ${sec}s`);
}

main();
