#!/usr/bin/env node
"use strict";

/**
 * Standalone Node.js CLI entrypoint for BF1942 (Refractor 1) Static Validator,
 * Layered .rfa VFS Engine, Dependency Tracer, Bundler, and Mod/Level Auditor.
 *
 * Drop-in zero-Python replacement for `Scripts/tools/bf42_tool.py`.
 */

const { runBf42ToolCli, executeCliArgs } = require("../../src/validator/cli_runner");

if (require.main === module) {
    process.exitCode = runBf42ToolCli(process.argv.slice(2));
}

module.exports = { runBf42ToolCli, executeCliArgs };
