"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const smParser = require("../../src/sm_parser");
const materialMatrix = require("../../src/material_matrix");
const viewer3d = require("../../src/viewer_3d");
const meshPreview = require("../../src/mesh_preview");
const entityAsm = require("../../src/entity_assembler_preview");
const assetDecoder = require("../../src/asset_decoder");
const backupMgr = require("../../src/backup_manager");
const opLog = require("../../src/operation_log");

describe("sm_parser.js — .rs & MaterialManager Parsing/Patching", () => {
    it("parses .rs subshaders and patches properties cleanly", () => {
        const rs = [
            'subshader "Hull_Mat0" "StandardMesh/Default"',
            "{",
            "    lighting true;",
            "    lightingSpecular true;",
            "    materialDiffuse 1 1 1;",
            "    materialSpecular 0.12 0.12 0.12;",
            "    materialSpecularPower 21;",
            "    envmap true;",
            "    depthWrite false;",
            "    blendSrc sourceAlpha;",
            "    blendDest one;",
            '    texture "texture/Hull";',
            "}"
        ].join("\n");

        const parsed = smParser.parseRsMaterials(rs);
        assert.ok(parsed && parsed["hull_mat0"]);
        assert.equal(parsed["hull_mat0"].texture, "texture/Hull");
        assert.equal(parsed["hull_mat0"].lighting, true);
        assert.equal(parsed["hull_mat0"].lightingSpecular, true);
        assert.equal(parsed["hull_mat0"].envmap, true);
        assert.equal(parsed["hull_mat0"].depthWrite, false);
        assert.equal(parsed["hull_mat0"].blendSrc, "sourcealpha");
        assert.equal(parsed["hull_mat0"].blendDest, "one");
        assert.equal(parsed["hull_mat0"].specularPower, 21);

        const patched = smParser.patchRsSubshaderText(rs, "Hull_Mat0", {
            lighting: false,
            twosided: true,
            transparent: true,
            envmap: false,
            depthWrite: true,
            texture: "texture/Hull_New"
        });
        assert.ok(patched && patched.ok);
        assert.match(patched.text, /lighting false;/);
        assert.match(patched.text, /twosided true;/);
        assert.match(patched.text, /transparent true;/);
        assert.match(patched.text, /envmap false;/);
        assert.match(patched.text, /depthWrite true;/);
        assert.match(patched.text, /texture "texture\/Hull_New";/);

        const rcm = smParser.parseRcmCubemap([
            "[CubeMap]",
            "PositiveX = bf1942\\levels\\GC_Lok\\Textures\\nenv_04.dds",
            "NegativeX = bf1942\\levels\\GC_Lok\\Textures\\nenv_02.dds",
            "PositiveY = bf1942\\levels\\GC_Lok\\Textures\\nenv_05.dds",
            "NegativeY = bf1942\\levels\\GC_Lok\\Textures\\nenv_06.dds",
            "PositiveZ = bf1942\\levels\\GC_Lok\\Textures\\nenv_03.dds",
            "NegativeZ = bf1942\\levels\\GC_Lok\\Textures\\nenv_01.dds"
        ].join("\n"));
        assert.deepEqual(rcm, {
            px: "bf1942/levels/GC_Lok/Textures/nenv_04.dds",
            nx: "bf1942/levels/GC_Lok/Textures/nenv_02.dds",
            py: "bf1942/levels/GC_Lok/Textures/nenv_05.dds",
            ny: "bf1942/levels/GC_Lok/Textures/nenv_06.dds",
            pz: "bf1942/levels/GC_Lok/Textures/nenv_03.dds",
            nz: "bf1942/levels/GC_Lok/Textures/nenv_01.dds"
        });
    });

    it("parses MaterialManager.create definitions", () => {
        const defText = [
            "MaterialManager.create 42",
            "MaterialManager.damageMod 1.0",
            "MaterialManager.create 50"
        ].join("\n");
        const defs = smParser.parseMaterialManagerDefine(defText);
        assert.ok(defs && typeof defs === "object");
    });
});

