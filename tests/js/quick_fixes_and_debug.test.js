"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const ext = require("../../src/extension");
const qf = require("../../src/quick_fixes");
const dr = require("../../src/debug_runner");
const scaffold = require("../../src/scaffold");
const vfsInt = require("../../src/vfs_integration");

const docs = ext.loadDocs(REPO_ROOT);

describe("quick_fixes.js — Retail-Only Filtering", () => {
    it("never suggests unsupported or BF2 methods for typo fixes", () => {
        const cands = qf.suggestRetailMethods(docs, "ObjectTemplate", "setAmomBarPosX", { kind: "objectTemplate", type: "HandFireArms" }, ext.isPropertyValidForType, 3);
        assert.ok(cands.length > 0);
        for (const c of cands) {
            const d = docs.properties[`objecttemplate.${c.toLowerCase()}`];
            assert.ok(d && d.provenance === "retail_exe", `Suggested '${c}' must be retail_exe`);
        }
        assert.equal(cands[0].toLowerCase(), "setammobarposx");
    });
});

describe("debug_runner.js — Args & Log Parsing", () => {
    it("formats dedicated and client args cleanly", () => {
        const ded = dr.buildLaunchArgs({ mode: "dedicated", modName: "bf1942", levelName: "Wake", gameMode: "GPM_CQ" });
        assert.deepEqual(ded, ["+dedicated", "1", "+hostServer", "1", "+restart", "1", "+game", "bf1942", "+level", "Wake", "+gamePlayMode", "GPM_CQ"]);
    });

    it("pairs Console.cpp 1497/1498 lines and filters startup noise", () => {
        const raw = [
            "Engine\\RendPCDX8\\PCDX8RendererInit.cpp(773): Warning: RendPCDX8: Storing monitor mode  w: 800 h: 600",
            "Engine\\Io\\Console.cpp(1497): Warning: Io: Error objects/test/objects.con (5): ObjectTemplate.bad 1",
            "Engine\\Io\\Console.cpp(1498): Warning: Io: Error objects/test/objects.con: Unknown object or method!"
        ].join("\n");
        const parsed = dr.parseDebugLog(raw, { activeMod: "bf1942" });
        assert.equal(parsed.filteredNoiseCount, 1);
        assert.equal(parsed.scriptErrors.length, 1);
        assert.equal(parsed.scriptErrors[0].scriptLine, 5);
    });
});

describe("scaffold.js — Name & Protected Path Guards", () => {
    it("rejects reserved mod name and Program Files targets", () => {
        assert.ok(scaffold.validateModName("bf1942"));
        assert.equal(scaffold.validateModName("MyCustomMod"), null);
        assert.ok(scaffold.isProtectedInstallPath("C:\\Program Files\\EA Games\\MyMod"));
        assert.equal(scaffold.isProtectedInstallPath("C:\\Dev\\MyMod"), null);
    });
});

describe("vfs_integration.js — formatTraceMarkdownReport", () => {
    it("renders indented dependency tree and clickable file:/// and bf1942-rfa:// links", () => {
        const md = vfsInt.formatTraceMarkdownReport({
            found: true,
            root: {
                relation: "ROOT",
                name: "Willy",
                type: "PlayerControlObject",
                layers: ["MOD", "BF1942"],
                already_shown: false,
                sources: [
                    {
                        layer: "MOD",
                        file: "[MOD]/objects/vehicles/land/willy/objects.con",
                        line: 12,
                        action: "active",
                        abs_path: "C:\\Dev\\MyMod\\objects\\vehicles\\land\\willy\\objects.con"
                    },
                    {
                        layer: "BF1942",
                        file: "[BF1942:Objects.rfa]/objects/vehicles/land/willy/objects.con",
                        line: 5,
                        action: "create",
                        rfa_path: "C:\\Games\\BF1942\\Mods\\bf1942\\Archives\\Objects.rfa",
                        rfa_member: "Objects/Vehicles/Land/Willy/Objects.con"
                    }
                ],
                geometries: [{ name: "Willy_Hull_M1", layers: ["BF1942"], meshes: [{ file: "Willy_Hull_M1", ok: true }] }],
                networkables: [{ name: "WillyBodyInfo", missing: false }],
                lod_selectors: [],
                sound_scripts: [{ path: "Sounds/WillyEngine.ssc", ok: true }],
                children: [{ relation: "addTemplate", name: "MissingChild", missing: true }]
            }
        }, { modName: "MyMod", levelName: "Wake" });

        assert.match(md, /# BF1942 Template Trace — `Willy`/);
        assert.match(md, /1 MISSING/);
        assert.match(md, /file:\/\/\/C:\/Dev\/MyMod\/objects\/vehicles\/land\/willy\/objects\.con#L12/);
        assert.match(md, /<!-- bf1942-rfa:\?.*#L5 -->/);
        assert.match(md, /\[MISSING\] MissingChild/);
    });

    it("renders helpful suggestions when template is not found", () => {
        const md = vfsInt.formatTraceMarkdownReport({
            found: false,
            query: "Wil",
            suggestions: ["Willy", "WillyEngine"]
        });
        assert.match(md, /Not Found/);
        assert.match(md, /`Willy`, `WillyEngine`/);
    });
});
