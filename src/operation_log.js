"use strict";

const fs = require("fs");
const path = require("path");
const { formatBytes } = require("./backup_manager");

/**
 * Resolve the persistent Operation Log file path from mode ("ask"|"workspace"|"system"|"custom"|"disabled").
 */
function resolveOperationLogPath(mode, customPath, projectRoot, globalStorageDir) {
    const m = String(mode || "ask").toLowerCase();
    if (m === "disabled" || m === "ask") return null;
    if (m === "custom") {
        const cp = String(customPath || "").trim();
        if (!cp) return null;
        const resolved = path.resolve(cp);
        if (/\.(?:jsonl|log|txt)$/i.test(resolved)) return resolved;
        return path.join(resolved, "bf42-operations.jsonl");
    }
    if (m === "workspace") {
        if (projectRoot) return path.join(path.resolve(projectRoot), "log", "bf42-operations.jsonl");
        if (globalStorageDir) return path.join(path.resolve(globalStorageDir), "bf42-operations.jsonl");
        return null;
    }
    if (m === "system") {
        return globalStorageDir ? path.join(path.resolve(globalStorageDir), "bf42-operations.jsonl") : null;
    }
    return null;
}

/**
 * Append one structured JSONL operation entry to logFilePath.
 */
function appendOperationEntry(logFilePath, entry) {
    if (!logFilePath) return false;
    const record = Object.assign(
        { ts: new Date().toISOString() },
        entry || {}
    );
    try {
        fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
        fs.appendFileSync(logFilePath, JSON.stringify(record) + "\n", "utf8");
        return true;
    } catch (_err) {
        return false;
    }
}

/**
 * Read up to `maxEntries` most recent operation log records (newest first).
 */
function readOperationEntries(logFilePath, maxEntries = 200) {
    if (!logFilePath || !fs.existsSync(logFilePath)) return [];
    let raw = "";
    try {
        raw = fs.readFileSync(logFilePath, "utf8");
    } catch (_err) {
        return [];
    }
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const slice = lines.slice(-Math.max(1, maxEntries)).reverse();
    const out = [];
    for (const ln of slice) {
        try {
            out.push(JSON.parse(ln));
        } catch (_err) {
            // ignore malformed lines
        }
    }
    return out;
}

/**
 * Render operation log entries as a clean Markdown document for `BF1942: Show Operation Log`.
 */
function formatOperationLogMarkdown(entries, logFilePath) {
    const lines = [];
    lines.push("# BF1942 Toolkit — Operation Audit Log");
    lines.push("");
    lines.push(`- **Log file:** \`${logFilePath || "(logging disabled)"}\``);
    lines.push(`- **Entries shown:** ${Array.isArray(entries) ? entries.length : 0}`);
    lines.push("");

    if (!Array.isArray(entries) || entries.length === 0) {
        lines.push("_No operations recorded yet._");
        return lines.join("\n");
    }

    for (const e of entries) {
        const ts = e.ts ? String(e.ts).replace("T", " ").replace(/\.\d+Z$/, " UTC") : "";
        const status = e.status === "error" ? "FAILED" : (e.status === "warning" ? "WARN" : "OK");
        lines.push(`## \`${ts}\` — **${e.op || "Operation"}** (${status})`);
        if (e.mod) lines.push(`- **Mod:** \`${e.mod}\``);
        if (e.source) lines.push(`- **Source:** \`${e.source}\``);
        if (e.output) lines.push(`- **Output:** \`${e.output}\`${e.sizeBytes ? ` (${formatBytes(e.sizeBytes)})` : ""}`);
        if (e.vfsPrefix) lines.push(`- **VFS Prefix:** \`${e.vfsPrefix}/\``);
        if (typeof e.fileCount === "number") lines.push(`- **Files packed:** ${e.fileCount}`);
        if (e.diff && typeof e.diff === "object") {
            lines.push(`- **Delta diff:** ${e.diff.added || 0} added, ${e.diff.modified || 0} modified, ${e.diff.unchanged || 0} unchanged skipped${e.diff.missing_from_disk ? `, ${e.diff.missing_from_disk} base files absent on disk` : ""}`);
        }
        if (e.validation && typeof e.validation === "object") {
            lines.push(`- **Pre-pack validation:** ${e.validation.errors || 0} error(s), ${e.validation.warnings || 0} warning(s)`);
        }
        if (e.backupPath) {
            lines.push(`- **Backup saved (${e.backupTier || "backup"}):** \`${e.backupPath}\``);
        }
        if (e.note) lines.push(`- **Note:** ${e.note}`);
        lines.push("");
    }

    return lines.join("\n");
}

module.exports = {
    resolveOperationLogPath,
    appendOperationEntry,
    readOperationEntries,
    formatOperationLogMarkdown
};
