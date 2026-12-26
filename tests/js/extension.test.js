"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const ext = require("../../src/extension");
const docs = ext.loadDocs(REPO_ROOT);
const conSnippets = ext.loadConSnippets(REPO_ROOT);

describe("extension.js — Docs, Provenance & Type Matrices", () => {
    it("resolves set-prefix equivalence via findPropertyDoc", () => {
        const direct = ext.findPropertyDoc(docs, "ObjectTemplate", "geometry");
        const withSet = ext.findPropertyDoc(docs, "ObjectTemplate", "setGeometry");
        assert.ok(direct);
        assert.ok(withSet);
        assert.equal(direct.class.toLowerCase(), "objecttemplate");
    });

    it("tracks active ObjectTemplate.create and same-file ObjectTemplate.active", () => {
        const lines = [
            "ObjectTemplate.create Engine ShermanEngine",
            "ObjectTemplate.setTorque 12",
            "ObjectTemplate.create PlayerControlObject Sherman",
            "ObjectTemplate.active ShermanEngine",
            "ObjectTemplate.setDifferential 5"
        ];
        const ctx1 = ext.findActiveTemplateContext(lines, 1);
        assert.deepEqual(ctx1, { kind: "objectTemplate", type: "Engine" });

        const ctx4 = ext.findActiveTemplateContext(lines, 4);
        assert.deepEqual(ctx4, { kind: "objectTemplate", type: "Engine" });
    });

    it("validates properties against BF1942_r.exe type matrices", () => {
        assert.equal(ext.isPropertyValidForType(docs, "objectTemplate", "Engine", "setTorque"), true);
        assert.equal(ext.isPropertyValidForType(docs, "objectTemplate", "SimpleObject", "setTorque"), false);
    });
});

describe("extension.js — Hover & Completion Intelligence", () => {
    it("shows retail verification on real commands and warnings on unsupported/type-mismatched commands", () => {
        const retailHover = ext.resolveConHover(docs, "ObjectTemplate.setTorque 12", 20, { kind: "objectTemplate", type: "Engine" });
        assert.ok(retailHover);
        assert.match(retailHover.markdown, /Verified in retail `BF1942\.exe`/);
        assert.doesNotMatch(retailHover.markdown, /Not supported on/);

        const mismatchHover = ext.resolveConHover(docs, "ObjectTemplate.setTorque 12", 20, { kind: "objectTemplate", type: "SimpleObject" });
        assert.ok(mismatchHover);
        assert.match(mismatchHover.markdown, /Not supported on `SimpleObject`/);

        const unsupportedHover = ext.resolveConHover(docs, "ObjectTemplate.setAmomBarPosX 10", 20, { kind: "objectTemplate", type: "HandFireArms" });
        assert.ok(unsupportedHover);
        assert.match(unsupportedHover.markdown, /Warning/);
    });

    it("filters unsupported commands out of ObjectTemplate. completions", () => {
        const items = ext.resolveConCompletions(docs, "ObjectTemplate.", { kind: "objectTemplate", type: "HandFireArms" }, conSnippets);
        assert.ok(Array.isArray(items) && items.length > 20);
        const labels = new Set(items.map((it) => String(it.label || "").toLowerCase()));
        assert.ok(!labels.has("setamombarposx"), "Typo setAmomBarPosX must be hidden from autocomplete");
        assert.ok(!labels.has("altweapon"), "Unsupported altWeapon must be hidden from autocomplete");
        assert.ok(labels.has("magsize") || labels.has("setmagsize") || labels.has("reloadtime"), "Valid HandFireArms properties must appear");
    });

    it("provides hover docs and completions for .ssc (from shared data/ssc-docs.json) and .rs", () => {
        const sscDocs = ext.loadSscDocs(REPO_ROOT);
        assert.ok(sscDocs && sscDocs.directives && sscDocs.directives.newpatch);

        const sscHover = ext.resolveSscHover("controlDestination Volume", 5, sscDocs);
        assert.ok(sscHover && /Volume\|Pitch/.test(sscHover.markdown));
        assert.match(sscHover.markdown, /Verified in retail `BF1942\.exe`/);

        const rpHover = ext.resolveSscHover("randomStartPitch 0.05 / 0.0", 4, sscDocs);
        assert.ok(rpHover && /<down> \/ <up>/.test(rpHover.markdown) && /1\.0 - down/.test(rpHover.markdown));

        const mdHover = ext.resolveSscHover("minDistance 10", 3, sscDocs);
        assert.ok(mdHover && /minDistance \/ distance/.test(mdHover.markdown));

        const mapHover = ext.resolveSscHover("    controlSource Extern #map<Engine::Rpm>", 32, sscDocs);
        assert.ok(mapHover && /Engine::Rpm/.test(mapHover.markdown));

        const volCmdHover = ext.resolveSscHover("volume 0.5", 2, sscDocs);
        const volTrigHover = ext.resolveSscHover("trigger Volume", 10, sscDocs);
        assert.ok(volCmdHover && /Master playback gain/.test(volCmdHover.markdown));
        assert.ok(volTrigHover && /delays sample start/i.test(volTrigHover.markdown));

        const srcComps = ext.resolveSscCompletions("    controlSource ", sscDocs);
        const srcLabels = new Set(srcComps.map((c) => c.label));
        assert.ok(srcLabels.has("Extern #map<Engine::Rpm>"), "Must offer real Extern #map<Engine::Rpm>");
        assert.ok(srcLabels.has("Altitude"), "Must include retail Altitude controlSource");
        assert.ok(!srcLabels.has("Rpm") && !srcLabels.has("Angle") && !srcLabels.has("DiveAngle"), "Must not suggest bare Rpm/Angle/DiveAngle");

        const extComps = ext.resolveSscCompletions("    controlSource Extern ", sscDocs);
        assert.ok(extComps.some((c) => c.label === "#map<Engine::Rpm>"));

        const stopComps = ext.resolveSscCompletions("stop ", sscDocs);
        assert.deepEqual(stopComps.map((c) => c.label), ["FinishSample", "Immediate", "ImmediateReset"]);

        const lineComps = ext.resolveSscCompletions("", sscDocs);
        const lineLabels = new Set(lineComps.map((c) => c.label));
        assert.ok(lineLabels.has("newPatch") && lineLabels.has("addGroup"));
        assert.ok(!lineLabels.has("stream") && !lineLabels.has("pan"), "Unused binary-only tokens must stay hidden from autocomplete");

        const rsHover = ext.resolveRsHover('    blendSrc sourceAlpha;', 6);
        assert.ok(rsHover && /Source blend factor/i.test(rsHover.markdown));
    });
});

