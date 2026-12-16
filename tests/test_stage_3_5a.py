#!/usr/bin/env python3
"""Unit tests for Stage 3.5A: --mod-root 5-layer hybrid VFS and envmap/.rcm validation.

Runs with pure Python stdlib anywhere (`python tests/test_stage_3_5a.py`).
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

TEST_DIR = Path(__file__).resolve().parent
REPO_ROOT = TEST_DIR.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from Scripts.tools import bf42_tool, rfa_bridge  # noqa: E402


class TestModRootLayerDiscovery(unittest.TestCase):
    def test_git_src_mod_root_with_embedded_bf1942(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "src"
            (src / "objects" / "handweapons" / "A295").mkdir(parents=True)
            (src / "bf1942" / "game").mkdir(parents=True)
            (src / "Mods" / "bf1942" / "Archives").mkdir(parents=True)
            (src / "Mods" / "bf1942" / "Archives" / "objects.rfa").write_bytes(b"RFA")
            (src / "Mods" / "GCMOD").mkdir(parents=True)
            (src / "Mods" / "GCMOD" / "init.con").write_text(
                "game.setCustomGameName GCMOD\ngame.addModPath Mods/GCMOD/\ngame.addModPath Mods/bf1942/\n",
                encoding="utf-8",
            )

            resolved = rfa_bridge.resolve_unpacked_mod_root(root)
            self.assertEqual(resolved, src.resolve())

            stack = rfa_bridge.discover_mod_root_layers(root)
            self.assertEqual(stack["mod_name"], "GCMOD")
            self.assertEqual(stack["mod_root"], src.resolve())
            self.assertEqual([lbl for lbl, _ in stack["rfa_layers"]], ["BF1942"])
            self.assertEqual(stack["base_dir_layers"], [("MOD:GCMOD", src.resolve())])

    def test_classic_unpacked_root_fallback_and_hybrid_cascade(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            game_dir = base / "GameInstall"
            (game_dir / "Mods" / "bf1942" / "Archives").mkdir(parents=True)
            (game_dir / "Mods" / "bf1942" / "Archives" / "Objects.rfa").write_bytes(b"RFA")
            (game_dir / "Mods" / "ParentMod" / "Archives").mkdir(parents=True)
            (game_dir / "Mods" / "ParentMod" / "Archives" / "Objects.rfa").write_bytes(b"RFA")
            # Stale installed copy of SubMod should NOT be loaded when developing SubMod unpacked
            (game_dir / "Mods" / "SubMod" / "Archives").mkdir(parents=True)
            (game_dir / "Mods" / "SubMod" / "Archives" / "Objects.rfa").write_bytes(b"STALE")

            dev_root = base / "SubModDev"
            (dev_root / "objects").mkdir(parents=True)
            (dev_root / "bf1942" / "game").mkdir(parents=True)
            (dev_root / "Mods" / "SubMod" / "Archives").mkdir(parents=True)
            (dev_root / "Mods" / "SubMod" / "Archives" / "standardMesh.rfa").write_bytes(b"HYBRID")
            (dev_root / "Mods" / "SubMod" / "Init.con").write_text(
                "game.setCustomGameName SubMod\n"
                "game.addModPath Mods/SubMod/\n"
                "game.addModPath Mods/ParentMod/\n"
                "game.addModPath Mods/bf1942/\n",
                encoding="utf-8",
            )

            stack = rfa_bridge.discover_mod_root_layers(dev_root, fallback_game_dir=game_dir)
            self.assertEqual(stack["mod_name"], "SubMod")
            self.assertEqual(
                [lbl for lbl, _ in stack["rfa_layers"]],
                ["BF1942", "MOD:ParentMod", "MOD_HYBRID:SubMod"],
            )
            # Verify hybrid layer came from dev_root, NOT stale GameInstall/Mods/SubMod
            hybrid_paths = stack["rfa_layers"][2][1]
            self.assertEqual(hybrid_paths[0].parent, (dev_root / "Mods" / "SubMod" / "Archives").resolve())


class TestEnvmapAndRcmValidation(unittest.TestCase):
    def test_catches_battlecraft_prefix_and_missing_faces(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "MyMap"
            (lvl / "Textures").mkdir(parents=True)
            (lvl / "Init.con").write_text(
                "ShaderManager.setTextureParam envmap interstate\\levels\\MyMap\\Textures\\ENVMAP_G_.rcm\n"
                "ShaderManager.setTextureParam envmap bf1942\\levels\\MyMap\\Textures\\ENVMAP_G_.rcm\n",
                encoding="utf-8",
            )
            (lvl / "Textures" / "ENVMAP_G_.rcm").write_text(
                "[CubeMap]\n"
                "PositiveX = interstate\\levels\\MyMap\\Textures\\env_01.dds\n"
                "NegativeX = bf1942\\levels\\MyMap\\Textures\\env_missing.dds\n"
                "PositiveY = bf1942\\levels\\MyMap\\Textures\\env_ok.dds\n",
                encoding="utf-8",
            )
            (lvl / "Textures" / "env_ok.dds").write_bytes(b"DDS ")

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            codes = [d.code for d in analyzer.diagnostics]
            self.assertIn("BAD_ENVMAP_PREFIX", codes)
            self.assertIn("BAD_RCM_FACE_PREFIX", codes)
            self.assertIn("MISSING_RCM_FACE", codes)
            self.assertNotIn("MISSING_ENVMAP_RCM", [d.code for d in analyzer.diagnostics if "bf1942" in d.message])

    def test_clean_envmap_and_rcm_produce_zero_envmap_warnings(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "CleanMap"
            (lvl / "Textures").mkdir(parents=True)
            (lvl / "Init.con").write_text(
                "ShaderManager.setTextureParam envmap bf1942\\levels\\CleanMap\\Textures\\ENVMAP_G_.rcm\n",
                encoding="utf-8",
            )
            faces = ["PositiveX", "NegativeX", "PositiveY", "NegativeY", "PositiveZ", "NegativeZ"]
            rcm_lines = ["[CubeMap]"]
            for i, f in enumerate(faces, 1):
                rcm_lines.append(f"{f} = bf1942\\levels\\CleanMap\\Textures\\env_{i}.dds")
                (lvl / "Textures" / f"env_{i}.dds").write_bytes(b"DDS ")
            (lvl / "Textures" / "ENVMAP_G_.rcm").write_text("\n".join(rcm_lines) + "\n", encoding="utf-8")

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            env_codes = {
                d.code for d in analyzer.diagnostics
                if d.code in ("BAD_ENVMAP_PREFIX", "MISSING_ENVMAP_RCM", "BAD_RCM_FACE_PREFIX", "MISSING_RCM_FACE")
            }
            self.assertEqual(env_codes, set())


if __name__ == "__main__":
    unittest.main(verbosity=2)
