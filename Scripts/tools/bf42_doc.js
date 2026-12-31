#!/usr/bin/env node
"use strict";

/**
 * Standalone Node.js CLI entrypoint for BF1942 (Refractor 1) MDT & engine docs.
 * Drop-in zero-Python replacement for `Scripts/tools/bf42_doc.py`.
 *
 * Examples:
 *   node Scripts/tools/bf42_doc.js doc setTorque
 *   node Scripts/tools/bf42_doc.js type ActiveKitPart
 *   node Scripts/tools/bf42_doc.js type Emitter --filter speed
 *   node Scripts/tools/bf42_doc.js const c_PI
 *   node Scripts/tools/bf42_doc.js search float --type FloatingBundle
 *   node Scripts/tools/bf42_doc.js check FireArms startoneffects
 */

const { runBf42DocCli } = require("../../src/validator/doc_engine");

if (require.main === module) {
    process.exitCode = runBf42DocCli(process.argv.slice(2));
}

module.exports = { runBf42DocCli };
