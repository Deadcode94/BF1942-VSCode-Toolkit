"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const opLog = require("./operation_log");
const backupMgr = require("./backup_manager");
const rfaArchive = require("./rfa_archive");
const { listUnpackedLevelsFast, listLevelsInModFast } = require("./vfs_integration");

const GAME_MODES = [
    { label: "Conquest (GPM_CQ)", description: "Standard Conquest mode", value: "GPM_CQ" },
    { label: "Co-op (GPM_COOP)", description: "Singleplayer / Co-op with AI bots", value: "GPM_COOP" },
    { label: "Capture The Flag (GPM_CTF)", description: "CTF gamemode", value: "GPM_CTF" },
    { label: "Team Deathmatch (GPM_TDM)", description: "TDM gamemode", value: "GPM_TDM" },
    { label: "Objective Mode (GPM_OBJECTIVE)", description: "Objective assault/defense mode", value: "GPM_OBJECTIVE" },
    { label: "Default (omit +gamePlayMode)", description: "Let BF1942_r.exe use the level/profile default", value: "" }
];

const LEVEL_ENTRY_TO_GAMEMODE = {
    "conquest": "GPM_CQ",
    "conquest.con": "GPM_CQ",
    "coop": "GPM_COOP",
    "coop.con": "GPM_COOP",
    "ctf": "GPM_CTF",
    "ctf.con": "GPM_CTF",
    "tdm": "GPM_TDM",
    "tdm.con": "GPM_TDM",
    "objectivemode": "GPM_OBJECTIVE",
    "objectivemode.con": "GPM_OBJECTIVE"
};

/**
 * Inspect an unpacked level directory and/or its packed `.rfa` archive stack to detect
 * which BF1942 gamemodes (`GPM_CQ`, `GPM_COOP`, `GPM_CTF`, `GPM_TDM`, `GPM_OBJECTIVE`)
 * actually exist in that level.
 */
function detectLevelGameModes(options = {}) {
    const {
        levelName = "",
        modName = "bf1942",
        modRoot = "",
        currentLevelDir = "",
        exeDir = "",
        gameInstallPath = "",
        includeUnpacked = true
    } = options;

    const lvlLow = String(levelName || "").trim().toLowerCase();
    if (!lvlLow) return { modes: [], source: "none" };

    const foundSet = new Set();
    let source = "none";

    const scanUnpackedDir = (dir) => {
        if (!dir || !fs.existsSync(dir)) return false;
        let hitAny = false;
        try {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const gm = LEVEL_ENTRY_TO_GAMEMODE[e.name.toLowerCase()];
                if (gm) {
                    foundSet.add(gm);
                    hitAny = true;
                }
            }
        } catch (_err) {
            // ignore
        }
        return hitAny;
    };

    if (includeUnpacked) {
        if (currentLevelDir && path.basename(currentLevelDir).toLowerCase() === lvlLow) {
            if (scanUnpackedDir(currentLevelDir)) source = "unpacked";
        }
        if (modRoot) {
            const bfSub = findChildCI(modRoot, "bf1942");
            const lvlsSub = bfSub ? findChildCI(bfSub, "levels") : null;
            const hit1 = lvlsSub ? findChildCI(lvlsSub, levelName) : null;
            if (hit1 && scanUnpackedDir(hit1)) source = "unpacked";
            const hit2 = findChildCI(modRoot, levelName);
            if (hit2 && scanUnpackedDir(hit2)) source = "unpacked";
        }
    }

    const scanPackedRoot = (rootDir, targetMod) => {
        if (!rootDir || !fs.existsSync(rootDir)) return false;
        const modsDir = findChildCI(rootDir, "Mods");
        const modDir = modsDir ? findChildCI(modsDir, targetMod) : null;
        const archDir = modDir ? findChildCI(modDir, "Archives") : null;
        const bfDir = archDir ? findChildCI(archDir, "bf1942") : null;
        const lvlsDir = bfDir ? findChildCI(bfDir, "levels") : null;
        if (!lvlsDir) return false;

        let matchedRfas = [];
        try {
            for (const e of fs.readdirSync(lvlsDir, { withFileTypes: true })) {
                if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
                const stem = e.name.slice(0, -4).toLowerCase();
                if (stem === lvlLow || (stem.startsWith(`${lvlLow}_`) && /^\d{1,4}$/.test(stem.slice(lvlLow.length + 1)))) {
                    matchedRfas.push(path.join(lvlsDir, e.name));
                }
            }
        } catch (_err) {
            return false;
        }

        let hitAny = false;
        const prefix = `bf1942/levels/${lvlLow}/`;
        for (const rfaPath of matchedRfas) {
            try {
                const entries = rfaArchive.listRfaEntries(rfaPath);
                for (const ent of entries) {
                    const norm = String(ent.path || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
                    const rel = norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
                    const firstSeg = rel.split("/")[0];
                    const gm = LEVEL_ENTRY_TO_GAMEMODE[firstSeg];
                    if (gm) {
                        foundSet.add(gm);
                        hitAny = true;
                    }
                }
            } catch (_err) {
                // ignore unreadable rfa
            }
        }
        return hitAny;
    };

    const roots = [];
    const seenRoots = new Set();
    for (const r of [exeDir, gameInstallPath]) {
        if (!r) continue;
        const k = path.resolve(r).toLowerCase();
        if (seenRoots.has(k)) continue;
        seenRoots.add(k);
        roots.push(r);
    }

    const modChain = [modName || "bf1942"];
    if (String(modName || "").toLowerCase() !== "bf1942") modChain.push("bf1942");

    for (const r of roots) {
        for (const m of modChain) {
            if (scanPackedRoot(r, m) && source === "none") {
                source = "rfa";
            }
        }
    }

    // Preserve canonical GAME_MODES ordering
    const ordered = GAME_MODES
        .map((g) => g.value)
        .filter((v) => v && foundSet.has(v));
    return { modes: ordered, source };
}

// Benign BF1942_r.exe startup lines logged with `Warning:` that are informational noise
const NOISE_WARNING_PATTERNS = [
    /^Storing monitor mode\b/i,
    /^number of custom games found:/i,
    /^dep:\s*setting up archive ids/i,
    /^path to load archives from:/i
];

/**
 * Case-insensitive child entry lookup inside a directory.
 */
function findChildCI(dir, targetName) {
    if (!dir || !fs.existsSync(dir)) return null;
    const want = String(targetName || "").toLowerCase();
    try {
        for (const e of fs.readdirSync(dir)) {
            if (e.toLowerCase() === want) return path.join(dir, e);
        }
    } catch (_err) {
        return null;
    }
    return null;
}

function psQuote(s) {
    return "'" + String(s || "").replace(/'/g, "''") + "'";
}

/**
 * Build a Windows PowerShell `Start-Process` command line for ShellExecute fallback
 * when direct `CreateProcessW` (`child_process.spawn`) fails with EACCES / ERROR_ELEVATION_REQUIRED
 * (e.g. BF1942.exe or BF1942_r.exe configured with "Run as administrator" or XP compat shims).
 */
function buildWindowsStartProcessCommand(exePath, args, cwd, waitForExit = false) {
    const parts = [
        `Start-Process -FilePath ${psQuote(exePath)}`,
        `-WorkingDirectory ${psQuote(cwd)}`
    ];
    if (Array.isArray(args) && args.length > 0) {
        parts.push(`-ArgumentList @(${args.map(psQuote).join(",")})`);
    }
    if (waitForExit) {
        parts.push("-Wait");
    }
    return parts.join(" ");
}

/**
 * Split a CLI extra-arguments string into argv tokens, honoring double/single quotes.
 */
function parseExtraArgs(rawStr) {
    const s = String(rawStr || "").trim();
    if (!s) return [];
    const args = [];
    let cur = "";
    let quote = null;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quote) {
            if (ch === quote) {
                quote = null;
            } else {
                cur += ch;
            }
        } else if (ch === '"' || ch === "'") {
            quote = ch;
        } else if (/\s/.test(ch)) {
            if (cur.length > 0) {
                args.push(cur);
                cur = "";
            }
        } else {
            cur += ch;
        }
    }
    if (cur.length > 0) args.push(cur);
    return args;
}

