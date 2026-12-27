"""Deterministic unit tests for standalone .ssc (SoundScript) and .rs (Refractor Shader) validation."""

import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from Scripts.tools import bf42_tool as bt  # noqa: E402


def _make_base_vfs(root: Path) -> bt.VFSIndex:
    return bt.VFSIndex(base_dir_layers=[("BASE", root)])


class TestSscValidation(unittest.TestCase):
    def test_valid_ssc_with_rtd_lang_and_include(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Create base assets: .wav under standard + custom mod @Language folder, and included .ssc
            (root / "Sound" / "44khz").mkdir(parents=True)
            (root / "Sound" / "44khz" / "Explosion.wav").write_bytes(b"RIFF")
            (root / "Sound" / "22khz" / "Imperial").mkdir(parents=True)
            (root / "Sound" / "22khz" / "Imperial" / "Victory.wav").write_bytes(b"RIFF")
            inc_dir = root / "Objects" / "Common" / "Sounds"
            inc_dir.mkdir(parents=True)
            (inc_dir / "Shared.ssc").write_text("# shared\nnewPatch\n", encoding="utf-8")

            ssc_file = root / "Objects" / "Vehicles" / "Tank" / "Sounds" / "Engine.ssc"
            ssc_file.parent.mkdir(parents=True)
            ssc_file.write_text(
                "\n".join(
                    [
                        "# Standard comment line",
                        "*** Banner comment",
                        "/* Multi-line",
                        "   comment with beginEffect fake */",
                        "#templateLevel HIGH",
                        "#include ../../../Common/Sounds/Shared.ssc",
                        "newPatch",
                        "load @ROOT/Sound/@RTD/Explosion.wav // inline comment",
                        "load @ROOT/Sound/@RTD/@Language/Victory.wav",
                        "randomStartPitch 0.05 / 0.05",
                        "stop FinishSample",
                        "stop Immediate",
                        "stop ImmediateReset",
                        "beginEffect",
                        "    controlDestination Volume",
                        "    controlSource Distance",
                        "    envelope Ramp",
                        "    param 10",
                        "    param 100",
                        "    param 1",
                        "    param -1",
                        "endEffect",
                        "trigger Volume",
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            self.assertTrue(an.ref.loaded_ssc, "ReferenceData must load data/ssc-docs.json")
            an.load_standalone_files([ssc_file])
            an.validate_references()
            self.assertEqual([], an.diagnostics)

    def test_ssc_catches_errors_and_warnings(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "Sound" / "44khz").mkdir(parents=True)
            (root / "Sound" / "44khz" / "Existing.wav").write_bytes(b"RIFF")

            ssc_file = root / "Objects" / "Broken.ssc"
            ssc_file.parent.mkdir(parents=True)
            ssc_file.write_text(
                "\n".join(
                    [
                        "#templateLevel HIGH",
                        "#include MissingHigh.ssc",
                        "#templateLevel LOW",
                        "#include MissingLow.ssc",
                        "load @ROOT/Sound/@RTD/DoesNotExist.wav",
                        "randomStartPitch 0.05",
                        "endEffect",
                        "beginEffect",
                        "    controlDestination Pan",
                        "    envelope Curve",
                        "    trigger Loop",
                        "    stop BogusStopMode",
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            self.assertTrue(an.ref.loaded_ssc, "ReferenceData must load data/ssc-docs.json")
            an.load_standalone_files([ssc_file])
            by_code = {d.code: d for d in an.diagnostics}
            codes = [d.code for d in an.diagnostics]

            self.assertEqual(codes.count("SSC_MISSING_INCLUDE"), 2)
            inc_diags = [d for d in an.diagnostics if d.code == "SSC_MISSING_INCLUDE"]
            self.assertEqual(inc_diags[0].severity, "ERROR")
            self.assertEqual(inc_diags[1].severity, "WARN")
            self.assertIn("SSC_MISSING_WAV", by_code)
            self.assertEqual(by_code["SSC_MISSING_WAV"].severity, "WARN")
            self.assertIn("SSC_INVALID_RANDOM_PITCH", by_code)
            self.assertIn("SSC_UNEXPECTED_END_EFFECT", by_code)
            self.assertEqual(by_code["SSC_UNEXPECTED_END_EFFECT"].severity, "INFO")
            self.assertIn("SSC_UNCLOSED_EFFECT", by_code)
            self.assertEqual(by_code["SSC_UNCLOSED_EFFECT"].severity, "WARN")
            self.assertEqual(by_code["SSC_UNCLOSED_EFFECT"].line_no, 8)
            self.assertIn("SSC_INVALID_EFFECT_DEST", by_code)
            self.assertEqual(by_code["SSC_INVALID_EFFECT_DEST"].severity, "WARN")
            self.assertIn("SSC_INVALID_ENVELOPE", by_code)
            self.assertEqual(by_code["SSC_INVALID_ENVELOPE"].severity, "WARN")
            self.assertIn("SSC_INVALID_TRIGGER", by_code)
            self.assertEqual(by_code["SSC_INVALID_TRIGGER"].severity, "WARN")
            self.assertIn("SSC_INVALID_STOP", by_code)
            self.assertEqual(by_code["SSC_INVALID_STOP"].severity, "WARN")
            self.assertNotIn("SSC_COMMAND_BEFORE_PATCH", by_code)

    def test_ssc_command_before_patch_ctd_and_fragment_exemption(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "Sound" / "44khz").mkdir(parents=True)
            (root / "Sound" / "44khz" / "Test.wav").write_bytes(b"RIFF")

            # Top-level .ssc with a command BEFORE newPatch -> retail NULL-deref CTD (ERROR)
            bad_ssc = root / "Objects" / "BadPrePatch.ssc"
            bad_ssc.parent.mkdir(parents=True)
            bad_ssc.write_text(
                "\n".join(
                    [
                        "*** comment before patch is ok",
                        "volume 0.8",
                        "newPatch",
                        "load @ROOT/Sound/@RTD/Test.wav",
                    ]
                ),
                encoding="utf-8",
            )

            # Pure fragment .ssc (no newPatch at all, meant for #include) -> zero false positives
            frag_ssc = root / "Objects" / "DistanceFrag.ssc"
            frag_ssc.write_text(
                "\n".join(
                    [
                        "minDistance 10",
                        "dopplerOff",
                    ]
                ),
                encoding="utf-8",
            )

            # Real BF1942 pattern (Heartbeats.ssc): #beginMap + beginSkip before newPatch -> zero errors
            map_ssc = root / "Objects" / "Heartbeats.ssc"
            map_ssc.write_text(
                "\n".join(
                    [
                        "#beginMap HeartBeat",
                        "    Pitch",
                        "    Volume",
                        "#endMap",
                        "beginSkip",
                        "    volume 0.5",
                        "endSkip",
                        "newPatch",
                        "load @ROOT/Sound/@RTD/Test.wav",
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            an.load_standalone_files([bad_ssc, frag_ssc, map_ssc])

            bad_diags = [d for d in an.diagnostics if d.file_path.lower().endswith("badprepatch.ssc")]
            frag_diags = [d for d in an.diagnostics if d.file_path.lower().endswith("distancefrag.ssc")]
            map_diags = [d for d in an.diagnostics if d.file_path.lower().endswith("heartbeats.ssc")]
            self.assertEqual(len(bad_diags), 1)
            self.assertEqual(bad_diags[0].code, "SSC_COMMAND_BEFORE_PATCH")
            self.assertEqual(bad_diags[0].severity, "ERROR")
            self.assertEqual(bad_diags[0].line_no, 2)
            self.assertEqual([], frag_diags)
            self.assertEqual([], map_diags)


class TestRsValidation(unittest.TestCase):
    def test_valid_rs_with_theater_texture_and_water_shader(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "texture" / "Europe").mkdir(parents=True)
            (root / "texture" / "Europe" / "TankBody.dds").write_bytes(b"DDS ")
            (root / "texture" / "Glass.dds").write_bytes(b"DDS ")

            rs_file = root / "standardMesh" / "Tank_M1.rs"
            rs_file.parent.mkdir(parents=True)
            rs_file.write_text(
                "\n".join(
                    [
                        "// StandardMesh shader",
                        'subshader "Tank_Material0" "StandardMesh/Default"',
                        "{",
                        "    lighting true;",
                        "    lightingSpecular true;",
                        "    materialDiffuse 1 1 1;",
                        "    materialSpecular 0.2 0.2 0.2;",
                        "    materialSpecularPower 12.5;",
                        '    texture "texture/TankBody";',
                        "}",
                        'subshader "Tank_Material1" "StandardMesh/Default"',
                        "{",
                        "    lighting true;",
                        "    transparent true;",
                        "    depthWrite false;",
                        "    twosided true;",
                        "    envmap true;",
                        "    alphaTestRef 0.5;",
                        "    blendSrc sourceAlpha;",
                        "    blendDest invsourceAlpha;",
                        '    texture "texture/Glass";',
                        "}",
                    ]
                ),
                encoding="utf-8",
            )

            water_rs = root / "WaterShader.rs"
            water_rs.write_text('subshader "WaterElala" "PatchTerrain/Water"\n{\n}\n', encoding="utf-8")

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            an.load_standalone_files([rs_file, water_rs])
            an.validate_references()
            self.assertEqual([], an.diagnostics)

    def test_rs_catches_ctd_traversal_and_invalid_properties(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "texture").mkdir(parents=True)
            (root / "texture" / "Exists.dds").write_bytes(b"DDS ")

            rs_file = root / "standardMesh" / "Broken_M1.rs"
            rs_file.parent.mkdir(parents=True)
            rs_file.write_text(
                "\n".join(
                    [
                        'subshader "Mat0" "StandardMesh/Default"',
                        "{",
                        "    lighting yes;",
                        "    materialDiffuse 1 1;",
                        "    alphaTestRef 1.5;",
                        "    blendSrc bogusMode;",
                        "    unknownProp 123;",
                        '    texture "texture/../CrashMe.dds";',
                        "}",
                        'subshader "Mat0" "PatchTerrain/Water"',
                        "{",
                        '    texture "texture/DoesNotExist";',
                        "}",
                        'subshader "Mat2" "Unknown/Class"',
                        "{",
                        '    texture "texture/Exists";',
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            an.load_standalone_files([rs_file])
            by_code = {d.code: d for d in an.diagnostics}

            self.assertIn("RS_TEXTURE_PARENT_TRAVERSAL", by_code)
            self.assertEqual(by_code["RS_TEXTURE_PARENT_TRAVERSAL"].severity, "ERROR")
            self.assertIn("RS_INVALID_BLEND_MODE", by_code)
            self.assertEqual(by_code["RS_INVALID_BLEND_MODE"].severity, "WARN")
            self.assertIn("RS_UNBALANCED_BRACES", by_code)
            self.assertEqual(by_code["RS_UNBALANCED_BRACES"].severity, "ERROR")
            self.assertIn("RS_MISSING_TEXTURE", by_code)
            self.assertIn("RS_DUPLICATE_SUBSHADER", by_code)
            self.assertIn("RS_WATER_SHADER_ON_MESH", by_code)
            self.assertIn("RS_UNKNOWN_SHADER_CLASS", by_code)
            self.assertIn("RS_INVALID_BOOL", by_code)
            self.assertIn("RS_INVALID_COLOR", by_code)
            self.assertIn("RS_ALPHATEST_OUT_OF_RANGE", by_code)
            self.assertIn("RS_UNKNOWN_PROPERTY", by_code)

    def test_rs_parent_traversal_distinguishes_ctd_dot_truncation_and_safe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "bf1942" / "levels" / "MyMap" / "Textures").mkdir(parents=True)
            (root / "bf1942" / "levels" / "MyMap" / "Textures" / "Sky.dds").write_bytes(b"DDS ")

            rs_file = root / "standardMesh" / "Paths_M1.rs"
            rs_file.parent.mkdir(parents=True)
            rs_file.write_text(
                "\n".join(
                    [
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
                        "}",
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            an.load_standalone_files([rs_file])
            trav = [(d.line_no, d.severity, d.code) for d in an.diagnostics]
            self.assertEqual(
                trav,
                [
                    (3, "ERROR", "RS_TEXTURE_PARENT_TRAVERSAL"),
                    (7, "ERROR", "RS_TEXTURE_PARENT_TRAVERSAL"),
                    (11, "WARN", "RS_TEXTURE_PARENT_TRAVERSAL"),
                    (15, "WARN", "RS_TEXTURE_PARENT_TRAVERSAL"),
                ],
            )

    def test_rs_resolves_level_prefixed_texture_and_textures_subfolders(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "bf1942" / "levels" / "TestLvl" / "Texture").mkdir(parents=True)
            (root / "bf1942" / "levels" / "TestLvl" / "Texture" / "CustomTank.dds").write_bytes(b"DDS ")
            (root / "bf1942" / "levels" / "TestLvl" / "Textures").mkdir(parents=True)
            (root / "bf1942" / "levels" / "TestLvl" / "Textures" / "CustomSky.dds").write_bytes(b"DDS ")

            rs_file = root / "bf1942" / "levels" / "TestLvl" / "StandardMesh" / "Tank_M1.rs"
            rs_file.parent.mkdir(parents=True)
            rs_file.write_text(
                "\n".join(
                    [
                        'subshader "Mat0" "StandardMesh/Default"',
                        "{",
                        '    texture "texture/CustomTank";',
                        "}",
                        'subshader "Mat1" "StandardMesh/Default"',
                        "{",
                        '    texture "texture/CustomSky";',
                        "}",
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            an.load_standalone_files([rs_file])
            self.assertEqual([], an.diagnostics)

    def test_rs_legacy_shader_emits_info_without_false_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rs_file = root / "Legacy.rs"
            rs_file.write_text(
                "\n".join(
                    [
                        'shader "OldMat"',
                        "{",
                        "    technique",
                        "    {",
                        "        pass",
                        "        {",
                        "            cullMode none;",
                        "        }",
                        "    }",
                        "}",
                    ]
                ),
                encoding="utf-8",
            )

            vfs = _make_base_vfs(root)
            an = bt.BF42Analyzer(vfs)
            an.load_standalone_files([rs_file])
            self.assertEqual(len(an.diagnostics), 1)
            self.assertEqual(an.diagnostics[0].code, "RS_LEGACY_SHADER_SYNTAX")
            self.assertEqual(an.diagnostics[0].severity, "INFO")


class TestAuditModIncludesSscRsAndAnimations(unittest.TestCase):
    def test_audit_mod_validates_mod_and_level_ssc_rs_and_animations(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MyMod"
            (root / "objects" / "Vehicles" / "Tank" / "Sounds").mkdir(parents=True)
            (root / "standardmesh").mkdir(parents=True)
            (root / "animations").mkdir(parents=True)
            (root / "bf1942" / "levels" / "MapA" / "Sounds").mkdir(parents=True)
            (root / "bf1942" / "levels" / "MapA" / "StandardMesh").mkdir(parents=True)

            (root / "objects" / "Vehicles" / "Tank" / "Sounds" / "Engine.ssc").write_text(
                "newPatch\nstop BadStopMode\n", encoding="utf-8"
            )
            (root / "standardmesh" / "Tank_M1.rs").write_text(
                'subshader "Mat0" "StandardMesh/Default"\n{\n    texture "../texture/Crash";\n}\n',
                encoding="utf-8",
            )
            (root / "animations" / "AnimationsTest.con").write_text(
                "ObjectTemplate.activeSafe Foo\n", encoding="utf-8"
            )
            (root / "bf1942" / "levels" / "MapA" / "Init.con").write_text("rem ok\n", encoding="utf-8")
            (root / "bf1942" / "levels" / "MapA" / "Sounds" / "Ambient.ssc").write_text(
                "newPatch\nendEffect\n", encoding="utf-8"
            )
            (root / "bf1942" / "levels" / "MapA" / "StandardMesh" / "Prop_M1.rs").write_text(
                'subshader "Mat0" "StandardMesh/Default"\n{\n    blendSrc bogusBlend;\n}\n',
                encoding="utf-8",
            )

            bridge = bt.RfaBridge(None, None)
            cm = bt.LayerCacheManager(enabled=False)
            report = bt.run_audit_mod(bridge, cm, mode="all", mod_name="MyMod", mod_root=root, include_levels=True)
            all_codes = {d["code"] for r in report["results"] for d in r["diagnostics"]}
            self.assertIn("SSC_INVALID_STOP", all_codes)
            self.assertIn("RS_TEXTURE_PARENT_TRAVERSAL", all_codes)
            self.assertIn("BF2_CONTAMINATION", all_codes)
            self.assertIn("SSC_UNEXPECTED_END_EFFECT", all_codes)
            self.assertIn("RS_INVALID_BLEND_MODE", all_codes)


def _make_pcm_wav(sample_rate: int, channels: int = 1, bits: int = 16) -> bytes:
    import struct
    byte_rate = sample_rate * channels * (bits // 8)
    block_align = channels * (bits // 8)
    fmt = struct.pack("<4sIHHIIHH", b"fmt ", 16, 1, channels, sample_rate, byte_rate, block_align, bits)
    data = struct.pack("<4sI", b"data", 4) + b"\x00\x00\x00\x00"
    return struct.pack("<4sI4s", b"RIFF", 4 + len(fmt) + len(data), b"WAVE") + fmt + data


class TestStrayConWavRateOverrideAndFindUsages(unittest.TestCase):
    def test_unknown_con_statement_flags_stray_paths_and_rem_missing_space(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            lvl = Path(tmp) / "MapTest"
            lvl.mkdir(parents=True)
            (lvl / "Init.con").write_text(
                "\n".join(
                    [
                        "rem valid comment",
                        "var v_mode = 1",
                        "v_mode = 2",
                        "echo ok",
                        "raytracer.light.create",
                        "bf1942/levels/MapTest/sky",
                        "*** BOAT WOOD ARMOR ***",
                        "rem------",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            vfs = bt.VFSIndex(level_dir=lvl)
            an = bt.BF42Analyzer(vfs)
            an.load_level()
            stray = [d for d in an.diagnostics if d.code == "UNKNOWN_CON_STATEMENT"]
            self.assertEqual(len(stray), 3)
            self.assertTrue(all(d.severity == "INFO" for d in stray))
            self.assertEqual([d.line_no for d in stray], [6, 7, 8])
            self.assertIn("Missing space after 'rem'", stray[2].message)

    def test_unexpected_endrem_endif_else_and_obsolete_bfv_property_codes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            lvl = Path(tmp) / "MapSyntax"
            lvl.mkdir(parents=True)
            (lvl / "Init.con").write_text(
                "\n".join(
                    [
                        "endRem",
                        "endIf",
                        "else",
                        "elseIf v_x == 1",
                        "ObjectTemplate.create SimpleObject TestObj",
                        "ObjectTemplate.setBackFlareCount 2",
                        "ObjectTemplate.addDevFire 1",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )
            vfs = bt.VFSIndex(level_dir=lvl)
            an = bt.BF42Analyzer(vfs)
            an.load_level()
            by_code = {}
            for d in an.diagnostics:
                by_code.setdefault(d.code, []).append(d)
            self.assertEqual(by_code["SYNTAX_UNEXPECTED_ENDREM"][0].severity, "INFO")
            self.assertEqual(by_code["SYNTAX_UNEXPECTED_ENDIF"][0].severity, "INFO")
            self.assertEqual(by_code["SYNTAX_UNEXPECTED_ELSE"][0].severity, "WARN")
            self.assertEqual(by_code["SYNTAX_UNEXPECTED_ELSEIF"][0].severity, "WARN")
            obs = by_code.get("OBSOLETE_ENGINE_PROPERTY", [])
            self.assertEqual(len(obs), 2)
            self.assertTrue(all(d.severity == "INFO" for d in obs))

    def test_wav_sample_rate_mismatch_in_mod_and_level(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MyMod"
            (root / "sound" / "44khz").mkdir(parents=True)
            (root / "sound" / "22khz").mkdir(parents=True)
            (root / "bf1942" / "levels" / "MapA" / "Sound" / "44khz").mkdir(parents=True)
            (root / "bf1942" / "levels" / "MapA" / "Init.con").write_text("rem ok\n", encoding="utf-8")

            (root / "sound" / "44khz" / "good.wav").write_bytes(_make_pcm_wav(44100))
            (root / "sound" / "44khz" / "bad_low.wav").write_bytes(_make_pcm_wav(11025))
            (root / "sound" / "22khz" / "bad_low2.wav").write_bytes(_make_pcm_wav(11025))
            (root / "bf1942" / "levels" / "MapA" / "Sound" / "44khz" / "lvl_bad.wav").write_bytes(_make_pcm_wav(22050))

            bridge = bt.RfaBridge(None, None)
            cm = bt.LayerCacheManager(enabled=False)
            report = bt.run_audit_mod(bridge, cm, mode="all", mod_name="MyMod", mod_root=root, include_levels=True)
            wav_diags = [d for r in report["results"] for d in r["diagnostics"] if d["code"] == "WAV_SAMPLE_RATE_MISMATCH"]
            self.assertEqual(len(wav_diags), 3)
            self.assertTrue(all(d["severity"] == "INFO" for d in wav_diags))
            joined = " ".join(d["file"] for d in wav_diags).lower()
            self.assertIn("bad_low.wav", joined)
            self.assertIn("bad_low2.wav", joined)
            self.assertIn("lvl_bad.wav", joined)
            self.assertNotIn("good.wav", joined)

    def test_level_init_preemption_emits_info_override_not_warn_duplicate(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MyMod"
            (root / "objects" / "Vehicles" / "Tank").mkdir(parents=True)
            (root / "objects" / "Vehicles" / "Tank" / "Objects.con").write_text(
                "ObjectTemplate.create PlayerControlObject BactaTank\nObjectTemplate.hitpoints 30\n",
                encoding="utf-8",
            )
            lvl = root / "bf1942" / "levels" / "MapA"
            (lvl / "Objects" / "Bacta").mkdir(parents=True)
            (lvl / "Init.con").write_text("run Objects/Bacta/Objects\n", encoding="utf-8")
            (lvl / "Objects" / "Bacta" / "Objects.con").write_text(
                "ObjectTemplate.create PlayerControlObject BactaTank\nObjectTemplate.hitpoints 15\n",
                encoding="utf-8",
            )

            bridge = bt.RfaBridge(None, None)
            cm = bt.LayerCacheManager(enabled=False)
            report = bt.run_audit_mod(bridge, cm, mode="all", mod_name="MyMod", mod_root=root, include_levels=True)
            all_diags = [d for r in report["results"] for d in r["diagnostics"]]
            overrides = [d for d in all_diags if d["code"] == "LEVEL_TEMPLATE_OVERRIDE"]
            dups = [d for d in all_diags if d["code"] == "DUPLICATE_TEMPLATE_CREATE"]
            self.assertEqual(len(overrides), 1)
            self.assertEqual(overrides[0]["severity"], "INFO")
            self.assertEqual(len(dups), 0)

    def test_find_template_usages_across_mod_and_levels(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MyMod"
            (root / "objects" / "Vehicles" / "Bacta").mkdir(parents=True)
            (root / "objects" / "Vehicles" / "Bacta" / "Objects.con").write_text(
                "rem bactatank comment ignored\n"
                "ObjectTemplate.create PlayerControlObject bactatank\n"
                "ObjectTemplate.addTemplate bactatankComplex\n",
                encoding="utf-8",
            )
            for lvl_name, body in [
                ("MapA", "ObjectTemplate.setObjectTemplate 1 bactatank\n"),
                ("MapB", "Object.create bactatank\nrem Object.create bactatank\n"),
                ("MapC", "Object.create other_prop\n"),
            ]:
                ld = root / "bf1942" / "levels" / lvl_name
                (ld / "Conquest").mkdir(parents=True)
                (ld / "Init.con").write_text("rem init\n", encoding="utf-8")
                (ld / "Conquest" / "ObjectSpawns.con").write_text(body, encoding="utf-8")

            bridge = bt.RfaBridge(None, None)
            res = bt.run_find_template_usages(bridge, "bactatank", mod_name="MyMod", mod_root=root)
            self.assertTrue(res["ok"])
            self.assertEqual(res["levels_scanned"], 3)
            self.assertEqual(res["levels_matched"], 2)
            self.assertEqual(len(res["mod_hits"]), 1)
            self.assertEqual(res["mod_hits"][0]["role"], "create")
            by_lvl = {x["level"]: x["hits"] for x in res["level_hits"]}
            self.assertEqual(set(by_lvl.keys()), {"MapA", "MapB"})
            self.assertEqual(by_lvl["MapA"][0]["role"], "spawn")
            self.assertEqual(by_lvl["MapB"][0]["role"], "spawn")
            self.assertEqual(len(by_lvl["MapB"]), 1)


if __name__ == "__main__":
    unittest.main()