describe("extension.js — Outline, Folding, Colors & Shader Detection", () => {
    it("extracts .con outline, folding ranges, and RGB/RGBA colors", () => {
        const lines = [
            "beginrem",
            "  header comment",
            "endrem",
            "ObjectTemplate.create SpriteParticle Fx_Smoke",
            "ObjectTemplate.colorRGBAOverTime 0/255/128/0/255|100/0/0/0/0",
            "if v_arg1 == host",
            "  renderer.fogColorVec 0.5/0.6/0.7",
            "endif"
        ];
        const outline = ext.extractConOutline(lines);
        assert.equal(outline.length, 1);
        assert.equal(outline[0].name, "Fx_Smoke");

        const folds = ext.extractConFoldingRanges(lines);
        assert.ok(folds.length >= 2);

        const colors = ext.extractConColors(docs, lines);
        assert.ok(colors.length >= 3, "Expected color stops from colorRGBAOverTime and fogColorVec");
    });

    it("detects BF1942 .rs shader files vs Rust source files", () => {
        assert.equal(ext.isBf1942ShaderText('subshader "Mat0" "StandardMesh/Default"\n{\n  lighting true;\n}'), true);
        assert.equal(ext.isBf1942ShaderText("fn main() { println!(\"hello\"); }"), false);

        const rsLines = [
            'subshader "TankMat" "StandardMesh/Default"',
            "{",
            "    materialDiffuse 0.8 0.6 0.4;",
            "}"
        ];
        const rsOutline = ext.extractRsOutline(rsLines);
        assert.equal(rsOutline.length, 1);
        assert.equal(rsOutline[0].name, "TankMat");

        const rsColors = ext.extractRsColors(rsLines);
        assert.equal(rsColors.length, 1);
    });
});