const CONFLICTING_DEBUG_DLLS = [
    "dsound.dll",
    "dinput8.dll",
    "d3d8.dll",
    "ddraw.dll",
    "bf42plus.dll",
    "bfplusplus.dll",
    "dxwrapper.dll"
];

function isPathInsideDir(targetPath, parentDir) {
    if (!targetPath || !parentDir) return false;
    const normTarget = path.resolve(targetPath).toLowerCase();
    const normParent = path.resolve(parentDir).toLowerCase();
    return normTarget === normParent || normTarget.startsWith(normParent + path.sep);
}

/**
 * Resolve retail BF1942.exe inside the configured BF1942 game install directory.
 */
function resolveRetailExe(gameInstallPath = "") {
    if (!gameInstallPath) return null;
    const resolved = path.resolve(gameInstallPath);
    try {
        if (!fs.existsSync(resolved)) return null;
        const st = fs.statSync(resolved);
        if (st.isFile() && path.basename(resolved).toLowerCase() === "bf1942.exe") {
            return { exePath: resolved, cwd: path.dirname(resolved), source: "game-install" };
        }
        if (st.isDirectory()) {
            const hit = findChildCI(resolved, "BF1942.exe");
            if (hit && fs.statSync(hit).isFile()) {
                return { exePath: hit, cwd: resolved, source: "game-install" };
            }
        }
    } catch (_err) {
        return null;
    }
    return null;
}

/**
 * Detect common injected .dll mods/wrappers (e.g. dsound.dll, BF++) in an executable folder
 * that are known to crash BF1942_r.exe on startup.
 */
function detectConflictingDlls(exeDir) {
    if (!exeDir || !fs.existsSync(exeDir)) return [];
    const found = [];
    for (const dll of CONFLICTING_DEBUG_DLLS) {
        const hit = findChildCI(exeDir, dll);
        if (hit) {
            try {
                if (fs.statSync(hit).isFile()) found.push(path.basename(hit));
            } catch (_err) {
                // ignore
            }
        }
    }
    return found;
}

/**
 * Resolve BF1942_r.exe path with deterministic priority:
 *  - When `preferSeparate` is true (unpacked mod / level dev workflow such as GCMod or ApacheDevDump):
 *    1. Local `BF1942_r.exe` inside `currentModRoot` or its parent folder (e.g. `<mod>/src` -> `<mod>/BF1942_r.exe`)
 *    2. Explicit `debuggerExePath` setting ONLY if it is outside `gameInstallPath`
 *    (Returns `null` if only `<gameInstallPath>/BF1942_r.exe` exists, so the caller can prompt for a separate debugger.)
 *  - When `preferSeparate` is false (installed packed mod or explicit fallback):
 *    1. Explicit `debuggerExePath` setting (file or directory containing BF1942_r.exe)
 *    2. Local `BF1942_r.exe` inside `currentModRoot` (or its parent if `currentModRoot` is `src/`)
 *    3. `<gameInstallPath>/BF1942_r.exe`
 */
function resolveDebuggerExe(options = {}) {
    const {
        debuggerExePath = "",
        currentModRoot = "",
        gameInstallPath = "",
        preferSeparate = false
    } = options;

    const probe = (candidate, source) => {
        if (!candidate) return null;
        const resolved = path.resolve(candidate);
        try {
            if (fs.existsSync(resolved)) {
                const st = fs.statSync(resolved);
                if (st.isFile()) {
                    return { exePath: resolved, cwd: path.dirname(resolved), source };
                }
                if (st.isDirectory()) {
                    const hit = findChildCI(resolved, "BF1942_r.exe");
                    if (hit && fs.statSync(hit).isFile()) {
                        return { exePath: hit, cwd: resolved, source };
                    }
                }
            }
        } catch (_err) {
            return null;
        }
        return null;
    };

    if (preferSeparate) {
        if (currentModRoot) {
            const pMod = probe(currentModRoot, "mod-root");
            if (pMod && !isPathInsideDir(pMod.exePath, gameInstallPath)) return pMod;
            const parentDir = path.dirname(path.resolve(currentModRoot));
            if (parentDir && parentDir !== path.resolve(currentModRoot)) {
                const pParent = probe(parentDir, "mod-root-parent");
                if (pParent && !isPathInsideDir(pParent.exePath, gameInstallPath)) return pParent;
            }
        }
        const pSet = probe(debuggerExePath, "setting");
        if (pSet && !isPathInsideDir(pSet.exePath, gameInstallPath)) {
            return pSet;
        }
        return null;
    }

    const p1 = probe(debuggerExePath, "setting");
    if (p1) return p1;

    if (currentModRoot) {
        const p2 = probe(currentModRoot, "mod-root");
        if (p2) return p2;
        if (path.basename(currentModRoot).toLowerCase() === "src") {
            const p2Parent = probe(path.dirname(currentModRoot), "mod-root-parent");
            if (p2Parent) return p2Parent;
        }
    }

    const p3 = probe(gameInstallPath, "game-install");
    if (p3) return p3;

    return null;
}

/**
 * Update `<exeDir>/Mods/bf1942/Settings/maplist.con` before `+hostServer 1` launches.
 *
 * Binary-verified in `BF1942.exe` / `BF1942_r.exe`: `+hostServer 1` reads
 * `Mods/bf1942/Settings/maplist.con` (`game.addLevel` / `game.setCurrentLevel`) to decide
 * which map, gamemode, and mod to host, ignoring `+level` when a stale `maplist.con` exists.
 */
function syncMapListForHost(exeDir, { levelName = "", gameMode = "", modName = "bf1942" } = {}) {
    const lvl = String(levelName || "").trim();
    if (!exeDir || !lvl) return { ok: false, skipped: true };
    const modsDir = findChildCI(exeDir, "Mods");
    const bfDir = modsDir ? findChildCI(modsDir, "bf1942") : null;
    if (!bfDir) return { ok: false, skipped: true };

    const settingsDir = findChildCI(bfDir, "Settings") || path.join(bfDir, "Settings");
    const mapListPath = findChildCI(settingsDir, "maplist.con") || path.join(settingsDir, "maplist.con");
    const mode = String(gameMode || "").trim() || "GPM_CQ";
    const mod = String(modName || "").trim() || "bf1942";
    const content = `game.addLevel ${lvl} ${mode} ${mod}\r\ngame.setCurrentLevel ${lvl} ${mode} ${mod}\r\n`;

    try {
        fs.mkdirSync(settingsDir, { recursive: true });
        fs.writeFileSync(mapListPath, content, "utf8");
        return { ok: true, path: mapListPath, levelName: lvl, gameMode: mode, modName: mod };
    } catch (err) {
        return { ok: false, path: mapListPath, error: (err && err.message) || String(err) };
    }
}

/**
 * Build deterministic BF1942_r.exe CLI arguments (all flags verified in BF1942_r.exe v1.61).
 *
 * @param {object} opts
 * @param {"client"|"dedicated"|"last-map"} opts.mode
 * @param {string} [opts.modName]
 * @param {string} [opts.levelName]
 * @param {string} [opts.gameMode] - e.g. "GPM_CQ", "GPM_COOP", ""
 * @param {string} [opts.extraArgs] - raw string of additional CLI flags
 */
