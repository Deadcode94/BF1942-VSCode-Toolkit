"use strict";

/**
 * Pure Node.js unit & integration test suite for the Stage 3.6B Pure-JS Validator,
 * 5-Layer VFS, `.con`/`.ssc`/`.rs`/`.rcm`/`.sm`/`.wav` Analyzer, Disk IR Cache,
 * Multi-Level & Mod Auditor, Find Usages, CLI Runner, and `worker_threads` Worker.
 *
 * Ports all test cases from:
 * - `tests/test_stage_3_5a.py`
 * - `tests/test_stage_3_5b.py`
 * - `tests/test_ssc_rs_validation.py`
 * - `tests/test_file_parse_cache.py`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Worker } = require("worker_threads");

const rfaArchive = require("../../src/rfa_archive");
const { resolveRealPath } = require("../../src/validator/reference_data");
const {
    discoverModRootLayers,
    compileModXmls,
    LayerCacheManager,
    VFSIndex
} = require("../../src/validator/vfs_index");
const { BF42Analyzer } = require("../../src/validator/analyzer");
const {
    runAuditLevels,
    runAuditMod,
    runFindTemplateUsages
} = require("../../src/validator/auditor");
const { executeCliArgs } = require("../../src/validator/cli_runner");

function withTempDir(prefix, fn) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    try {
        return fn(tmp);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

function makePcmWavBuffer(sampleRate, channels = 1, bits = 16) {
    const byteRate = sampleRate * channels * (bits >> 3);
    const blockAlign = channels * (bits >> 3);
    const buf = Buffer.alloc(44);
    buf.write("RIFF", 0, 4, "ascii");
    buf.writeUInt32LE(36, 4);
    buf.write("WAVE", 8, 4, "ascii");
    buf.write("fmt ", 12, 4, "ascii");
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(channels, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(byteRate, 28);
    buf.writeUInt16LE(blockAlign, 32);
    buf.writeUInt16LE(bits, 34);
    buf.write("data", 36, 4, "ascii");
    buf.writeUInt32LE(4, 40);
    return buf;
}

function makeMinimalSmWithCol(matId) {
    const magic = Buffer.from([0xfa, 0xc2, 0x97, 0xeb, 0x05, 0x00, 0x00, 0x00]);
    const buf = Buffer.alloc(16 + 8 + 4 + 16 + 4 + 8, 0);
    magic.copy(buf, 16);
    buf.writeUInt32LE(1, 24); // nv = 1
    buf.writeUInt32LE(1, 44); // nf = 1
    buf.writeUInt16LE(matId, 48 + 6);
    return buf;
}

describe("Stage 3.5A — 5-Layer Hybrid VFS, Envmap/.rcm & Unified Mod/Level Audit", () => {
    it("resolves git src/ mod root with embedded bf1942 and hybrid submod cascade", () => {
        withTempDir("bf42-35a-layers-", (td) => {
            const src = path.join(td, "repo", "src");
            fs.mkdirSync(path.join(src, "objects", "handweapons", "A295"), { recursive: true });
            fs.mkdirSync(path.join(src, "bf1942", "game"), { recursive: true });
            fs.mkdirSync(path.join(src, "Mods", "bf1942", "Archives"), { recursive: true });
            fs.writeFileSync(path.join(src, "Mods", "bf1942", "Archives", "objects.rfa"), "RFA");
            fs.mkdirSync(path.join(src, "Mods", "GCMOD"), { recursive: true });
            fs.writeFileSync(
                path.join(src, "Mods", "GCMOD", "init.con"),
                "game.setCustomGameName GCMOD\ngame.addModPath Mods/GCMOD/\ngame.addModPath Mods/bf1942/\n"
            );

            assert.equal(rfaArchive.resolveUnpackedModRoot(path.join(td, "repo")), resolveRealPath(src));
            const stack = discoverModRootLayers(path.join(td, "repo"));
            assert.equal(stack.mod_name, "GCMOD");
            assert.equal(stack.mod_root, resolveRealPath(src));
            assert.deepEqual(stack.rfa_layers.map(([lbl]) => lbl), ["BF1942"]);
            assert.deepEqual(stack.base_dir_layers, [["MOD:GCMOD", resolveRealPath(src)]]);

            // Hybrid submod with fallback game install (must ignore stale installed SubMod)
            const gameDir = path.join(td, "GameInstall");
            fs.mkdirSync(path.join(gameDir, "Mods", "bf1942", "Archives"), { recursive: true });
            fs.writeFileSync(path.join(gameDir, "Mods", "bf1942", "Archives", "Objects.rfa"), "RFA");
            fs.mkdirSync(path.join(gameDir, "Mods", "ParentMod", "Archives"), { recursive: true });
            fs.writeFileSync(path.join(gameDir, "Mods", "ParentMod", "Archives", "Objects.rfa"), "RFA");
            fs.mkdirSync(path.join(gameDir, "Mods", "SubMod", "Archives"), { recursive: true });
            fs.writeFileSync(path.join(gameDir, "Mods", "SubMod", "Archives", "Objects.rfa"), "STALE");

            const devRoot = path.join(td, "SubModDev");
            fs.mkdirSync(path.join(devRoot, "objects"), { recursive: true });
            fs.mkdirSync(path.join(devRoot, "bf1942", "game"), { recursive: true });
            fs.mkdirSync(path.join(devRoot, "Mods", "SubMod", "Archives"), { recursive: true });
            fs.writeFileSync(path.join(devRoot, "Mods", "SubMod", "Archives", "standardMesh.rfa"), "HYBRID");
            fs.writeFileSync(
                path.join(devRoot, "Mods", "SubMod", "Init.con"),
                "game.setCustomGameName SubMod\ngame.addModPath Mods/SubMod/\ngame.addModPath Mods/ParentMod/\ngame.addModPath Mods/bf1942/\n"
            );

            const stack2 = discoverModRootLayers(devRoot, null, gameDir);
            assert.equal(stack2.mod_name, "SubMod");
            assert.deepEqual(stack2.rfa_layers.map(([lbl]) => lbl), ["BF1942", "MOD:ParentMod", "MOD_HYBRID:SubMod"]);
            assert.equal(
                path.dirname(stack2.rfa_layers[2][1][0]),
                resolveRealPath(path.join(devRoot, "Mods", "SubMod", "Archives"))
            );
        });
    });

    it("catches Battlecraft envmap/.rcm prefix bugs and missing faces while passing clean cubemaps", () => {
        withTempDir("bf42-35a-rcm-", (td) => {
            const lvl = path.join(td, "MyMap");
            fs.mkdirSync(path.join(lvl, "Textures"), { recursive: true });
            fs.writeFileSync(
                path.join(lvl, "Init.con"),
                "ShaderManager.setTextureParam envmap interstate\\levels\\MyMap\\Textures\\ENVMAP_G_.rcm\n" +
                "ShaderManager.setTextureParam envmap bf1942\\levels\\MyMap\\Textures\\ENVMAP_G_.rcm\n"
            );
            fs.writeFileSync(
                path.join(lvl, "Textures", "ENVMAP_G_.rcm"),
                "[CubeMap]\n" +
                "PositiveX = interstate\\levels\\MyMap\\Textures\\env_01.dds\n" +
                "NegativeX = bf1942\\levels\\MyMap\\Textures\\env_missing.dds\n" +
                "PositiveY = bf1942\\levels\\MyMap\\Textures\\env_ok.dds\n"
            );
            fs.writeFileSync(path.join(lvl, "Textures", "env_ok.dds"), "DDS ");

            const vfs = new VFSIndex({ levelDir: lvl });
            const analyzer = new BF42Analyzer(vfs);
            analyzer.loadLevel();
            analyzer.validateReferences();

            const codes = analyzer.diagnostics.map((d) => d.code);
            assert.ok(codes.includes("BAD_ENVMAP_PREFIX"));
            assert.ok(codes.includes("BAD_RCM_FACE_PREFIX"));
            assert.ok(codes.includes("MISSING_RCM_FACE"));
            assert.ok(!analyzer.diagnostics.some((d) => d.code === "MISSING_ENVMAP_RCM" && d.message.includes("bf1942")));

            // Clean map
            const clean = path.join(td, "CleanMap");
            fs.mkdirSync(path.join(clean, "Textures"), { recursive: true });
            fs.writeFileSync(
                path.join(clean, "Init.con"),
                "ShaderManager.setTextureParam envmap bf1942\\levels\\CleanMap\\Textures\\ENVMAP_G_.rcm\n"
            );
            const faces = ["PositiveX", "NegativeX", "PositiveY", "NegativeY", "PositiveZ", "NegativeZ"];
            const rcmLines = ["[CubeMap]"];
            faces.forEach((f, idx) => {
                rcmLines.push(`${f} = bf1942\\levels\\CleanMap\\Textures\\env_${idx + 1}.dds`);
                fs.writeFileSync(path.join(clean, "Textures", `env_${idx + 1}.dds`), "DDS ");
            });
            fs.writeFileSync(path.join(clean, "Textures", "ENVMAP_G_.rcm"), `${rcmLines.join("\n")}\n`);

            const vfs2 = new VFSIndex({ levelDir: clean });
            const an2 = new BF42Analyzer(vfs2);
            an2.loadLevel();
            an2.validateReferences();
            const envCodes = an2.diagnostics.filter((d) =>
                ["BAD_ENVMAP_PREFIX", "MISSING_ENVMAP_RCM", "BAD_RCM_FACE_PREFIX", "MISSING_RCM_FACE"].includes(d.code)
            );
            assert.deepEqual(envCodes, []);
        });
    });

    it("audits mod scripts, manifest, and unpacked levels (--include-levels & --only-level)", () => {
        withTempDir("bf42-35a-audit-", (td) => {
            const root = path.join(td, "MyModDev");
            fs.mkdirSync(path.join(root, "objects", "Vehicles", "Land", "Buggy"), { recursive: true });
            fs.mkdirSync(path.join(root, "bf1942", "game"), { recursive: true });
            fs.mkdirSync(path.join(root, "Mods", "MyMod"), { recursive: true });
            fs.writeFileSync(
                path.join(root, "Mods", "MyMod", "Init.con"),
                "game.setCustomGameName MyMod\ngame.addModPath Mods/MyMod/\ngame.addModPath Mods/NonExistentParent/\ngame.addModPath Mods/bf1942/\n"
            );
            fs.writeFileSync(
                path.join(root, "objects", "Vehicles", "Land", "Buggy", "Objects.con"),
                "ObjectTemplate.create PlayerControlObject Buggy\nObjectTemplate.addTemplate NonExistentWheel\nObjectTemplate.activeSafe Buggy\n"
            );

            const cacheMgr = new LayerCacheManager({ enabled: false });
            const report = runAuditMod({ cacheMgr, mode: "all", modRoot: root });
            assert.equal(report.audit_kind, "mod");
            assert.equal(report.mod, "MyMod");
            assert.equal(report.scripts_scanned, 1);
            const allCodes = new Set(report.results.flatMap((g) => g.diagnostics.map((d) => d.code)));
            assert.ok(allCodes.has("MISSING_TEMPLATE"));
            assert.ok(allCodes.has("BF2_CONTAMINATION"));
            assert.ok(allCodes.has("MISSING_PARENT_MOD"));
            const cats = new Set(report.results.map((g) => g.level));
            assert.ok(cats.has("Objects/Vehicles"));
            assert.ok(cats.has("Mod Manifest"));

            const lvlDir = path.join(root, "bf1942", "levels", "TestArena");
            fs.mkdirSync(lvlDir, { recursive: true });
            fs.writeFileSync(path.join(lvlDir, "Init.con"), "ObjectTemplate.create Bundle ArenaProp\nObjectTemplate.addTemplate MissingArenaChild\n");

            const fullReport = runAuditMod({ cacheMgr, mode: "all", modRoot: root, includeLevels: true });
            assert.equal(fullReport.audit_kind, "full-mod");
            assert.equal(fullReport.total_levels, 1);
            assert.ok(fullReport.results.some((g) => g.level === "Level: TestArena"));

            // runAuditLevels subset & single
            const lvls = path.join(td, "levels");
            for (const name of ["MapA", "MapB", "MapC"]) {
                const d = path.join(lvls, name);
                fs.mkdirSync(d, { recursive: true });
                fs.writeFileSync(path.join(d, "Init.con"), `ObjectTemplate.create Bundle Dummy\nObjectTemplate.addTemplate Missing_${name}\n`);
            }
            const subset = runAuditLevels({ cacheMgr, mode: "all", levelsDir: lvls, onlyLevels: ["mapb", "MapC"] });
            assert.equal(subset.total_levels, 2);
            assert.deepEqual(subset.results.map((r) => r.level), ["MapB", "MapC"]);

            const single = runAuditLevels({ cacheMgr, mode: "all", singleLevelDir: path.join(lvls, "MapA") });
            assert.equal(single.total_levels, 1);
            assert.deepEqual(single.results.map((r) => r.level), ["MapA"]);
        });
    });
});

describe("Stage 3.5B — Engine-Grounded Diagnostics, RFA Packing/Delta & Cross-Level VFS", () => {
    it("packs LZO .rfa, computes SHA-256 delta _001.rfa, compileModXmls, and non-destructive packModRelease", () => {
        withTempDir("bf42-35b-pack-", (td) => {
            const lvl = path.join(td, "TestMap");
            fs.mkdirSync(path.join(lvl, "Textures"), { recursive: true });
            fs.writeFileSync(path.join(lvl, "Init.con"), "rem v1\nrun StaticObjects\n");
            fs.writeFileSync(path.join(lvl, "StaticObjects.con"), "rem static v1\n");
            fs.writeFileSync(path.join(lvl, "Textures", "sky.dds"), "DDS_FAKE_PAYLOAD_1234567890".repeat(10));
            fs.writeFileSync(path.join(lvl, "Temp.bak"), "skip me");

            const baseRfa = path.join(td, "build", "TestMap.rfa");
            const { packed: pairs, skipped } = rfaArchive.collectPackableFiles(lvl, "bf1942/levels/TestMap");
            assert.equal(skipped.length, 1);
            const packRes = rfaArchive.packRfaFiles(baseRfa, pairs, { compressed: true });
            assert.equal(packRes.file_count, 3);

            fs.writeFileSync(path.join(lvl, "Init.con"), "rem v2 updated!\nrun StaticObjects\n");
            fs.mkdirSync(path.join(lvl, "Conquest"), { recursive: true });
            fs.writeFileSync(path.join(lvl, "Conquest", "ObjectSpawns.con"), "rem new spawns\n");

            const diff = rfaArchive.diffDirAgainstRfas(lvl, "bf1942/levels/TestMap", [baseRfa]);
            assert.equal(diff.added.length, 1);
            assert.equal(diff.modified.length, 1);
            assert.equal(diff.unchanged_count, 2);

            const patchName = rfaArchive.computeNextPatchName("TestMap", [baseRfa]);
            assert.equal(patchName, "TestMap_001.rfa");
            const patchRfa = path.join(td, "build", patchName);
            const deltaPairs = [...diff.added, ...diff.modified].map((x) => [x.internal_path, x.disk_path]);
            rfaArchive.packRfaFiles(patchRfa, deltaPairs, { compressed: true });

            assert.ok(rfaArchive.readRfaFileText(patchRfa, "bf1942/levels/TestMap/Init.con").includes("v2 updated!"));
            const diff2 = rfaArchive.diffDirAgainstRfas(lvl, "bf1942/levels/TestMap", [baseRfa, patchRfa]);
            assert.equal(diff2.added.length, 0);
            assert.equal(diff2.modified.length, 0);
            assert.equal(diff2.unchanged_count, 4);

            const merged = rfaArchive.mergeRfaStackEntries([baseRfa, patchRfa]);
            assert.equal(merged.total_files, 4);
            assert.equal(merged.patched_files, 2);
            assert.equal(merged.overridden_files, 1);

            // Mod pack + XML compile roundtrip
            const repo = path.join(td, "MyModRepo");
            const src = path.join(repo, "src");
            fs.mkdirSync(path.join(src, "objects", "Vehicles", "Jeep"), { recursive: true });
            fs.mkdirSync(path.join(src, "menu"), { recursive: true });
            fs.mkdirSync(path.join(src, "bf1942", "game"), { recursive: true });
            fs.mkdirSync(path.join(src, "bf1942", "levels", "TestMap"), { recursive: true });
            fs.mkdirSync(path.join(src, "Mods", "TestMod", "Archives"), { recursive: true });
            fs.mkdirSync(path.join(src, "Mods", "TestMod", "logs"), { recursive: true });
            fs.writeFileSync(path.join(src, "objects", "Vehicles", "Jeep", "Objects.con"), "ObjectTemplate.create PlayerControlObject Jeep\n");
            fs.writeFileSync(path.join(src, "menu", "TestMenu.meme.xml"), "<?xml version='1.0' encoding='utf-8'?>\n<MemeFile>\n  <NameNode />\n</MemeFile>\n");
            fs.writeFileSync(path.join(src, "menu", "init.con"), "rem menu init\n");
            fs.writeFileSync(path.join(src, "bf1942", "game", "Init.con"), "rem game init\n");
            fs.writeFileSync(path.join(src, "bf1942", "levels", "TestMap", "Init.con"), "rem map init\n");
            fs.writeFileSync(path.join(src, "Mods", "TestMod", "Init.con"), 'game.customGameName "TestMod"\ngame.addModPath Mods/TestMod/\ngame.addModPath Mods/bf1942/\n');
            fs.writeFileSync(
                path.join(src, "Mods", "TestMod", "lexiconAll.xml"),
                "<?xml version='1.0' encoding='utf-8'?>\n<lexicon>\n  <entry word=\"TEST_TITLE\">\n    <col language=\"English\">Test Mod</col>\n  </entry>\n</lexicon>\n"
            );
            fs.writeFileSync(path.join(src, "Mods", "TestMod", "Archives", "Sound.rfa"), "FAKE_HYBRID_SOUND_RFA");

            const xml1 = compileModXmls(repo, { onlyChanged: true });
            assert.equal(xml1.errors.length, 0);
            assert.equal(xml1.compiled.length, 2);
            const xml2 = compileModXmls(repo, { onlyChanged: true });
            assert.equal(xml2.compiled.length, 0);
            assert.equal(xml2.skipped_up_to_date.length, 2);

            const destMod = path.join(td, "out_mod", "TestMod");
            fs.mkdirSync(path.join(destMod, "Settings"), { recursive: true });
            const keepFile = path.join(destMod, "Settings", "KeepMe.con");
            fs.writeFileSync(keepFile, "rem preserved\n");

            const res = rfaArchive.packModRelease({
                modRoot: repo,
                destModDir: destMod,
                compileXml: true,
                onlyChangedXml: true,
                compressed: true,
                compileModXmlFn: compileModXmls
            });
            assert.equal(res.total_archives, 4);
            assert.ok(fs.existsSync(keepFile));
            assert.equal(fs.readFileSync(path.join(destMod, "Archives", "Sound.rfa"), "utf8"), "FAKE_HYBRID_SOUND_RFA");
        });
    });

    it("validates one-way set-prefix, Vec3 scalar shorthand, property mismatch, duplicate create, menu/bik, polluting RFA & callers", () => {
        withTempDir("bf42-35b-diag-", (td) => {
            const lvl = path.join(td, "CheckMap");
            fs.mkdirSync(path.join(lvl, "Conquest"), { recursive: true });
            fs.mkdirSync(path.join(lvl, "Coop"), { recursive: true });
            fs.writeFileSync(
                path.join(lvl, "Init.con"),
                [
                    "water.deepColor 0.3",
                    "water.color 0.2/0.3/0.4",
                    "ObjectTemplate.create EffectBundle TestEB",
                    "ObjectTemplate.startOnEffects 1",
                    "ObjectTemplate.setStartOnEffects 1",
                    "ObjectTemplate.create SimpleObject TestSO",
                    "ObjectTemplate.setGeometry someMesh",
                    "ObjectTemplate.triggerRadius 100",
                    "ObjectTemplate.setHitpointss 50",
                    "ObjectTemplate.create AreaObject TestAO",
                    "ObjectTemplate.triggerRadius 100",
                    "ObjectTemplate.create LensFlare TestSun",
                    "ObjectTemplate.setBackFlareCount 0",
                    "ObjectTemplate.create Bundle TestSO"
                ].join("\n") + "\n"
            );
            fs.writeFileSync(path.join(lvl, "Conquest.con"), "run Conquest/ObjectSpawnTemplates\n");
            fs.writeFileSync(path.join(lvl, "Coop.con"), "run Coop/ObjectSpawnTemplates\n");
            fs.writeFileSync(
                path.join(lvl, "Conquest", "ObjectSpawnTemplates.con"),
                "ObjectTemplate.create ObjectSpawner TankSpawn\nObjectTemplate.create ObjectSpawner TankSpawn\n"
            );
            fs.writeFileSync(
                path.join(lvl, "Coop", "ObjectSpawnTemplates.con"),
                "ObjectTemplate.create ObjectSpawner TankSpawn\n"
            );

            const vfs = new VFSIndex({ levelDir: lvl });
            const analyzer = new BF42Analyzer(vfs);
            analyzer.loadLevel();

            const byCode = {};
            for (const d of analyzer.diagnostics) {
                (byCode[d.code] = byCode[d.code] || []).push(d);
            }
            assert.equal((byCode.VEC3_SCALAR_SHORTHAND || []).length, 1);
            assert.equal((byCode.OBSOLETE_ENGINE_PROPERTY || []).length, 1);
            assert.equal(byCode.OBSOLETE_ENGINE_PROPERTY[0].severity, "INFO");
            assert.equal((byCode.PROPERTY_TYPE_MISMATCH || []).length, 1);
            assert.equal((byCode.DUPLICATE_TEMPLATE_CREATE || []).length, 2);

            // Loose .bik + music/ block
            const gdir = path.join(td, "BF1942");
            fs.mkdirSync(path.join(gdir, "Mods", "interstate", "movies"), { recursive: true });
            fs.writeFileSync(path.join(gdir, "Mods", "interstate", "movies", "happycactus.bik"), "BIKi");
            fs.mkdirSync(path.join(gdir, "Mods", "interstate", "music"), { recursive: true });
            fs.writeFileSync(path.join(gdir, "Mods", "interstate", "music", "badvid.bik"), "BIKi");

            const bikLvl = path.join(td, "HappyMap");
            fs.mkdirSync(path.join(bikLvl, "Menu"), { recursive: true });
            fs.writeFileSync(path.join(bikLvl, "Init.con"), "rem minimal\n");
            fs.writeFileSync(
                path.join(bikLvl, "Menu", "Init.con"),
                [
                    "game.setLoadPicture ../../mods/interstate/movies/happycactus.bik",
                    "game.setLoadPicture ../../mods/interstate/movies/happycactus",
                    "game.setLoadPicture ../../mods/interstate/music/badvid.bik",
                    "game.setLoadPicture ../../mods/interstate/movies/does_not_exist.bik"
                ].join("\n") + "\n"
            );
            const bikVfs = new VFSIndex({ levelDir: bikLvl, gameDir: gdir, modName: "interstate" });
            const bikAn = new BF42Analyzer(bikVfs);
            bikAn.loadLevel();
            bikAn.validateReferences();
            assert.equal(bikAn.diagnostics.filter((d) => d.code === "MISSING_MENU_TEXTURE").length, 1);
            assert.equal(bikAn.diagnostics.filter((d) => d.code === "BINK_MUSIC_PATH_BLOCKED").length, 1);

            // Polluting level .rfa + cross-level run resolution
            const lvlsRfaDir = path.join(gdir, "Mods", "bf1942", "Archives", "bf1942", "levels");
            fs.mkdirSync(lvlsRfaDir, { recursive: true });
            const mapaDisk = path.join(td, "src_mapa");
            fs.mkdirSync(path.join(mapaDisk, "Objects"), { recursive: true });
            fs.writeFileSync(path.join(mapaDisk, "Init.con"), "rem mapa\n");
            fs.writeFileSync(path.join(mapaDisk, "Objects", "CustomTank.con"), "ObjectTemplate.create SimpleObject CustomMapATank\n");
            const { packed: pairsA } = rfaArchive.collectPackableFiles(mapaDisk, "bf1942/levels/MapA");
            rfaArchive.packRfaFiles(path.join(lvlsRfaDir, "MapA.rfa"), pairsA, { compressed: true });

            const mapbInit = path.join(td, "mapb_init.con");
            fs.writeFileSync(mapbInit, "run bf1942/levels/MapA/Objects/CustomTank\nObject.create CustomMapATank\n");
            const hijack = path.join(td, "hijack.con");
            fs.writeFileSync(hijack, "rem polluting\n");
            const mapbRfa = path.join(lvlsRfaDir, "MapB.rfa");
            rfaArchive.packRfaFiles(mapbRfa, [
                ["bf1942/levels/MapB/Init.con", mapbInit],
                ["Objects/Hijack.con", hijack]
            ], { compressed: true });

            const pVfs = new VFSIndex({ levelRfas: [mapbRfa], gameDir: gdir, modName: "bf1942" });
            const pAn = new BF42Analyzer(pVfs);
            pAn.loadLevel();
            pAn.validateReferences();
            const pCodes = pAn.diagnostics.map((d) => d.code);
            assert.ok(pCodes.includes("POLLUTING_LEVEL_ARCHIVE"));
            assert.ok(pCodes.includes("CROSS_LEVEL_DEPENDENCY"));
            assert.ok(!pCodes.includes("UNRESOLVED_RUN"));
            assert.ok(!pCodes.includes("MISSING_TEMPLATE"));

            // --mod-root --file zero self-collision via executeCliArgs
            const modRoot = path.join(td, "TestModCli");
            fs.mkdirSync(path.join(modRoot, "Objects", "Effects", "MyFx"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "Objects", "Effects", "OtherFx"), { recursive: true });
            fs.writeFileSync(path.join(modRoot, "Init.con"), "rem mod init\n");
            fs.writeFileSync(
                path.join(modRoot, "Objects", "Effects", "OtherFx", "Effects.con"),
                "ObjectTemplate.create Emitter SharedDupEmitter\nObjectTemplate.create SimpleObject ValidSibling\n"
            );
            const targetFx = path.join(modRoot, "Objects", "Effects", "MyFx", "Effects.con");
            fs.writeFileSync(
                targetFx,
                "ObjectTemplate.create EffectBundle MyUniqueFx\nObjectTemplate.addTemplate ValidSibling\nObjectTemplate.addTemplate MissingChildTemplate\nObjectTemplate.create Emitter SharedDupEmitter\n"
            );

            const cliRes = executeCliArgs(["--no-cache", "--mod-root", modRoot, "--file", targetFx, "check", "--json"]);
            const cliPayload = JSON.parse(cliRes.stdout);
            const dupDiags = cliPayload.diagnostics.filter((d) => d.code === "DUPLICATE_TEMPLATE_CREATE");
            const missDiags = cliPayload.diagnostics.filter((d) => d.code === "MISSING_TEMPLATE");
            assert.equal(dupDiags.length, 1);
            assert.ok(dupDiags[0].message.includes("SharedDupEmitter"));
            assert.equal(missDiags.length, 1);
        });
    });
});

describe("SoundScript (.ssc), Shader (.rs), WAV Sample Rate, Override & Find Usages Validation", () => {
    it("validates .ssc @RTD/@Language, #templateLevel LOW, and SSC_COMMAND_BEFORE_PATCH CTD vs fragments", () => {
        withTempDir("bf42-ssc-", (td) => {
            fs.mkdirSync(path.join(td, "Sound", "44khz"), { recursive: true });
            fs.writeFileSync(path.join(td, "Sound", "44khz", "Explosion.wav"), "RIFF");
            fs.mkdirSync(path.join(td, "Sound", "22khz", "Imperial"), { recursive: true });
            fs.writeFileSync(path.join(td, "Sound", "22khz", "Imperial", "Victory.wav"), "RIFF");
            fs.mkdirSync(path.join(td, "Objects", "Common", "Sounds"), { recursive: true });
            fs.writeFileSync(path.join(td, "Objects", "Common", "Sounds", "Shared.ssc"), "# shared\nnewPatch\n");

            const okSsc = path.join(td, "Objects", "Vehicles", "Tank", "Sounds", "Engine.ssc");
            fs.mkdirSync(path.dirname(okSsc), { recursive: true });
            fs.writeFileSync(okSsc, [
                "# comment",
                "*** banner",
                "/* multi-line beginEffect */",
                "#templateLevel HIGH",
                "#include ../../../Common/Sounds/Shared.ssc",
                "newPatch",
                "load @ROOT/Sound/@RTD/Explosion.wav // inline",
                "load @ROOT/Sound/@RTD/@Language/Victory.wav",
                "randomStartPitch 0.05 / 0.05",
                "stop FinishSample",
                "beginEffect",
                "    controlDestination Volume",
                "    envelope Ramp",
                "endEffect",
                "trigger Volume"
            ].join("\n"));

            const badPre = path.join(td, "Objects", "BadPrePatch.ssc");
            fs.writeFileSync(badPre, "volume 0.8\nnewPatch\nload @ROOT/Sound/@RTD/Explosion.wav\n");

            const fragSsc = path.join(td, "Objects", "DistanceFrag.ssc");
            fs.writeFileSync(fragSsc, "minDistance 10\ndopplerOff\n");

            const heartSsc = path.join(td, "Objects", "Heartbeats.ssc");
            fs.writeFileSync(heartSsc, "#beginMap HeartBeat\nPitch\n#endMap\nbeginSkip\nvolume 0.5\nendSkip\nnewPatch\n");

            const vfs = new VFSIndex({ baseDirLayers: [["BASE", td]], cacheMgr: new LayerCacheManager({ enabled: false }) });
            const an = new BF42Analyzer(vfs);
            an.loadStandaloneFiles([okSsc, badPre, fragSsc, heartSsc]);
            assert.equal(an.diagnostics.length, 1);
            assert.equal(an.diagnostics[0].code, "SSC_COMMAND_BEFORE_PATCH");
            assert.equal(an.diagnostics[0].severity, "ERROR");
        });
    });

    it("distinguishes .rs RS_TEXTURE_PARENT_TRAVERSAL CTD, dot-truncation WARN, and safe traversal", () => {
        withTempDir("bf42-rs-", (td) => {
            fs.mkdirSync(path.join(td, "bf1942", "levels", "MyMap", "Textures"), { recursive: true });
            fs.writeFileSync(path.join(td, "bf1942", "levels", "MyMap", "Textures", "Sky.dds"), "DDS ");

            const rsFile = path.join(td, "standardMesh", "Paths_M1.rs");
            fs.mkdirSync(path.dirname(rsFile), { recursive: true });
            fs.writeFileSync(rsFile, [
                'subshader "CtdEmptyCollapse" "StandardMesh/Default"',
                "{",
                '    texture "texture/../crash_test.dds";',
                "}",
                'subshader "CtdMultiLevelEmpty" "StandardMesh/Default"',
                "{",
                '    texture "a/b/../../crash_test.dds";',
                "}",
                'subshader "DuklaDotTrunc" "StandardMesh/Default"',
                "{",
                '    texture "../texture/o_bunker_conc2_a";',
                "}",
                'subshader "MatrixDotTrunc" "StandardMesh/Default"',
                "{",
                '    texture "../../bf1942/levels/MyMap/Textures/Sky";',
                "}",
                'subshader "SafeWithExt" "StandardMesh/Default"',
                "{",
                '    texture "../../bf1942/levels/MyMap/Textures/Sky.dds";',
                "}"
            ].join("\n"));

            const vfs = new VFSIndex({ baseDirLayers: [["BASE", td]], cacheMgr: new LayerCacheManager({ enabled: false }) });
            const an = new BF42Analyzer(vfs);
            an.loadStandaloneFiles([rsFile]);
            const trav = an.diagnostics.map((d) => [d.lineNo, d.severity, d.code]);
            assert.deepEqual(trav, [
                [3, "ERROR", "RS_TEXTURE_PARENT_TRAVERSAL"],
                [7, "ERROR", "RS_TEXTURE_PARENT_TRAVERSAL"],
                [11, "WARN", "RS_TEXTURE_PARENT_TRAVERSAL"],
                [15, "WARN", "RS_TEXTURE_PARENT_TRAVERSAL"]
            ]);
        });
    });

    it("detects WAV sample rate mismatches, LEVEL_TEMPLATE_OVERRIDE INFO pre-emption, and cross-mod find-usages", () => {
        withTempDir("bf42-wav-override-", (td) => {
            const root = path.join(td, "MyMod");
            fs.mkdirSync(path.join(root, "sound", "44khz"), { recursive: true });
            fs.mkdirSync(path.join(root, "objects", "Vehicles", "Tank"), { recursive: true });
            fs.writeFileSync(path.join(root, "sound", "44khz", "good.wav"), makePcmWavBuffer(44100));
            fs.writeFileSync(path.join(root, "sound", "44khz", "bad_low.wav"), makePcmWavBuffer(11025));
            fs.writeFileSync(
                path.join(root, "objects", "Vehicles", "Tank", "Objects.con"),
                "ObjectTemplate.create PlayerControlObject BactaTank\nObjectTemplate.hitpoints 30\n"
            );

            const lvl = path.join(root, "bf1942", "levels", "MapA");
            fs.mkdirSync(path.join(lvl, "Objects", "Bacta"), { recursive: true });
            fs.mkdirSync(path.join(lvl, "Conquest"), { recursive: true });
            fs.mkdirSync(path.join(lvl, "Sound", "44khz"), { recursive: true });
            fs.writeFileSync(path.join(lvl, "Sound", "44khz", "lvl_bad.wav"), makePcmWavBuffer(22050));
            fs.writeFileSync(path.join(lvl, "Init.con"), "run Objects/Bacta/Objects\n");
            fs.writeFileSync(
                path.join(lvl, "Objects", "Bacta", "Objects.con"),
                "ObjectTemplate.create PlayerControlObject BactaTank\nObjectTemplate.hitpoints 15\n"
            );
            fs.writeFileSync(path.join(lvl, "Conquest", "ObjectSpawns.con"), "ObjectTemplate.setObjectTemplate 1 BactaTank\n");

            const cm = new LayerCacheManager({ enabled: false });
            const report = runAuditMod({ cacheMgr: cm, mode: "all", modName: "MyMod", modRoot: root, includeLevels: true });
            const allDiags = report.results.flatMap((r) => r.diagnostics);
            const wavDiags = allDiags.filter((d) => d.code === "WAV_SAMPLE_RATE_MISMATCH");
            assert.equal(wavDiags.length, 2);
            assert.ok(wavDiags.every((d) => d.severity === "INFO"));

            const overrides = allDiags.filter((d) => d.code === "LEVEL_TEMPLATE_OVERRIDE");
            const dups = allDiags.filter((d) => d.code === "DUPLICATE_TEMPLATE_CREATE");
            assert.equal(overrides.length, 1);
            assert.equal(overrides[0].severity, "INFO");
            assert.equal(dups.length, 0);

            const usages = runFindTemplateUsages({ templateName: "BactaTank", modName: "MyMod", modRoot: root });
            assert.equal(usages.ok, true);
            assert.equal(usages.mod_hits.length, 1);
            assert.equal(usages.levels_matched, 1);
            assert.equal(usages.level_hits[0].count, 2);
        });
    });
});

