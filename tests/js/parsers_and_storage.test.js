"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const smParser = require("../../src/sm_parser");
const assetDecoder = require("../../src/asset_decoder");
const backupMgr = require("../../src/backup_manager");
const opLog = require("../../src/operation_log");

describe("sm_parser.js — .rs & MaterialManager Parsing/Patching", () => {
    it("parses .rs subshaders and patches properties cleanly", () => {
        const rs = [
            'subshader "Hull_Mat0" "StandardMesh/Default"',
            "{",
            "    lighting true;",
            "    lightingSpecular false;",
            "    materialDiffuse 1 1 1;",
            '    texture "texture/Hull";',
            "}"
        ].join("\n");

        const parsed = smParser.parseRsMaterials(rs);
        assert.ok(parsed && parsed["hull_mat0"]);
        assert.equal(parsed["hull_mat0"].texture, "texture/Hull");
        assert.equal(parsed["hull_mat0"].lighting, true);

        const patched = smParser.patchRsSubshaderText(rs, "Hull_Mat0", {
            lighting: false,
            twosided: true,
            transparent: true,
            texture: "texture/Hull_New"
        });
        assert.ok(patched && patched.ok);
        assert.match(patched.text, /lighting false;/);
        assert.match(patched.text, /twosided true;/);
        assert.match(patched.text, /transparent true;/);
        assert.match(patched.text, /texture "texture\/Hull_New";/);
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
