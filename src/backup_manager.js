"use strict";

const fs = require("fs");
const path = require("path");

const BACKUP_SOFT_WARNING_BYTES = 500 * 1024 * 1024; // 500 MB soft notice

function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function sanitizePathSegment(name, fallback = "default") {
    const clean = String(name || "").replace(/[<>:"/\\|?*]+/g, "_").trim();
    return clean || fallback;
}

/**
 * Walk up from dirPath (up to 4 levels) to detect if this folder lives inside a Git repository.
 * Returns the repo root directory or null.
 */
function findGitRepoRoot(dirPath) {
    if (!dirPath || typeof dirPath !== "string") return null;
    let cur;
    try {
        const st = fs.statSync(dirPath);
        cur = st.isDirectory() ? path.resolve(dirPath) : path.dirname(path.resolve(dirPath));
    } catch (_err) {
        cur = path.resolve(dirPath);
    }
    for (let depth = 0; depth < 5; depth++) {
        try {
            if (fs.existsSync(path.join(cur, ".git"))) {
                return cur;
            }
        } catch (_err) {
            // ignore
        }
        const parent = path.dirname(cur);
        if (!parent || parent === cur) break;
        cur = parent;
    }
    return null;
}

/**
 * Check which of `wantedEntries` (e.g. ["backup/", "log/", "build/"]) are NOT yet covered in <repoRoot>/.gitignore.
 */
function findMissingGitignoreEntries(repoRoot, wantedEntries) {
    if (!repoRoot || !Array.isArray(wantedEntries) || wantedEntries.length === 0) return [];
    const giPath = path.join(repoRoot, ".gitignore");
    let existingLines = [];
    if (fs.existsSync(giPath)) {
        try {
            existingLines = fs.readFileSync(giPath, "utf8")
                .split(/\r?\n/)
                .map((l) => l.trim().replace(/^\/+/, "").toLowerCase())
                .filter((l) => l && !l.startsWith("#"));
        } catch (_err) {
            existingLines = [];
        }
    }
    const existingSet = new Set(existingLines);
    return wantedEntries.filter((entry) => {
        const norm = entry.trim().replace(/^\/+/, "").toLowerCase();
        const bare = norm.replace(/\/+$/, "");
        return !existingSet.has(norm) && !existingSet.has(bare) && !existingSet.has(`${bare}/**`);
    });
}

/**
 * Append missing ignore lines to <repoRoot>/.gitignore cleanly.
 */
function appendGitignoreEntries(repoRoot, entriesToAdd) {
    if (!repoRoot || !Array.isArray(entriesToAdd) || entriesToAdd.length === 0) return false;
    const giPath = path.join(repoRoot, ".gitignore");
    let prefix = "";
    if (fs.existsSync(giPath)) {
        const current = fs.readFileSync(giPath, "utf8");
        prefix = current.endsWith("\n") ? "\n" : "\n\n";
    }
    const block = `${prefix}# BF1942 Toolkit build/backup/log outputs\n${entriesToAdd.join("\n")}\n`;
    fs.appendFileSync(giPath, block, "utf8");
    return true;
}

/**
 * Resolve the active backup root directory from mode ("ask"|"workspace"|"system"|"custom"|"disabled").
 */
function resolveBackupRoot(mode, customPath, projectRoot, globalStorageDir) {
    const m = String(mode || "ask").toLowerCase();
    if (m === "disabled" || m === "ask") return null;
    if (m === "custom") {
        const cp = String(customPath || "").trim();
        return cp ? path.resolve(cp) : null;
    }
    if (m === "workspace") {
        if (projectRoot) return path.join(path.resolve(projectRoot), "backup");
        if (globalStorageDir) return path.join(path.resolve(globalStorageDir), "backups");
        return null;
    }
    if (m === "system") {
        return globalStorageDir ? path.join(path.resolve(globalStorageDir), "backups") : null;
    }
    return null;
}

/**
 * Probe whether a destination directory is writable (detects Windows Program Files UAC / EACCES
 * cleanly before running a pack).
 */
function probeDirectoryWritable(dirPath) {
    if (!dirPath) return { writable: false, error: "Empty target directory" };
    let checkDir = path.resolve(dirPath);
    // Walk up to nearest existing parent if dir doesn't exist yet
    while (!fs.existsSync(checkDir)) {
        const parent = path.dirname(checkDir);
        if (!parent || parent === checkDir) {
            return { writable: false, error: `Parent directory does not exist: ${dirPath}` };
        }
        checkDir = parent;
    }
    const probeFile = path.join(checkDir, `.bf42_write_probe_${process.pid}_${Date.now()}.tmp`);
    try {
        fs.writeFileSync(probeFile, "ok");
        fs.unlinkSync(probeFile);
        return { writable: true, error: "" };
    } catch (err) {
        try { if (fs.existsSync(probeFile)) fs.unlinkSync(probeFile); } catch (_e) { /* ignore */ }
        return { writable: false, error: err && err.code ? `${err.code}: ${err.message}` : String(err) };
    }
}

function formatBackupTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    return (
        `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
        `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
    );
}

/**
 * Inspect all backups stored under backupRoot, returning per-target and total disk usage.
 */
function inspectBackups(backupRoot) {
    if (!backupRoot || !fs.existsSync(backupRoot)) {
        return { root: backupRoot || "", totalBytes: 0, targetCount: 0, targets: [] };
    }
    const targets = [];
    let totalBytes = 0;

    let modDirs = [];
    try {
        modDirs = fs.readdirSync(backupRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch (_err) {
        return { root: backupRoot, totalBytes: 0, targetCount: 0, targets: [] };
    }

    for (const modEntry of modDirs) {
        const modPath = path.join(backupRoot, modEntry.name);
        let archiveDirs = [];
        try {
            archiveDirs = fs.readdirSync(modPath, { withFileTypes: true }).filter((e) => e.isDirectory());
        } catch (_err) {
            continue;
        }
        for (const archEntry of archiveDirs) {
            const targetDir = path.join(modPath, archEntry.name);
            let files = [];
            try {
                files = fs.readdirSync(targetDir, { withFileTypes: true }).filter((e) => e.isFile());
            } catch (_err) {
                continue;
            }
            let original = null;
            const rolling = [];
            let targetBytes = 0;
            for (const f of files) {
                const full = path.join(targetDir, f.name);
                let st;
                try { st = fs.statSync(full); } catch (_e) { continue; }
                targetBytes += st.size;
                if (f.name.toLowerCase().endsWith(".original")) {
                    original = { name: f.name, fsPath: full, size: st.size, mtimeMs: st.mtimeMs };
                } else if (f.name.toLowerCase().endsWith(".rfa")) {
                    rolling.push({ name: f.name, fsPath: full, size: st.size, mtimeMs: st.mtimeMs });
                }
            }
            if (!original && rolling.length === 0) continue;
            rolling.sort((a, b) => b.mtimeMs - a.mtimeMs);
            totalBytes += targetBytes;
            targets.push({
                modName: modEntry.name,
                archiveName: archEntry.name,
                dir: targetDir,
                totalBytes: targetBytes,
                original,
                rolling
            });
        }
    }

    targets.sort((a, b) => b.totalBytes - a.totalBytes || a.archiveName.localeCompare(b.archiveName));
    return { root: backupRoot, totalBytes, targetCount: targets.length, targets };
}

/**
 * Two-Tier Backup Policy executed BEFORE overwriting an existing target .rfa:
 *  - Tier 1: If `<Archive>.original` does not exist yet, save it permanently (never auto-pruned).
 *  - Tier 2: Otherwise, if maxRollingBackups > 0, save a timestamped rolling snapshot and prune oldest beyond cap.
 */
function createBackupBeforeOverwrite(targetFilePath, modName, backupRoot, maxRollingBackups = 3, now = new Date()) {
    if (!targetFilePath || !fs.existsSync(targetFilePath)) {
        return { created: false, tier: "none", backupPath: "", prunedCount: 0, totalBackupBytes: 0 };
    }
    if (!backupRoot) {
        return { created: false, tier: "disabled", backupPath: "", prunedCount: 0, totalBackupBytes: 0 };
    }

    const archiveName = path.basename(targetFilePath);
    const modSeg = sanitizePathSegment(modName || "bf1942", "bf1942");
    const archSeg = sanitizePathSegment(archiveName, "archive.rfa");
    const targetDir = path.join(path.resolve(backupRoot), modSeg, archSeg);
    fs.mkdirSync(targetDir, { recursive: true });

    const originalPath = path.join(targetDir, `${archiveName}.original`);
    let tier = "skipped";
    let backupPath = "";
    let prunedCount = 0;

    if (!fs.existsSync(originalPath)) {
        fs.copyFileSync(targetFilePath, originalPath);
        tier = "original";
        backupPath = originalPath;
    } else {
        const cap = Math.max(0, Math.min(20, Number(maxRollingBackups) || 0));
        if (cap > 0) {
            const stem = path.basename(archiveName, path.extname(archiveName));
            const stamp = formatBackupTimestamp(now);
            let candidate = path.join(targetDir, `${stem}_${stamp}.rfa`);
            let suffix = 1;
            while (fs.existsSync(candidate)) {
                candidate = path.join(targetDir, `${stem}_${stamp}_${suffix}.rfa`);
                suffix++;
            }
            fs.copyFileSync(targetFilePath, candidate);
            tier = "rolling";
            backupPath = candidate;

            // Prune oldest rolling snapshots beyond cap (NEVER touch .original)
            const rollingFiles = fs.readdirSync(targetDir, { withFileTypes: true })
                .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".rfa") && !e.name.toLowerCase().endsWith(".original"))
                .map((e) => {
                    const fp = path.join(targetDir, e.name);
                    let mtimeMs = 0;
                    try { mtimeMs = fs.statSync(fp).mtimeMs; } catch (_err) { /* ignore */ }
                    return { fp, mtimeMs };
                })
                .sort((a, b) => b.mtimeMs - a.mtimeMs);

            for (let i = cap; i < rollingFiles.length; i++) {
                try {
                    fs.unlinkSync(rollingFiles[i].fp);
                    prunedCount++;
                } catch (_err) {
                    // ignore
                }
            }
        }
    }

    const summary = inspectBackups(backupRoot);
    return {
        created: Boolean(backupPath),
        tier,
        backupPath,
        prunedCount,
        totalBackupBytes: summary.totalBytes,
        exceedsSoftLimit: summary.totalBytes >= BACKUP_SOFT_WARNING_BYTES
    };
}

/**
 * Delete rolling snapshots (preserving immutable .original files) across backupRoot or one targetDir.
 */
function cleanRollingBackups(backupRoot, targetDir = null) {
    const info = inspectBackups(backupRoot);
    let deletedCount = 0;
    let freedBytes = 0;
    const wantedDir = targetDir ? path.resolve(targetDir).toLowerCase() : null;

    for (const t of info.targets) {
        if (wantedDir && path.resolve(t.dir).toLowerCase() !== wantedDir) continue;
        for (const r of t.rolling) {
            try {
                fs.unlinkSync(r.fsPath);
                deletedCount++;
                freedBytes += r.size;
            } catch (_err) {
                // ignore
            }
        }
    }
    return { deletedCount, freedBytes };
}

/**
 * Delete ALL backups (including .original) for a single target archive directory.
 */
function deleteTargetBackups(targetDir) {
    if (!targetDir || !fs.existsSync(targetDir)) return { deletedCount: 0, freedBytes: 0 };
    let deletedCount = 0;
    let freedBytes = 0;
    try {
        for (const e of fs.readdirSync(targetDir, { withFileTypes: true })) {
            if (!e.isFile()) continue;
            const full = path.join(targetDir, e.name);
            try {
                freedBytes += fs.statSync(full).size;
                fs.unlinkSync(full);
                deletedCount++;
            } catch (_err) {
                // ignore
            }
        }
        fs.rmSync(targetDir, { recursive: true, force: true });
    } catch (_err) {
        // ignore
    }
    return { deletedCount, freedBytes };
}

/**
 * Restore a backed-up .rfa file atomically to destTargetPath.
 */
function restoreBackupFile(backupFilePath, destTargetPath) {
    if (!backupFilePath || !fs.existsSync(backupFilePath)) {
        throw new Error(`Backup file not found: ${backupFilePath}`);
    }
    const parent = path.dirname(path.resolve(destTargetPath));
    fs.mkdirSync(parent, { recursive: true });
    const tmp = `${destTargetPath}.bf42restore`;
    fs.copyFileSync(backupFilePath, tmp);
    fs.renameSync(tmp, destTargetPath);
    return { restoredFrom: backupFilePath, destPath: destTargetPath, size: fs.statSync(destTargetPath).size };
}

module.exports = {
    BACKUP_SOFT_WARNING_BYTES,
    formatBytes,
    findGitRepoRoot,
    findMissingGitignoreEntries,
    appendGitignoreEntries,
    resolveBackupRoot,
    probeDirectoryWritable,
    inspectBackups,
    createBackupBeforeOverwrite,
    cleanRollingBackups,
    deleteTargetBackups,
    restoreBackupFile
};
