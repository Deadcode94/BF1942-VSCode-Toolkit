"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SNAPSHOT_VERSION = 1;

const IGNORED_DIR_NAMES = new Set([
    ".git",
    ".svn",
    ".hg",
    ".vscode",
    "node_modules",
    "__pycache__",
    "build",
    "builds",
    "backups",
    "logs",
    "screenshots"
]);

const IGNORED_FILE_NAMES = new Set([
    "thumbs.db",
    "desktop.ini",
    ".ds_store"
]);

const IGNORED_FILE_EXTS = new Set([
    ".bak",
    ".tmp",
    ".log",
    ".pid",
    ".original",
    ".lst"
]);

/**
 * Returns true if a relative path inside a mod root should be ignored for
 * staleness fingerprinting and FileSystemWatcher events (e.g. .git/, build/, Logs/).
 */
function isIgnoredModWatchPath(relPath) {
    const norm = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!norm) return true;
    const parts = norm.split("/").filter(Boolean);
    if (parts.length === 0) return true;
    for (let i = 0; i < parts.length - 1; i++) {
        if (IGNORED_DIR_NAMES.has(parts[i].toLowerCase())) return true;
    }
    const base = parts[parts.length - 1].toLowerCase();
    if (IGNORED_DIR_NAMES.has(base) || IGNORED_FILE_NAMES.has(base)) return true;
    const dot = base.lastIndexOf(".");
    if (dot > 0) {
        const ext = base.slice(dot);
        if (IGNORED_FILE_EXTS.has(ext)) return true;
    }
    return false;
}

/**
 * Build a deterministic storage key + filename for an active mod context.
 */
function buildSnapshotKey({ modName = "bf1942", modRoot = null, gameInstallPath = "" } = {}) {
    const cleanMod = String(modName || "bf1942").trim().toLowerCase();
    const normRoot = modRoot ? path.resolve(String(modRoot)).toLowerCase() : "";
    const normGame = gameInstallPath ? path.resolve(String(gameInstallPath)).toLowerCase() : "";
    const sig = normRoot
        ? `unpacked::${cleanMod}::${normRoot}`
        : `packed::${cleanMod}::${normGame}`;
    const hash = crypto.createHash("sha1").update(sig).digest("hex").slice(0, 16);
    return {
        sig,
        hash,
        fileName: `audit_${hash}.json`,
        modName: String(modName || "bf1942"),
        modRoot: modRoot ? path.resolve(String(modRoot)) : null,
        gameInstallPath: gameInstallPath ? path.resolve(String(gameInstallPath)) : ""
    };
}

/**
 * Walk a directory tree synchronously and record (relPath, size, mtimeMs) for all
 * non-ignored files. Designed to run in ~10-25ms even for large unpacked mods.
 */
