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
            self.assertIn("SSC_UNCLOSED_EFFECT", by_code)
            self.assertEqual(by_code["SSC_UNCLOSED_EFFECT"].line_no, 8)
            self.assertIn("SSC_INVALID_EFFECT_DEST", by_code)
            self.assertIn("SSC_INVALID_ENVELOPE", by_code)
            self.assertIn("SSC_INVALID_TRIGGER", by_code)
            self.assertIn("SSC_INVALID_STOP", by_code)
            self.assertEqual(by_code["SSC_INVALID_STOP"].severity, "ERROR")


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
                        '    texture "../texture/CrashMe";',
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
            self.assertEqual(by_code["RS_INVALID_BLEND_MODE"].severity, "ERROR")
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


if __name__ == "__main__":
    unittest.main()