function buildLaunchArgs(opts = {}) {
    const mode = opts.mode || "client";
    const modName = String(opts.modName || "bf1942").trim() || "bf1942";
    const levelName = String(opts.levelName || "").trim();
    const gameMode = String(opts.gameMode || "").trim();
    const extra = parseExtraArgs(opts.extraArgs || "");

    const args = [];
    if (mode === "dedicated") {
        args.push("+dedicated", "1", "+hostServer", "1", "+restart", "1");
        args.push("+game", modName);
        if (levelName) args.push("+level", levelName);
        if (gameMode) args.push("+gamePlayMode", gameMode);
    } else if (mode === "last-map") {
        args.push("+game", modName, "+restart", "1", "+hostServer", "1");
    } else {
        // Full client + local host (catches both server and client asset/HUD/sound errors)
        args.push("+game", modName);
        if (levelName) args.push("+level", levelName);
        if (gameMode) args.push("+gamePlayMode", gameMode);
        args.push("+restart", "1", "+hostServer", "1");
    }

    if (extra.length > 0) {
        args.push(...extra);
    }
    return args;
}

/**
 * Discover candidate BF1942_r.exe `Logs/` directories for a given game root and mod.
 */
function discoverLogDirs(exeDir, modName = "bf1942", extraOverlayDir = "") {
    const dirs = [];
    const seen = new Set();
    const addDir = (d) => {
        if (!d) return;
        const norm = path.resolve(d).toLowerCase();
        if (seen.has(norm)) return;
        try {
            if (fs.existsSync(d) && fs.statSync(d).isDirectory()) {
                seen.add(norm);
                dirs.push(path.resolve(d));
            }
        } catch (_err) {
            // ignore
        }
    };

    const scanRoot = (root) => {
        if (!root || !fs.existsSync(root)) return;
        const modsDir = findChildCI(root, "Mods");
        if (modsDir) {
            if (modName) {
                const modDir = findChildCI(modsDir, modName);
                if (modDir) addDir(findChildCI(modDir, "Logs"));
            }
            const bfDir = findChildCI(modsDir, "bf1942");
            if (bfDir) addDir(findChildCI(bfDir, "Logs"));
        }
        addDir(findChildCI(root, "Logs"));
    };

    if (extraOverlayDir) scanRoot(extraOverlayDir);
    scanRoot(exeDir);
    return dirs;
}

/**
 * Extract `+overlayPath <dir>` from extraArgs if present so we also monitor its Logs/.
 */
function extractOverlayPath(extraArgsStr) {
    const toks = parseExtraArgs(extraArgsStr);
    for (let i = 0; i < toks.length - 1; i++) {
        if (toks[i].toLowerCase() === "+overlaypath") {
            return toks[i + 1];
        }
    }
    return "";
}

/**
 * Snapshot all `.log` files in `logDirs` -> Map<lowerPath, { path, mtimeMs, size }>.
 */
function snapshotLogs(logDirs) {
    const snap = new Map();
    for (const dir of (logDirs || [])) {
        try {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                if (!e.isFile() || !e.name.toLowerCase().endsWith(".log")) continue;
                const full = path.join(dir, e.name);
                const st = fs.statSync(full);
                snap.set(full.toLowerCase(), { path: full, name: e.name, mtimeMs: st.mtimeMs, size: st.size });
            }
        } catch (_err) {
            // ignore unreadable dir
        }
    }
    return snap;
}

/**
 * Return all `.log` files created or updated since `beforeSnap`, preferring `Debug_*.log` newest first.
 */
function findNewOrUpdatedLogs(logDirs, beforeSnap) {
    const afterSnap = snapshotLogs(logDirs);
    const changed = [];
    for (const [key, rec] of afterSnap.entries()) {
        const prev = beforeSnap ? beforeSnap.get(key) : null;
        if (!prev || rec.mtimeMs > prev.mtimeMs || rec.size !== prev.size) {
            changed.push(rec);
        }
    }
    changed.sort((a, b) => {
        const aDbg = /^debug_/i.test(a.name) ? 0 : 1;
        const bDbg = /^debug_/i.test(b.name) ? 0 : 1;
        if (aDbg !== bDbg) return aDbg - bDbg;
        return b.mtimeMs - a.mtimeMs;
    });
    return changed;
}

/**
 * Find the single newest `Debug_*.log` (or any `.log`) across `logDirs`.
 */
function findLatestDebugLog(logDirs) {
    const all = Array.from(snapshotLogs(logDirs).values());
    if (all.length === 0) return null;
    all.sort((a, b) => {
        const aDbg = /^debug_/i.test(a.name) ? 0 : 1;
        const bDbg = /^debug_/i.test(b.name) ? 0 : 1;
        if (aDbg !== bDbg) return aDbg - bDbg;
        return b.mtimeMs - a.mtimeMs;
    });
    return all[0];
}

/**
 * Parse a real BF1942_r.exe debug log into deduplicated structured findings.
 *
 * Understands the exact Refractor 1 C++ logger format:
 *   `<CppFile>(<CppLine>): <Debug|Warning|Error|Assert>: <Subsystem>: <Message>`
 * Pairs `Console.cpp(1497)` + `Console.cpp(1498)` script error lines into single entries,
 * filters benign startup spam, and optionally separates unrelated installed mods' `init.con`
 * boot-scan errors from the active mod's findings.
 */
