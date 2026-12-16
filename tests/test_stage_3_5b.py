#!/usr/bin/env python3
"""Unit & integration tests for Stage 3.5B Part 1:
- Junk filtering & canonical forward-slash VFS prefixing (collect_packable_files)
- Next numeric _00x.rfa patch naming (compute_next_patch_name)
- Real LZO .rfa packing, SHA-256 delta diffing, and _001.rfa delta patch round-trip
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

from Scripts.tools import rfa_bridge  # noqa: E402


class TestPackHelpers(unittest.TestCase):
    def test_junk_filter_and_canonical_level_prefix(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "MyRaceMap"
            (lvl / "Conquest").mkdir(parents=True)
            (lvl / ".git").mkdir(parents=True)
            (lvl / "Init.con").write_text("rem init\n", encoding="utf-8")
            (lvl / "Conquest" / "ObjectSpawns.con").write_text("rem spawns\n", encoding="utf-8")
            (lvl / "Init.con.bak").write_text("backup junk\n", encoding="utf-8")
            (lvl / "MyRaceMap.lst").write_text("junk lst\n", encoding="utf-8")
            (lvl / "Thumbs.db").write_bytes(b"\x00\x01")
            (lvl / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")

            packed, skipped = rfa_bridge.collect_packable_files(lvl, "bf1942/levels/MyRaceMap")
            internal_paths = [p for p, _ in packed]
            self.assertEqual(
                internal_paths,
                [
                    "bf1942/levels/MyRaceMap/Conquest/ObjectSpawns.con",
                    "bf1942/levels/MyRaceMap/Init.con",
                ],
            )
            self.assertIn("Init.con.bak", skipped)
            self.assertIn("MyRaceMap.lst", skipped)
            self.assertIn("Thumbs.db", skipped)

    def test_compute_next_patch_name(self) -> None:
        self.assertEqual(
            rfa_bridge.compute_next_patch_name("El_Alamein", [Path("El_Alamein.rfa")]),
            "El_Alamein_001.rfa",
        )
        self.assertEqual(
            rfa_bridge.compute_next_patch_name(
                "El_Alamein",
                [Path("El_Alamein.rfa"), Path("El_Alamein_001.rfa"), Path("El_Alamein_003.rfa")],
            ),
            "El_Alamein_004.rfa",
        )
        self.assertEqual(
            rfa_bridge.compute_next_patch_name("Objects", [Path("Objects.rfa"), Path("Sound_005.rfa")]),
            "Objects_001.rfa",
        )


class TestRealRfaPackAndDeltaRoundTrip(unittest.TestCase):
    def test_pack_level_then_sha256_delta_patch_round_trip(self) -> None:
        bridge = rfa_bridge.RfaBridge()
        try:
            bridge.probe()
        except rfa_bridge.RfaBridgeError as exc:
            self.skipTest(f"External RFA backend unavailable in this Python env: {exc.message}")

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            lvl = root / "TestMap"
            (lvl / "Textures").mkdir(parents=True)
            (lvl / "Init.con").write_text("rem v1\nrun StaticObjects\n", encoding="utf-8")
            (lvl / "StaticObjects.con").write_text("rem static v1\n", encoding="utf-8")
            (lvl / "Textures" / "sky.dds").write_bytes(b"DDS_FAKE_PAYLOAD_1234567890" * 10)
            (lvl / "Temp.bak").write_text("should be skipped", encoding="utf-8")

            # 1. Full pack -> TestMap.rfa
            base_rfa = root / "build" / "TestMap.rfa"
            pairs, skipped = rfa_bridge.collect_packable_files(lvl, "bf1942/levels/TestMap")
            self.assertEqual(len(skipped), 1)
            pack_res = bridge.pack_files(base_rfa, pairs, compressed=True)
            self.assertTrue(base_rfa.is_file())
            self.assertEqual(pack_res["file_count"], 3)

            listed = bridge.list_entries(base_rfa)
            self.assertEqual(
                sorted(e["path"] for e in listed),
                [
                    "bf1942/levels/TestMap/Init.con",
                    "bf1942/levels/TestMap/StaticObjects.con",
                    "bf1942/levels/TestMap/Textures/sky.dds",
                ],
            )

            # 2. Modify 1 file + add 1 new file, leave 2 files untouched
            (lvl / "Init.con").write_text("rem v2 updated!\nrun StaticObjects\n", encoding="utf-8")
            (lvl / "Conquest").mkdir(parents=True)
            (lvl / "Conquest" / "ObjectSpawns.con").write_text("rem new spawns\n", encoding="utf-8")

            # 3. Byte-hash delta diff against TestMap.rfa
            diff = rfa_bridge.diff_dir_against_rfas(bridge, lvl, "bf1942/levels/TestMap", [base_rfa])
            self.assertEqual(len(diff["added"]), 1)
            self.assertEqual(diff["added"][0]["internal_path"], "bf1942/levels/TestMap/Conquest/ObjectSpawns.con")
            self.assertEqual(len(diff["modified"]), 1)
            self.assertEqual(diff["modified"][0]["internal_path"], "bf1942/levels/TestMap/Init.con")
            self.assertEqual(diff["unchanged_count"], 2)
            self.assertEqual(diff["missing_from_disk_count"], 0)

            # 4. Pack ONLY delta files -> TestMap_001.rfa
            patch_name = rfa_bridge.compute_next_patch_name("TestMap", [base_rfa])
            self.assertEqual(patch_name, "TestMap_001.rfa")
            patch_rfa = root / "build" / patch_name
            delta_pairs = [
                (item["internal_path"], Path(item["disk_path"]))
                for item in (diff["added"] + diff["modified"])
            ]
            patch_res = bridge.pack_files(patch_rfa, delta_pairs, compressed=True)
            self.assertEqual(patch_res["file_count"], 2)

            patch_listed = bridge.list_entries(patch_rfa)
            self.assertEqual(
                sorted(e["path"] for e in patch_listed),
                [
                    "bf1942/levels/TestMap/Conquest/ObjectSpawns.con",
                    "bf1942/levels/TestMap/Init.con",
                ],
            )
            extracted = bridge.read_file(patch_rfa, "bf1942/levels/TestMap/Init.con")
            self.assertIn("v2 updated!", extracted)

            # 5. Diffing again against [TestMap.rfa, TestMap_001.rfa] should show 0 changes!
            diff2 = rfa_bridge.diff_dir_against_rfas(bridge, lvl, "bf1942/levels/TestMap", [base_rfa, patch_rfa])
            self.assertEqual(len(diff2["added"]), 0)
            self.assertEqual(len(diff2["modified"]), 0)
            self.assertEqual(diff2["unchanged_count"], 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
