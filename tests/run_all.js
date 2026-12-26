#!/usr/bin/env node
"use strict";

/**
 * Unified zero-dependency lint & test runner for BF1942-VSCode-Toolkit.
 *
 * Usage:
 *   node tests/run_all.js              # Run lint + Node JS tests + Python unittest
 *   node tests/run_all.js --lint-only  # Syntax & JSON manifest checks only
 *   node tests/run_all.js --js-only    # Native node --test suite only
 *   node tests/run_all.js --py-only    # Python unittest suite only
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

function runLint(pyExe) {
    console.log("=== [1/3] Lint: JS syntax, JSON files, and Python syntax ===");
    const jsFiles = [
        ...collectFiles(path.join(REPO_ROOT, "src"), (n) => n.endsWith(".js")),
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

    const pyFiles = [
        ...collectFiles(path.join(REPO_ROOT, "Scripts", "tools"), (n) => n.endsWith(".py")),
        ...collectFiles(path.join(REPO_ROOT, "tests"), (n) => n.endsWith(".py"))
    ];
    if (pyFiles.length > 0) {
        const chk = spawnSync(pyExe, ["-m", "py_compile", ...pyFiles], { cwd: REPO_ROOT, encoding: "utf8" });
        if (chk.status !== 0) {
            console.error(`[FAIL] Python syntax error:\n${chk.stderr || chk.stdout}`);
            return false;
        }
        console.log(`  OK: ${pyFiles.length} Python file(s) passed py_compile (${pyExe})`);
    }
    return true;
}

function runJsTests() {
    console.log("\n=== [2/3] Native Node Unit Tests (node --test) ===");
    const testFiles = collectFiles(path.join(REPO_ROOT, "tests", "js"), (n) => n.endsWith(".test.js"));
    if (testFiles.length === 0) {
        console.log("  (no tests/js/*.test.js files found)");
        return true;
    }
    return runCommand(process.execPath, ["--test", ...testFiles], "node --test");
}

function runPyTests(pyExe) {
    console.log(`\n=== [3/3] Python Unit Tests (${pyExe} -m unittest) ===`);
    return runCommand(pyExe, ["-m", "unittest", "discover", "-s", "tests", "-v"], "python unittest");
}

function main() {
    const argv = new Set(process.argv.slice(2));
    const lintOnly = argv.has("--lint-only");
    const jsOnly = argv.has("--js-only");
    const pyOnly = argv.has("--py-only");
    const pyExe = resolvePythonExecutable();

    const t0 = Date.now();
    let ok = true;

    if (lintOnly) {
        ok = runLint(pyExe);
    } else if (jsOnly) {
        ok = runJsTests();
    } else if (pyOnly) {
        ok = runPyTests(pyExe);
    } else {
        ok = runLint(pyExe) && runJsTests() && runPyTests(pyExe);
    }

    const sec = ((Date.now() - t0) / 1000).toFixed(2);
    if (!ok) {
        console.error(`\nTEST RUN FAILED in ${sec}s`);
        process.exit(1);
    }
    console.log(`\nALL CHECKS PASSED in ${sec}s`);
}

main();
