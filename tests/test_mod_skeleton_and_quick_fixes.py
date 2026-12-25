"""Tests for New Mod Skeleton Wizard (src/scaffold.js) and Ctrl+. Quick Fixes (src/quick_fixes.js)."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from Scripts.tools import bf42_tool as bt  # noqa: E402


def _run_node_json(script: str, env_vars: dict | None = None) -> dict:
    proc = subprocess.run(
        ["node", "-e", script],
        cwd=str(ROOT_DIR),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(f"Node script failed (rc={proc.returncode}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
    return json.loads(proc.stdout)


class TestNewModSkeletonWizard(unittest.TestCase):
    def test_mod_name_and_protected_path_guards(self) -> None:
        res = _run_node_json(
            """
            const s = require('./src/scaffold');
            console.log(JSON.stringify({
                validOk: s.validateModName('GalacticTest'),
                reservedBf: s.validateModName('bf1942'),
                reservedBfUpper: s.validateModName('BF1942'),
                badSpace: s.validateModName('My Mod'),
                protPF: s.isProtectedInstallPath('C:\\\\Program Files\\\\EA Games\\\\MyMod'),
                protPF86: s.isProtectedInstallPath('C:\\\\Program Files (x86)\\\\EA Games\\\\MyMod'),
                protVanilla: s.isProtectedInstallPath('C:\\\\Games\\\\BF1942\\\\Mods\\\\bf1942\\\\MyMod'),
                devOk: s.isProtectedInstallPath('C:\\\\Dev\\\\BF1942Mods\\\\MyMod')
            }));
            """
        )
        self.assertIsNone(res["validOk"])
        self.assertIsNotNone(res["reservedBf"])
        self.assertIsNotNone(res["reservedBfUpper"])
        self.assertIsNotNone(res["badSpace"])
        self.assertIsNotNone(res["protPF"])
        self.assertIsNotNone(res["protPF86"])
        self.assertIsNotNone(res["protVanilla"])
        self.assertIsNone(res["devOk"])

    def test_scaffold_mod_skeleton_with_submod_and_starter_map_validates_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            parent_str = tmp.replace("\\", "\\\\")
            res = _run_node_json(
                f"""
                const s = require('./src/scaffold');
                const plan = s.buildScaffoldPlan({{
                    blueprintKind: 'mod',
                    name: 'TestMod',
                    parentDir: '{parent_str}',
                    modOptions: {{ parentMod: 'XPack1', version: '0.2', starterMap: 'TestArena' }}
                }});
                const applied = s.applyScaffoldPlan(plan);
                console.log(JSON.stringify({{ plan, applied }}));
                """
            )
            self.assertTrue(res["applied"]["ok"])
            mod_root = Path(tmp) / "TestMod"

            # Canonical unpacked dev folders exist
            for rel_dir in (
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
                "menu",
            ):
                self.assertTrue((mod_root / rel_dir).is_dir(), f"Missing canonical dir: {rel_dir}")

            # Verify Init.con search-path cascade order & lowercase Mods/bf1942/
            init_text = (mod_root / "Mods" / "TestMod" / "Init.con").read_text(encoding="utf-8")
            self.assertIn("game.CustomGameName TestMod", init_text)
            idx_self = init_text.index("game.addModPath Mods/TestMod/")
            idx_parent = init_text.index("game.addModPath Mods/XPack1/")
            idx_base = init_text.index("game.addModPath Mods/bf1942/")
            self.assertLess(idx_self, idx_parent)
            self.assertLess(idx_parent, idx_base)

            # Verify starter map uses bf1942/levels/<Map>/ (never TestMod/levels/<Map>/)
            lvl_init = (mod_root / "bf1942" / "levels" / "TestArena" / "Init.con").read_text(encoding="utf-8")
            self.assertIn("bf1942/levels/TestArena/Textures/ENVMAP_G_.rcm", lvl_init)
            self.assertNotIn("TestMod/levels/", lvl_init)

            # Run bf42_tool.py analyzer directly on generated Init.con + starter map -> 0 ERRORs!
            vfs = bt.VFSIndex(
                base_dir_layers=[("MOD_DEV:TestMod", mod_root)],
                level_dir=mod_root / "bf1942" / "levels" / "TestArena",
                mod_name="TestMod",
            )
            an = bt.BF42Analyzer(vfs, check_class_methods=True)
            an.load_standalone_files([mod_root / "Mods" / "TestMod" / "Init.con"])
            an.load_level()
            an.validate_references()

            errors = [d for d in an.diagnostics if d.severity == "ERROR"]
            self.assertEqual([], errors, f"Generated mod skeleton produced errors: {[e.format() for e in errors]}")
            bad_codes = {d.code for d in an.diagnostics}
            self.assertNotIn("BAD_ENVMAP_PREFIX", bad_codes)
            self.assertNotIn("BAD_RCM_FACE_PREFIX", bad_codes)
            self.assertNotIn("BF2_CONTAMINATION", bad_codes)
            self.assertNotIn("UNKNOWN_CLASS_METHOD", bad_codes)
            self.assertNotIn("UNKNOWN_ENGINE_PROPERTY", bad_codes)

            # Re-applying refuses to overwrite existing files
            res2 = _run_node_json(
                f"""
                const s = require('./src/scaffold');
                const plan = s.buildScaffoldPlan({{
                    blueprintKind: 'mod',
                    name: 'TestMod',
                    parentDir: '{parent_str}'
                }});
                console.log(JSON.stringify(s.applyScaffoldPlan(plan)));
                """
            )
            self.assertFalse(res2["ok"])
            self.assertGreater(len(res2["conflicts"]), 0)


class TestQuickFixes(unittest.TestCase):
    def test_con_and_rcm_quick_fixes(self) -> None:
        res = _run_node_json(
            """
            const qf = require('./src/quick_fixes');
            const ext = require('./src/extension');
            const docs = ext.loadDocs(process.cwd());

            function applyFirst(langId, lines, diag, filePath = 'test.con') {
                const fixes = qf.computeQuickFixes({
                    languageId: langId,
                    filePath,
                    lines,
                    diagnostics: [diag],
                    docs,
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

            console.log(JSON.stringify({
                envmap: applyFirst('bf1942',
                    ['ShaderManager.setTextureParam envmap MyMod/levels/El_Alamein/Textures/ENVMAP_G_.rcm'],
                    { code: 'BAD_ENVMAP_PREFIX', message: '', line: 0 }
                ),
                rcmFace: applyFirst('rcm',
                    ['PositiveX = MyMod\\\\levels\\\\El_Alamein\\\\Textures\\\\env_01.dds'],
                    { code: 'BAD_RCM_FACE_PREFIX', message: '', line: 0 },
                    'ENVMAP_G_.rcm'
                ),
                dupCreate: applyFirst('bf1942',
                    ['ObjectTemplate.create PlayerControlObject Sherman'],
                    { code: 'DUPLICATE_TEMPLATE_CREATE', message: '', line: 0 }
                ),
                activeSafe: applyFirst('bf1942',
                    ['ObjectTemplate.activeSafe PlayerControlObject Sherman'],
                    { code: 'BF2_CONTAMINATION', message: '', line: 0 }
                ),
                genericFireArm: applyFirst('bf1942',
                    ['ObjectTemplate.create GenericFireArm MyRifle'],
                    { code: 'BF2_CONTAMINATION', message: '', line: 0 }
                ),
                vec3: applyFirst('bf1942',
                    ['renderer.animatedMeshAmbientColor 0.25'],
                    { code: 'VEC3_SCALAR_SHORTHAND', message: '', line: 0 }
                ),
                menuPrefix: applyFirst('bf1942',
                    ['game.setLoadPicture "bf1942/levels/Wake/Menu/load.tga"'],
                    { code: 'MISSING_MENU_TEXTURE', message: "did you forget the leading '../../' prefix?", line: 0 }
                ),
                typoProp: applyFirst('bf1942',
                    ['ObjectTemplate.create HandFireArms Colt', 'ObjectTemplate.setAmomBarPosX 10'],
                    { code: 'UNKNOWN_ENGINE_PROPERTY', message: '', line: 1 }
                ),
                typoType: applyFirst('bf1942',
                    ['ObjectTemplate.create PlayerControlObjec Sherman'],
                    { code: 'UNKNOWN_TEMPLATE_TYPE', message: '', line: 0 }
                ),
                unclosedIf: applyFirst('bf1942',
                    ['if v_arg1 == host', 'echo hi'],
                    { code: 'SYNTAX_UNCLOSED_IF', message: '', line: 0 }
                ),
                strayEndif: applyFirst('bf1942',
                    ['    endif'],
                    { code: 'SYNTAX_UNEXPECTED_ENDIF', message: '', line: 0 }
                )
            }));
            """
        )

        self.assertEqual(res["envmap"]["lines"][0], "ShaderManager.setTextureParam envmap bf1942/levels/El_Alamein/Textures/ENVMAP_G_.rcm")
        self.assertEqual(res["rcmFace"]["lines"][0], "PositiveX = bf1942\\levels\\El_Alamein\\Textures\\env_01.dds")
        self.assertEqual(res["dupCreate"]["lines"][0], "ObjectTemplate.active Sherman")
        self.assertEqual(res["activeSafe"]["lines"][0], "ObjectTemplate.active Sherman")
        self.assertEqual(res["genericFireArm"]["lines"][0], "ObjectTemplate.create HandFireArms MyRifle")
        self.assertEqual(res["genericFireArm"]["count"], 2)  # HandFireArms + FireArms
        self.assertEqual(res["vec3"]["lines"][0], "renderer.animatedMeshAmbientColor 0.25/0.25/0.25")
        self.assertEqual(res["menuPrefix"]["lines"][0], 'game.setLoadPicture "../../bf1942/levels/Wake/Menu/load.tga"')
        self.assertEqual(res["typoProp"]["lines"][1].lower(), "objecttemplate.setammobarposx 10")
        self.assertEqual(res["typoType"]["lines"][0], "ObjectTemplate.create PlayerControlObject Sherman")
        self.assertEqual(res["unclosedIf"]["lines"][1], "echo hi\nendif")
        self.assertEqual(res["strayEndif"]["lines"][0], "    rem endif")

    def test_ssc_and_rs_quick_fixes(self) -> None:
        res = _run_node_json(
            """
            const qf = require('./src/quick_fixes');

            function applyFirst(langId, lines, diag, filePath = 'mesh.rs') {
                const fixes = qf.computeQuickFixes({
                    languageId: langId,
                    filePath,
                    lines,
                    diagnostics: [diag],
                    docs: null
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

            console.log(JSON.stringify({
                sscTypoEnd: applyFirst('bf1942-ssc',
                    ['beginEffect', '    controlDestination Volume', 'endEffec'],
                    { code: 'SSC_UNCLOSED_EFFECT', message: '', line: 0 },
                    'test.ssc'
                ),
                sscDest: applyFirst('bf1942-ssc',
                    ['    controlDestination Pan'],
                    { code: 'SSC_INVALID_EFFECT_DEST', message: '', line: 0 },
                    'test.ssc'
                ),
                sscPitch: applyFirst('bf1942-ssc',
                    ['randomStartPitch 0.03'],
                    { code: 'SSC_INVALID_RANDOM_PITCH', message: '', line: 0 },
                    'test.ssc'
                ),
                rsDotDot: applyFirst('bf1942-rs',
                    ['    texture "../texture/Tank";'],
                    { code: 'RS_TEXTURE_PARENT_TRAVERSAL', message: '', line: 0 }
                ),
                rsBlend: applyFirst('bf1942-rs',
                    ['    blendDest invSourceAlpa;'],
                    { code: 'RS_INVALID_BLEND_MODE', message: '', line: 0 }
                ),
                rsBool: applyFirst('bf1942-rs',
                    ['    lighting 1;'],
                    { code: 'RS_INVALID_BOOL', message: '', line: 0 }
                ),
                rsAlpha255: applyFirst('bf1942-rs',
                    ['    alphaTestRef 128;'],
                    { code: 'RS_ALPHATEST_OUT_OF_RANGE', message: '', line: 0 }
                ),
                rsColor: applyFirst('bf1942-rs',
                    ['    materialDiffuse 0.5;'],
                    { code: 'RS_INVALID_COLOR', message: '', line: 0 }
                ),
                rsWaterOnMesh: applyFirst('bf1942-rs',
                    ['subshader "Mat0" "PatchTerrain/Water"'],
                    { code: 'RS_WATER_SHADER_ON_MESH', message: '', line: 0 }
                ),
                rsBrace: applyFirst('bf1942-rs',
                    ['subshader "Mat0" "StandardMesh/Default"', '{', '    lighting true;'],
                    { code: 'RS_UNBALANCED_BRACES', message: "Unclosed opening brace '{'", line: 1 }
                )
            }));
            """
        )

        self.assertEqual(res["sscTypoEnd"]["lines"][2], "endEffect")
        self.assertEqual(res["sscDest"]["lines"][0], "    controlDestination Volume")
        self.assertEqual(res["sscDest"]["count"], 2)
        self.assertEqual(res["sscPitch"]["lines"][0], "randomStartPitch 0.03 / 0.03")
        self.assertEqual(res["rsDotDot"]["lines"][0], '    texture "texture/Tank";')
        self.assertEqual(res["rsBlend"]["lines"][0], "    blendDest invSourceAlpha;")
        self.assertEqual(res["rsBool"]["lines"][0], "    lighting true;")
        self.assertEqual(res["rsAlpha255"]["lines"][0], "    alphaTestRef 0.502;")
        self.assertEqual(res["rsAlpha255"]["count"], 2)  # normalize/255 + clamp 1.0
        self.assertEqual(res["rsColor"]["lines"][0], "    materialDiffuse 0.5 0.5 0.5;")
        self.assertEqual(res["rsWaterOnMesh"]["lines"][0], 'subshader "Mat0" "StandardMesh/Default"')
        self.assertEqual(res["rsBrace"]["lines"][2], "    lighting true;\n}")


if __name__ == "__main__":
    unittest.main()
