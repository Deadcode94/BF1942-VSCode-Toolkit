"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const rfa = require("../../src/rfa_archive");
const xmlComp = require("../../src/bf42_xml_compiler");

function makePrngBuffer(seed, length) {
    const b = Buffer.allocUnsafe(length);
    let x = (seed >>> 0) || 1;
    for (let i = 0; i < length; i++) {
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        b[i] = x & 0xff;
    }
    return b;
}

function sha256Hex(buf) {
    return crypto.createHash("sha256").update(buf).digest("hex");
}

describe("rfa_archive.js — Clean-Room Pure-JS LZO1X-1 Codec", () => {
    it("round-trips empty, tiny, literal-boundary, RLE-overlapping, and incompressible multi-block buffers", () => {
        const cases = [
            Buffer.alloc(0),
            Buffer.from([0x42]),
            Buffer.from([0x0d, 0x0a]),
            Buffer.from("rem"),
            Buffer.from("rem "),
            Buffer.from("rem 12345678"),
            Buffer.from("rem 123456789"),
            Buffer.from("rem hello world\r\n"),
            Buffer.from("rem hello world!\r\n"),
            Buffer.from("rem hello world!!\r\n"),
            makePrngBuffer(101, 238),
            makePrngBuffer(102, 239),
            makePrngBuffer(103, 273),
            makePrngBuffer(104, 274),
            makePrngBuffer(105, 528),
            Buffer.alloc(65536, 0),
            Buffer.from("\r\n".repeat(4000)),
            Buffer.from("ObjectTemplate.create PlayerControlObject Willy\r\nObjectTemplate.setHitpoints 150\r\n".repeat(900)),
            makePrngBuffer(201, 32767),
            makePrngBuffer(202, 32768),
            makePrngBuffer(203, 32769),
            makePrngBuffer(999, 98304)
        ];

        for (const orig of cases) {
            const comp = rfa.lzo1xCompress(orig);
            assert.equal(comp[comp.length - 3], 0x11);
            assert.equal(comp[comp.length - 2], 0x00);
            assert.equal(comp[comp.length - 1], 0x00);
            const decomp = rfa.lzo1xDecompress(comp, orig.length);
            assert.ok(decomp.equals(orig), `LZO1X round-trip mismatch on length=${orig.length}`);
        }
    });

    it("decodes known real BF1942 edge-case LZO1X bitstreams (compSize === uncompSize overlapping RLE)", () => {
        // Real 8-byte block from Operation_Mallard Weapons.con (2 literals + 6-byte overlapping M2 copy + EOF)
        const realStream = Buffer.from("130d0aa400110000", "hex");
        const out = rfa.lzo1xDecompress(realStream, 8);
        assert.deepEqual(out, Buffer.from("\r\n\r\n\r\n\r\n", "latin1"));
    });

    it("rejects truncated or corrupt LZO1X bitstreams cleanly with RfaError", () => {
        assert.throws(() => rfa.lzo1xDecompress(Buffer.from([0x25, 0x41]), 10), /RfaError|LZO1X/);
        assert.throws(() => rfa.lzo1xDecompress(Buffer.from([0x12, 0x41, 0x40, 0x05, 0x11, 0x00, 0x00]), 4), /lookbehind underflow/);
    });
});

