#!/usr/bin/env python3
"""Parity and invalidation tests for Step B whole-file disk parse cache in bf42_tool.py."""

from __future__ import annotations

import os
import struct
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
TOOLS_DIR = REPO_ROOT / "Scripts" / "tools"
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from Scripts.tools import bf42_tool as t  # noqa: E402


def _make_minimal_sm_with_col(mat_id: int) -> bytes:
    """Construct a minimal binary blob containing one StandardMesh COL block with 1 face."""
    # _SM_COL_MAGIC(8B) + nv(4B) + nv*16B + nf(4B) + nf*(3*u16 + u16 mat_id)
    hdr = b"\x00" * 16 + t._SM_COL_MAGIC
    verts = struct.pack("<I", 1) + (b"\x00" * 16)
    faces = struct.pack("<I4H", 1, 0, 0, 0, mat_id)
    return hdr + verts + faces


class TestWholeFileParseCache(unittest.TestCase):
    def _build_synthetic_mod(self, root: Path) -> Path:
        mod_root = root / "TestMod"
        (mod_root / "objects" / "Vehicles" / "Tank").mkdir(parents=True)
        (mod_root / "objects" / "Effects").mkdir(parents=True)
        (mod_root / "bf1942" / "game" / "damage_system").mkdir(parents=True)
        (mod_root / "standardmesh").mkdir(parents=True)
        (mod_root / "bf1942" / "levels" / "MapA" / "Conquest").mkdir(parents=True)
        (mod_root / "bf1942" / "levels" / "MapB").mkdir(parents=True)

        (mod_root / "bf1942" / "game" / "materialManagerDefine.con").write_text(
            "MaterialManager.material 10\nMaterialManager.material 45\n",
            encoding="utf-8",
        )
        (mod_root / "bf1942" / "game" / "materialManagerSettings.con").write_text(
            "run damage_system/m10.con\n",
            encoding="utf-8",
        )
        (mod_root / "bf1942" / "game" / "damage_system" / "m10.con").write_text(
            "MaterialManager.attGroup 10\nMaterialManager.defGroup 999\nMaterialManager.setDamageMod 1.0\n",
            encoding="utf-8",
        )
        (mod_root / "objects" / "Vehicles" / "Tank" / "Objects.con").write_text(
            "\n".join([
                "rem Tank definition",
                "ObjectTemplate.create PlayerControlObject MyTank",
                "ObjectTemplate.geometry MyTank_M1",
                "ObjectTemplate.setMaterial 45",
                "ObjectTemplate.addTemplate MyTurret",
                "ObjectTemplate.setPosition 0/1.5/0",
                "ObjectTemplate.create RotationalBundle MyTurret",
                "ObjectTemplate.setMaxSpeed 10/10/0",
                "ObjectTemplate.bogusCommand 123",
                "beginrem",
                "ObjectTemplate.activeSafe Foo",
                "endrem",
                "ObjectTemplate.active MyTank",
                "ObjectTemplate.setHitpoints 100",
                "",
            ]),
            encoding="utf-8",
        )
        (mod_root / "objects" / "Vehicles" / "Tank" / "Geometries.con").write_text(
            "GeometryTemplate.create StandardMesh MyTank_M1\nGeometryTemplate.file MyTank_M1\n",
            encoding="utf-8",
        )
        # Cross-file ObjectTemplate.active editing MyTank (type must come from Objects.con)
        (mod_root / "objects" / "Vehicles" / "Tank" / "Physics.con").write_text(
            "ObjectTemplate.active MyTank\nObjectTemplate.setObjectTemplate 1 BadOnPco\n",
            encoding="utf-8",
        )
        # Disk .sm mesh with undefined material ID 802
        (mod_root / "standardmesh" / "MyTank_M1.sm").write_bytes(_make_minimal_sm_with_col(802))

        # Level MapA: includes duplicate-create type collision + Object.create + cross-level ref
        (mod_root / "bf1942" / "levels" / "MapA" / "Init.con").write_text(
            "run Conquest/ObjectSpawnTemplates.con\nObject.create MyTank\n",
            encoding="utf-8",
        )
        (mod_root / "bf1942" / "levels" / "MapA" / "Conquest" / "ObjectSpawnTemplates.con").write_text(
            "ObjectTemplate.create ObjectSpawner MyTank\nObjectTemplate.setObjectTemplate 1 MyTank\n",
            encoding="utf-8",
        )
        # Level MapB: references MapA texture (cross-level dep) and MyTurret (defined only in Objects.con)
        (mod_root / "bf1942" / "levels" / "MapB" / "Init.con").write_text(
            "textureManager.alternativePath ../../bf1942/levels/MapA/Textures\nObject.create MyTurret\n",
            encoding="utf-8",
        )
        return mod_root

    def test_warm_cache_matches_cold_nocache_bit_for_bit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            mod_root = self._build_synthetic_mod(tmp_path)
            cache_dir = tmp_path / "cache"
            bridge = t.RfaBridge()

            # 1. Cold no-cache reference run
            cm_off = t.LayerCacheManager(cache_dir=cache_dir, enabled=False)
            res_nocache = t.run_audit_mod(
                game_dir=None,
                mod_name="TestMod",
                mod_root=mod_root,
                mode="all",
                bridge=bridge,
                cache_mgr=cm_off,
                include_levels=True,
            )

            # 2. First cached run (populates marshal cache)
            cm_fill = t.LayerCacheManager(cache_dir=cache_dir, enabled=True)
            res_fill = t.run_audit_mod(
                game_dir=None,
                mod_name="TestMod",
                mod_root=mod_root,
                mode="all",
                bridge=bridge,
                cache_mgr=cm_fill,
                include_levels=True,
            )
            self.assertGreater(cm_fill.stats["con_misses"], 0)
            self.assertGreater(cm_fill.stats["sm_misses"], 0)

            # 3. Warm cached run (fresh LayerCacheManager reading from disk marshal)
            cm_warm = t.LayerCacheManager(cache_dir=cache_dir, enabled=True)
            res_warm = t.run_audit_mod(
                game_dir=None,
                mod_name="TestMod",
                mod_root=mod_root,
                mode="all",
                bridge=bridge,
                cache_mgr=cm_warm,
                include_levels=True,
            )
            self.assertEqual(cm_warm.stats["con_misses"], 0)
            self.assertEqual(cm_warm.stats["sm_misses"], 0)
            self.assertGreater(cm_warm.stats["con_hits"], 0)
            self.assertGreater(cm_warm.stats["sm_hits"], 0)

            # Bit-for-bit parity across all diagnostics, levels, and duplicate-create collisions
            self.assertEqual(res_fill, res_nocache)
            self.assertEqual(res_warm, res_nocache)

    def test_edit_single_file_invalidates_only_that_file_and_updates_cross_refs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            mod_root = self._build_synthetic_mod(tmp_path)
            cache_dir = tmp_path / "cache"
            bridge = t.RfaBridge()

            # Warm up cache
            cm1 = t.LayerCacheManager(cache_dir=cache_dir, enabled=True)
            res1 = t.run_audit_mod(
                game_dir=None, mod_name="TestMod", mod_root=mod_root,
                mode="all", bridge=bridge, cache_mgr=cm1, include_levels=True,
            )
            codes1 = {d["code"] for r in res1["results"] for d in r["diagnostics"]}
            self.assertIn("UNDEFINED_COL_MATERIAL", codes1)

            # Edit 1: fix .sm COL material 802 -> 45 (bump mtime by +2s for filesystem granularity)
            sm_path = mod_root / "standardmesh" / "MyTank_M1.sm"
            sm_path.write_bytes(_make_minimal_sm_with_col(45))
            st = sm_path.stat()
            os.utime(sm_path, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))

            # Edit 2: rename MyTurret -> MyTurretRenamed in Objects.con (must trigger MISSING_TEMPLATE in MapB!)
            obj_con = mod_root / "objects" / "Vehicles" / "Tank" / "Objects.con"
            txt = obj_con.read_text(encoding="utf-8").replace("MyTurret", "MyTurretRenamed")
            obj_con.write_text(txt, encoding="utf-8")
            st2 = obj_con.stat()
            os.utime(obj_con, ns=(st2.st_atime_ns, st2.st_mtime_ns + 2_000_000_000))

            cm2 = t.LayerCacheManager(cache_dir=cache_dir, enabled=True)
            res2 = t.run_audit_mod(
                game_dir=None, mod_name="TestMod", mod_root=mod_root,
                mode="all", bridge=bridge, cache_mgr=cm2, include_levels=True,
            )
            self.assertEqual(cm2.stats["sm_misses"], 1, "only the edited .sm file should re-scan")
            self.assertEqual(cm2.stats["con_misses"], 1, "only the edited .con file should re-parse")
            self.assertGreater(cm2.stats["con_hits"], 0, "all untouched .con files must hit cache")

            # Verify bit-for-bit parity with cold --no-cache after edits
            cm_off = t.LayerCacheManager(cache_dir=cache_dir, enabled=False)
            res2_nocache = t.run_audit_mod(
                game_dir=None, mod_name="TestMod", mod_root=mod_root,
                mode="all", bridge=bridge, cache_mgr=cm_off, include_levels=True,
            )
            self.assertEqual(res2, res2_nocache)

            codes2 = {d["code"] for r in res2["results"] for d in r["diagnostics"]}
            self.assertNotIn("UNDEFINED_COL_MATERIAL", codes2)
            # MapB still calls Object.create MyTurret -> caught by Phase-2 cross-ref check!
            mapb_diags = [d for r in res2["results"] if r["level"] == "Level: MapB" for d in r["diagnostics"]]
            self.assertTrue(any(d["code"] == "MISSING_TEMPLATE" and "myturret" in d["message"].lower() for d in mapb_diags))


if __name__ == "__main__":
    unittest.main()
