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

    it("provides hover docs for .ssc and .rs keywords", () => {
        const sscHover = ext.resolveSscHover("controlDestination Volume", 5);
        assert.ok(sscHover && /Volume\|Pitch/.test(sscHover.markdown));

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