describe("Whole-File Disk Parse Cache (V8) & Worker Thread Execution", () => {
    it("matches cold --no-cache bit-for-bit and invalidates only edited .con/.sm files", () => {
        withTempDir("bf42-v8-cache-", (td) => {
            const modRoot = path.join(td, "TestMod");
            fs.mkdirSync(path.join(modRoot, "objects", "Vehicles", "Tank"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "bf1942", "game", "damage_system"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "standardmesh"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "bf1942", "levels", "MapA", "Conquest"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "bf1942", "levels", "MapB"), { recursive: true });

            fs.writeFileSync(path.join(modRoot, "bf1942", "game", "materialManagerDefine.con"), "MaterialManager.material 10\nMaterialManager.material 45\n");
            fs.writeFileSync(path.join(modRoot, "bf1942", "game", "materialManagerSettings.con"), "run damage_system/m10.con\n");
            fs.writeFileSync(path.join(modRoot, "bf1942", "game", "damage_system", "m10.con"), "MaterialManager.attGroup 10\nMaterialManager.defGroup 999\nMaterialManager.setDamageMod 1.0\n");
            const objCon = path.join(modRoot, "objects", "Vehicles", "Tank", "Objects.con");
            fs.writeFileSync(objCon, [
                "ObjectTemplate.create PlayerControlObject MyTank",
                "ObjectTemplate.geometry MyTank_M1",
                "ObjectTemplate.setMaterial 45",
                "ObjectTemplate.addTemplate MyTurret",
                "ObjectTemplate.setPosition 0/1.5/0",
                "ObjectTemplate.create RotationalBundle MyTurret",
                "ObjectTemplate.setMaxSpeed 10/10/0",
                "ObjectTemplate.bogusCommand 123",
                "ObjectTemplate.active MyTank",
                "ObjectTemplate.setHitpoints 100"
            ].join("\n") + "\n");
            fs.writeFileSync(path.join(modRoot, "objects", "Vehicles", "Tank", "Geometries.con"), "GeometryTemplate.create StandardMesh MyTank_M1\nGeometryTemplate.file MyTank_M1\n");
            fs.writeFileSync(path.join(modRoot, "objects", "Vehicles", "Tank", "Physics.con"), "ObjectTemplate.active MyTank\nObjectTemplate.setObjectTemplate 1 BadOnPco\n");
            const smPath = path.join(modRoot, "standardmesh", "MyTank_M1.sm");
            fs.writeFileSync(smPath, makeMinimalSmWithCol(802));
            fs.writeFileSync(path.join(modRoot, "bf1942", "levels", "MapA", "Init.con"), "run Conquest/ObjectSpawnTemplates.con\nObject.create MyTank\n");
            fs.writeFileSync(path.join(modRoot, "bf1942", "levels", "MapA", "Conquest", "ObjectSpawnTemplates.con"), "ObjectTemplate.create ObjectSpawner MyTank\nObjectTemplate.setObjectTemplate 1 MyTank\n");
            fs.writeFileSync(path.join(modRoot, "bf1942", "levels", "MapB", "Init.con"), "textureManager.alternativePath ../../bf1942/levels/MapA/Textures\nObject.create MyTurret\n");

            const cacheDir = path.join(td, "cache");
            const cmOff = new LayerCacheManager({ cacheDir, enabled: false });
            const resNoCache = runAuditMod({ cacheMgr: cmOff, modName: "TestMod", modRoot, mode: "all", includeLevels: true });

            const cmFill = new LayerCacheManager({ cacheDir, enabled: true });
            const resFill = runAuditMod({ cacheMgr: cmFill, modName: "TestMod", modRoot, mode: "all", includeLevels: true });
            assert.ok(cmFill.stats.con_misses > 0);
            assert.ok(cmFill.stats.sm_misses > 0);

            const cmWarm = new LayerCacheManager({ cacheDir, enabled: true });
            const resWarm = runAuditMod({ cacheMgr: cmWarm, modName: "TestMod", modRoot, mode: "all", includeLevels: true });
            assert.equal(cmWarm.stats.con_misses, 0);
            assert.equal(cmWarm.stats.sm_misses, 0);
            assert.ok(cmWarm.stats.con_hits > 0);
            assert.ok(cmWarm.stats.sm_hits > 0);

            assert.deepEqual(resFill, resNoCache);
            assert.deepEqual(resWarm, resNoCache);

            // Selective invalidation on edit
            const futureSec = Math.floor(Date.now() / 1000) + 5;
            fs.writeFileSync(smPath, makeMinimalSmWithCol(45));
            fs.utimesSync(smPath, futureSec, futureSec);

            fs.writeFileSync(objCon, fs.readFileSync(objCon, "utf8").replace(/MyTurret/g, "MyTurretRenamed"));
            fs.utimesSync(objCon, futureSec, futureSec);

            const cm2 = new LayerCacheManager({ cacheDir, enabled: true });
            const res2 = runAuditMod({ cacheMgr: cm2, modName: "TestMod", modRoot, mode: "all", includeLevels: true });
            assert.equal(cm2.stats.sm_misses, 1);
            assert.equal(cm2.stats.con_misses, 1);
            assert.ok(cm2.stats.con_hits > 0);

            const res2NoCache = runAuditMod({ cacheMgr: new LayerCacheManager({ cacheDir, enabled: false }), modName: "TestMod", modRoot, mode: "all", includeLevels: true });
            assert.deepEqual(res2, res2NoCache);

            const codes2 = new Set();
            for (const r of res2.results) {
                for (const d of r.diagnostics) codes2.add(d.code);
            }
            assert.equal(codes2.has("UNDEFINED_COL_MATERIAL"), false);
            const mapbRes = res2.results.find((r) => r.level === "Level: MapB");
            assert.ok(mapbRes && mapbRes.diagnostics.some((d) => d.code === "MISSING_TEMPLATE" && d.message.toLowerCase().includes("myturret")));
        });
    });

    it("produces identical diagnostic codes between unpacked mod folders and packed .rfa archives", () => {
        const rfaArchive = require("../../src/rfa_archive");
        const { buildConfigPanelHtml } = require("../../src/config_panel");

        // Verify Config Panel HTML no longer shows legacy RFA/Python engine rows
        const cfgHtml = buildConfigPanelHtml("testnonce");
        assert.match(cfgHtml, /BF1942 Game Install Folder/);
        assert.doesNotMatch(cfgHtml, /data-action="browsePython"/);
        assert.doesNotMatch(cfgHtml, /id="badgeReadout"/);
        assert.doesNotMatch(cfgHtml, /id="badgePython"/);

        withTempDir("bf42-packed-parity-", (td) => {
            const unpRoot = path.join(td, "UnpackedMod");
            fs.mkdirSync(path.join(unpRoot, "Objects", "Crate"), { recursive: true });
            fs.mkdirSync(path.join(unpRoot, "bf1942", "Game"), { recursive: true });
            fs.mkdirSync(path.join(unpRoot, "StandardMesh"), { recursive: true });
            fs.mkdirSync(path.join(unpRoot, "bf1942", "Levels", "TestMap"), { recursive: true });

            fs.writeFileSync(path.join(unpRoot, "bf1942", "Game", "materialManagerDefine.con"), "MaterialManager.material 45\n");
            fs.writeFileSync(
                path.join(unpRoot, "Objects", "Crate", "Objects.con"),
                "ObjectTemplate.create SimpleObject ParityCrate\nObjectTemplate.geometry ParityCrate_M1\nObjectTemplate.bogusProp 1\n"
            );
            fs.writeFileSync(
                path.join(unpRoot, "Objects", "Crate", "Geometries.con"),
                "GeometryTemplate.create StandardMesh ParityCrate_M1\nGeometryTemplate.file ParityCrate_M1\n"
            );
            fs.writeFileSync(path.join(unpRoot, "StandardMesh", "ParityCrate_M1.sm"), makeMinimalSmWithCol(777));
            fs.writeFileSync(
                path.join(unpRoot, "bf1942", "Levels", "TestMap", "Init.con"),
                "Object.create ParityCrate\nObject.create GhostObj\n"
            );

            const gameDir = path.join(td, "Game");
            const archDir = path.join(gameDir, "Mods", "bf1942", "Archives");
            const lvlsArchDir = path.join(archDir, "bf1942", "levels");
            fs.mkdirSync(lvlsArchDir, { recursive: true });
            fs.writeFileSync(path.join(gameDir, "Mods", "bf1942", "Init.con"), "rem base\n");

            const packDir = (srcDir, outRfa, prefix) => {
                const { packed: pairs } = rfaArchive.collectPackableFiles(srcDir, prefix);
                rfaArchive.packRfaFiles(outRfa, pairs, { compressed: true });
            };
            packDir(path.join(unpRoot, "Objects"), path.join(archDir, "Objects.rfa"), "Objects");
            packDir(path.join(unpRoot, "bf1942", "Game"), path.join(archDir, "Game.rfa"), "Bf1942/Game");
            packDir(path.join(unpRoot, "StandardMesh"), path.join(archDir, "StandardMesh.rfa"), "StandardMesh");
            packDir(
                path.join(unpRoot, "bf1942", "Levels", "TestMap"),
                path.join(lvlsArchDir, "TestMap.rfa"),
                "Bf1942/Levels/TestMap"
            );

            const cmOff = new LayerCacheManager({ enabled: false });
            const resUnp = runAuditMod({ cacheMgr: cmOff, modName: "bf1942", modRoot: unpRoot, mode: "all", includeLevels: true });
            const resPkd = runAuditMod({ cacheMgr: cmOff, gameDir, modName: "bf1942", mode: "all", includeLevels: true });

            const summarizeCodes = (rep) =>
                rep.results.map((r) => [r.level, r.diagnostics.map((d) => `${d.code}:${d.line}`).sort()]);
            assert.deepEqual(summarizeCodes(resPkd), summarizeCodes(resUnp));
        });
    });

    it("executes audit-mod in worker_threads and streams PROGRESS messages cleanly", async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-worker-test-"));
        try {
            const modRoot = path.join(tmp, "WorkerMod");
            fs.mkdirSync(path.join(modRoot, "objects", "TestObj"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "bf1942", "game"), { recursive: true });
            fs.writeFileSync(
                path.join(modRoot, "objects", "TestObj", "Objects.con"),
                "ObjectTemplate.create SimpleObject WorkerCrate\n"
            );

            const workerScript = path.resolve(__dirname, "..", "..", "src", "validator", "worker.js");
            const worker = new Worker(workerScript);
            const progressLines = [];
            const res = await new Promise((resolve, reject) => {
                worker.on("message", (msg) => {
                    if (msg.type === "progress") progressLines.push(msg.line);
                    else if (msg.type === "result") resolve(msg);
                    else if (msg.type === "error") reject(new Error(msg.error));
                });
                worker.on("error", reject);
                worker.postMessage({
                    id: 1,
                    args: ["--no-cache", "--mod-root", modRoot, "audit-mod", "--mode", "all", "--json"]
                });
            });
            await worker.terminate();

            assert.equal(res.exitCode, 0);
            assert.ok(progressLines.some((l) => l.startsWith("PROGRESS ")));
            const parsed = JSON.parse(res.stdout);
            assert.equal(parsed.ok, true);
            assert.equal(parsed.mod, "WorkerMod");
            assert.equal(parsed.scripts_scanned, 1);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
