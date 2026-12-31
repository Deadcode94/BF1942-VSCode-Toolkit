"use strict";

/**
 * Node.js `worker_threads` worker for the BF1942 Pure-JS Validator, Auditor & Symbol Engine.
 *
 * Keeps `ReferenceData`, RFA header indexes, per-layer RFA caches, and disk `.con`/`.sm`
 * IR caches warm off the VS Code Extension Host UI thread, while streaming live
 * `PROGRESS <cur>/<total> <label>` messages back to the main thread.
 */

const { parentPort } = require("worker_threads");
const { executeCliArgs } = require("./cli_runner");
const { getSharedReferenceData } = require("./reference_data");

// Pre-warm reference knowledge (constants.txt + mdt-docs.json + ssc-docs.json) once on worker boot
try {
    getSharedReferenceData();
} catch (_err) {
    // non-fatal
}

if (parentPort) {
    parentPort.on("message", (msg) => {
        if (!msg || typeof msg !== "object") return;
        const id = msg.id;
        const argv = Array.isArray(msg.args) ? msg.args : [];
        try {
            const res = executeCliArgs(argv, {
                onProgress: (line) => {
                    parentPort.postMessage({ type: "progress", id, line });
                }
            });
            parentPort.postMessage({
                type: "result",
                id,
                exitCode: res.exitCode,
                stdout: res.stdout,
                stderr: res.stderr
            });
        } catch (err) {
            parentPort.postMessage({
                type: "error",
                id,
                error: (err && err.message) || String(err),
                stack: (err && err.stack) || ""
            });
        }
    });
}