describe("asset_decoder.js — Pure-JS Image & WAV Decoders", () => {
    it("encodes RGBA to valid PNG signature and decodes 24-bit uncompressed TGA", () => {
        // Build minimal 2x2 uncompressed truecolor TGA (type 2, 24bpp)
        const header = Buffer.alloc(18, 0);
        header[2] = 2; // uncompressed RGB
        header.writeUInt16LE(2, 12); // width
        header.writeUInt16LE(2, 14); // height
        header[16] = 24; // bpp
        header[17] = 0x20; // top-down
        const pixels = Buffer.from([
            0, 0, 255,   // red (BGR)
            0, 255, 0,   // green
            255, 0, 0,   // blue
            255, 255, 255 // white
        ]);
        const tga = Buffer.concat([header, pixels]);
        const dec = assetDecoder.decodeTga(tga);
        assert.equal(dec.width, 2);
        assert.equal(dec.height, 2);
        assert.equal(dec.rgba[0], 255); // R of first pixel
        assert.equal(dec.rgba[1], 0);
        assert.equal(dec.rgba[2], 0);

        const png = assetDecoder.encodePng(dec.width, dec.height, dec.rgba);
        assert.deepEqual(Array.from(png.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
    });

    it("parses PCM WAV RIFF headers accurately", () => {
        const frames = 4410; // 0.1 second at 44.1kHz
        const dataSize = frames * 2; // 16-bit mono
        const wav = Buffer.alloc(44 + dataSize, 0);
        wav.write("RIFF", 0, "ascii");
        wav.writeUInt32LE(36 + dataSize, 4);
        wav.write("WAVE", 8, "ascii");
        wav.write("fmt ", 12, "ascii");
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20); // PCM
        wav.writeUInt16LE(1, 22); // mono
        wav.writeUInt32LE(44100, 24);
        wav.writeUInt32LE(44100 * 2, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write("data", 36, "ascii");
        wav.writeUInt32LE(dataSize, 40);
        wav.writeInt16LE(16384, 44); // non-zero peak sample

        const info = assetDecoder.parseWavInfo(wav);
        assert.ok(info && info.ok);
        assert.equal(info.sampleRate, 44100);
        assert.equal(info.channels, 1);
        assert.equal(info.bitsPerSample, 16);
        assert.ok(Math.abs(info.durationSec - 0.1) < 0.01);
        assert.ok(Array.isArray(info.peaks) && info.peaks.length >= 16);
    });
});

describe("backup_manager.js & operation_log.js — Two-Tier Backups and Audit Log", () => {
    it("creates immutable .original + rolling snapshots and restores cleanly", () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-bak-"));
        try {
            const target = path.join(tmp, "Wake.rfa");
            const bakRoot = path.join(tmp, "backups");
            fs.writeFileSync(target, "v1-original");

            const b1 = backupMgr.createBackupBeforeOverwrite(target, "bf1942", bakRoot, 2);
            assert.equal(b1.tier, "original");
            assert.ok(fs.existsSync(b1.backupPath));

            fs.writeFileSync(target, "v2");
            const b2 = backupMgr.createBackupBeforeOverwrite(target, "bf1942", bakRoot, 2);
            assert.equal(b2.tier, "rolling");

            const stats = backupMgr.inspectBackups(bakRoot);
            assert.equal(stats.targets.length, 1);
            assert.ok(stats.totalBytes > 0);

            // Restore original
            backupMgr.restoreBackupFile(b1.backupPath, target);
            assert.equal(fs.readFileSync(target, "utf8"), "v1-original");

            // Clean rolling preserves .original
            backupMgr.cleanRollingBackups(bakRoot);
            assert.ok(fs.existsSync(b1.backupPath));
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it("appends, reads, and formats persistent JSONL operation log entries", () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-log-"));
        try {
            const logFile = opLog.resolveOperationLogPath("workspace", "", tmp, null);
            assert.ok(logFile && logFile.endsWith("bf42-operations.jsonl"));
            assert.equal(opLog.appendOperationEntry(logFile, { op: "Pack Level", status: "ok", mod: "bf1942", fileCount: 12 }), true);
            const entries = opLog.readOperationEntries(logFile, 10);
            assert.equal(entries.length, 1);
            assert.equal(entries[0].op, "Pack Level");
            const md = opLog.formatOperationLogMarkdown(entries, logFile);
            assert.match(md, /Pack Level/);
            assert.match(md, /Files packed:\*\* 12/);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});

describe("viewer_3d.js — Unified 3D Studio & Parent PCO Discovery", () => {
    it("discovers owning PlayerControlObjects from both .sm mesh stems and child templates", () => {
        const fakeSymbols = {
            geometry_templates: {
                willy_wheel_m1: { m: ["Willy_Wheel_M1"] }
            },
            object_templates: {
                willy: { n: "Willy", t: "PlayerControlObject", g: [], c: [["WillyBody", "addTemplate"]] },
                willybody: { n: "WillyBody", t: "Bundle", g: [], c: [["WillyWheel", "addTemplate"]] },
                willywheel: { n: "WillyWheel", t: "Spring", g: ["Willy_Wheel_M1"], c: [] }
            }
        };
        const fromMesh = viewer3d.findParentPcosForAsset(fakeSymbols, { meshStem: "Willy_Wheel_M1.sm" });
        assert.equal(fromMesh.length, 1);
        assert.equal(fromMesh[0].name, "Willy");
        assert.equal(fromMesh[0].isPco, true);

        const fromChild = viewer3d.findParentPcosForAsset(fakeSymbols, { templateKey: "willywheel" });
        assert.equal(fromChild.length, 1);
        assert.equal(fromChild[0].key, "willy");
    });

    it("renders unified 3D Studio HTML cleanly for both single .sm and full Assembly modes", () => {
        const tinyMesh = {
            ok: true,
            version: 10,
            boundingBox: [-1, 0, -1, 1, 1, 1],
            center: [0, 0.5, 0],
            radius: 1.2,
            dimensions: [2, 1, 2],
            lods: [{
                label: "LOD 0",
                totalVertices: 3,
                totalTriangles: 1,
                materials: [{
                    name: "Mat0",
                    numVertices: 3,
                    numTriangles: 1,
                    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
                    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
                    uvs: [0, 0, 1, 0, 0, 1],
                    indices: [0, 1, 2]
                }]
            }],
            shadowLods: [],
            collisionMeshes: [{
                numVertices: 3,
                numTriangles: 1,
                positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
                indices: [0, 1, 2],
                matIds: [45]
            }]
        };

        const singleHtml = meshPreview.buildMeshPreviewHtml(
            tinyMesh,
            { materials: {}, textures: {}, collisionMaterials: { 45: { name: "LightArmor" } }, parentPcos: [{ key: "willy", name: "Willy", type: "PlayerControlObject", isPco: true }] },
            { absPath: "C:\\Dev\\Willy_Hull_M1.sm", relPath: "Willy_Hull_M1.sm" },
            512
        );
        assert.match(singleHtml, /↑ Assemble Willy/);
        assert.match(singleHtml, /"mode":"single"/);
        assert.match(singleHtml, /Select \/ Paint Faces/);
        assert.match(singleHtml, /btn-col-trans/);
        assert.match(singleHtml, /btn-col-wire/);

        const asmHtml = entityAsm.buildAssembledEntityHtml({
            rootName: "Willy",
            rootType: "PlayerControlObject",
            modName: "bf1942",
            boundingBox: [-1, 0, -1, 1, 1, 1],
            center: [0, 0.5, 0],
            radius: 1.2,
            meshes: { m0: { name: "Willy_Hull_M1.sm", meshData: tinyMesh, rsMaterials: {}, smAbsPath: "C:\\Dev\\Willy_Hull_M1.sm" } },
            textures: {},
            collisionMaterials: { 45: { name: "LightArmor" } },
            envmapOptions: [{ id: "studio", label: "Studio Default" }, { id: "level:GC_Lok", label: "GC_Lok", levelName: "GC_Lok" }],
            defaultEnvmapId: "studio",
            parts: [{ name: "Willy", key: "willy", type: "PlayerControlObject", depth: 0, pos: [0,0,0], rot: [0,0,0], meshId: "m0", meshName: "Willy_Hull_M1.sm", helperKind: "", entryRadius: 0 }]
        });
        assert.match(asmHtml, /"mode":"assembly"/);
        assert.match(asmHtml, /sel-envmap/);
        assert.match(asmHtml, /level:GC_Lok/);
        assert.match(asmHtml, /samplerCube uEnvMap/);
        assert.match(asmHtml, /uploadProceduralStudioCubemap/);
        assert.match(asmHtml, /btn-solo/);
        assert.match(asmHtml, /scrub-lbl/);
        assert.match(asmHtml, /camFrustumGeo/);
        assert.match(asmHtml, /dirArrowGeo/);
        assert.match(asmHtml, /function getSubtreeSet/);
        assert.match(asmHtml, /function enterCameraPov/);
        assert.match(asmHtml, /function handleColFaceClick/);

        // Validate embedded webview <script> parses cleanly as valid JS
        const scriptMatch = asmHtml.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline webview script block");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));
    });
});

describe("material_matrix.js — VFS Parsing & Webview Runtime Execution", () => {
    it("parses MaterialManager scripts and executes inline webview JS without runtime errors", () => {
        const fileMap = new Map();
        fileMap.set("bf1942/game/materialmanagersettings.con", {
            relPath: "Bf1942/Game/materialManagerSettings.con",
            layer: "DISK",
            text: [
                "run materialManagerDefine",
                "run damage_system/testgun"
            ].join("\n")
        });
        fileMap.set("bf1942/game/materialmanagerdefine.con", {
            relPath: "Bf1942/Game/materialManagerDefine.con",
            layer: "DISK",
            text: [
                "rem LightArmor",
                "MaterialManager.material 45",
                "MaterialManager.attGroup 45",
                "MaterialManager.defGroup 45",
                "rem TestBlaster",
                "MaterialManager.material 200",
                "MaterialManager.attGroup 200",
                "MaterialManager.defGroup 200",
                "MaterialManager.damage 35"
            ].join("\n")
        });
        fileMap.set("bf1942/game/damage_system/testgun.con", {
            relPath: "Bf1942/Game/damage_system/testgun.con",
            layer: "DISK",
            text: [
                "MaterialManager.attGroup 200",
                "MaterialManager.defGroup 45",
                "MaterialManager.damageMod 0.001",
                "MaterialManager.setEffectTemplate e_ExplSmall",
                "MaterialManager.attGroup 45",
                "MaterialManager.defGroup 45",
                "MaterialManager.damageMod 0"
            ].join("\n")
        });

        const parsed = materialMatrix.parseMaterialManagerVfs(fileMap);
        assert.equal(parsed.materials.length, 2);
        assert.equal(parsed.rules.length, 2);

        const html = materialMatrix.buildMaterialMatrixHtml(parsed, { modName: "GCMOD", initialMatId: 45 });
        assert.match(html, /Damage Dealt \(HP\)/);
        assert.match(html, /Damage Multiplier \(×\)/);
        assert.match(html, /hm-col-tilt/);
        assert.match(html, /detail-hdr/);
        const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Material Matrix HTML");

        const makeEl = (tag, id) => {
            const listeners = {};
            const attrs = {};
            const cls = new Set();
            return {
                tagName: String(tag || "div").toUpperCase(),
                id: id || "",
                className: "",
                textContent: "",
                value: "",
                checked: false,
                _innerHTML: "",
                get innerHTML() { return this._innerHTML; },
                set innerHTML(v) { this._innerHTML = String(v); this.children = []; },
                style: {},
                dataset: {},
                children: [],
                classList: {
                    add(...a) { a.forEach((x) => cls.add(x)); },
                    remove(...a) { a.forEach((x) => cls.delete(x)); },
                    toggle(x, f) { if (f === undefined) { cls.has(x) ? cls.delete(x) : cls.add(x); } else { f ? cls.add(x) : cls.delete(x); } },
                    contains(x) { return cls.has(x); }
                },
                setAttribute(k, v) { attrs[k] = String(v); },
                getAttribute(k) { return attrs[k] ?? null; },
                appendChild(c) { this.children.push(c); return c; },
                addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
                click() { (listeners.click || []).forEach((fn) => fn({ stopPropagation() {}, preventDefault() {} })); },
                querySelector() { return null; },
                querySelectorAll() { return []; },
                scrollIntoView() {}
            };
        };

        const tabExp = makeEl("button"); tabExp.setAttribute("data-tab", "explorer");
        const tabMat = makeEl("button"); tabMat.setAttribute("data-tab", "matrix");
        const ids = {
            "hdr-sub": makeEl("div", "hdr-sub"),
            "filter-bar": makeEl("div", "filter-bar"),
            "main-pane": makeEl("div", "main-pane"),
            "detail-pane": makeEl("aside", "detail-pane"),
            "btn-refresh": makeEl("button", "btn-refresh")
        };

        const sandbox = {
            console,
            Map, Set, Array, Object, Number, String, Boolean, Math, JSON, RegExp, Error, isFinite, parseInt, parseFloat,
            acquireVsCodeApi: () => ({ postMessage() {} }),
            window: { addEventListener() {} },
            document: {
                getElementById: (id) => ids[id] || null,
                createElement: (tag) => makeEl(tag),
                createTextNode: (t) => ({ nodeType: 3, textContent: t }),
                querySelectorAll: (sel) => (sel === "button[data-tab]" ? [tabExp, tabMat] : [])
            }
        };

        assert.doesNotThrow(() => vm.runInNewContext(scriptMatch[1], sandbox));
        assert.match(ids["hdr-sub"].textContent, /2 defined materials/);
        assert.equal(ids["detail-pane"].classList.contains("hidden"), false);

        assert.doesNotThrow(() => tabMat.click());
        assert.ok(ids["main-pane"].children.length >= 2);
    });
});

describe("audit_report webview HTML & scope/file-type filters", () => {
    const { prepareAuditViewData, buildAuditReportHtml, attachAuditReportPanel } = require("../../src/audit_report");

    it("renders scoped banner, file-type filter bar, and syntactically valid inline JS", () => {
        const sampleReport = {
            audit_kind: "full-mod",
            mod: "GCMod",
            source: "C:/mods/GCMod",
            mode: "all",
            scripts_scanned: 42,
            total_levels: 2,
            levels_with_issues: 1,
            total_errors: 1,
            total_warnings: 1,
            scope: {
                kind: "file",
                label: "landspeeder_m1.sm",
                detail: "2 finding(s) in scope · Full mod: 10 err, 20 warn",
                breadcrumbs: [
                    { label: "GCMod (Full Mod)", scope: null },
                    { label: "StandardMesh", scope: { kind: "folder", label: "StandardMesh", absPath: "C:/mods/GCMod/StandardMesh" } },
                    { label: "landspeeder_m1.sm", scope: { kind: "file", label: "landspeeder_m1.sm", absPath: "C:/mods/GCMod/StandardMesh/landspeeder_m1.sm" } }
                ]
            },
            results: [
                {
                    level: "StandardMesh",
                    archives: [],
                    errors: 1,
                    warnings: 1,
                    diagnostics: [
                        {
                            code: "UNDEFINED_COL_MATERIAL",
                            severity: "ERROR",
                            file: "StandardMesh/landspeeder_m1.sm",
                            line: 1,
                            message: "COL0 uses undefined material #802",
                            abs_path: "C:/mods/GCMod/StandardMesh/landspeeder_m1.sm"
                        },
                        {
                            code: "MISSING_TEMPLATE",
                            severity: "WARN",
                            file: "Objects/Vehicles/landspeeder/Objects.con",
                            line: 14,
                            message: "Template 'FooBar' not found",
                            abs_path: "C:/mods/GCMod/Objects/Vehicles/landspeeder/Objects.con"
                        },
                        {
                            code: "UNKNOWN_CON_STATEMENT",
                            severity: "INFO",
                            file: "Init.con",
                            line: 17,
                            message: "Unrecognized statement 'bf1942/levels/GC_Lok/sky'",
                            abs_path: "C:/mods/GCMod/bf1942/levels/GC_Lok/Init.con"
                        }
                    ]
                }
            ],
            overrides_count: 1,
            vanilla_overrides: [
                {
                    name: "Willy",
                    type: "PlayerControlObject",
                    action: "create",
                    mod_file: "[GCMOD]/objects/Vehicles/Land/Willy/Objects.con",
                    mod_line: 3,
                    mod_abs_path: "C:/mods/GCMod/objects/Vehicles/Land/Willy/Objects.con",
                    base_layer: "VANILLA",
                    base_file: "[VANILLA:Objects.rfa]/objects/Vehicles/Land/Willy/Objects.con",
                    base_line: 2,
                    base_rfa_path: "C:/BF1942/Mods/bf1942/Archives/Objects.rfa",
                    base_rfa_member: "objects/Vehicles/Land/Willy/Objects.con"
                }
            ]
        };

        const viewData = prepareAuditViewData(sampleReport);
        assert.equal(viewData.scope.kind, "file");
        assert.equal(viewData.scope.label, "landspeeder_m1.sm");
        assert.equal(viewData.scope.breadcrumbs.length, 3);
        assert.equal(viewData.totalInfos, 1);
        assert.equal(viewData.vanillaOverrides.length, 1);
        assert.equal(viewData.vanillaOverrides[0].name, "Willy");

        const html = buildAuditReportHtml(sampleReport);
        assert.match(html, /class="scope-breadcrumbs"/);
        assert.match(html, /class="stat-val stat-info">1<\/div>/);
        assert.match(html, /id="stat-card-overrides"/);
        assert.match(html, /id="overrides-section"/);
        assert.match(html, /sev-dots/);
        assert.match(html, /renderVanillaOverrides/);
        assert.match(html, /data-ci="0"[^>]*>GCMod \(Full Mod\)<\/button>/);
        assert.match(html, /data-ci="1"[^>]*>StandardMesh<\/button>/);
        assert.match(html, /class="crumb-current">landspeeder_m1\.sm<\/span>/);
        assert.match(html, /id="btn-clear-scope"/);
        assert.match(html, /id="ext-filter-row"/);
        assert.match(html, /Filter Problems/);
        assert.match(html, /&#8598; Show Files/);
        assert.match(html, /id="view-file"/);
        assert.match(html, /Material Explorer &#8599;/);
        assert.match(html, /Symbols Browser &#8599;/);
        assert.match(html, /Open \.sm mesh in 3D Studio/);

        const scriptMatch = html.match(/<script nonce="[a-f0-9]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch, "expected inline audit report <script>");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));

        // Regression test: VS Code freezes WebviewPanel objects; re-attaching in-place must never throw
        let disposedCount = 0;
        let _title = "";
        let _iconPath = null;
        let _html = "";
        let _options = null;
        const fakeWebview = Object.freeze({
            get html() { return _html; },
            set html(v) { _html = v; },
            get options() { return _options; },
            set options(v) { _options = v; },
            postMessage() {},
            onDidReceiveMessage() { return { dispose() { disposedCount++; } }; }
        });
        const frozenPanel = Object.freeze({
            get title() { return _title; },
            set title(v) { _title = v; },
            get iconPath() { return _iconPath; },
            set iconPath(v) { _iconPath = v; },
            get webview() { return fakeWebview; },
            onDidChangeViewState() { return { dispose() { disposedCount++; } }; }
        });
        const fakeVscode = { Uri: { file: (p) => ({ fsPath: p }) } };

        assert.doesNotThrow(() => attachAuditReportPanel(fakeVscode, frozenPanel, sampleReport, {}));
        assert.doesNotThrow(() => attachAuditReportPanel(fakeVscode, frozenPanel, sampleReport, {}));
        assert.equal(disposedCount, 2, "previous message + viewState disposables must be disposed on re-attach");
    });

    it("renders Up-to-Date and Out-of-Date freshness banners and handles live freshnessUpdate messages", () => {
        const vm = require("vm");
        const report = {
            audit_kind: "full-mod",
            mod: "GCMod",
            source: "C:/mods/GCMod",
            mode: "all",
            total_errors: 0,
            total_warnings: 0,
            freshness: {
                isStale: true,
                changedCount: 2,
                samplePaths: ["objects/Vehicles/Air/alpha/Objects.con", "+ animations/AnimationsTL-21.con"],
                savedAt: Date.now()
            },
            results: []
        };
        const html = buildAuditReportHtml(report);
        assert.match(html, /id="freshness-pill"/);
        assert.match(html, /id="stale-banner-host"/);
        assert.match(html, /id="btn-revalidate"/);

        const scriptMatch = html.match(/<script nonce="[a-f0-9]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch);
        const posted = [];
        const winListeners = {};
        const els = {};
        const makeEl = (id) => ({
            id, innerHTML: "", textContent: "", className: "", scrollTop: 0, clientHeight: 500, open: true,
            classList: { toggle() {} },
            setAttribute() {},
            getAttribute() { return null; },
            addEventListener() {},
            querySelectorAll() { return []; }
        });
        for (const id of [
            "report-scroll", "results-root", "search", "btn-revalidate", "btn-problems",
            "btn-clear-problems", "btn-expand", "btn-collapse", "btn-md", "dep-section",
            "ext-filter-row", "code-filter-section", "cnt-err", "cnt-warn", "cnt-info",
            "freshness-pill", "stale-banner-host"
        ]) {
            els[id] = makeEl(id);
        }
        const sandbox = {
            console, Map, Set, Array, Object, Number, String, Boolean, Math, JSON, Date, setTimeout, clearTimeout,
            requestAnimationFrame: (fn) => fn(),
            acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m), getState: () => null, setState() {} }),
            window: { addEventListener: (ev, fn) => { (winListeners[ev] ||= []).push(fn); } },
            document: {
                visibilityState: "visible",
                addEventListener() {},
                getElementById: (id) => els[id] || null,
                querySelectorAll: () => []
            }
        };
        vm.runInNewContext(scriptMatch[1], sandbox);
        assert.match(els["freshness-pill"].innerHTML, /Out of date \(2\)/);
        assert.match(els["stale-banner-host"].innerHTML, /Re-validate Mod/);
        assert.match(els["stale-banner-host"].innerHTML, /AnimationsTL-21\.con/);

        // Simulate live push when Re-validate finishes
        for (const fn of (winListeners.message || [])) {
            fn({ data: { type: "freshnessUpdate", freshness: { isStale: false, changedCount: 0, samplePaths: [], savedAt: Date.now() } } });
        }
        assert.match(els["freshness-pill"].innerHTML, /Up to date/);
        assert.equal(els["stale-banner-host"].innerHTML, "");
    });
});

describe("audit_snapshot.js — Mod Fingerprint, Diff & Disk Persistence", () => {
    const {
        isIgnoredModWatchPath,
        buildSnapshotKey,
        computeModFingerprint,
        computeValidatorFingerprint,
        diffModFingerprints,
        saveAuditSnapshot,
        loadAuditSnapshot,
        deleteAuditSnapshot
    } = require("../../src/audit_snapshot");

    it("ignores non-mod VCS/build/log paths and tracks all mod asset types", () => {
        assert.equal(isIgnoredModWatchPath(".git/index.lock"), true);
        assert.equal(isIgnoredModWatchPath("build/GCMod.rfa"), true);
        assert.equal(isIgnoredModWatchPath("Logs/debug.log"), true);
        assert.equal(isIgnoredModWatchPath("objects/foo.con.bak"), true);
        assert.equal(isIgnoredModWatchPath("objects/Vehicles/Air/alpha/Objects.con"), false);
        assert.equal(isIgnoredModWatchPath("animations/AnimationsTL-21.con"), false);
        assert.equal(isIgnoredModWatchPath("standardmesh/landspeeder_m1.sm"), false);
    });

    it("detects edits, additions, and deletions across restarts and persists snapshots cleanly", () => {
        const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-snap-"));
        try {
            const modRoot = path.join(tmpBase, "mod");
            const snapDir = path.join(tmpBase, "snapshots");
            fs.mkdirSync(path.join(modRoot, "objects"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, "animations"), { recursive: true });
            fs.mkdirSync(path.join(modRoot, ".git"), { recursive: true });
            fs.writeFileSync(path.join(modRoot, "objects", "Objects.con"), "ObjectTemplate.create SimpleObject Foo\n");
            fs.writeFileSync(path.join(modRoot, "animations", "Anim.con"), "rem anim\n");
            fs.writeFileSync(path.join(modRoot, ".git", "HEAD"), "ref: refs/heads/main\n");

            const keyObj = buildSnapshotKey({ modName: "GCMod", modRoot });
            const fp1 = computeModFingerprint({ modName: "GCMod", modRoot });
            assert.equal(fp1.fileCount, 2, "must ignore .git/ files and count both objects/ and animations/");

            const vfp1 = computeValidatorFingerprint(path.resolve(__dirname, "..", ".."));
            assert.ok(vfp1 && vfp1.length === 16, "Validator fingerprint must be a 16-char hex digest");

            const samplePayload = { ok: true, audit_kind: "full-mod", mod: "GCMod", results: [] };
            assert.equal(saveAuditSnapshot(snapDir, keyObj, samplePayload, fp1, vfp1), true);

            const loaded = loadAuditSnapshot(snapDir, keyObj);
            assert.ok(loaded);
            assert.equal(loaded.payload.mod, "GCMod");
            assert.equal(loaded.validatorFingerprint, vfp1);
            assert.equal(diffModFingerprints(loaded.fingerprint, computeModFingerprint({ modName: "GCMod", modRoot })).isStale, false);

            // Editing any bundled validator/schema file must produce a different validator fingerprint
            const fakeExt = path.join(tmpBase, "fake-ext");
            fs.mkdirSync(path.join(fakeExt, "data"), { recursive: true });
            fs.writeFileSync(path.join(fakeExt, "data", "ssc-docs.json"), '{"v":1}');
            const fv1 = computeValidatorFingerprint(fakeExt);
            fs.writeFileSync(path.join(fakeExt, "data", "ssc-docs.json"), '{"v":2}');
            const fv2 = computeValidatorFingerprint(fakeExt);
            assert.notEqual(fv1, fv2, "Changing data/ssc-docs.json must invalidate validatorFingerprint");

            // Modify, add, and delete files — also touch .git/HEAD (must be ignored)
            fs.writeFileSync(path.join(modRoot, ".git", "HEAD"), "ref: refs/heads/dev\n");
            fs.writeFileSync(path.join(modRoot, "objects", "Objects.con"), "ObjectTemplate.create SimpleObject FooBarBaz\n");
            fs.writeFileSync(path.join(modRoot, "animations", "NewAnim.baf"), "binary");
            fs.unlinkSync(path.join(modRoot, "animations", "Anim.con"));

            const diff = diffModFingerprints(loaded.fingerprint, computeModFingerprint({ modName: "GCMod", modRoot }));
            assert.equal(diff.isStale, true);
            assert.equal(diff.modified.length, 1);
            assert.equal(diff.added.length, 1);
            assert.equal(diff.deleted.length, 1);
            assert.equal(diff.changedCount, 3);

            assert.equal(deleteAuditSnapshot(snapDir, keyObj), true);
            assert.equal(loadAuditSnapshot(snapDir, keyObj), null);
        } finally {
            fs.rmSync(tmpBase, { recursive: true, force: true });
        }
    });
});

describe("vfs_integration.js — Material ID Hover Token Parser", () => {
    const { parseMaterialIdHoverToken } = require("../../src/vfs_integration");

    it("detects numeric material IDs on ObjectTemplate, MaterialManager, and SoldierSound lines", () => {
        const hit1 = parseMaterialIdHoverToken("ObjectTemplate.setMaterial 45", 28);
        assert.deepEqual(hit1, { matId: 45, start: 27, end: 29, role: "Object / Projectile Material" });

        const hit2 = parseMaterialIdHoverToken("ObjectTemplate.material2 709", 26);
        assert.equal(hit2.matId, 709);
        assert.equal(hit2.role, "Splash Damage Material");

        const hit3 = parseMaterialIdHoverToken("MaterialManager.attGroup 10", 26);
        assert.equal(hit3.matId, 10);
        assert.equal(hit3.role, "Attacker Group ID");

        const hit4 = parseMaterialIdHoverToken("MaterialManager.setCell 52 1.5 e_ExplSmall", 25);
        assert.equal(hit4.matId, 52);
        assert.equal(hit4.role, "Defender Group ID");

        const hit5 = parseMaterialIdHoverToken("SoldierSound.addMaterialToSound 12 Grass", 33);
        assert.equal(hit5.matId, 12);
        assert.equal(hit5.role, "Footstep Sound Material");

        // Cursor outside number or on comment must return null
        assert.equal(parseMaterialIdHoverToken("ObjectTemplate.setMaterial 45", 5), null);
        assert.equal(parseMaterialIdHoverToken("rem ObjectTemplate.setMaterial 45", 32), null);
        assert.equal(parseMaterialIdHoverToken("MaterialManager.setCell 52 1.5", 29), null);
    });
});

describe("vfs_integration.js — Local Folder Symbols Overlay (Unreferenced Entities)", () => {
    const { buildLocalFolderSymbolsOverlay } = require("../../src/vfs_integration");

    it("parses active + sibling .con files into a non-mutating overlay for 3D Assembly", () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-overlay-"));
        try {
            const objPath = path.join(tmpDir, "objects.con");
            const geoPath = path.join(tmpDir, "geometries.con");
            const objText = [
                "ObjectTemplate.create PlayercontrolObject Alaris_FuelTank",
                "ObjectTemplate.addTemplate Alaris_FuelTank_complex",
                "ObjectTemplate.create Bundle Alaris_FuelTank_complex",
                "ObjectTemplate.geometry Alaris_FuelTank_m",
                "ObjectTemplate.addTemplate daiondeflector",
                "ObjectTemplate.setPosition 47.53/20.83/-102.07",
                "ObjectTemplate.setRotation 0.0/90.0/0.0",
                "ObjectTemplate.create Bundle daiondeflector",
                "ObjectTemplate.geometry iondeflector_m"
            ].join("\n");
            const geoText = [
                "GeometryTemplate.create StandardMesh Alaris_FuelTank_m",
                "GeometryTemplate.file Alaris_FuelTank",
                "GeometryTemplate.create StandardMesh iondeflector_m",
                "GeometryTemplate.file iondeflector"
            ].join("\n");
            fs.writeFileSync(objPath, objText, "utf8");
            fs.writeFileSync(geoPath, geoText, "utf8");

            const baseSymbols = { object_templates: {}, geometry_templates: {}, rfa_table: [] };
            const fakeDoc = { uri: { scheme: "file", fsPath: objPath }, getText: () => objText };
            const overlaid = buildLocalFolderSymbolsOverlay(fakeDoc, baseSymbols);

            assert.equal(Object.keys(baseSymbols.object_templates).length, 0, "baseSymbols must not be mutated");
            assert.ok(overlaid.object_templates.alaris_fueltank);
            assert.equal(overlaid.object_templates.alaris_fueltank.t, "PlayercontrolObject");
            const complex = overlaid.object_templates.alaris_fueltank_complex;
            assert.ok(complex);
            assert.deepEqual(complex.g, ["alaris_fueltank_m"]);
            assert.equal(complex.c[0][0], "daiondeflector");
            assert.deepEqual(complex.c[0][2], [47.53, 20.83, -102.07]);
            assert.deepEqual(complex.c[0][3], [0, 90, 0]);
            assert.deepEqual(overlaid.geometry_templates.alaris_fueltank_m.m, ["Alaris_FuelTank"]);
            assert.deepEqual(overlaid.geometry_templates.iondeflector_m.m, ["iondeflector"]);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe("vfs_integration.js — RFA Virtual Breadcrumbs & Directory Listing", () => {
    const {
        buildRfaUriComponents,
        parseRfaUriPath,
        parseRfaUri,
        listRfaDirectoryFromMembers
    } = require("../../src/vfs_integration");

    it("parses bf1942-rfa:// paths and resolves sibling breadcrumb URIs even without query strings", () => {
        const fakeRfa = path.join("C:", "Games", "BF1942", "Mods", "bf1942", "Archives", "Objects.rfa");
        const built = buildRfaUriComponents(fakeRfa, "objects/vehicles/land/willy/Objects.con", "BF1942");

        const pFile = parseRfaUriPath(built.path);
        assert.equal(pFile.layer, "BF1942");
        assert.equal(pFile.rfaBase, "Objects.rfa");
        assert.equal(pFile.memberPath, "objects/vehicles/land/willy/Objects.con");

        const pDir = parseRfaUriPath("/BF1942/Objects.rfa/objects/vehicles/land/willy");
        assert.equal(pDir.memberPath, "objects/vehicles/land/willy");

        // Breadcrumb sibling URI with NO query string
        const siblingNoQuery = parseRfaUri({
            scheme: "bf1942-rfa",
            path: "/BF1942/Objects.rfa/objects/vehicles/land/willy/Physics.con",
            query: ""
        });
        assert.ok(siblingNoQuery);
        assert.equal(siblingNoQuery.rfaPath, path.resolve(fakeRfa));
        assert.equal(siblingNoQuery.rfaMember, "objects/vehicles/land/willy/Physics.con");

        // Breadcrumb sibling URI carrying parent's STALE query string must prefer uri.path's member
        const siblingStaleQuery = parseRfaUri({
            scheme: "bf1942-rfa",
            path: "/BF1942/Objects.rfa/objects/vehicles/land/willy/Geometries.con",
            query: built.query
        });
        assert.ok(siblingStaleQuery);
        assert.equal(siblingStaleQuery.rfaMember, "objects/vehicles/land/willy/Geometries.con");
    });

    it("lists immediate child directories and files from an RFA member index (dirs first)", () => {
        const members = new Map([
            ["objects/vehicles/land/willy/objects.con", "Objects/Vehicles/Land/Willy/Objects.con"],
            ["objects/vehicles/land/willy/physics.con", "Objects/Vehicles/Land/Willy/Physics.con"],
            ["objects/vehicles/land/willy/ai/objects.con", "Objects/Vehicles/Land/Willy/AI/Objects.con"],
            ["objects/vehicles/land/willy/sounds/engine.ssc", "Objects/Vehicles/Land/Willy/Sounds/Engine.ssc"],
            ["objects/vehicles/land/kubelwagen/objects.con", "Objects/Vehicles/Land/Kubelwagen/Objects.con"]
        ]);

        const willyDir = listRfaDirectoryFromMembers(members, "objects/vehicles/land/willy");
        assert.deepEqual(willyDir, [
            ["AI", true],
            ["Sounds", true],
            ["Objects.con", false],
            ["Physics.con", false]
        ]);

        const landDir = listRfaDirectoryFromMembers(members, "Objects/Vehicles/Land");
        assert.deepEqual(landDir, [
            ["Kubelwagen", true],
            ["Willy", true]
        ]);

        const rootDir = listRfaDirectoryFromMembers(members, "");
        assert.deepEqual(rootDir, [["Objects", true]]);
    });
});

describe("audit_report.js & material_matrix.js — Level Selector, Default Collapse & 45deg Headers", () => {
    const { buildAuditReportHtml } = require("../../src/audit_report");

    it("renders Audit Report with Levels & Areas selector, Vanilla/Non-Vanilla presets, and default-collapsed cards", () => {
        const html = buildAuditReportHtml({
            mod: "bf1942",
            source: "Mods/bf1942",
            auditKind: "mod",
            mode: "all",
            total_errors: 2,
            total_warnings: 2,
            levels_scanned: 2,
            results: [
                {
                    level: "Level: El_Alamein",
                    errors: 1,
                    warnings: 1,
                    diagnostics: [
                        { code: "MISSING_TEMPLATE", severity: "ERROR", file: "Init.con", line: 10, message: "missing" },
                        { code: "UNKNOWN_CLASS_METHOD", severity: "WARN", file: "Init.con", line: 77, message: "typo" }
                    ]
                },
                {
                    level: "Level: Dukla_Pass",
                    errors: 1,
                    warnings: 1,
                    diagnostics: [
                        { code: "UNRESOLVED_RUN", severity: "ERROR", file: "Init.con", line: 5, message: "missing" },
                        { code: "RS_TEXTURE_PARENT_TRAVERSAL", severity: "WARN", file: "FH_Bunker_4_m1.rs", line: 6, message: "dot trunc" }
                    ]
                }
            ]
        });

        assert.match(html, /id="level-filter-section"/);
        assert.match(html, /VANILLA_BF1942_LEVELS/);
        assert.match(html, /data-preset="vanilla"/);
        assert.match(html, /data-preset="custom"/);
        assert.match(html, /const openAttr = isSingleFileScope \? " open" : ""/);
        assert.match(html, /const autoOpenSub = isSingleFileScope/);
        assert.match(html, /id="stat-val-err"/);
        assert.match(html, /function updateSummaryStats/);

        // Inline script must parse cleanly with zero syntax errors
        const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Audit Report HTML");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));
    });

    it("renders Material Matrix rotated 45deg headers on a single sticky thead without opaque neighbor occlusion", () => {
        const html = materialMatrix.buildMaterialMatrixHtml({ materials: [], rules: [], colUses: {} }, { modName: "bf1942" });
        assert.match(html, /table\.hm thead\s*\{[\s\S]*?position:\s*sticky;/);
        assert.match(html, /table\.hm th\.hm-col\s*\{[\s\S]*?background:\s*transparent;/);
    });
});

describe("usages_panel.js — Find Template Usages Webview", () => {
    const { buildUsagesWebviewHtml, formatUsagesMarkdownReport } = require("../../src/usages_panel");

    it("renders interactive Find Usages HTML with valid inline JS and Markdown export", () => {
        const sample = {
            ok: true,
            template: "Willy",
            mod: "bf1942",
            total_hits: 3,
            levels_scanned: 21,
            levels_matched: 2,
            mod_hits: [
                { file: "objects/vehicles/land/willy/objects.con", line: 1, role: "create", snippet: "ObjectTemplate.create PlayerControlObject Willy", rfa_path: "C:\\Objects.rfa", rfa_member: "objects/vehicles/land/willy/objects.con" }
            ],
            level_hits: [
                {
                    level: "El_Alamein",
                    count: 1,
                    hits: [
                        { file: "conquest/objectspawntemplates.con", line: 12, role: "spawn", snippet: "ObjectTemplate.setObjectTemplate 2 Willy", rfa_path: "C:\\El_Alamein.rfa", rfa_member: "conquest/objectspawntemplates.con" }
                    ]
                },
                {
                    level: "Dukla_Pass",
                    count: 1,
                    hits: [
                        { file: "conquest/objectspawntemplates.con", line: 9, role: "spawn", snippet: "ObjectTemplate.setObjectTemplate 2 Willy", rfa_path: "C:\\Dukla_Pass.rfa", rfa_member: "conquest/objectspawntemplates.con" }
                    ]
                }
            ]
        };

        const html = buildUsagesWebviewHtml(sample);
        assert.match(html, /Template Usages &mdash; <code>Willy<\/code>/);
        assert.match(html, /id="role-bar"/);
        assert.match(html, /id="scope-bar"/);
        assert.match(html, /id="tpl-lookup-form"/);
        assert.match(html, /VANILLA_BF1942_LEVELS/);

        const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Usages webview HTML");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));

        const md = formatUsagesMarkdownReport(sample);
        assert.match(md, /# BF1942 Template Usages — `Willy`/);
        assert.match(md, /## Level: El_Alamein \(1\)/);
        assert.match(md, /\*\*\[spawn\]\*\*/);
    });
});

describe("vfs_integration.js — Unified Diagnostic Layer Deduplication", () => {
    const vfs = require("../../src/vfs_integration");

    it("normalizes canonical diagnostic keys across file:// casing and bf1942-rfa:// URI variants", () => {
        const rfaPath = "C:\\Games\\EA Games\\Battlefield 1942\\Mods\\bf1942\\Archives\\bf1942\\levels\\Battle_of_Britain.rfa";
        const member = "Bf1942/Levels/Battle_of_Britain/Objects/Willy/Objects.con";
        const stdParts = vfs.buildRfaUriComponents(rfaPath, member, "LEVEL");
        const stdUri = Object.assign({ toString: () => `${stdParts.scheme}:${stdParts.path}?${stdParts.query}` }, stdParts);
        // Breadcrumb-style URI with no query string and different member casing
        const crumbUri = {
            scheme: vfs.RFA_URI_SCHEME,
            path: "/LEVEL/Battle_of_Britain.rfa/bf1942/levels/battle_of_britain/objects/willy/objects.con",
            query: "",
            toString: () => "bf1942-rfa:/LEVEL/Battle_of_Britain.rfa/bf1942/levels/battle_of_britain/objects/willy/objects.con"
        };
        assert.equal(vfs.getCanonicalDiagnosticKey(stdUri), vfs.getCanonicalDiagnosticKey(crumbUri));

        const fUpper = { scheme: "file", fsPath: "C:\\Mods\\GCMod\\Objects\\Willy\\Objects.con", toString: () => "file:///C:/Mods/GCMod/Objects/Willy/Objects.con" };
        const fLower = { scheme: "file", fsPath: "c:\\mods\\gcmod\\objects\\willy\\objects.con", toString: () => "file:///c%3A/mods/gcmod/objects/willy/objects.con" };
        assert.equal(vfs.getCanonicalDiagnosticKey(fUpper), vfs.getCanonicalDiagnosticKey(fLower));
    });

    it("merges audit and live layers without ever duplicating a canonical file and rebinds open RFA tab URIs", () => {
        const rfaPath = "C:\\Games\\EA Games\\Battlefield 1942\\Mods\\bf1942\\Archives\\bf1942\\levels\\Battle_of_Britain.rfa";
        const member = "Bf1942/Levels/Battle_of_Britain/Objects/Willy/Objects.con";
        const parts = vfs.buildRfaUriComponents(rfaPath, member, "LEVEL");
        const auditUri = Object.assign({ toString: () => `${parts.scheme}:${parts.path}?${parts.query}` }, parts);
        const openTabUri = {
            scheme: vfs.RFA_URI_SCHEME,
            path: "/LEVEL/Battle_of_Britain.rfa/Bf1942/Levels/Battle_of_Britain/Objects/Willy/Objects.con",
            query: "",
            toString: () => "bf1942-rfa:/LEVEL/Battle_of_Britain.rfa/Bf1942/Levels/Battle_of_Britain/Objects/Willy/Objects.con"
        };
        const otherFileUri = { scheme: "file", fsPath: "C:\\Mods\\GCMod\\Init.con", toString: () => "file:///c%3A/Mods/GCMod/Init.con" };

        const willyKey = vfs.getCanonicalDiagnosticKey(auditUri);
        const otherKey = vfs.getCanonicalDiagnosticKey(otherFileUri);

        const auditByKey = new Map([
            [willyKey, { uri: auditUri, list: [{ source: "BF1942 Audit", code: "LEVEL_TEMPLATE_OVERRIDE", message: "override" }] }]
        ]);
        const liveByKey = new Map([
            [willyKey, { uri: openTabUri, list: [{ source: "BF1942", code: "LEVEL_TEMPLATE_OVERRIDE", message: "override" }] }],
            [otherKey, { uri: otherFileUri, list: [{ source: "BF1942", code: "UNRESOLVED_RUN", message: "missing" }] }]
        ]);
        const openRfaMap = new Map([[willyKey, openTabUri]]);

        const merged = vfs.mergeDiagnosticLayers(auditByKey, liveByKey, openRfaMap);
        assert.equal(merged.length, 2);

        const willyEntry = merged.find(([u]) => vfs.getCanonicalDiagnosticKey(u) === willyKey);
        assert.ok(willyEntry);
        assert.equal(willyEntry[0], openTabUri, "Audit diagnostics should rebind to the exact open tab URI");
        assert.equal(willyEntry[1].length, 1, "Same file must never contain both Audit and Live duplicates");
        assert.equal(willyEntry[1][0].source, "BF1942 Audit");

        // Deleting saved file from audit layer allows fresh live diagnostics to take over cleanly
        auditByKey.delete(willyKey);
        const afterSave = vfs.mergeDiagnosticLayers(auditByKey, liveByKey, openRfaMap);
        const willyLive = afterSave.find(([u]) => vfs.getCanonicalDiagnosticKey(u) === willyKey);
        assert.equal(willyLive[1].length, 1);
        assert.equal(willyLive[1][0].source, "BF1942");
    });
});

describe("symbols_browser.js — Multi-Layer Symbol Search Results", () => {
    const { prepareSymbolsViewData, buildSymbolsBrowserHtml } = require("../../src/symbols_browser");

    it("emits one row per distinct layer for overridden symbols while deduplicating same-layer blocks", () => {
        const mockSymbols = {
            rfa_table: [
                "C:\\Games\\BF1942\\Mods\\bf1942\\Archives\\bf1942\\levels\\Battle_of_Britain.rfa",
                "C:\\Games\\BF1942\\Mods\\bf1942\\Archives\\Objects.rfa"
            ],
            object_templates: {
                willy: {
                    n: "Willy",
                    t: "PlayerControlObject",
                    l: [
                        ["LEVEL", 4, "create", "", 0, "Bf1942/Levels/Battle_of_Britain/Objects/Willy/Objects.con"],
                        ["BF1942", 12, "active", "", 1, "Objects/Vehicles/Land/Willy/Physics.con"],
                        ["BF1942", 4, "create", "", 1, "Objects/Vehicles/Land/Willy/Objects.con"]
                    ],
                    r: [],
                    c: [["lodwilly", "addTemplate"]]
                },
                sherman: {
                    n: "Sherman",
                    t: "PlayerControlObject",
                    l: [
                        ["BF1942", 4, "create", "", 1, "Objects/Vehicles/Land/Sherman/Objects.con"]
                    ],
                    r: [],
                    c: []
                }
            }
        };

        const view = prepareSymbolsViewData(mockSymbols, { mod: "bf1942", levelName: "Battle_of_Britain" });
        assert.equal(view.overrideCount, 1, "overrideCount should count distinct overridden symbols");
        const willyRows = view.items.filter((it) => it.id === "willy");
        assert.equal(willyRows.length, 2, "Both LEVEL and BF1942 definitions should appear in search results");
        assert.equal(willyRows[0].ly, "LEVEL");
        assert.equal(willyRows[0].ov, 1);
        assert.equal(willyRows[0].sh, 0);
        assert.equal(willyRows[1].ly, "BF1942");
        assert.equal(willyRows[1].ov, 1);
        assert.equal(willyRows[1].sh, 1);
        assert.equal(willyRows[1].by, "LEVEL");
        assert.equal(willyRows[1].ln, 4, "Within the same layer, 'create' should be preferred over 'active'");
        assert.match(willyRows[1].p, /Objects\/Vehicles\/Land\/Willy\/Objects\.con/i);

        const html = buildSymbolsBrowserHtml(view);
        const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Symbols Browser HTML");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));
    });
});

describe("vfs_integration.js — Mod Selector Pinning & RunCheck Target Guard", () => {
    const vfs = require("../../src/vfs_integration");

    it("protects pinned unpacked mod/level from .rfa tabs while allowing packed .rfa tabs to switch between installed mods", () => {
        assert.equal(vfs.shouldRfaTabSwitchContext(null, "bf1942"), true);
        assert.equal(vfs.shouldRfaTabSwitchContext({ mode: "mod-root", modRoot: "C:\\GC\\src", modName: "GCMOD" }, "bf1942"), false);
        assert.equal(vfs.shouldRfaTabSwitchContext({ mode: "mod-root", modRoot: "C:\\GC\\src", modName: "GCMOD" }, "GCMOD"), false);
        assert.equal(vfs.shouldRfaTabSwitchContext({ mode: "level", levelDir: "C:\\GC\\src\\bf1942\\levels\\GC_Lok" }, "bf1942"), false);
        assert.equal(vfs.shouldRfaTabSwitchContext({ mode: "installed-mod", modName: "bfheroes" }, "bf1942"), true);
        assert.equal(vfs.shouldRfaTabSwitchContext({ mode: "installed-mod", modName: "GCMOD" }, "gcmod"), true);
    });

    it("deduplicates and LRU-prunes recent unpacked mod folders", () => {
        const list = vfs.pruneRecentModRoots([
            { modRoot: "C:\\Mods\\A\\src", modName: "ModA", ts: 100 },
            { modRoot: "c:\\mods\\a\\src", modName: "ModA", ts: 300 },
            { modRoot: "C:\\Mods\\B\\src", modName: "ModB", ts: 200 },
            { modRoot: "C:\\Mods\\C\\src", modName: "ModC", ts: 50 }
        ], 2);
        assert.equal(list.length, 2);
        assert.equal(list[0].modName, "ModA");
        assert.equal(list[0].ts, 300);
        assert.equal(list[1].modName, "ModB");
    });

    it("detects explicit runCheck targets so mod switches never fall back to active .rfa editor", () => {
        assert.equal(vfs.hasExplicitRunCheckTarget({}), false);
        assert.equal(vfs.hasExplicitRunCheckTarget({ silent: true }), false);
        assert.equal(vfs.hasExplicitRunCheckTarget({ modRootPath: "C:\\GC\\src", modName: "GCMOD" }), true);
        assert.equal(vfs.hasExplicitRunCheckTarget({ forceSymbolsMod: "GCMOD" }), true);
        assert.equal(vfs.hasExplicitRunCheckTarget({ levelDir: "C:\\GC\\levels\\GC_Lok" }), true);
        assert.equal(vfs.hasExplicitRunCheckTarget({ levelName: "Battle_of_Britain" }), true);
        assert.equal(vfs.hasExplicitRunCheckTarget({ levelRfaPath: "C:\\Battle_of_Britain.rfa" }), true);
    });

    it("normalizes symbols keys identically across casing variations", () => {
        const k1 = vfs.buildNormalizedSymbolsKey({ modName: "BF1942", levelName: "Battle_of_Britain" });
        const k2 = vfs.buildNormalizedSymbolsKey({ modName: "bf1942", levelName: "battle_of_britain" });
        assert.equal(k1, k2);
        const m1 = vfs.buildNormalizedSymbolsKey({ modRoot: "C:\\Git\\GC\\src", modName: "GCMOD" });
        const m2 = vfs.buildNormalizedSymbolsKey({ modRoot: "c:\\git\\gc\\src", modName: "gcmod" });
        assert.equal(m1, m2);
    });

    it("scales memory cache limits by system RAM and enforces byte-budgeted LRU eviction", () => {
        const GiB = 1024 * 1024 * 1024;
        const MiB = 1024 * 1024;
        const low = vfs.computeMemoryCacheLimits(4 * GiB);
        const med = vfs.computeMemoryCacheLimits(8 * GiB);
        const high = vfs.computeMemoryCacheLimits(16 * GiB);
        assert.equal(low.tier, "low");
        assert.equal(low.maxSymbolsEntries, 3);
        assert.equal(low.maxAuditEntries, 1);
        assert.equal(low.maxAuditBytes, 6 * MiB);

        assert.equal(med.tier, "medium");
        assert.equal(med.maxSymbolsEntries, 5);
        assert.equal(med.maxAuditEntries, 2);
        assert.equal(med.maxAuditBytes, 10 * MiB);

        assert.equal(high.tier, "high");
        assert.equal(high.maxSymbolsEntries, 10);
        assert.equal(high.maxAuditEntries, 4);
        assert.equal(high.maxAuditBytes, 20 * MiB);

        // Byte-budgeted LRU: multiple small snapshots stay hot; oversized snapshot is skipped without wiping cache
        const cache = new Map();
        assert.equal(vfs.putByteBudgetedLru(cache, "bf1942", { byteSize: 3 * MiB }, 4, 10 * MiB), true);
        assert.equal(vfs.putByteBudgetedLru(cache, "gcmod", { byteSize: 4 * MiB }, 4, 10 * MiB), true);
        assert.equal(vfs.putByteBudgetedLru(cache, "bfheroes", { byteSize: 2 * MiB }, 4, 10 * MiB), true);
        assert.deepEqual(Array.from(cache.keys()), ["bf1942", "gcmod", "bfheroes"]);

        // Giant outlier (24 MiB > 10 MiB budget) must not be pinned in RAM and must leave existing small mods intact
        assert.equal(vfs.putByteBudgetedLru(cache, "interstate", { byteSize: 24 * MiB }, 4, 10 * MiB), false);
        assert.deepEqual(Array.from(cache.keys()), ["bf1942", "gcmod", "bfheroes"]);

        // Adding another 4 MiB mod evicts oldest ("bf1942") to stay within 10 MiB budget (4 + 2 + 4 = 10 MiB)
        assert.equal(vfs.putByteBudgetedLru(cache, "fh", { byteSize: 4 * MiB }, 4, 10 * MiB), true);
        assert.deepEqual(Array.from(cache.keys()), ["gcmod", "bfheroes", "fh"]);

        // loadAuditSnapshot attaches non-enumerable _rawBytes matching persisted file size
        const { buildSnapshotKey, saveAuditSnapshot, loadAuditSnapshot } = require("../../src/audit_snapshot");
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-snap-bytes-"));
        try {
            const keyObj = buildSnapshotKey({ modName: "bf1942", gameInstallPath: "C:\\BF1942" });
            saveAuditSnapshot(tmpDir, keyObj, { results: [] }, { files: {} }, "abc123");
            const loaded = loadAuditSnapshot(tmpDir, keyObj);
            assert.ok(loaded && loaded._rawBytes > 20);
            assert.equal(Object.prototype.propertyIsEnumerable.call(loaded, "_rawBytes"), false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe("sidebar_toolbar.js & Walkthrough Manifest Integrity", () => {
    const toolbar = require("../../src/sidebar_toolbar");

    it("renders compact always-visible Sidebar Toolbar HTML with valid inline JS and live state transitions", () => {
        const html = toolbar.buildSidebarToolbarHtml({
            modName: "GCMOD",
            isUnpacked: true,
            modeLabel: "Unpacked",
            isConfigured: true,
            hasAudit: true,
            isStale: true,
            staleCount: 3,
            auditErrors: 2,
            auditWarnings: 15
        });
        assert.match(html, /Content-Security-Policy/);
        assert.match(html, /data-cmd="bf1942\.selectMod"/);
        assert.match(html, /data-cmd="bf1942\.validateMod"/);
        assert.match(html, /data-cmd="bf1942\.openAuditReport"/);
        assert.match(html, /data-cmd="bf1942\.browseSymbols"/);
        assert.match(html, /data-cmd="bf1942\.openMaterialMatrix"/);
        assert.match(html, /data-cmd="bf1942\.configurePaths"/);
        assert.match(html, /data-cmd="bf1942\.openWalkthrough"/);

        const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Sidebar Toolbar HTML");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));

        // Execute inline script in sandbox to verify live state updates
        const posted = [];
        const winListeners = {};
        const els = {};
        const makeEl = (id) => ({
            id, textContent: "", className: "", title: "",
            attrs: {},
            classList: {
                _set: new Set(),
                add(...xs) { xs.forEach((x) => this._set.add(x)); },
                remove(...xs) { xs.forEach((x) => this._set.delete(x)); },
                contains(x) { return this._set.has(x); }
            },
            setAttribute(k, v) { this.attrs[k] = String(v); },
            getAttribute(k) { return this.attrs[k] || null; }
        });
        for (const id of ["mod-name", "mod-tag", "btn-mod", "btn-status", "status-txt", "btn-validate", "btn-audit"]) {
            els[id] = makeEl(id);
        }
        const sandbox = {
            Number, String, Boolean, Object, Array,
            acquireVsCodeApi: () => ({ postMessage: (m) => posted.push(m) }),
            document: {
                addEventListener() {},
                getElementById: (id) => els[id] || null
            },
            window: {
                addEventListener: (ev, fn) => { (winListeners[ev] ||= []).push(fn); }
            }
        };
        vm.runInNewContext(scriptMatch[1], sandbox);
        assert.equal(els["mod-name"].textContent, "GCMOD");
        assert.equal(els["mod-tag"].textContent, "Unpacked");
        assert.equal(els["status-txt"].textContent, "Stale (3)");
        assert.equal(els["btn-validate"].classList.contains("stale-hi"), true);

        // Push clean up-to-date audit state
        for (const fn of (winListeners.message || [])) {
            fn({ data: { type: "state", state: { modName: "bf1942", isUnpacked: false, isConfigured: true, hasAudit: true, isStale: false, auditErrors: 0, auditWarnings: 0 } } });
        }
        assert.equal(els["mod-name"].textContent, "bf1942");
        assert.equal(els["mod-tag"].textContent, "Installed");
        assert.equal(els["status-txt"].textContent, "Clean");
        assert.equal(els["btn-status"].attrs["data-cmd"], "bf1942.openAuditReport");
    });

    it("declares bf1942.toolbar above modExplorer and valid walkthrough markdown files in package.json", () => {
        const repoRoot = path.resolve(__dirname, "..", "..");
        const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
        const explorerViews = pkg.contributes.views["bf1942-explorer"];
        assert.equal(explorerViews[0].id, "bf1942.toolbar");
        assert.equal(explorerViews[0].type, "webview");
        assert.equal(explorerViews[1].id, "bf1942.modExplorer");

        assert.equal(pkg.contributes.configuration.properties["bf1942.showHelpfulNotifications"].default, true);
        assert.ok(pkg.contributes.commands.some((c) => c.command === "bf1942.openWalkthrough"));

        const wts = pkg.contributes.walkthroughs;
        assert.ok(Array.isArray(wts) && wts.length >= 1);
        const gs = wts.find((w) => w.id === "bf1942.gettingStarted");
        assert.ok(gs && Array.isArray(gs.steps) && gs.steps.length === 5);
        for (const st of gs.steps) {
            const mdPath = path.join(repoRoot, st.media.markdown);
            assert.ok(fs.existsSync(mdPath), `Missing walkthrough markdown: ${st.media.markdown}`);
            assert.ok(fs.readFileSync(mdPath, "utf8").trim().length > 40);
        }

        // Verify Diff vs Base and Mod Browser Create commands are declared
        for (const cmd of ["bf1942.diffAgainstBase", "bf1942.explorerNewFile", "bf1942.explorerNewFolder", "bf1942.explorerNewTemplate"]) {
            assert.ok(pkg.contributes.commands.some((c) => c.command === cmd), `Missing command: ${cmd}`);
        }
        assert.ok(pkg.contributes.menus["editor/title"].some((m) => m.command === "bf1942.diffAgainstBase"));
        assert.ok(pkg.contributes.menus["view/item/context"].some((m) => m.command === "bf1942.explorerNewTemplate"));
    });
});

describe("UX Polish — Texture Pan/Zoom, Diff VFS Helpers & Mod Browser Create Templates", () => {
    const mediaPreview = require("../../src/media_preview");
    const modExplorer = require("../../src/mod_explorer");
    const vfs = require("../../src/vfs_integration");

    it("renders Texture Preview with mouse drag panning, passive:false wheel zoom, and valid JS", () => {
        const html = mediaPreview.buildImagePreviewHtml(
            { width: 256, height: 256, origWidth: 256, origHeight: 256, format: "DDS DXT5", mipCount: 5, hasAlpha: true, byteLength: 65536, pngBase64: "iVBORw0KGgo=" },
            { label: "bactatank.dds", sourceLabel: "texture/bactatank.dds" }
        );
        assert.match(html, /cursor:\s*grab/);
        assert.match(html, /stage\.addEventListener\("mousedown"/);
        assert.match(html, /window\.addEventListener\("wheel"[\s\S]*?passive:\s*false/);
        assert.match(html, /stage\.addEventListener\("dblclick"/);
        const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Texture Preview HTML");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));
    });

    it("maps VFS relative paths to archive families and sorts .rfa patch stacks descending", () => {
        const lvl = vfs.inferArchiveFamilyFromVfsPath("bf1942/levels/El_Alamein/Objects/Willy/Objects.con");
        assert.equal(lvl.kind, "level");
        assert.equal(lvl.stem, "el_alamein");
        assert.equal(lvl.localPath, "objects/willy/objects.con");

        const obj = vfs.inferArchiveFamilyFromVfsPath("objects/Vehicles/Land/bactatank/Objects.con");
        assert.equal(obj.kind, "archive");
        assert.equal(obj.stem, "objects");

        const game = vfs.inferArchiveFamilyFromVfsPath("bf1942/Game/MaterialManagerSettings.con");
        assert.equal(game.kind, "archive");
        assert.equal(game.stem, "game");

        const stack = vfs.sortRfaStackDescending(
            ["Objects.rfa", "Objects_001.rfa", "Objects_002.rfa", "Sound.rfa", "Objects_backup.rfa"],
            "objects"
        );
        assert.deepEqual(stack, ["Objects_002.rfa", "Objects_001.rfa", "Objects.rfa"]);
    });

    it("validates safe child paths and generates clean Refractor 1 starter templates", () => {
        const base = path.resolve(os.tmpdir(), "bf42-create-root");
        const okFile = modExplorer.resolveSafeChildPath(base, "Vehicles/Land/Objects.con");
        assert.equal(okFile.ok, true);
        assert.equal(okFile.relPath, "Vehicles/Land/Objects.con");

        assert.equal(modExplorer.resolveSafeChildPath(base, "../escape.con").ok, false);
        assert.equal(modExplorer.resolveSafeChildPath(base, "C:\\Windows\\evil.con").ok, false);
        assert.equal(modExplorer.resolveSafeChildPath(base, "CON.con").ok, false);
        assert.equal(modExplorer.resolveSafeChildPath(base, "bad<name>.con").ok, false);

        for (const kind of ["object-con", "override-con", "geometry-con", "sound-ssc", "shader-rs"]) {
            const txt = modExplorer.buildStarterTemplateContent(kind, { name: "TestTank", objectType: "PlayerControlObject" });
            assert.ok(txt.length > 20, `Empty template for ${kind}`);
            assert.doesNotMatch(txt, /activeSafe|GenericFireArm|\.tweak|import bf2/i);
        }
        assert.match(modExplorer.buildStarterTemplateContent("override-con", { name: "Willy" }), /ObjectTemplate\.active Willy/);
        assert.match(modExplorer.buildStarterTemplateContent("sound-ssc", { name: "Engine" }), /newPatch[\s\S]*beginEffect[\s\S]*endEffect/);
        assert.match(modExplorer.buildStarterTemplateContent("shader-rs", { name: "Hull" }), /subshader "Hull_Material" "StandardMesh\/Default"/);
    });

    it("resolves smart openTargetColumn ('auto'/'active'/'beside') and builds clickable symbol hover links", () => {
        const VC = { Active: -1, Beside: -2 };
        // Auto with 1 group -> Active (no unexpected split beside AI chat)
        assert.equal(vfs.resolveOpenViewColumn("auto", [1], 1, VC), VC.Active);
        // Auto with 2 groups -> reuses the other existing group
        assert.equal(vfs.resolveOpenViewColumn("auto", [1, 2], 1, VC), 2);
        assert.equal(vfs.resolveOpenViewColumn("auto", [1, 2], 2, VC), 1);
        // Explicit active / beside overrides
        assert.equal(vfs.resolveOpenViewColumn("active", [1, 2], 1, VC), VC.Active);
        assert.equal(vfs.resolveOpenViewColumn("beside", [1], 1, VC), VC.Beside);

        // Hover markdown has clickable definition link, clickable reference count, and Find All Usages
        const hover = vfs.buildSymbolHoverMarkdown({
            kind: "object_templates",
            name: "Willy",
            type: "PlayerControlObject",
            locs: [
                { layer: "BF1942", rfaPath: "C:\\Objects.rfa", rfaMember: "objects/vehicles/land/willy/objects.con", line: 4, action: "create" }
            ],
            refs: [{ line: 12 }, { line: 28 }]
        });
        assert.equal(hover.trusted, true);
        assert.match(hover.markdown, /command:bf1942\.openRfaLink\?/);
        assert.match(hover.markdown, /Go to Definition/);
        assert.match(hover.markdown, /Referenced in 2 locations\]\(command:bf1942\.showSymbolRefs\?/);
        assert.match(hover.markdown, /Find All Usages Across Mod\]\(command:bf1942\.findTemplateUsages\?/);

        // Setting declared in package.json with auto default
        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8"));
        const prop = pkg.contributes.configuration.properties["bf1942.openTargetColumn"];
        assert.ok(prop);
        assert.equal(prop.default, "auto");
        assert.deepEqual(prop.enum, ["auto", "active", "beside"]);

        const probProp = pkg.contributes.configuration.properties["bf1942.problemsPanelScope"];
        assert.ok(probProp);
        assert.equal(probProp.default, "visibleEditors");
        assert.deepEqual(probProp.enum, ["visibleEditors", "activeLevel", "all"]);

        // filterPublishedDiagnostics keeps side-by-side visible editors in visibleEditors mode
        const uA = { scheme: "file", fsPath: "C:\\Mod\\levels\\MapA\\Init.con", toString: () => "file:///c:/Mod/levels/MapA/Init.con" };
        const uB = { scheme: "file", fsPath: "C:\\Mod\\levels\\MapA\\Objects.con", toString: () => "file:///c:/Mod/levels/MapA/Objects.con" };
        const uC = { scheme: "file", fsPath: "C:\\Mod\\levels\\MapB\\Init.con", toString: () => "file:///c:/Mod/levels/MapB/Init.con" };
        const sampleEntries = [[uA, ["d1"]], [uB, ["d2"]], [uC, ["d3"]]];
        const visSet = new Set([vfs.getCanonicalDiagnosticKey(uA), vfs.getCanonicalDiagnosticKey(uC)]);
        const visOnly = vfs.filterPublishedDiagnostics(sampleEntries, { mode: "visibleEditors", visibleCanonicalKeys: visSet });
        assert.equal(visOnly.length, 2);
        assert.equal(visOnly[0][0], uA);
        assert.equal(visOnly[1][0], uC);

        const lvlAndVis = vfs.filterPublishedDiagnostics(sampleEntries, {
            mode: "activeLevel",
            visibleCanonicalKeys: new Set([vfs.getCanonicalDiagnosticKey(uC)]),
            activeLevelMatcher: (u) => u.fsPath.includes("MapA")
        });
        assert.equal(lvlAndVis.length, 3);

        const allEntries = vfs.filterPublishedDiagnostics(sampleEntries, { mode: "all" });
        assert.equal(allEntries.length, 3);
    });

    it("guards protected delete paths and formats duplicate names, VFS paths, and extract paths", () => {
        assert.ok(modExplorer.isProtectedDeletePath("C:\\Program Files\\EA Games\\BF1942"));
        assert.ok(modExplorer.isProtectedDeletePath("C:\\Games\\BF1942\\Mods\\bf1942\\Archives\\Objects.rfa"));
        assert.ok(modExplorer.isProtectedDeletePath("C:\\"));
        assert.equal(modExplorer.isProtectedDeletePath("C:\\Git\\GC\\src\\objects\\Vehicles\\Tank"), null);

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-dup-"));
        try {
            fs.writeFileSync(path.join(tmpDir, "Objects.con"), "");
            assert.equal(modExplorer.suggestDuplicateName(tmpDir, "Objects.con", false), "Objects_copy.con");
            fs.writeFileSync(path.join(tmpDir, "Objects_copy.con"), "");
            assert.equal(modExplorer.suggestDuplicateName(tmpDir, "Objects.con", false), "Objects_copy2.con");
            assert.equal(modExplorer.suggestDuplicateName(tmpDir, "Willy", true), "Willy_copy");
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }

        assert.equal(
            modExplorer.formatBf1942VfsPath({ rfaMember: "\\objects\\Vehicles\\Land\\Willy\\Objects.con" }),
            "objects/Vehicles/Land/Willy/Objects.con"
        );
        assert.equal(
            modExplorer.formatBf1942VfsPath({
                absPath: "C:\\Git\\GC\\src\\objects\\Vehicles\\Land\\bactatank\\Objects.con",
                modRoot: "C:\\Git\\GC\\src"
            }),
            "objects/Vehicles/Land/bactatank/Objects.con"
        );
        assert.equal(
            modExplorer.formatBf1942VfsPath({
                absPath: "C:\\Maps\\El_Alamein\\Conquest\\ControlPoints.con",
                levelDir: "C:\\Maps\\El_Alamein"
            }),
            "Conquest/ControlPoints.con"
        );

        assert.equal(
            modExplorer.computeExtractRelativePath({ rfaMember: "bf1942/levels/El_Alamein/Init.con", targetIsLevel: true }),
            "Init.con"
        );
        assert.equal(
            modExplorer.computeExtractRelativePath({ rfaMember: "bf1942/levels/El_Alamein/Init.con", targetIsLevel: false }),
            "bf1942/levels/El_Alamein/Init.con"
        );
        assert.equal(
            modExplorer.computeExtractRelativePath({ rfaMember: "objects/vehicles/land/willy/objects.con", targetIsLevel: true }),
            "objects/vehicles/land/willy/objects.con"
        );

        const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8"));
        for (const cmd of [
            "bf1942.explorerRename",
            "bf1942.explorerDuplicate",
            "bf1942.explorerDelete",
            "bf1942.explorerOpenToSide",
            "bf1942.explorerCopyVfsPath",
            "bf1942.explorerExtractToMod",
            "bf1942.openLevelMap"
        ]) {
            assert.ok(pkg.contributes.commands.some((c) => c.command === cmd), `Missing command: ${cmd}`);
        }
        assert.ok(pkg.contributes.customEditors.some((ce) => ce.viewType === "bf1942.rawPreview"));
    });
});

describe("level_map_viewer.js — Terrain .raw Decoders, Gamemode Parsers & 2D Tactical Map", () => {
    const lmv = require("../../src/level_map_viewer");

    it("parses Init/Terrain.con, Init.con metadata, and gamemode ControlPoints/Spawners/SoldierSpawns", () => {
        const terrain = lmv.parseTerrainCon([
            "GeometryTemplate.worldSize 2048",
            "GeometryTemplate.yScale 0.600000",
            "GeometryTemplate.waterLevel 55.0",
            "GeometryTemplate.materialSize 512"
        ].join("\n"));
        assert.equal(terrain.worldSize, 2048);
        assert.equal(terrain.yScale, 0.6);
        assert.equal(terrain.waterLevel, 55);

        const initMeta = lmv.parseLevelInitMeta([
            "game.setTeamSkin 1 GermanSoldier",
            "game.setKit 1 0 Axis_Scout",
            "game.setTeamSkin 2 BritishSoldier",
            "game.setActiveCombatArea 128 256 1792 1536",
            "Game.setViewDistance 800"
        ].join("\n"));
        assert.deepEqual(initMeta.combatArea, { x: 128, z: 256, w: 1792, h: 1536 });
        assert.equal(initMeta.teams[1].skin, "GermanSoldier");
        assert.equal(initMeta.teams[1].kits[0].name, "Axis_Scout");
        assert.equal(initMeta.viewDistance, 800);

        const gm = lmv.buildGamemodeData("Conquest", {
            cpText: "Object.create Axis_Base\nObject.absolutePosition 340/82/271\n",
            cpLoc: { absPath: "C:\\Map\\Conquest\\ControlPoints.con" },
            cpTplText: "ObjectTemplate.create ControlPoint Axis_Base\nObjectTemplate.setControlPointName Axis_Airfield\nObjectTemplate.radius 50\nObjectTemplate.team 1\nObjectTemplate.spawnGroupId 7\n",
            objText: "Object.create Jeep\nObject.absolutePosition 350/83/290\nObject.rotation 90/0/0\nObject.setTeam 1\n",
            objTplText: "ObjectTemplate.create ObjectSpawner Jeep\nObjectTemplate.setObjectTemplate 1 kubelwagen\nObjectTemplate.setObjectTemplate 2 willy\n",
            soldierText: "Object.create Spawn_1\nObject.absolutePosition 332/82/269\n",
            soldierTplText: "ObjectTemplate.create SpawnPoint Spawn_1\nObjectTemplate.setGroup 7\n"
        });
        assert.equal(gm.controlPoints.length, 1);
        assert.equal(gm.controlPoints[0].displayName, "Axis_Airfield");
        assert.equal(gm.controlPoints[0].radius, 50);
        assert.equal(gm.controlPoints[0].team, 1);
        assert.equal(gm.objectSpawners[0].team1Template, "kubelwagen");
        assert.equal(gm.soldierSpawns[0].team, 1); // Inherited from spawnGroupId 7!
    });

    it("decodes Heightmap.raw and Materialmap.raw with verified South-row-0 orientation and builds valid HTML", () => {
        // 4x4 uint16 heightmap: row 0 (South) = 0, row 3 (North) = 25600 (-> 60.0m at yScale 0.6)
        const hmBuf = Buffer.alloc(4 * 4 * 2);
        for (let c = 0; c < 4; c++) hmBuf.writeUInt16LE(25600, (3 * 4 + c) * 2);
        const hm = lmv.decodeHeightmapRaw(hmBuf, { worldSize: 1024, yScale: 0.6, waterLevel: 10 });
        assert.equal(hm.ok, true);
        assert.equal(hm.grid, 4);
        assert.equal(hm.minMeters, 0);
        assert.equal(hm.maxMeters, 60);
        assert.ok(Buffer.from(hm.shadedPngBase64, "base64").slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])));

        // 4x4 uint8 materialmap: half water (1), half paved road (15)
        const mmBuf = Buffer.alloc(16, 1);
        for (let i = 8; i < 16; i++) mmBuf[i] = 15;
        const mm = lmv.decodeMaterialmapRaw(mmBuf, new Map([[1, "Water"], [15, "PavedRoad"]]));
        assert.equal(mm.ok, true);
        assert.equal(mm.grid, 4);
        assert.equal(mm.legend.length, 2);
        assert.equal(mm.legend[0].pct, 50);
        assert.ok(mm.legend.some((x) => x.id === 15 && x.name === "PavedRoad"));

        const html = lmv.buildLevelMapHtml({
            levelName: "Battle_of_Britain",
            modName: "bf1942",
            terrain: { worldSize: 2048, yScale: 0.6, waterLevel: 55 },
            heightmap: hm,
            materialmap: mm,
            gamemodes: []
        });
        assert.match(html, /id="btnFlipY"/);
        assert.match(html, /id="pillOrient"/);
        assert.match(html, /drawCompass/);
        const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
        assert.ok(scriptMatch && scriptMatch[1], "Expected inline script in Level Map Viewer HTML");
        assert.doesNotThrow(() => new Function(scriptMatch[1]));
    });

    it("detects partial/SSM unpacked level patch folders without Init.con while rejecting unrelated folders", () => {
        const vfs = require("../../src/vfs_integration");
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-ssm-lvl-"));
        try {
            const ssmLvl = path.join(tmpRoot, "levels", "El_Alamein");
            fs.mkdirSync(path.join(ssmLvl, "Conquest"), { recursive: true });
            const ost = path.join(ssmLvl, "Conquest", "ObjectSpawnTemplates.con");
            fs.writeFileSync(ost, "ObjectTemplate.active Willy\n");

            const matLvl = path.join(tmpRoot, "levels", "Berlin");
            fs.mkdirSync(matLvl, { recursive: true });
            fs.writeFileSync(path.join(matLvl, "Materialmap.raw"), Buffer.alloc(16));

            const noiseDir = path.join(tmpRoot, "levels", "notes_backup");
            fs.mkdirSync(noiseDir, { recursive: true });
            fs.writeFileSync(path.join(noiseDir, "readme.txt"), "hi");

            const det = vfs.detectLevelRoot(ost);
            assert.ok(det);
            assert.equal(det.levelName, "El_Alamein");
            assert.equal(path.resolve(det.levelDir), path.resolve(ssmLvl));

            const listed = vfs.listUnpackedLevelsFast(path.join(tmpRoot, "levels"));
            assert.deepEqual(listed.map((x) => x.name), ["Berlin", "El_Alamein"]);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