describe("rfa_archive.js — RFA v1.0 / v1.1 Reader, Packer, Stack Merger, Scanners & Delta Diff", () => {
    it("packs and reads compressed and uncompressed .rfa archives with 0-byte, multi-block, and binary assets", () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-rfa-unit-"));
        try {
            const srcDir = path.join(tmpRoot, "src");
            fs.mkdirSync(srcDir, { recursive: true });

            // Build a valid minimal RIFF/WAVE header (44100 Hz)
            const wavBuf = Buffer.alloc(44, 0);
            wavBuf.write("RIFF", 0, "ascii");
            wavBuf.writeUInt32LE(36, 4);
            wavBuf.write("WAVE", 8, "ascii");
            wavBuf.write("fmt ", 12, "ascii");
            wavBuf.writeUInt32LE(16, 16);
            wavBuf.writeUInt16LE(1, 20);
            wavBuf.writeUInt16LE(1, 22);
            wavBuf.writeUInt32LE(44100, 24);

            // Build a minimal StandardMesh collision block (magic + nv=1 + 16B vert + nf=2 + 2x8B faces with matIds 42, 7)
            const smBuf = Buffer.alloc(8 + 4 + 16 + 4 + 16, 0);
            Buffer.from([0xfa, 0xc2, 0x97, 0xeb, 0x05, 0x00, 0x00, 0x00]).copy(smBuf, 0);
            smBuf.writeUInt32LE(1, 8);   // nv = 1
            smBuf.writeUInt32LE(2, 28);  // nf = 2
            smBuf.writeUInt16LE(42, 32 + 6);
            smBuf.writeUInt16LE(7, 40 + 6);

            const bigText = "ObjectTemplate.create SimpleObject Crate\r\nObjectTemplate.geometry crate_m1\r\n".repeat(1200);
            const files = [
                ["Objects/Empty.ssc", Buffer.alloc(0)],
                ["Objects/Crate/Objects.con", Buffer.from(bigText, "utf8")],
                ["Sound/44kHz/Test.wav", wavBuf],
                ["StandardMesh/crate_m1.sm", smBuf],
                ["Textures/noise.bin", makePrngBuffer(77, 70000)]
            ];

            for (const compressed of [true, false]) {
                const outRfa = path.join(tmpRoot, compressed ? "comp.rfa" : "raw.rfa");
                const packRes = rfa.packRfaFiles(outRfa, files, { compressed });
                assert.equal(packRes.file_count, files.length);
                assert.ok(fs.existsSync(outRfa));

                const listed = rfa.listRfaEntries(outRfa);
                assert.equal(listed.length, files.length);

                for (const [internalPath, origBuf] of files) {
                    const readBuf = rfa.readRfaFileBytes(outRfa, internalPath);
                    assert.ok(readBuf.equals(origBuf), `Content mismatch for ${internalPath} (compressed=${compressed})`);
                }

                // Batch filtered text read
                const conMap = rfa.readRfaFilesFiltered(outRfa, { prefix: "objects/", extensions: [".con"] });
                assert.equal(conMap["objects/crate/objects.con"], bigText);

                // Scanners
                const smScan = rfa.scanRfaSmColMatsMulti({ [outRfa]: ["standardmesh/crate_m1.sm"] });
                assert.deepEqual(smScan[outRfa]["standardmesh/crate_m1.sm"], [[7, 42]]);

                const wavScan = rfa.scanRfaWavSampleRatesMulti({ [outRfa]: ["sound/44khz/test.wav"] });
                assert.equal(wavScan[outRfa]["sound/44khz/test.wav"], 44100);
            }

            // Also verify RFA v1.1 28-byte signature reader support
            const v10Bytes = fs.readFileSync(path.join(tmpRoot, "comp.rfa"));
            const v11Prefix = Buffer.from("Refractor2 FlatArchive 1.1  ", "latin1");
            assert.equal(v11Prefix.length, 28);
            const v11Path = path.join(tmpRoot, "v11_test.rfa");
            fs.writeFileSync(v11Path, Buffer.concat([v11Prefix, v10Bytes]));
            const v11Entries = rfa.listRfaEntries(v11Path);
            assert.equal(v11Entries.length, files.length);
            assert.equal(rfa.readRfaFileText(v11Path, "Objects/Crate/Objects.con"), bigText);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("computes SHA-256 delta diffs, packs _001.rfa patches, and merges archive stacks accurately", () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-rfa-delta-"));
        try {
            const lvlDir = path.join(tmpRoot, "MyMap");
            fs.mkdirSync(path.join(lvlDir, "Conquest"), { recursive: true });
            fs.writeFileSync(path.join(lvlDir, "Init.con"), "rem v1\n");
            fs.writeFileSync(path.join(lvlDir, "Conquest", "ControlPoints.con"), "rem cp v1\n");
            fs.writeFileSync(path.join(lvlDir, "Init.con.bak"), "ignored backup");

            const baseRfa = path.join(tmpRoot, "builds", "MyMap.rfa");
            const { packed: initPairs, skipped } = rfa.collectPackableFiles(lvlDir, "bf1942/levels/MyMap");
            assert.equal(initPairs.length, 2);
            assert.deepEqual(skipped, ["Init.con.bak"]);
            rfa.packRfaFiles(baseRfa, initPairs, { compressed: true });

            // Modify Init.con and add ObjectSpawns.con
            fs.writeFileSync(path.join(lvlDir, "Init.con"), "rem v2 modified\n");
            fs.writeFileSync(path.join(lvlDir, "Conquest", "ObjectSpawns.con"), "rem spawns added\n");

            const diff1 = rfa.diffDirAgainstRfas(lvlDir, "bf1942/levels/MyMap", [baseRfa]);
            assert.equal(diff1.added.length, 1);
            assert.equal(diff1.modified.length, 1);
            assert.equal(diff1.unchanged_count, 1);
            assert.equal(diff1.suggested_patch_name, "MyMap_001.rfa");

            const patchRfa = path.join(tmpRoot, "builds", diff1.suggested_patch_name);
            const deltaPairs = [...diff1.added, ...diff1.modified].map((x) => [x.internal_path, x.disk_path]);
            rfa.packRfaFiles(patchRfa, deltaPairs, { compressed: true });

            const diff2 = rfa.diffDirAgainstRfas(lvlDir, "bf1942/levels/MyMap", [baseRfa, patchRfa]);
            assert.equal(diff2.added.length, 0);
            assert.equal(diff2.modified.length, 0);
            assert.equal(diff2.unchanged_count, 3);

            const merged = rfa.mergeRfaStackEntries([baseRfa, patchRfa]);
            assert.equal(merged.total_files, 3);
            assert.equal(merged.patched_files, 2);
            assert.equal(merged.overridden_files, 1);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});

describe("bf42_xml_compiler.js — Pure-JS Lexicon & MemeFile 2.0 Compilers + Full Mod Release Pack", () => {
    it("compiles lexiconAll.xml into UTF-16LE lexiconAll.dat with exact DICE cols*4 column-pool trailer", () => {
        const xml = [
            "<?xml version='1.0' encoding='utf-8'?>",
            "<lexicon>",
            "  <entry word=\"AXIS_WIN\">",
            "    <col language=\"English\">Axis Win!</col>",
            "    <col language=\"Japanese\">枢軸軍の勝利</col>",
            "  </entry>",
            "</lexicon>"
        ].join("\n");

        const dat = xmlComp.compileLexiconXmlToBuffer(xml);
        assert.equal(dat.readUInt32LE(0), 2); // header row + 1 entry
        assert.equal(dat.readUInt32LE(4), 9); // LANGUAGE + 8 standard languages

        // Verify 36-byte trailer: col[0] = UTF-16 units ("LANGUAGE\0" = 9 + "AXIS_WIN\0" = 9 => 18)
        const trailerStart = dat.length - 36;
        assert.equal(dat.readUInt32LE(trailerStart), 18);
        // col[1] (English) = UTF-16LE bytes ("English\0" = 16 + "Axis Win!\0" = 20 => 36)
        assert.equal(dat.readUInt32LE(trailerStart + 4), 36);
    });

    it("compiles both MemeEdit/Henk (<g>) and nested (Next node) MemeFile 2.0 XML dialects bit-identically", () => {
        const dialectA = [
            "<?xml version='1.0' encoding='utf-8'?>",
            "<MemeFile>",
            "  <NameNode />",
            "  <TransformNode>",
            "    <Float description=\"X\">10.0</Float>",
            "    <Float description=\"Y\">20.0</Float>",
            "    <Float description=\"Width\">640.0</Float>",
            "    <Float description=\"Height\">480.0</Float>",
            "    <g description=\"Transformed node\">",
            "      <CullNode>",
            "        <BoolData name=\"Hud/Visible\">True</BoolData>",
            "        <Float>0.0</Float>",
            "        <Float>0.5</Float>",
            "      </CullNode>",
            "      <TextNode>",
            "        <WstringData name=\"Hud/Label\">F1</WstringData>",
            "        <Style>standard6.dif</Style>",
            "      </TextNode>",
            "    </g>",
            "  </TransformNode>",
            "</MemeFile>"
        ].join("\n");

        const dialectB = [
            "<?xml version='1.0' encoding='utf-8'?>",
            "<MemeFile>",
            "  <NameNode>",
            "    <TransformNode description=\"Next node\">",
            "      <NodePlaceholder description=\"Next node\" />",
            "      <Float>10.0</Float>",
            "      <Float>20.0</Float>",
            "      <Float>640.0</Float>",
            "      <Float>480.0</Float>",
            "      <CullNode>",
            "        <TextNode description=\"Next node\">",
            "          <NodePlaceholder description=\"Next node\" />",
            "          <WstringData name=\"Hud/Label\"><Wstring32>F1</Wstring32></WstringData>",
            "          <Style><String8>standard6.dif</String8></Style>",
            "        </TextNode>",
            "        <BoolData name=\"Hud/Visible\"><Boolean>True</Boolean></BoolData>",
            "        <Float>0.0</Float>",
            "        <Float>0.5</Float>",
            "      </CullNode>",
            "    </TransformNode>",
            "  </NameNode>",
            "</MemeFile>"
        ].join("\n");

        const binA = xmlComp.compileMemeXmlToBuffer(dialectA);
        const binB = xmlComp.compileMemeXmlToBuffer(dialectB);
        assert.ok(binA.subarray(0, 13).equals(Buffer.from("\x0cMemeFile 2.0", "latin1")));
        assert.equal(sha256Hex(binA), sha256Hex(binB));
    });

    it("executes full mod release packing with XML compilation in pure JS", () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bf42-modpack-js-"));
        try {
            const src = path.join(tmpRoot, "Repo", "src");
            fs.mkdirSync(path.join(src, "objects", "Jeep"), { recursive: true });
            fs.mkdirSync(path.join(src, "menu"), { recursive: true });
            fs.mkdirSync(path.join(src, "Mods", "DemoMod"), { recursive: true });

            fs.writeFileSync(path.join(src, "objects", "Jeep", "Objects.con"), "ObjectTemplate.create Bundle Jeep\n");
            fs.writeFileSync(path.join(src, "menu", "Main.meme.xml"), "<MemeFile><NameNode /></MemeFile>\n");
            fs.writeFileSync(path.join(src, "Mods", "DemoMod", "Init.con"), "game.customGameName \"DemoMod\"\n");
            fs.writeFileSync(
                path.join(src, "Mods", "DemoMod", "lexiconAll.xml"),
                "<lexicon><entry word=\"HI\"><col language=\"English\">Hello</col></entry></lexicon>\n"
            );

            const outMod = path.join(tmpRoot, "build", "DemoMod");
            const res = rfa.packModRelease({
                modRoot: path.join(tmpRoot, "Repo"),
                destModDir: outMod,
                compileXml: true,
                onlyChangedXml: true,
                compressed: true,
                compileModXmlFn: xmlComp.compileModXmls
            });

            assert.equal(res.ok, true);
            assert.equal(res.mod_name, "DemoMod");
            assert.equal(res.total_archives, 2);
            assert.ok(fs.existsSync(path.join(outMod, "Init.con")));
            assert.ok(fs.existsSync(path.join(outMod, "lexiconAll.dat")));

            const menuEntries = rfa.listRfaEntries(path.join(outMod, "Archives", "menu.rfa"));
            assert.deepEqual(menuEntries.map((e) => e.norm), ["menu/main"]);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