function parseDebugLog(rawText, options = {}) {
    const activeModLow = String(options.activeMod || "").trim().toLowerCase();
    const lines = String(rawText || "").split(/\r?\n/);

    const reLog = /^([^\s(]+)\((\d+)\):\s*(Debug|Warning|Error|Assert):\s*([^:]+):\s*(.*)$/;
    const reConsoleLine = /^Error\s+(.+?)\s+\((\d+)\):\s*(.*)$/;
    const reConsoleReason = /^Error\s+([^:]+):\s*(.*)$/;
    const reOtherModInit = /^mods\/([^/]+)\/init\.con$/i;

    const assertMap = new Map();
    const scriptErrorMap = new Map();
    const engineErrorMap = new Map();
    const warningMap = new Map();

    let totalLines = lines.length;
    let totalAsserts = 0;
    let totalScriptErrors = 0;
    let totalEngineErrors = 0;
    let totalOtherWarnings = 0;
    let filteredNoiseCount = 0;
    let otherModInitErrorCount = 0;

    const isUnrelatedModInit = (scriptPath) => {
        if (!activeModLow) return false;
        const norm = String(scriptPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
        const m = reOtherModInit.exec(norm);
        if (!m) return false;
        const modDir = m[1].toLowerCase();
        return modDir !== activeModLow && modDir !== "bf1942";
    };

    const bump = (map, key, factory) => {
        const hit = map.get(key);
        if (hit) {
            hit.count++;
            return hit;
        }
        const rec = factory();
        rec.count = 1;
        map.set(key, rec);
        return rec;
    };

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        if (!raw) continue;
        const m = reLog.exec(raw);
        if (!m) continue;

        const [, cppFile, cppLine, level, subsystem, msg] = m;
        const msgTrim = msg.trim();
        const subTrim = subsystem.trim();

        if (level === "Debug") {
            continue;
        }

        if (level === "Assert") {
            totalAsserts++;
            const key = `${cppFile}|${subTrim}|${msgTrim}`;
            bump(assertMap, key, () => ({
                cppFile,
                cppLine: parseInt(cppLine, 10) || 0,
                subsystem: subTrim,
                message: msgTrim,
                logLine: i + 1
            }));
            continue;
        }

        // Filter benign startup Warning spam
        if (level === "Warning" && NOISE_WARNING_PATTERNS.some((re) => re.test(msgTrim))) {
            filteredNoiseCount++;
            continue;
        }

        // Pair Console.cpp(1497) + Console.cpp(1498) script errors
        if (subTrim === "Io" && /Console\.cpp$/i.test(cppFile)) {
            const mLine = reConsoleLine.exec(msgTrim);
            if (mLine) {
                const scriptPath = mLine[1].trim().replace(/\\/g, "/");
                const scriptLine = parseInt(mLine[2], 10) || 0;
                const offendingCode = mLine[3].trim();
                let reason = "";

                // Peek next line for matching Console.cpp(1498) reason
                if (i + 1 < lines.length) {
                    const nextM = reLog.exec(lines[i + 1]);
                    if (nextM && nextM[4].trim() === "Io" && /Console\.cpp$/i.test(nextM[1])) {
                        const mReason = reConsoleReason.exec(nextM[5].trim());
                        if (mReason && mReason[1].trim().replace(/\\/g, "/").toLowerCase() === scriptPath.toLowerCase()) {
                            reason = mReason[2].trim();
                            i++; // consume paired reason line
                        }
                    }
                }

                if (isUnrelatedModInit(scriptPath)) {
                    otherModInitErrorCount++;
                    continue;
                }

                totalScriptErrors++;
                const key = `${scriptPath.toLowerCase()}|${scriptLine}|${offendingCode}|${reason}`;
                bump(scriptErrorMap, key, () => ({
                    scriptPath,
                    scriptLine,
                    offendingCode,
                    reason: reason || "Console script error",
                    logLine: i + 1
                }));
                continue;
            }

            const mReasonOnly = reConsoleReason.exec(msgTrim);
            if (mReasonOnly) {
                const scriptPath = mReasonOnly[1].trim().replace(/\\/g, "/");
                const reason = mReasonOnly[2].trim();
                if (isUnrelatedModInit(scriptPath)) {
                    otherModInitErrorCount++;
                    continue;
                }
                if (!reason) continue;
                totalScriptErrors++;
                const key = `${scriptPath.toLowerCase()}|0||${reason}`;
                bump(scriptErrorMap, key, () => ({
                    scriptPath,
                    scriptLine: 0,
                    offendingCode: "",
                    reason,
                    logLine: i + 1
                }));
                continue;
            }
        }

        // Classify Engine/Asset Errors vs general Warnings
        const looksLikeError =
            level === "Error" ||
            /\b(?:error\b|couldn't open|failed to|not found|unknown\b|invalid\b|missing\b|cannot\b|can't\b)/i.test(msgTrim);

        if (looksLikeError) {
            totalEngineErrors++;
            const key = `${subTrim}|${msgTrim}`;
            bump(engineErrorMap, key, () => ({
                cppFile,
                cppLine: parseInt(cppLine, 10) || 0,
                subsystem: subTrim,
                message: msgTrim,
                logLine: i + 1
            }));
        } else {
            totalOtherWarnings++;
            const key = `${subTrim}|${msgTrim}`;
            bump(warningMap, key, () => ({
                cppFile,
                cppLine: parseInt(cppLine, 10) || 0,
                subsystem: subTrim,
                message: msgTrim,
                logLine: i + 1
            }));
        }
    }

    const byCountDesc = (a, b) => (b.count - a.count) || (a.logLine - b.logLine);

    return {
        totalLines,
        totalAsserts,
        totalScriptErrors,
        totalEngineErrors,
        totalOtherWarnings,
        filteredNoiseCount,
        otherModInitErrorCount,
        asserts: Array.from(assertMap.values()).sort(byCountDesc),
        scriptErrors: Array.from(scriptErrorMap.values()).sort(byCountDesc),
        engineErrors: Array.from(engineErrorMap.values()).sort(byCountDesc),
        warnings: Array.from(warningMap.values()).sort(byCountDesc)
    };
}

/**
 * Format a parsed BF1942_r.exe debug log summary as clean Markdown.
 */
function formatDebugLogMarkdown(parsed, meta = {}) {
    const lines = [];
    lines.push("# BF1942_r.exe Debug Log Summary");
    lines.push("");
    if (meta.modName) lines.push(`- **Mod:** \`${meta.modName}\``);
    if (meta.levelName) lines.push(`- **Level:** \`${meta.levelName}\``);
    if (meta.mode) lines.push(`- **Launch Mode:** \`${meta.mode}\``);
    if (typeof meta.exitCode === "number") lines.push(`- **Exit Code:** \`${meta.exitCode}\``);
    if (meta.logPath) lines.push(`- **Log File:** \`${meta.logPath}\``);
    lines.push(`- **Totals:** ${parsed.totalAsserts} assert(s) (${parsed.asserts.length} unique), ${parsed.totalScriptErrors} script error(s) (${parsed.scriptErrors.length} unique), ${parsed.totalEngineErrors} engine/asset error(s) (${parsed.engineErrors.length} unique), ${parsed.totalOtherWarnings} other warning(s)`);
    if (parsed.filteredNoiseCount > 0 || parsed.otherModInitErrorCount > 0) {
        const notes = [];
        if (parsed.filteredNoiseCount > 0) notes.push(`${parsed.filteredNoiseCount} benign startup/monitor-mode lines hidden`);
        if (parsed.otherModInitErrorCount > 0) notes.push(`${parsed.otherModInitErrorCount} unrelated installed mods' init.con scan errors hidden`);
        lines.push(`- **Noise Filtered:** ${notes.join("; ")}`);
    }
    lines.push("");

    if (parsed.asserts.length > 0) {
        lines.push(`## Asserts (${parsed.asserts.length} unique / ${parsed.totalAsserts} total)`);
        lines.push("");
        for (const a of parsed.asserts.slice(0, 60)) {
            const mult = a.count > 1 ? ` **(x${a.count})**` : "";
            lines.push(`- \`${a.cppFile}(${a.cppLine})\` [${a.subsystem}]${mult}: ${a.message} *(log L${a.logLine})*`);
        }
        lines.push("");
    }

    if (parsed.scriptErrors.length > 0) {
        lines.push(`## Console Script Errors (${parsed.scriptErrors.length} unique / ${parsed.totalScriptErrors} total)`);
        lines.push("");
        for (const s of parsed.scriptErrors.slice(0, 120)) {
            const loc = s.scriptLine > 0 ? `${s.scriptPath}:${s.scriptLine}` : s.scriptPath;
            const mult = s.count > 1 ? ` **(x${s.count})**` : "";
            const codePart = s.offendingCode ? ` — \`${s.offendingCode}\`` : "";
            lines.push(`- \`${loc}\`${mult}: ${s.reason}${codePart} *(log L${s.logLine})*`);
        }
        lines.push("");
    }

    if (parsed.engineErrors.length > 0) {
        lines.push(`## Engine & Asset Errors (${parsed.engineErrors.length} unique / ${parsed.totalEngineErrors} total)`);
        lines.push("");
        for (const e of parsed.engineErrors.slice(0, 120)) {
            const mult = e.count > 1 ? ` **(x${e.count})**` : "";
            lines.push(`- **[${e.subsystem}]**${mult} ${e.message} *(log L${e.logLine})*`);
        }
        lines.push("");
    }

    if (parsed.warnings.length > 0) {
        lines.push(`## Other Warnings (${parsed.warnings.length} unique / ${parsed.totalOtherWarnings} total)`);
        lines.push("");
        for (const w of parsed.warnings.slice(0, 60)) {
            const mult = w.count > 1 ? ` **(x${w.count})**` : "";
            lines.push(`- **[${w.subsystem}]**${mult} ${w.message} *(log L${w.logLine})*`);
        }
        lines.push("");
    }

    if (
        parsed.asserts.length === 0 &&
        parsed.scriptErrors.length === 0 &&
        parsed.engineErrors.length === 0 &&
        parsed.warnings.length === 0
    ) {
        lines.push("No assertions, script errors, or engine errors detected in this log.");
        lines.push("");
    }

    return lines.join("\n");
}

/**
 * Register VS Code commands for launching BF1942_r.exe and capturing/parsing debug logs.
 */
function registerDebugRunner(vscode, context, vfsCtrl) {
    let activeProc = null;
    let activeMeta = null;

    function getRunnerConfig() {
        const cfg = vscode.workspace.getConfiguration("bf1942");
        const eff = typeof vfsCtrl.getEffectiveConfig === "function" ? vfsCtrl.getEffectiveConfig() : {};
        return {
            gameInstallPath: eff.gameInstallPath || "",
            debuggerExePath: String(cfg.get("debuggerExePath", "") || "").trim(),
            debuggerExtraArgs: String(cfg.get("debuggerExtraArgs", "") || "").trim(),
            operationLogMode: String(cfg.get("operationLogMode", "ask") || "ask").trim().toLowerCase(),
            operationLogCustomPath: String(cfg.get("operationLogCustomPath", "") || "").trim()
        };
    }

    function appendAudit(entry) {
        const cfg = getRunnerConfig();
        const modRoot = typeof vfsCtrl.getCurrentModRoot === "function" ? vfsCtrl.getCurrentModRoot() : null;
        const wsRoot = Array.isArray(vscode.workspace.workspaceFolders) && vscode.workspace.workspaceFolders.length > 0
            ? vscode.workspace.workspaceFolders[0].uri.fsPath
            : null;
        const projRoot = (modRoot && backupMgr.findGitRepoRoot(modRoot)) || modRoot || wsRoot || null;
        const globalStorageDir = context && context.globalStorageUri ? context.globalStorageUri.fsPath : null;
        const logPath = opLog.resolveOperationLogPath(
            cfg.operationLogMode,
            cfg.operationLogCustomPath,
            projRoot,
            globalStorageDir
        );
        if (logPath) {
            opLog.appendOperationEntry(logPath, entry);
        }
    }

    function logOut(msg) {
        if (vfsCtrl && vfsCtrl.outputChannel && typeof vfsCtrl.outputChannel.appendLine === "function") {
            vfsCtrl.outputChannel.appendLine(msg);
        }
    }

    async function showParsedLogSummary(logFilePath, meta = {}) {
        let raw = "";
        try {
            raw = fs.readFileSync(logFilePath, "latin1");
        } catch (err) {
            vscode.window.showErrorMessage(`BF1942 Debugger: Could not read log file ${logFilePath}: ${err.message}`);
            return null;
        }
        const parsed = parseDebugLog(raw, { activeMod: meta.modName || "" });

        logOut(
            `[BF1942 Debugger] Log: ${path.basename(logFilePath)} -> ` +
            `${parsed.totalAsserts} assert(s) (${parsed.asserts.length} unique), ` +
            `${parsed.totalScriptErrors} script error(s) (${parsed.scriptErrors.length} unique), ` +
            `${parsed.totalEngineErrors} engine error(s) (${parsed.engineErrors.length} unique)`
        );
        for (const a of parsed.asserts.slice(0, 8)) {
            logOut(`  [ASSERT${a.count > 1 ? ` x${a.count}` : ""}] ${a.cppFile}(${a.cppLine}): ${a.message}`);
        }
        for (const s of parsed.scriptErrors.slice(0, 12)) {
            const loc = s.scriptLine > 0 ? `${s.scriptPath}:${s.scriptLine}` : s.scriptPath;
            logOut(`  [SCRIPT${s.count > 1 ? ` x${s.count}` : ""}] ${loc}: ${s.reason}${s.offendingCode ? ` (${s.offendingCode})` : ""}`);
        }
        for (const e of parsed.engineErrors.slice(0, 8)) {
            logOut(`  [ENGINE${e.count > 1 ? ` x${e.count}` : ""}] [${e.subsystem}] ${e.message}`);
        }

        const issueTotal = parsed.asserts.length + parsed.scriptErrors.length + parsed.engineErrors.length;
        if (issueTotal > 0 && vfsCtrl && vfsCtrl.outputChannel) {
            vfsCtrl.outputChannel.show(true);
        }

        const summaryText = `BF1942_r.exe log (${path.basename(logFilePath)}): ` +
            `${parsed.asserts.length} unique assert(s), ${parsed.scriptErrors.length} script error(s), ${parsed.engineErrors.length} engine error(s).`;

        const showFn = issueTotal > 0 ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
        const pick = await showFn(summaryText, "Open Log Summary", "Open Raw Log");
        if (pick === "Open Log Summary") {
            const md = formatDebugLogMarkdown(parsed, Object.assign({ logPath: logFilePath }, meta));
            const doc = await vscode.workspace.openTextDocument({ content: md, language: "markdown" });
            await vscode.window.showTextDocument(doc, { preview: false });
        } else if (pick === "Open Raw Log") {
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(logFilePath));
            await vscode.window.showTextDocument(doc, { preview: false });
        }
        return parsed;
    }

    async function promptForDebuggerExeFile() {
        const picked = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: { "BF1942 Debugger Executable": ["exe"] },
            openLabel: "Select BF1942_r.exe"
        });
        if (!picked || picked.length === 0) return null;
        const exePath = picked[0].fsPath;
        await vscode.workspace.getConfiguration("bf1942").update(
            "debuggerExePath",
            exePath,
            vscode.ConfigurationTarget.Global
        );
        return { exePath, cwd: path.dirname(exePath), source: "setting" };
    }

    async function resolveOrPromptDebuggerExe() {
        const cfg = getRunnerConfig();
        const modRoot = typeof vfsCtrl.getCurrentModRoot === "function" ? vfsCtrl.getCurrentModRoot() : "";
        const levelDir = typeof vfsCtrl.getCurrentLevelDir === "function" ? vfsCtrl.getCurrentLevelDir() : "";
        const isUnpacked = Boolean(modRoot || levelDir);

        if (isUnpacked) {
            const separate = resolveDebuggerExe({
                debuggerExePath: cfg.debuggerExePath,
                currentModRoot: modRoot,
                gameInstallPath: cfg.gameInstallPath,
                preferSeparate: true
            });
            if (separate) return separate;

            const gameFallback = resolveDebuggerExe({
                debuggerExePath: cfg.debuggerExePath,
                currentModRoot: modRoot,
                gameInstallPath: cfg.gameInstallPath,
                preferSeparate: false
            });

            const buttons = ["Locate Separate BF1942_r.exe..."];
            if (gameFallback) buttons.push("Use Game Folder BF1942_r.exe");
            buttons.push("Configure Paths");

            const msg = gameFallback
                ? "Unpacked mod/level active: no separate BF1942_r.exe was found in your dev folder (e.g. GCMod / ApacheDevDump root). A separate debugger install is recommended over the main game directory."
                : "No separate BF1942_r.exe was found in your unpacked dev folder or settings. Locate a separate BF1942_r.exe to debug unpacked mods/levels.";

            const pick = await vscode.window.showWarningMessage(msg, { modal: true }, ...buttons);
            if (pick === "Locate Separate BF1942_r.exe...") {
                return promptForDebuggerExeFile();
            }
            if (pick === "Use Game Folder BF1942_r.exe" && gameFallback) {
                return gameFallback;
            }
            if (pick === "Configure Paths") {
                await vscode.commands.executeCommand("bf1942.configurePaths");
            }
            logOut("[BF1942 Debugger] Launch cancelled: no separate BF1942_r.exe selected.");
            return null;
        }

        const found = resolveDebuggerExe({
            debuggerExePath: cfg.debuggerExePath,
            currentModRoot: modRoot,
            gameInstallPath: cfg.gameInstallPath,
            preferSeparate: false
        });
        if (found) return found;

        const pick = await vscode.window.showWarningMessage(
            "BF1942_r.exe was not found in your BF1942 install folder or active dev root.",
            { modal: true },
            "Locate BF1942_r.exe...",
            "Configure Paths"
        );
        if (pick === "Locate BF1942_r.exe...") {
            return promptForDebuggerExeFile();
        }
        if (pick === "Configure Paths") {
            await vscode.commands.executeCommand("bf1942.configurePaths");
        }
        logOut("[BF1942 Debugger] Launch cancelled: BF1942_r.exe not found.");
        return null;
    }

    async function resolveOrPromptRetailExe() {
        const cfg = getRunnerConfig();
        const found = resolveRetailExe(cfg.gameInstallPath);
        if (found) return found;

        const pick = await vscode.window.showWarningMessage(
            "BF1942.exe was not found in your configured BF1942 game install folder.",
            { modal: true },
            "Locate BF1942.exe...",
            "Configure Paths"
        );
        if (pick === "Locate BF1942.exe...") {
            const picked = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                filters: { "Battlefield 1942 Executable": ["exe"] },
                openLabel: "Select BF1942.exe"
            });
            if (picked && picked.length > 0) {
                const exePath = picked[0].fsPath;
                const gameDir = path.dirname(exePath);
                await vscode.workspace.getConfiguration("bf1942").update(
                    "gameInstallPath",
                    gameDir,
                    vscode.ConfigurationTarget.Global
                );
                return { exePath, cwd: gameDir, source: "game-install" };
            }
        } else if (pick === "Configure Paths") {
            await vscode.commands.executeCommand("bf1942.configurePaths");
        }
        return null;
    }

    /**
     * Warn users before launching BF1942_r.exe about ISO/CD requirements, windowed mode,
     * and conflicting DLL mods (dsound.dll, BF++, etc.) — especially in the main game directory.
     * Returns `{ proceed: boolean, forceWindowed: boolean }`.
     */
    async function confirmDebuggerPreflight(exeInfo, extraArgsStr) {
        const cfg = getRunnerConfig();
        const inGameDir = Boolean(cfg.gameInstallPath && isPathInsideDir(exeInfo.exePath, cfg.gameInstallPath));
        const dlls = detectConflictingDlls(exeInfo.cwd);
        const muted = Boolean(context && context.globalState && context.globalState.get("bf1942.debuggerPreflightMuted", false));

        if (muted && dlls.length === 0) {
            return { proceed: true, forceWindowed: false };
        }

        const notes = [
            "BF1942_r.exe requires a mounted BF1942 .iso/CD (or a patched BF1942_r.exe)."
        ];
        if (inGameDir) {
            notes.push("Running from the main game directory also requires windowed mode (+fullscreen 0) and disabling injected .dll mods (e.g. dsound.dll, BF++), or using a separate clean debug folder.");
        }
        if (dlls.length > 0) {
            notes.push(`Detected potentially conflicting DLL(s) in '${exeInfo.cwd}': ${dlls.join(", ")}.`);
        }

        const hasFullscreenFlag = /\+fullscreen\b/i.test(String(extraArgsStr || ""));
        const buttons = [];
        if (inGameDir && !hasFullscreenFlag) {
            buttons.push("Launch Windowed (+fullscreen 0)");
        }
        buttons.push("Launch Anyway");
        if (dlls.length === 0) {
            buttons.push("Don't Warn Again");
        }

        const pick = await vscode.window.showWarningMessage(notes.join("\n\n"), { modal: true }, ...buttons);
        if (!pick) {
            logOut("[BF1942 Debugger] Launch cancelled at preflight dialog.");
            return { proceed: false, forceWindowed: false };
        }
        if (pick === "Don't Warn Again" && context && context.globalState) {
            await context.globalState.update("bf1942.debuggerPreflightMuted", true);
        }
        return {
            proceed: true,
            forceWindowed: pick === "Launch Windowed (+fullscreen 0)"
        };
    }

    async function pickTargetLevel(modName, exeDir, { includeUnpacked = true, titlePrefix = "BF1942 Debugger" } = {}) {
        const curLevel = typeof vfsCtrl.getCurrentLevelName === "function" ? vfsCtrl.getCurrentLevelName() : "";
        const modRoot = typeof vfsCtrl.getCurrentModRoot === "function" ? vfsCtrl.getCurrentModRoot() : "";
        const items = [];
        const seen = new Set();

        const pushLvl = (name, desc) => {
            if (!name) return;
            const k = name.toLowerCase();
            if (seen.has(k)) return;
            seen.add(k);
            items.push({ label: name, description: desc, value: name });
        };

        if (includeUnpacked && curLevel) pushLvl(curLevel, "Active level in workspace");

        if (includeUnpacked && modRoot) {
            const bfSub = findChildCI(modRoot, "bf1942");
            const unpackedLvlsDir = bfSub ? findChildCI(bfSub, "levels") : null;
            if (unpackedLvlsDir) {
                for (const lvl of listUnpackedLevelsFast(unpackedLvlsDir)) {
                    pushLvl(lvl.name, "Unpacked mod level");
                }
            }
            for (const lvl of listUnpackedLevelsFast(modRoot)) {
                pushLvl(lvl.name, "Unpacked level");
            }
        }
        if (exeDir) {
            for (const lvl of listLevelsInModFast(exeDir, modName)) {
                pushLvl(lvl.name, `Installed in Mods/${modName}`);
            }
            if (modName.toLowerCase() !== "bf1942") {
                for (const lvl of listLevelsInModFast(exeDir, "bf1942")) {
                    pushLvl(lvl.name, "Vanilla bf1942");
                }
            }
        }

        items.push({ label: "$(edit) Enter level name manually...", description: "Type exact level folder / .rfa name", value: "__manual__" });

        const picked = await vscode.window.showQuickPick(items, {
            title: `${titlePrefix} (${modName}) — Select Level`,
            placeHolder: includeUnpacked
                ? "Choose which level to launch"
                : "Choose an installed packed level to launch in retail BF1942.exe"
        });
        if (!picked) return null;
        if (picked.value === "__manual__") {
            const manual = await vscode.window.showInputBox({
                title: `${titlePrefix} (${modName}) — Level Name`,
                prompt: "Enter exact level name (e.g. El_Alamein, Wake)",
                value: curLevel || ""
            });
            return manual ? manual.trim() : null;
        }
        return picked.value;
    }

    async function pickGameModeForLevel(modName, levelName, exeDir, { includeUnpacked = true, titlePrefix = "BF1942" } = {}) {
        const cfg = getRunnerConfig();
        const modRoot = typeof vfsCtrl.getCurrentModRoot === "function" ? vfsCtrl.getCurrentModRoot() : "";
        const currentLevelDir = typeof vfsCtrl.getCurrentLevelDir === "function" ? vfsCtrl.getCurrentLevelDir() : "";
        const { modes } = detectLevelGameModes({
            levelName,
            modName,
            modRoot,
            currentLevelDir,
            exeDir,
            gameInstallPath: cfg.gameInstallPath,
            includeUnpacked
        });

        let options;
        let placeHolder;
        if (modes.length > 0) {
            const modeSet = new Set(modes);
            options = GAME_MODES
                .filter((g) => g.value && modeSet.has(g.value))
                .map((g) => ({
                    label: g.label,
                    description: modes.length === 1 ? `${g.description} (Only gamemode in ${levelName})` : g.description,
                    value: g.value
                }));
            options.push(GAME_MODES[GAME_MODES.length - 1]);
            placeHolder = `Detected ${modes.length} supported gamemode(s) in '${levelName}'`;
        } else {
            options = GAME_MODES;
            placeHolder = "Could not detect level gamemodes — choose +gamePlayMode";
        }

        return vscode.window.showQuickPick(options, {
            title: `${titlePrefix} (${modName} / ${levelName}) — Game Mode`,
            placeHolder
        });
    }

    async function spawnAndMonitor({ mode, modName, levelName, gameMode, resolvedExe = null }) {
        if (activeProc && !activeProc.killed && activeProc.exitCode === null) {
            const pick = await vscode.window.showWarningMessage(
                `BF1942_r.exe is already running (${activeMeta ? `${activeMeta.modName} / ${activeMeta.levelName || "last map"}` : "active session"}).`,
                "Stop Running Process",
                "Keep Running"
            );
            if (pick !== "Stop Running Process") return;
            try {
                activeProc.kill();
            } catch (_err) {
                // ignore
            }
            activeProc = null;
        }

        const exeInfo = resolvedExe || await resolveOrPromptDebuggerExe();
        if (!exeInfo) return;
        logOut(`[BF1942 Debugger] Resolved executable: ${exeInfo.exePath} (${exeInfo.source})`);

        const cfg = getRunnerConfig();
        const preflight = await confirmDebuggerPreflight(exeInfo, cfg.debuggerExtraArgs);
        if (!preflight.proceed) return;

        const extraWithWindowed = preflight.forceWindowed
            ? `${cfg.debuggerExtraArgs ? `${cfg.debuggerExtraArgs} ` : ""}+fullscreen 0`
            : cfg.debuggerExtraArgs;
        if (levelName) {
            const syncRes = syncMapListForHost(exeInfo.cwd, { levelName, gameMode, modName });
            if (syncRes.ok) {
                logOut(`[BF1942 Debugger] Synced ${syncRes.path} -> ${syncRes.levelName} ${syncRes.gameMode} ${syncRes.modName}`);
            } else if (syncRes.error) {
                logOut(`[BF1942 Debugger] Warning: could not update maplist.con (${syncRes.error})`);
            }
        }
        const args = buildLaunchArgs({
            mode,
            modName,
            levelName,
            gameMode,
            extraArgs: extraWithWindowed
        });
        const overlayDir = extractOverlayPath(cfg.debuggerExtraArgs);
        const logDirs = discoverLogDirs(exeInfo.cwd, modName, overlayDir);
        const beforeSnap = snapshotLogs(logDirs);

        const cmdPreview = `"${path.basename(exeInfo.exePath)}" ${args.join(" ")}`;
        logOut(`[BF1942 Debugger] Launching: ${cmdPreview} (cwd: ${exeInfo.cwd})`);

        const handleDebugExit = async (exitCode) => {
            logOut(`[BF1942 Debugger] Process exited (code ${exitCode ?? "null"}). Scanning Logs/...`);

            // Re-discover log dirs in case Mods/<Mod>/Logs/ was created during this run
            const postLogDirs = discoverLogDirs(exeInfo.cwd, modName, overlayDir);
            const newLogs = findNewOrUpdatedLogs(postLogDirs, beforeSnap);
            const primaryLog = newLogs[0] || null;

            let parsed = null;
            if (primaryLog) {
                parsed = await showParsedLogSummary(primaryLog.path, {
                    modName,
                    levelName,
                    mode,
                    exitCode: typeof exitCode === "number" ? exitCode : 0
                });
            } else {
                logOut("[BF1942 Debugger] No new/updated .log files detected in Logs/.");
                vscode.window.showInformationMessage(
                    `BF1942_r.exe exited (code ${exitCode ?? 0}). No new debug log was written (ensure BF1942_r.exe logging is enabled).`
                );
            }

            appendAudit({
                op: mode === "dedicated" ? "Debug Dedicated Check (BF1942_r.exe)" : "Debug Launch (BF1942_r.exe)",
                status: parsed && (parsed.asserts.length > 0 || parsed.scriptErrors.length > 0) ? "warning" : "ok",
                mod: modName,
                source: levelName || "(last map)",
                output: primaryLog ? primaryLog.path : exeInfo.exePath,
                note: parsed
                    ? `exit=${exitCode ?? 0}; ${parsed.asserts.length} unique assert(s), ${parsed.scriptErrors.length} script error(s), ${parsed.engineErrors.length} engine error(s)`
                    : `exit=${exitCode ?? 0}; args=${args.join(" ")}`
            });
        };

        const launchViaShellExecute = () => {
            const psCmd = buildWindowsStartProcessCommand(exeInfo.exePath, args, exeInfo.cwd, true);
            logOut(`[BF1942 Debugger] Retrying via Windows ShellExecute (UAC/compat shim): ${psCmd}`);
            const psChild = spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd], {
                cwd: exeInfo.cwd,
                windowsHide: true,
                stdio: ["ignore", "ignore", "pipe"]
            });
            let psErr = "";
            if (psChild.stderr) {
                psChild.stderr.on("data", (d) => { psErr += d.toString("utf8"); });
            }
            activeProc = psChild;
            activeMeta = { mode, modName, levelName, gameMode, exePath: exeInfo.exePath, cwd: exeInfo.cwd };
            psChild.on("error", (err) => {
                if (activeProc === psChild) activeProc = null;
                logOut(`[BF1942 Debugger] ShellExecute launch failed: ${err.message}`);
                vscode.window.showErrorMessage(`BF1942_r.exe failed to start: ${err.message}`);
            });
            psChild.on("close", async (exitCode) => {
                if (activeProc === psChild) activeProc = null;
                if (psErr.trim()) {
                    logOut(`[BF1942 Debugger] PowerShell stderr: ${psErr.trim()}`);
                }
                await handleDebugExit(exitCode);
            });
        };

        let child;
        try {
            child = spawn(exeInfo.exePath, args, {
                cwd: exeInfo.cwd,
                windowsHide: false,
                stdio: "ignore"
            });
        } catch (err) {
            if (process.platform === "win32" && err && err.code === "EACCES") {
                launchViaShellExecute();
                return;
            }
            vscode.window.showErrorMessage(`BF1942 Debugger failed to start: ${err.message}`);
            return;
        }

        let fellBackToShell = false;
        activeProc = child;
        activeMeta = { mode, modName, levelName, gameMode, exePath: exeInfo.exePath, cwd: exeInfo.cwd };

        const launchMsg = mode === "dedicated"
            ? `BF1942_r.exe (+dedicated 1) running for ${modName}${levelName ? ` / ${levelName}` : ""}. Stop when ready to capture logs.`
            : `BF1942_r.exe launched for ${modName}${levelName ? ` / ${levelName}` : ""}. Logs will be analyzed on exit.`;

        vscode.window.showInformationMessage(launchMsg, "Stop Debugger", "Inspect Latest Log").then((btn) => {
            if (btn === "Stop Debugger") {
                vscode.commands.executeCommand("bf1942.stopDebugger");
            } else if (btn === "Inspect Latest Log") {
                vscode.commands.executeCommand("bf1942.inspectLatestDebugLog");
            }
        });

        child.on("error", (err) => {
            if (activeProc === child) activeProc = null;
            if (process.platform === "win32" && err && err.code === "EACCES") {
                fellBackToShell = true;
                launchViaShellExecute();
                return;
            }
            logOut(`[BF1942 Debugger] Process error: ${err.message}`);
            vscode.window.showErrorMessage(`BF1942_r.exe error: ${err.message}`);
        });

        child.on("close", async (exitCode) => {
            if (fellBackToShell) return;
            if (activeProc === child) activeProc = null;
            await handleDebugExit(exitCode);
        });
    }

    const cmdLaunch = vscode.commands.registerCommand("bf1942.launchDebugger", async (arg) => {
        const modName = (arg && arg.modName) || (typeof vfsCtrl.getActiveMod === "function" ? vfsCtrl.getActiveMod() : "") || "bf1942";
        const modePick = await vscode.window.showQuickPick(
            [
                {
                    label: "$(play) Full Client + Local Host (Recommended)",
                    description: "+game +level +restart 1 +hostServer 1 (catches server & client .dds/.sm/.ssc/HUD errors)",
                    value: "client"
                },
                {
                    label: "$(server-process) Headless Dedicated Server (+dedicated 1)",
                    description: "Skips D3D rendering — fast check for .con, physics, AI & host logic",
                    value: "dedicated"
                }
            ],
            {
                title: `BF1942 Debugger (${modName}) — Launch Mode`,
                placeHolder: "Choose how to launch BF1942_r.exe"
            }
        );
        if (!modePick) return;

        const exeInfo = await resolveOrPromptDebuggerExe();
        if (!exeInfo) return;

        const levelName = (arg && arg.levelName) || await pickTargetLevel(modName, exeInfo.cwd, {
            includeUnpacked: true,
            titlePrefix: "BF1942 Debugger"
        });
        if (!levelName) return;

        const gmPick = await pickGameModeForLevel(modName, levelName, exeInfo.cwd, {
            includeUnpacked: true,
            titlePrefix: "BF1942 Debugger"
        });
        if (!gmPick) return;

        await spawnAndMonitor({
            mode: modePick.value,
            modName,
            levelName,
            gameMode: gmPick.value,
            resolvedExe: exeInfo
        });
    });

    const cmdRunGame = vscode.commands.registerCommand("bf1942.runGame", async (arg) => {
        const modName = (arg && arg.modName) || (typeof vfsCtrl.getActiveMod === "function" ? vfsCtrl.getActiveMod() : "") || "bf1942";
        const exeInfo = await resolveOrPromptRetailExe();
        if (!exeInfo) return;

        const launchPick = await vscode.window.showQuickPick(
            [
                {
                    label: `$(play) Launch BF1942 (${modName}) — Main Menu`,
                    description: `BF1942.exe +game ${modName} +restart 1`,
                    value: "menu"
                },
                {
                    label: `$(map) Launch Directly into Level (Local Host)...`,
                    description: "Pick a level & gamemode to host locally in retail BF1942.exe",
                    value: "level"
                }
            ],
            {
                title: `BF1942: Run Retail Game (${modName})`,
                placeHolder: "Launch BF1942.exe to the main menu or directly into a level"
            }
        );
        if (!launchPick) return;

        let args = ["+game", modName, "+restart", "1"];
        let levelName = "";
        if (launchPick.value === "level") {
            levelName = (arg && arg.levelName) || await pickTargetLevel(modName, exeInfo.cwd, {
                includeUnpacked: false,
                titlePrefix: "BF1942 Retail"
            });
            if (!levelName) return;
            const gmPick = await pickGameModeForLevel(modName, levelName, exeInfo.cwd, {
                includeUnpacked: false,
                titlePrefix: "BF1942 Retail"
            });
            if (!gmPick) return;
            args = buildLaunchArgs({
                mode: "client",
                modName,
                levelName,
                gameMode: gmPick.value,
                extraArgs: ""
            });
            const syncRes = syncMapListForHost(exeInfo.cwd, { levelName, gameMode: gmPick.value, modName });
            if (syncRes.ok) {
                logOut(`[BF1942 Run] Synced ${syncRes.path} -> ${syncRes.levelName} ${syncRes.gameMode} ${syncRes.modName}`);
            } else if (syncRes.error) {
                logOut(`[BF1942 Run] Warning: could not update maplist.con (${syncRes.error})`);
            }
        }

        const cmdPreview = `"${path.basename(exeInfo.exePath)}" ${args.join(" ")}`;
        logOut(`[BF1942 Run] Launching retail: ${cmdPreview} (cwd: ${exeInfo.cwd})`);

        const launchRetailViaShellExecute = () => {
            const psCmd = buildWindowsStartProcessCommand(exeInfo.exePath, args, exeInfo.cwd, false);
            logOut(`[BF1942 Run] Retrying retail launch via Windows ShellExecute (UAC/compat shim): ${psCmd}`);
            const psChild = spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd], {
                cwd: exeInfo.cwd,
                windowsHide: true,
                stdio: ["ignore", "ignore", "pipe"]
            });
            let psErr = "";
            if (psChild.stderr) {
                psChild.stderr.on("data", (d) => { psErr += d.toString("utf8"); });
            }
            psChild.on("error", (err) => {
                logOut(`[BF1942 Run] ShellExecute error: ${err.message}`);
                vscode.window.showErrorMessage(`BF1942.exe failed to start: ${err.message}`);
            });
            psChild.on("close", (code) => {
                if (code && code !== 0 && psErr.trim()) {
                    logOut(`[BF1942 Run] PowerShell stderr (code ${code}): ${psErr.trim()}`);
                    vscode.window.showErrorMessage(`BF1942.exe failed to start: ${psErr.trim().slice(0, 200)}`);
                }
            });
        };

        try {
            const child = spawn(exeInfo.exePath, args, {
                cwd: exeInfo.cwd,
                windowsHide: false,
                detached: true,
                stdio: "ignore"
            });
            child.on("error", (err) => {
                if (process.platform === "win32" && err && err.code === "EACCES") {
                    launchRetailViaShellExecute();
                    return;
                }
                logOut(`[BF1942 Run] Process error: ${err.message}`);
                vscode.window.showErrorMessage(`BF1942.exe failed to start: ${err.message}`);
            });
            child.unref();
            vscode.window.showInformationMessage(
                `Launched retail BF1942.exe (${modName}${levelName ? ` / ${levelName}` : ""}).`
            );
            appendAudit({
                op: "Run Retail Game (BF1942.exe)",
                status: "ok",
                mod: modName,
                source: levelName || "(main menu)",
                output: exeInfo.exePath,
                note: `args=${args.join(" ")}`
            });
        } catch (err) {
            if (process.platform === "win32" && err && err.code === "EACCES") {
                launchRetailViaShellExecute();
                return;
            }
            vscode.window.showErrorMessage(`BF1942.exe failed to start: ${err.message}`);
        }
    });

    const cmdLastMap = vscode.commands.registerCommand("bf1942.launchDebuggerLastMap", async () => {
        const modName = (typeof vfsCtrl.getActiveMod === "function" ? vfsCtrl.getActiveMod() : "") || "bf1942";
        await spawnAndMonitor({
            mode: "last-map",
            modName,
            levelName: "",
            gameMode: ""
        });
    });

    const cmdInspectLog = vscode.commands.registerCommand("bf1942.inspectLatestDebugLog", async () => {
        const cfg = getRunnerConfig();
        const modName = (typeof vfsCtrl.getActiveMod === "function" ? vfsCtrl.getActiveMod() : "") || "bf1942";
        const modRoot = typeof vfsCtrl.getCurrentModRoot === "function" ? vfsCtrl.getCurrentModRoot() : "";
        const exeInfo = resolveDebuggerExe({
            debuggerExePath: cfg.debuggerExePath,
            currentModRoot: modRoot,
            gameInstallPath: cfg.gameInstallPath
        });
        const baseDir = (exeInfo && exeInfo.cwd) || cfg.gameInstallPath || modRoot;
        const overlayDir = extractOverlayPath(cfg.debuggerExtraArgs);
        const logDirs = discoverLogDirs(baseDir, modName, overlayDir);
        const latest = findLatestDebugLog(logDirs);

        if (!latest) {
            vscode.window.showInformationMessage(
                `BF1942 Debugger: No .log files found under ${baseDir ? `Mods/${modName}/Logs or Logs/` : "configured BF1942 install path"}.`
            );
            return;
        }
        await showParsedLogSummary(latest.path, { modName, mode: "log-inspect" });
    });

    const cmdStop = vscode.commands.registerCommand("bf1942.stopDebugger", () => {
        if (!activeProc || activeProc.killed || activeProc.exitCode !== null) {
            vscode.window.showInformationMessage("BF1942 Debugger: No BF1942_r.exe process is currently running.");
            return;
        }
        try {
            activeProc.kill();
            logOut("[BF1942 Debugger] Sent termination signal to running BF1942_r.exe process.");
        } catch (err) {
            vscode.window.showWarningMessage(`BF1942 Debugger: Could not stop process: ${err.message}`);
        }
    });

    context.subscriptions.push(cmdLaunch, cmdRunGame, cmdLastMap, cmdInspectLog, cmdStop);
}

module.exports = {
    GAME_MODES,
    CONFLICTING_DEBUG_DLLS,
    parseExtraArgs,
    buildWindowsStartProcessCommand,
    syncMapListForHost,
    detectLevelGameModes,
    resolveRetailExe,
    detectConflictingDlls,
    resolveDebuggerExe,
    buildLaunchArgs,
    extractOverlayPath,
    discoverLogDirs,
    snapshotLogs,
    findNewOrUpdatedLogs,
    findLatestDebugLog,
    parseDebugLog,
    formatDebugLogMarkdown,
    registerDebugRunner
};
