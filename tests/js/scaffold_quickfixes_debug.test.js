"use strict";

/**
 * Pure Node.js unit test suite for:
 * - `src/scaffold.js` New Mod Skeleton Wizard (validated directly via pure-JS `BF42Analyzer`)
 * - `src/quick_fixes.js` Ctrl+. Quick Fixes across `.con`, `.rcm`, `.ssc`, and `.rs`
 * - `src/debug_runner.js` BF1942_r.exe Launch Args, Exe Discovery & Log Parser
 *
 * Ported from `tests/test_mod_skeleton_and_quick_fixes.py` and `tests/test_debug_runner.py`.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const scaffold = require("../../src/scaffold");
const quickFixes = require("../../src/quick_fixes");
const ext = require("../../src/extension");
const debugRunner = require("../../src/debug_runner");
const { LayerCacheManager, VFSIndex } = require("../../src/validator/vfs_index");
const { BF42Analyzer } = require("../../src/validator/analyzer");

function withTempDir(prefix, fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
        return fn(tmp);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

describe("scaffold.js — New Mod Skeleton Wizard & Validator Cleanliness", () => {
    it("enforces mod name and protected install path guards", () => {
        assert.equal(scaffold.validateModName("GalacticTest"), null);
        assert.notEqual(scaffold.validateModName("bf1942"), null);
        assert.notEqual(scaffold.validateModName("BF1942"), null);
        assert.notEqual(scaffold.validateModName("My Mod"), null);
        assert.notEqual(scaffold.isProtectedInstallPath("C:\\Program Files\\EA Games\\MyMod"), null);
        assert.notEqual(scaffold.isProtectedInstallPath("C:\\Program Files (x86)\\EA Games\\MyMod"), null);
        assert.notEqual(scaffold.isProtectedInstallPath("C:\\Games\\BF1942\\Mods\\bf1942\\MyMod"), null);
        assert.equal(scaffold.isProtectedInstallPath("C:\\Dev\\BF1942Mods\\MyMod"), null);
    });

    it("scaffolds a submod + starter map that validates with 0 errors in pure-JS BF42Analyzer", () => {
        withTempDir("bf42-mod-skel-", (tmp) => {
            const plan = scaffold.buildScaffoldPlan({
                blueprintKind: "mod",
                name: "TestMod",
                parentDir: tmp,
                modOptions: { parentMod: "XPack1", version: "0.2", starterMap: "TestArena" }
            });
            const applied = scaffold.applyScaffoldPlan(plan);
            assert.equal(applied.ok, true);

            const modRoot = path.join(tmp, "TestMod");
            for (const relDir of [
                "Mods/TestMod/Archives",
                "Mods/TestMod/Music",
                "Mods/TestMod/Settings",
                "objects",
                "bf1942/game",
                "bf1942/levels",
                "animations",
                "standardmesh",
                "texture",
                "sound",
                "menu"
            ]) {
                assert.ok(fs.statSync(path.join(modRoot, ...relDir.split("/"))).isDirectory(), `Missing ${relDir}`);
            }

            const initText = fs.readFileSync(path.join(modRoot, "Mods", "TestMod", "Init.con"), "utf8");
            assert.ok(initText.includes("game.CustomGameName TestMod"));
            const idxSelf = initText.indexOf("game.addModPath Mods/TestMod/");
            const idxParent = initText.indexOf("game.addModPath Mods/XPack1/");
            const idxBase = initText.indexOf("game.addModPath Mods/bf1942/");
            assert.ok(idxSelf < idxParent && idxParent < idxBase);

            const lvlInit = fs.readFileSync(path.join(modRoot, "bf1942", "levels", "TestArena", "Init.con"), "utf8");
            assert.ok(lvlInit.includes("bf1942/levels/TestArena/Textures/ENVMAP_G_.rcm"));
            assert.ok(!lvlInit.includes("TestMod/levels/"));

            const vfs = new VFSIndex({
                baseDirLayers: [["MOD_DEV:TestMod", modRoot]],
                levelDir: path.join(modRoot, "bf1942", "levels", "TestArena"),
                modName: "TestMod",
                cacheMgr: new LayerCacheManager({ enabled: false })
            });
            const an = new BF42Analyzer(vfs, { checkClassMethods: true });
            an.loadStandaloneFiles([path.join(modRoot, "Mods", "TestMod", "Init.con")]);
            an.loadLevel();
            an.validateReferences();

            const errors = an.diagnostics.filter((d) => d.severity === "ERROR");
            assert.deepEqual(errors, []);
            const badCodes = new Set(an.diagnostics.map((d) => d.code));
            for (const c of ["BAD_ENVMAP_PREFIX", "BAD_RCM_FACE_PREFIX", "BF2_CONTAMINATION", "UNKNOWN_CLASS_METHOD", "UNKNOWN_ENGINE_PROPERTY"]) {
                assert.equal(badCodes.has(c), false);
            }

            // Re-applying refuses to overwrite existing files
            const plan2 = scaffold.buildScaffoldPlan({
                blueprintKind: "mod",
                name: "TestMod",
                parentDir: tmp
            });
            const res2 = scaffold.applyScaffoldPlan(plan2);
            assert.equal(res2.ok, false);
            assert.ok(res2.conflicts.length > 0);
        });
    });
});

describe("quick_fixes.js — Ctrl+. Quick Fixes across .con, .rcm, .ssc, and .rs", () => {
    const docs = ext.loadDocs(REPO_ROOT);

    function applyFirst(langId, lines, diag, filePath = "test.con", useDocs = true) {
        const fixes = quickFixes.computeQuickFixes({
            languageId: langId,
            filePath,
            lines,
            diagnostics: [diag],
            docs: useDocs ? docs : null,
            findActiveTemplateContext: ext.findActiveTemplateContext,
            isPropertyValidForType: ext.isPropertyValidForType
        });
        if (!fixes.length) return null;
        const copy = lines.slice();
        for (const e of fixes[0].edits) {
            const pre = copy[e.startLine].slice(0, e.startChar);
            const post = copy[e.endLine].slice(e.endChar);
            copy[e.startLine] = pre + e.newText + post;
        }
        return { title: fixes[0].title, count: fixes.length, lines: copy };
    }

    it("computes deterministic .con and .rcm quick fixes", () => {
        assert.equal(
            applyFirst("bf1942", ["ShaderManager.setTextureParam envmap MyMod/levels/El_Alamein/Textures/ENVMAP_G_.rcm"], { code: "BAD_ENVMAP_PREFIX", message: "", line: 0 }).lines[0],
            "ShaderManager.setTextureParam envmap bf1942/levels/El_Alamein/Textures/ENVMAP_G_.rcm"
        );
        assert.equal(
            applyFirst("rcm", ["PositiveX = MyMod\\levels\\El_Alamein\\Textures\\env_01.dds"], { code: "BAD_RCM_FACE_PREFIX", message: "", line: 0 }, "ENVMAP_G_.rcm").lines[0],
            "PositiveX = bf1942\\levels\\El_Alamein\\Textures\\env_01.dds"
        );
        assert.equal(
            applyFirst("bf1942", ["ObjectTemplate.create PlayerControlObject Sherman"], { code: "DUPLICATE_TEMPLATE_CREATE", message: "", line: 0 }).lines[0],
            "ObjectTemplate.active Sherman"
        );
        assert.equal(
            applyFirst("bf1942", ["ObjectTemplate.activeSafe PlayerControlObject Sherman"], { code: "BF2_CONTAMINATION", message: "", line: 0 }).lines[0],
            "ObjectTemplate.active Sherman"
        );
        const gf = applyFirst("bf1942", ["ObjectTemplate.create GenericFireArm MyRifle"], { code: "BF2_CONTAMINATION", message: "", line: 0 });
        assert.equal(gf.lines[0], "ObjectTemplate.create HandFireArms MyRifle");
        assert.equal(gf.count, 2);
        assert.equal(
            applyFirst("bf1942", ["renderer.animatedMeshAmbientColor 0.25"], { code: "VEC3_SCALAR_SHORTHAND", message: "", line: 0 }).lines[0],
            "renderer.animatedMeshAmbientColor 0.25/0.25/0.25"
        );
        assert.equal(
            applyFirst("bf1942", ['game.setLoadPicture "bf1942/levels/Wake/Menu/load.tga"'], { code: "MISSING_MENU_TEXTURE", message: "did you forget the leading '../../' prefix?", line: 0 }).lines[0],
            'game.setLoadPicture "../../bf1942/levels/Wake/Menu/load.tga"'
        );
        assert.equal(
            applyFirst("bf1942", ["ObjectTemplate.create HandFireArms Colt", "ObjectTemplate.setAmomBarPosX 10"], { code: "UNKNOWN_ENGINE_PROPERTY", message: "", line: 1 }).lines[1].toLowerCase(),
            "objecttemplate.setammobarposx 10"
        );
        assert.equal(
            applyFirst("bf1942", ["ObjectTemplate.create PlayerControlObjec Sherman"], { code: "UNKNOWN_TEMPLATE_TYPE", message: "", line: 0 }).lines[0],
            "ObjectTemplate.create PlayerControlObject Sherman"
        );
        assert.equal(
            applyFirst("bf1942", ["if v_arg1 == host", "echo hi"], { code: "SYNTAX_UNCLOSED_IF", message: "", line: 0 }).lines[1],
            "echo hi\nendif"
        );
        assert.equal(
            applyFirst("bf1942", ["    endif"], { code: "SYNTAX_UNEXPECTED_ENDIF", message: "", line: 0 }).lines[0],
            "    rem endif"
        );
    });

    it("computes deterministic .ssc and .rs quick fixes", () => {
        assert.equal(
            applyFirst("bf1942-ssc", ["beginEffect", "    controlDestination Volume", "endEffec"], { code: "SSC_UNCLOSED_EFFECT", message: "", line: 0 }, "test.ssc", false).lines[2],
            "endEffect"
        );
        const sscDest = applyFirst("bf1942-ssc", ["    controlDestination Pan"], { code: "SSC_INVALID_EFFECT_DEST", message: "", line: 0 }, "test.ssc", false);
        assert.equal(sscDest.lines[0], "    controlDestination Volume");
        assert.equal(sscDest.count, 2);
        assert.equal(
            applyFirst("bf1942-ssc", ["randomStartPitch 0.03"], { code: "SSC_INVALID_RANDOM_PITCH", message: "", line: 0 }, "test.ssc", false).lines[0],
            "randomStartPitch 0.03 / 0.03"
        );
        assert.equal(
            applyFirst("bf1942-rs", ['    texture "../texture/Tank";'], { code: "RS_TEXTURE_PARENT_TRAVERSAL", message: "", line: 0 }, "mesh.rs", false).lines[0],
            '    texture "texture/Tank";'
        );
        assert.equal(
            applyFirst("bf1942-rs", ["    blendDest invSourceAlpa;"], { code: "RS_INVALID_BLEND_MODE", message: "", line: 0 }, "mesh.rs", false).lines[0],
            "    blendDest invSourceAlpha;"
        );
        assert.equal(
            applyFirst("bf1942-rs", ["    lighting 1;"], { code: "RS_INVALID_BOOL", message: "", line: 0 }, "mesh.rs", false).lines[0],
            "    lighting true;"
        );
        const alpha = applyFirst("bf1942-rs", ["    alphaTestRef 128;"], { code: "RS_ALPHATEST_OUT_OF_RANGE", message: "", line: 0 }, "mesh.rs", false);
        assert.equal(alpha.lines[0], "    alphaTestRef 0.502;");
        assert.equal(alpha.count, 2);
        assert.equal(
            applyFirst("bf1942-rs", ["    materialDiffuse 0.5;"], { code: "RS_INVALID_COLOR", message: "", line: 0 }, "mesh.rs", false).lines[0],
            "    materialDiffuse 0.5 0.5 0.5;"
        );
        assert.equal(
            applyFirst("bf1942-rs", ['subshader "Mat0" "PatchTerrain/Water"'], { code: "RS_WATER_SHADER_ON_MESH", message: "", line: 0 }, "mesh.rs", false).lines[0],
            'subshader "Mat0" "StandardMesh/Default"'
        );
        assert.equal(
            applyFirst("bf1942-rs", ['subshader "Mat0" "StandardMesh/Default"', "{", "    lighting true;"], { code: "RS_UNBALANCED_BRACES", message: "Unclosed opening brace '{'", line: 1 }, "mesh.rs", false).lines[2],
            "    lighting true;\n}"
        );
    });
});

describe("debug_runner.js — BF1942_r.exe Launch Args, Exe Discovery & Log Parser", () => {
    it("builds launch arguments and quotes extra args accurately", () => {
        assert.deepEqual(
            debugRunner.buildLaunchArgs({
                mode: "client",
                modName: "MyMod",
                levelName: "El_Alamein",
                gameMode: "GPM_CQ",
                extraArgs: '+fullscreen 0 +overlayPath "C:\\Temp\\bf42 dev"'
            }),
            ["+game", "MyMod", "+level", "El_Alamein", "+gamePlayMode", "GPM_CQ", "+restart", "1", "+hostServer", "1", "+fullscreen", "0", "+overlayPath", "C:\\Temp\\bf42 dev"]
        );
        assert.deepEqual(
            debugRunner.buildLaunchArgs({
                mode: "dedicated",
                modName: "GCMOD",
                levelName: "Hoth",
                gameMode: "GPM_COOP"
            }),
            ["+dedicated", "1", "+hostServer", "1", "+restart", "1", "+game", "GCMOD", "+level", "Hoth", "+gamePlayMode", "GPM_COOP"]
        );
        assert.deepEqual(
            debugRunner.buildLaunchArgs({ mode: "last-map", modName: "MyMod" }),
            ["+game", "MyMod", "+restart", "1", "+hostServer", "1"]
        );
        assert.equal(debugRunner.extractOverlayPath('+fullscreen 0 +overlayPath "C:\\Temp\\bf42 dev"'), "C:\\Temp\\bf42 dev");
    });

    it("resolves BF1942_r.exe priority, snapshots logs, and parses paired Console.cpp script errors", () => {
        withTempDir("bf42-dbg-run-", (tmp) => {
            const gameDir = path.join(tmp, "GameInstall");
            const modRoot = path.join(tmp, "DevRepo", "src");
            fs.mkdirSync(path.join(gameDir, "Mods", "MyMod", "Logs"), { recursive: true });
            fs.writeFileSync(path.join(gameDir, "BF1942_r.exe"), "MZ");
            fs.mkdirSync(modRoot, { recursive: true });
            fs.writeFileSync(path.join(tmp, "DevRepo", "BF1942_r.exe"), "MZ");
            fs.writeFileSync(path.join(gameDir, "Mods", "MyMod", "Logs", "Debug_PC_20260101_0000_Server.log"), "old\n");

            assert.equal(debugRunner.resolveDebuggerExe({ currentModRoot: modRoot, gameInstallPath: gameDir }).source, "mod-root-parent");
            assert.equal(debugRunner.resolveDebuggerExe({ gameInstallPath: gameDir }).source, "game-install");

            const logDirs = debugRunner.discoverLogDirs(gameDir, "MyMod");
            const snap = debugRunner.snapshotLogs(logDirs);
            const newLog = path.join(gameDir, "Mods", "MyMod", "Logs", "Debug_PC_20261225_1430_Server.log");
            fs.writeFileSync(newLog, "Engine\\IoFile\\FlatArchive.cpp(792): Assert: IoFile: test\n");
            const changed = debugRunner.findNewOrUpdatedLogs(logDirs, snap);
            assert.equal(changed.length, 1);
            assert.equal(changed[0].name, "Debug_PC_20261225_1430_Server.log");
            assert.equal(debugRunner.findLatestDebugLog(logDirs).name, "Debug_PC_20261225_1430_Server.log");
        });

        const sample = [
            "BFMainNewRend\\Setup.cpp(3484): Debug: BFMainNewRend: BF1942 (Ver: Thu, 29 Jan 2004)",
            "BFMainNewRend\\Setup.cpp(7678): Warning: BFMainNewRend: number of custom games found: 16",
            "Engine\\RendPCDX8\\PCDX8RendererInit.cpp(773): Warning: RendPCDX8: Storing monitor mode  w: 640 h: 480",
            "Engine\\Io\\Console.cpp(1497): Warning: Io: Error Mods/OtherMod/init.con (3): game.customGameFlushArchives 0",
            "Engine\\Io\\Console.cpp(1498): Warning: Io: Error Mods/OtherMod/init.con: Unknown object or method!",
            "Engine\\Io\\Console.cpp(1497): Warning: Io: Error objects/vehicles/land/myjeep/objects.con (42): ObjectTemplate.badProp 1",
            "Engine\\Io\\Console.cpp(1498): Warning: Io: Error objects/vehicles/land/myjeep/objects.con: Unknown object or method!",
            "Engine\\Io\\Console.cpp(1497): Warning: Io: Error objects/vehicles/land/myjeep/objects.con (42): ObjectTemplate.badProp 1",
            "Engine\\Io\\Console.cpp(1498): Warning: Io: Error objects/vehicles/land/myjeep/objects.con: Unknown object or method!",
            "Engine\\IoFile\\FlatArchive.cpp(792): Assert: IoFile: (success) Error loading file list",
            "WorldObjTemplBF\\Module.cpp(110): Warning: WorldObjTemplBF: Error: ABAmmoBar is an unknown AmmoBar.",
            'Engine\\RendTexture\\TextureManager.cpp(511): Warning: RendTexture: Error loading texture: "missing_tex"'
        ].join("\n");

        const parsed = debugRunner.parseDebugLog(sample, { activeMod: "MyMod" });
        const md = debugRunner.formatDebugLogMarkdown(parsed, { modName: "MyMod", levelName: "Wake", mode: "client", exitCode: 0 });
        assert.equal(parsed.filteredNoiseCount, 2);
        assert.equal(parsed.otherModInitErrorCount, 1);
        assert.equal(parsed.totalAsserts, 1);
        assert.equal(parsed.totalScriptErrors, 2);
        assert.equal(parsed.scriptErrors.length, 1);
        assert.equal(parsed.scriptErrors[0].scriptPath, "objects/vehicles/land/myjeep/objects.con");
        assert.equal(parsed.scriptErrors[0].scriptLine, 42);
        assert.equal(parsed.scriptErrors[0].count, 2);
        assert.ok(md.includes("## Asserts (1 unique / 1 total)"));
        assert.ok(md.includes("objects/vehicles/land/myjeep/objects.con:42"));
    });

    it("resolves retail BF1942.exe, prefers separate debugger for unpacked mods, detects conflicting DLLs, and renders Build/Run/Debug toolbar", () => {
        const sidebarToolbar = require("../../src/sidebar_toolbar");

        withTempDir("bf42-run-dbg-", (tmp) => {
            const gameDir = path.join(tmp, "GameInstall");
            const modSrc = path.join(tmp, "GCMod", "src");
            fs.mkdirSync(gameDir, { recursive: true });
            fs.mkdirSync(modSrc, { recursive: true });
            fs.writeFileSync(path.join(gameDir, "BF1942.exe"), "MZ");
            fs.writeFileSync(path.join(gameDir, "BF1942_r.exe"), "MZ");
            fs.writeFileSync(path.join(gameDir, "dsound.dll"), "MZ");

            const retail = debugRunner.resolveRetailExe(gameDir);
            assert.ok(retail && retail.source === "game-install");
            assert.equal(path.basename(retail.exePath), "BF1942.exe");

            assert.deepEqual(debugRunner.detectConflictingDlls(gameDir), ["dsound.dll"]);

            // Unpacked mod with ONLY game-install BF1942_r.exe -> preferSeparate returns null (prompts user)
            assert.equal(
                debugRunner.resolveDebuggerExe({ currentModRoot: modSrc, gameInstallPath: gameDir, preferSeparate: true }),
                null
            );
            // Adding a separate BF1942_r.exe in GCMod/ (parent of src/) resolves immediately
            fs.writeFileSync(path.join(tmp, "GCMod", "BF1942_r.exe"), "MZ");
            const sep = debugRunner.resolveDebuggerExe({ currentModRoot: modSrc, gameInstallPath: gameDir, preferSeparate: true });
            assert.ok(sep && sep.source === "mod-root-parent");

            const psCmd = debugRunner.buildWindowsStartProcessCommand(
                "C:\\Games\\EA Games\\BF1942\\BF1942_r.exe",
                ["+game", "GCMOD", "+fullscreen", "0"],
                "C:\\Games\\EA Games\\BF1942",
                true
            );
            assert.match(psCmd, /Start-Process -FilePath 'C:\\Games\\EA Games\\BF1942\\BF1942_r\.exe'/);
            assert.match(psCmd, /-ArgumentList @\('\+game','GCMOD','\+fullscreen','0'\)/);
            assert.match(psCmd, /-Wait$/);

            // Level gamemode detection (unpacked + packed .rfa)
            const rfaArchive = require("../../src/rfa_archive");
            const unpLvl = path.join(modSrc, "bf1942", "levels", "GC_Hoth");
            fs.mkdirSync(path.join(unpLvl, "Conquest"), { recursive: true });
            fs.mkdirSync(path.join(unpLvl, "CTF"), { recursive: true });
            fs.writeFileSync(path.join(unpLvl, "Conquest.con"), "rem cq\n");
            fs.writeFileSync(path.join(unpLvl, "CTF.con"), "rem ctf\n");
            const unpGm = debugRunner.detectLevelGameModes({
                levelName: "GC_Hoth",
                modName: "GCMOD",
                modRoot: modSrc,
                includeUnpacked: true
            });
            assert.deepEqual(unpGm.modes, ["GPM_CQ", "GPM_CTF"]);
            assert.equal(unpGm.source, "unpacked");

            const rfaLvlsDir = path.join(gameDir, "Mods", "GCMOD", "Archives", "bf1942", "levels");
            fs.mkdirSync(rfaLvlsDir, { recursive: true });
            const pkdSrc = path.join(tmp, "PkdMap");
            fs.mkdirSync(path.join(pkdSrc, "Coop"), { recursive: true });
            fs.writeFileSync(path.join(pkdSrc, "Coop.con"), "rem coop\n");
            const { packed: pairs } = rfaArchive.collectPackableFiles(pkdSrc, "bf1942/levels/GC_Endor");
            rfaArchive.packRfaFiles(path.join(rfaLvlsDir, "GC_Endor.rfa"), pairs, { compressed: true });

            const pkdGm = debugRunner.detectLevelGameModes({
                levelName: "GC_Endor",
                modName: "GCMOD",
                exeDir: gameDir,
                includeUnpacked: false
            });
            assert.deepEqual(pkdGm.modes, ["GPM_COOP"]);
            assert.equal(pkdGm.source, "rfa");

            // maplist.con sync for +hostServer 1
            fs.mkdirSync(path.join(gameDir, "Mods", "bf1942", "Settings"), { recursive: true });
            const syncRes = debugRunner.syncMapListForHost(gameDir, {
                levelName: "GC_Lok",
                gameMode: "GPM_CQ",
                modName: "GCMOD"
            });
            assert.equal(syncRes.ok, true);
            const mlTxt = fs.readFileSync(syncRes.path, "utf8");
            assert.match(mlTxt, /game\.addLevel GC_Lok GPM_CQ GCMOD/);
            assert.match(mlTxt, /game\.setCurrentLevel GC_Lok GPM_CQ GCMOD/);
        });

        const html = sidebarToolbar.buildSidebarToolbarHtml({
            modName: "bf1942",
            isConfigured: true,
            isUnpacked: false,
            hasUnpackedTarget: false,
            retailExeFound: false,
            debuggerExeFound: false
        });
        assert.match(html, /id="btn-build"/);
        assert.match(html, /id="btn-run"/);
        assert.match(html, /id="btn-debug"/);
        assert.ok(sidebarToolbar.ALLOWED_COMMANDS.has("bf1942.quickBuildPack"));
        assert.ok(sidebarToolbar.ALLOWED_COMMANDS.has("bf1942.runGame"));
        assert.ok(sidebarToolbar.ALLOWED_COMMANDS.has("bf1942.launchDebugger"));
    });
});