function walkDirFingerprint(rootDir, outFiles, prefix = "") {
    let entries;
    try {
        entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch (_err) {
        return;
    }
    for (const ent of entries) {
        const name = ent.name;
        const rel = prefix ? `${prefix}/${name}` : name;
        if (ent.isDirectory()) {
            if (IGNORED_DIR_NAMES.has(name.toLowerCase())) continue;
            walkDirFingerprint(path.join(rootDir, name), outFiles, rel);
        } else if (ent.isFile()) {
            if (isIgnoredModWatchPath(rel)) continue;
            try {
                const st = fs.statSync(path.join(rootDir, name));
                outFiles[rel.toLowerCase()] = {
                    path: rel,
                    sig: `${st.size}:${Math.trunc(st.mtimeMs)}`
                };
            } catch (_err) {
                // Skip transient unreadable files
            }
        }
    }
}

/**
 * Compute a deterministic, file-type-agnostic filesystem fingerprint for the active mod.
 * Covers all files under an unpacked modRoot (scripts, meshes, animations, shaders, sounds,
 * levels, hybrid .rfas), or Init.con + Archives/*.rfa for a packed installed mod.
 */
function computeModFingerprint({ modName = "bf1942", modRoot = null, gameInstallPath = "" } = {}) {
    const files = Object.create(null);
    let rootLabel = "";

    if (modRoot && fs.existsSync(modRoot)) {
        rootLabel = path.resolve(modRoot);
        walkDirFingerprint(rootLabel, files, "");
    } else if (gameInstallPath && fs.existsSync(gameInstallPath)) {
        const modsDir = path.join(path.resolve(gameInstallPath), "Mods");
        rootLabel = modsDir;
        const modFolders = new Set(["bf1942"]);
        if (modName) modFolders.add(String(modName));

        try {
            const diskMods = fs.existsSync(modsDir) ? fs.readdirSync(modsDir, { withFileTypes: true }) : [];
            const wantLow = new Set(Array.from(modFolders).map((m) => m.toLowerCase()));
            for (const ent of diskMods) {
                if (!ent.isDirectory() || !wantLow.has(ent.name.toLowerCase())) continue;
                const modDir = path.join(modsDir, ent.name);
                // Track Init.con and Archives/**/*.rfa
                for (const child of fs.readdirSync(modDir, { withFileTypes: true })) {
                    if (child.isFile() && child.name.toLowerCase() === "init.con") {
                        try {
                            const st = fs.statSync(path.join(modDir, child.name));
                            const rel = `${ent.name}/${child.name}`;
                            files[rel.toLowerCase()] = { path: rel, sig: `${st.size}:${Math.trunc(st.mtimeMs)}` };
                        } catch (_e) { /* ignore */ }
                    } else if (child.isDirectory() && child.name.toLowerCase() === "archives") {
                        walkDirFingerprint(path.join(modDir, child.name), files, `${ent.name}/${child.name}`);
                    }
                }
            }
        } catch (_err) {
            // ignore unreadable Mods dir
        }
    }

    return {
        root: rootLabel,
        fileCount: Object.keys(files).length,
        files,
        computedAt: Date.now()
    };
}

/**
 * Compare a saved fingerprint against the current disk fingerprint.
 */
function diffModFingerprints(savedFp, currentFp, maxSamples = 20) {
    const prev = (savedFp && savedFp.files && typeof savedFp.files === "object") ? savedFp.files : {};
    const curr = (currentFp && currentFp.files && typeof currentFp.files === "object") ? currentFp.files : {};
    const added = [];
    const modified = [];
    const deleted = [];

    for (const key of Object.keys(curr)) {
        if (!Object.prototype.hasOwnProperty.call(prev, key)) {
            added.push(curr[key].path || key);
        } else if (prev[key].sig !== curr[key].sig) {
            modified.push(curr[key].path || key);
        }
    }
    for (const key of Object.keys(prev)) {
        if (!Object.prototype.hasOwnProperty.call(curr, key)) {
            deleted.push(prev[key].path || key);
        }
    }

    added.sort((a, b) => a.localeCompare(b));
    modified.sort((a, b) => a.localeCompare(b));
    deleted.sort((a, b) => a.localeCompare(b));

    const changedCount = added.length + modified.length + deleted.length;
    const samplePaths = []
        .concat(modified)
        .concat(added.map((p) => `+ ${p}`))
        .concat(deleted.map((p) => `- ${p}`))
        .slice(0, maxSamples);

    return {
        isStale: changedCount > 0,
        added,
        modified,
        deleted,
        changedCount,
        samplePaths
    };
}

const VALIDATOR_RULE_FILES = [
    "src/validator/reference_data.js",
    "src/validator/con_ir.js",
    "src/validator/vfs_index.js",
    "src/validator/analyzer.js",
    "src/validator/auditor.js",
    "src/rfa_archive.js",
    "data/mdt-docs.json",
    "data/ssc-docs.json",
    "reference/constants.txt"
];

/**
 * Compute a deterministic content hash of the bundled validator script and rule/schema files.
 * Changes automatically whenever the extension is upgraded or any validation/doc rule changes,
 * ensuring persisted AuditSnapshots from older validator builds are flagged out of date on reload.
 */
function computeValidatorFingerprint(extensionRoot) {
    if (!extensionRoot) return "";
    const hash = crypto.createHash("sha1");
    hash.update(`v${SNAPSHOT_VERSION}\n`);
    for (const rel of VALIDATOR_RULE_FILES) {
        const full = path.join(extensionRoot, rel);
        hash.update(`${rel}:`);
        try {
            if (fs.existsSync(full)) {
                hash.update(fs.readFileSync(full));
            } else {
                hash.update("MISSING");
            }
        } catch (_err) {
            hash.update("ERR");
        }
        hash.update("\n");
    }
    return hash.digest("hex").slice(0, 16);
}

/**
 * Persist an AuditSnapshot atomically to disk.
 */
function saveAuditSnapshot(snapshotDir, keyObj, payload, fingerprint, validatorFingerprint = "") {
    if (!snapshotDir || !keyObj || !keyObj.fileName || !payload) return false;
    try {
        fs.mkdirSync(snapshotDir, { recursive: true });
        const targetPath = path.join(snapshotDir, keyObj.fileName);
        const tmpPath = `${targetPath}.tmp`;
        const record = {
            version: SNAPSHOT_VERSION,
            savedAt: Date.now(),
            validatorFingerprint: String(validatorFingerprint || ""),
            key: {
                sig: keyObj.sig,
                modName: keyObj.modName,
                modRoot: keyObj.modRoot,
                gameInstallPath: keyObj.gameInstallPath
            },
            fingerprint: fingerprint || null,
            payload
        };
        fs.writeFileSync(tmpPath, JSON.stringify(record), "utf8");
        fs.renameSync(tmpPath, targetPath);
        return true;
    } catch (_err) {
        return false;
    }
}

/**
 * Load a previously persisted AuditSnapshot for the given mod context, or null if absent/invalid.
 */
function loadAuditSnapshot(snapshotDir, keyObj) {
    if (!snapshotDir || !keyObj || !keyObj.fileName) return null;
    const targetPath = path.join(snapshotDir, keyObj.fileName);
    if (!fs.existsSync(targetPath)) return null;
    try {
        const raw = fs.readFileSync(targetPath, "utf8");
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.version !== SNAPSHOT_VERSION || !parsed.payload || !Array.isArray(parsed.payload.results)) {
            return null;
        }
        Object.defineProperty(parsed, "_rawBytes", {
            value: Buffer.byteLength(raw, "utf8"),
            enumerable: false,
            configurable: true
        });
        return parsed;
    } catch (_err) {
        return null;
    }
}

/**
 * Remove a persisted AuditSnapshot file (e.g. when the user explicitly clicks Clear Audit Problems).
 */
function deleteAuditSnapshot(snapshotDir, keyObj) {
    if (!snapshotDir || !keyObj || !keyObj.fileName) return false;
    const targetPath = path.join(snapshotDir, keyObj.fileName);
    try {
        if (fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
            return true;
        }
    } catch (_err) {
        // ignore
    }
    return false;
}

module.exports = {
    SNAPSHOT_VERSION,
    isIgnoredModWatchPath,
    buildSnapshotKey,
    computeModFingerprint,
    computeValidatorFingerprint,
    diffModFingerprints,
    saveAuditSnapshot,
    loadAuditSnapshot,
    deleteAuditSnapshot
};
