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

            # 6. Merge stack [TestMap.rfa, TestMap_001.rfa] and verify winner & shadowed base tracking
            merged = rfa_bridge.merge_rfa_stack_entries(bridge, [base_rfa, patch_rfa])
            self.assertEqual(merged["total_files"], 4)
            self.assertEqual(merged["patched_files"], 2)
            self.assertEqual(merged["overridden_files"], 1)
            by_norm = {e["norm"]: e for e in merged["entries"]}
            init_entry = by_norm["bf1942/levels/testmap/init.con"]
            self.assertEqual(init_entry["winner_rfa"], "TestMap_001.rfa")
            self.assertTrue(init_entry["overrides"])
            self.assertEqual(init_entry["base_rfa"], "TestMap.rfa")
            spawns_entry = by_norm["bf1942/levels/testmap/conquest/objectspawns.con"]
            self.assertEqual(spawns_entry["winner_rfa"], "TestMap_001.rfa")
            self.assertTrue(spawns_entry["is_patched"])
            self.assertFalse(spawns_entry["overrides"])


class TestModPackAndXmlCompile(unittest.TestCase):
    SAMPLE_LEXICON_XML = (
        "<?xml version='1.0' encoding='utf-8'?>\n"
        "<lexicon>\n"
        "  <entry word=\"TEST_TITLE\">\n"
        "    <col language=\"English\">Test Mod</col>\n"
        "    <col language=\"German\">Test Mod DE</col>\n"
        "  </entry>\n"
        "</lexicon>\n"
    )

    SAMPLE_MEME_XML = (
        "<?xml version='1.0' encoding='utf-8'?>\n"
        "<MemeFile>\n"
        "  <NameNode />\n"
        "</MemeFile>\n"
    )

    def _build_synthetic_mod_repo(self, root: Path) -> Path:
        repo = root / "MyModRepo"
        src = repo / "src"
        (src / "objects" / "Vehicles" / "Jeep").mkdir(parents=True)
        (src / "menu").mkdir(parents=True)
        (src / "bf1942" / "game").mkdir(parents=True)
        (src / "bf1942" / "levels" / "TestMap").mkdir(parents=True)
        (src / "Mods" / "TestMod" / "Archives").mkdir(parents=True)
        (src / "Mods" / "TestMod" / "logs").mkdir(parents=True)
        # Non-canonical junk folders that must NEVER be packed into .rfa archives
        (src / ".git").mkdir(parents=True)
        (src / "backup").mkdir(parents=True)
        (src / "docs").mkdir(parents=True)

        (src / "objects" / "Vehicles" / "Jeep" / "Objects.con").write_text(
            "ObjectTemplate.create PlayerControlObject Jeep\n", encoding="utf-8"
        )
        (src / "menu" / "TestMenu.meme.xml").write_text(self.SAMPLE_MEME_XML, encoding="utf-8")
        (src / "menu" / "init.con").write_text("rem menu init\n", encoding="utf-8")
        (src / "bf1942" / "game" / "Init.con").write_text("rem game init\n", encoding="utf-8")
        (src / "bf1942" / "levels" / "TestMap" / "Init.con").write_text("rem map init\n", encoding="utf-8")
        (src / "Mods" / "TestMod" / "Init.con").write_text(
            'game.customGameName "TestMod"\ngame.addModPath Mods/TestMod/\ngame.addModPath Mods/bf1942/\n',
            encoding="utf-8",
        )
        (src / "Mods" / "TestMod" / "lexiconAll.xml").write_text(self.SAMPLE_LEXICON_XML, encoding="utf-8")
        (src / "Mods" / "TestMod" / "logs" / "debug.log").write_text("do not copy\n", encoding="utf-8")
        (src / "Mods" / "TestMod" / "Archives" / "Sound.rfa").write_bytes(b"FAKE_HYBRID_SOUND_RFA")
        (src / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
        (src / "backup" / "old.rfa").write_bytes(b"OLD_BACKUP")
        (src / "docs" / "notes.md").write_text("# notes\n", encoding="utf-8")
        return repo

    def test_plan_mod_pack_whitelists_canonical_dirs_and_detects_hybrid_and_xml(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            repo = self._build_synthetic_mod_repo(Path(td))
            plan = rfa_bridge.plan_mod_pack(repo)

            self.assertEqual(plan["mod_name"], "TestMod")
            keys = sorted(a["key"] for a in plan["archives"])
            self.assertEqual(keys, ["bf1942/game", "bf1942/levels/testmap", "menu", "objects"])
            # Non-canonical dirs must never appear
            self.assertNotIn("backup", keys)
            self.assertNotIn("docs", keys)
            self.assertNotIn(".git", keys)

            self.assertEqual(plan["core_archive_count"], 3)
            self.assertEqual(plan["level_archive_count"], 1)
            # Only Init.con is a loose manifest file (lexiconAll.xml, logs/, Archives/ excluded)
            self.assertEqual(plan["manifest_file_count"], 1)
            self.assertEqual([h["rel_archive"] for h in plan["hybrid_rfas"]], ["Sound.rfa"])
            self.assertEqual(len(plan["xml_targets"]), 2)
            self.assertEqual(plan["xml_stale_count"], 2)

    def test_real_compile_xml_and_full_mod_pack_roundtrip(self) -> None:
        bridge = rfa_bridge.RfaBridge()
        try:
            bridge.probe()
        except rfa_bridge.RfaBridgeError as exc:
            self.skipTest(f"External RFA backend unavailable in this Python env: {exc.message}")

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            repo = self._build_synthetic_mod_repo(root)
            src = repo / "src"

            # 1. Compile XMLs (changed-only -> compiles both lexiconAll.xml and TestMenu.meme.xml)
            xml1 = rfa_bridge.compile_mod_xmls(bridge, repo, only_changed=True)
            self.assertEqual(len(xml1["errors"]), 0)
            self.assertEqual(len(xml1["compiled"]), 2)
            self.assertEqual(len(xml1["skipped_up_to_date"]), 0)

            lex_dat = src / "Mods" / "TestMod" / "lexiconAll.dat"
            menu_bin = src / "menu" / "TestMenu"
            self.assertTrue(lex_dat.is_file())
            self.assertTrue(menu_bin.is_file())
            self.assertIn("LANGUAGE".encode("utf-16-le"), lex_dat.read_bytes())
            self.assertTrue(menu_bin.read_bytes().startswith(b"\x0cMemeFile 2.0"))

            # 2. Re-running changed-only skips both as up-to-date
            xml2 = rfa_bridge.compile_mod_xmls(bridge, repo, only_changed=True)
            self.assertEqual(len(xml2["compiled"]), 0)
            self.assertEqual(len(xml2["skipped_up_to_date"]), 2)

            # 3. Full mod pack into destination that ALREADY has an unrelated user file (must NOT be rmtree'd!)
            dest_mod = root / "build" / "TestMod"
            (dest_mod / "Settings").mkdir(parents=True)
            keep_file = dest_mod / "Settings" / "KeepMe.con"
            keep_file.write_text("rem preserved user setting\n", encoding="utf-8")

            res = rfa_bridge.pack_mod_release(
                bridge=bridge,
                mod_root=repo,
                dest_mod_dir=dest_mod,
                compile_xml=True,
                only_changed_xml=True,
                compressed=True,
            )
            self.assertEqual(res["mod_name"], "TestMod")
            self.assertEqual(res["total_archives"], 4)
            self.assertTrue(keep_file.is_file())

            # Verify packed archive locations & contents
            obj_rfa = dest_mod / "Archives" / "objects.rfa"
            menu_rfa = dest_mod / "Archives" / "menu.rfa"
            game_rfa = dest_mod / "Archives" / "bf1942" / "game.rfa"
            lvl_rfa = dest_mod / "Archives" / "bf1942" / "levels" / "TestMap.rfa"
            for p in (obj_rfa, menu_rfa, game_rfa, lvl_rfa):
                self.assertTrue(p.is_file(), f"Missing packed archive: {p}")

            # menu.rfa must contain compiled TestMenu & init.con, and MUST exclude TestMenu.meme.xml!
            menu_entries = sorted(e["path"].lower() for e in bridge.list_entries(menu_rfa))
            self.assertEqual(menu_entries, ["menu/init.con", "menu/testmenu"])

            # Manifest copied Init.con + compiled lexiconAll.dat, excluded lexiconAll.xml & logs/
            self.assertTrue((dest_mod / "Init.con").is_file())
            self.assertTrue((dest_mod / "lexiconAll.dat").is_file())
            self.assertFalse((dest_mod / "lexiconAll.xml").exists())
            self.assertFalse((dest_mod / "logs").exists())

            # Untouched hybrid Sound.rfa was preserved!
            self.assertEqual((dest_mod / "Archives" / "Sound.rfa").read_bytes(), b"FAKE_HYBRID_SOUND_RFA")

            # 4. Selective pack (--only objects, no hybrid copy)
            dest_sub = root / "build" / "TestModCore"
            res_sub = rfa_bridge.pack_mod_release(
                bridge=bridge,
                mod_root=repo,
                dest_mod_dir=dest_sub,
                only_keys=["objects"],
                copy_hybrid_rfas=False,
                compile_xml=False,
            )
            self.assertEqual(res_sub["total_archives"], 1)
            self.assertTrue((dest_sub / "Archives" / "objects.rfa").is_file())
            self.assertFalse((dest_sub / "Archives" / "bf1942" / "levels" / "TestMap.rfa").exists())
            self.assertFalse((dest_sub / "Archives" / "Sound.rfa").exists())


class TestEngineGroundedValidationUpgrades(unittest.TestCase):
    def test_one_way_set_prefix_unknown_property_vec3_and_duplicate_create(self) -> None:
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "CheckMap"
            (lvl / "Conquest").mkdir(parents=True)
            (lvl / "Coop").mkdir(parents=True)

            (lvl / "Init.con").write_text(
                "\n".join([
                    "water.deepColor 0.3",
                    "water.color 0.2/0.3/0.4",
                    "ObjectTemplate.create EffectBundle TestEB",
                    "ObjectTemplate.startOnEffects 1",
                    "ObjectTemplate.setStartOnEffects 1",
                    "ObjectTemplate.create SimpleObject TestSO",
                    "ObjectTemplate.setGeometry someMesh",
                    "ObjectTemplate.triggerRadius 100",
                    "ObjectTemplate.setHitpointss 50",
                    "ObjectTemplate.create AreaObject TestAO",
                    "ObjectTemplate.triggerRadius 100",
                    "ObjectTemplate.create LensFlare TestSun",
                    "ObjectTemplate.setBackFlareCount 0",
                    "ObjectTemplate.create Bundle TestSO",
                ]) + "\n",
                encoding="utf-8",
            )
            # Same spawner name in mutually exclusive gamemodes (Conquest vs Coop) must NOT warn;
            # duplicate within Conquest MUST warn!
            (lvl / "Conquest.con").write_text("run Conquest/ObjectSpawnTemplates\n", encoding="utf-8")
            (lvl / "Coop.con").write_text("run Coop/ObjectSpawnTemplates\n", encoding="utf-8")
            (lvl / "Conquest" / "ObjectSpawnTemplates.con").write_text(
                "ObjectTemplate.create ObjectSpawner TankSpawn\n"
                "ObjectTemplate.create ObjectSpawner TankSpawn\n",
                encoding="utf-8",
            )
            (lvl / "Coop" / "ObjectSpawnTemplates.con").write_text(
                "ObjectTemplate.create ObjectSpawner TankSpawn\n",
                encoding="utf-8",
            )

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()

            by_code = {}
            for d in analyzer.diagnostics:
                by_code.setdefault(d.code, []).append(d)

            # 1. Vec3 scalar shorthand flagged ONLY on water.deepColor 0.3
            vec3 = by_code.get("VEC3_SCALAR_SHORTHAND", [])
            self.assertEqual(len(vec3), 1)
            self.assertIn("water.deepColor", vec3[0].message)

            # 2. One-way set-prefix, unknown engine properties, and obsolete pre-release flare properties
            unk = by_code.get("UNKNOWN_ENGINE_PROPERTY", [])
            unk_msgs = "\n".join(d.message for d in unk)
            self.assertIn("objecttemplate.setstartoneffects", unk_msgs.lower())
            self.assertIn("ObjectTemplate.setHitpointss", unk_msgs)
            obs = by_code.get("OBSOLETE_ENGINE_PROPERTY", [])
            self.assertEqual(len(obs), 1)
            self.assertEqual(obs[0].severity, "INFO")
            self.assertIn("ObjectTemplate.setBackFlareCount", obs[0].message)

            # 3. Wrong-type triggerRadius flagged ONLY on SimpleObject, NOT AreaObject
            mm = by_code.get("PROPERTY_TYPE_MISMATCH", [])
            self.assertEqual(len(mm), 1)
            self.assertIn("SimpleObject", mm[0].message)

            # 4. Duplicate create: Bundle TestSO (ERROR type conflict) + Conquest TankSpawn (WARN),
            #    while Coop TankSpawn is NOT flagged against Conquest!
            dups = by_code.get("DUPLICATE_TEMPLATE_CREATE", [])
            self.assertEqual(len(dups), 2)
            sev_by_name = {(d.severity, "TestSO" in d.message) for d in dups}
            self.assertIn(("ERROR", True), sev_by_name)
            self.assertIn(("WARN", False), sev_by_name)

    def test_menu_texture_resolution_and_missing_prefix_hint(self) -> None:
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "MenuMap"
            (lvl / "Menu").mkdir(parents=True)
            (lvl / "Init.con").write_text("rem init\n", encoding="utf-8")
            (lvl / "Menu" / "loadscreen.tga").write_bytes(b"TGA")
            (lvl / "Menu" / "mapicon.dds").write_bytes(b"DDS")
            (lvl / "Menu" / "init.con").write_text(
                "\n".join([
                    "game.setLoadPicture ../../bf1942/levels/MenuMap/Menu/loadscreen.tga",
                    "game.setServerInfoIcon ../../bf1942/levels/MenuMap/Menu/mapicon",
                    "game.setLoadPicture bf1942/levels/MenuMap/Menu/loadscreen.tga",
                    "game.setServerInfoIcon ../../bf1942/levels/MenuMap/Menu/does_not_exist.dds",
                    "game.setServerInfoIcon ../../bf1942/levels/MenuMap/Menu/mapicon.tga",
                ]) + "\n",
                encoding="utf-8",
            )

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            menu_diags = [d for d in analyzer.diagnostics if d.code == "MISSING_MENU_TEXTURE"]
            self.assertEqual(len(menu_diags), 2)
            # Line 3 forgot leading '../../'
            self.assertEqual(menu_diags[0].line_no, 3)
            self.assertIn("../../", menu_diags[0].message)
            # Line 4 truly missing
            self.assertEqual(menu_diags[1].line_no, 4)
            self.assertIn("does_not_exist.dds", menu_diags[1].message)

    def test_environment_sound_load_validation(self) -> None:
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "SoundMap"
            (lvl / "Sounds").mkdir(parents=True)
            (lvl / "Init.con").write_text("run Sounds/Environment\n", encoding="utf-8")
            (lvl / "Sounds" / "Environment.ssc").write_text("newPatch\n", encoding="utf-8")
            (lvl / "Sounds" / "Environment.con").write_text(
                "EnvironmentSound.load Environment.ssc\n"
                "EnvironmentSound.load MissingAmbience.ssc\n",
                encoding="utf-8",
            )

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            ssc_diags = [d for d in analyzer.diagnostics if d.code == "MISSING_SOUND_SCRIPT"]
            self.assertEqual(len(ssc_diags), 1)
            self.assertEqual(ssc_diags[0].line_no, 2)
            self.assertIn("MissingAmbience.ssc", ssc_diags[0].message)

    def test_polluting_level_rfa_and_cross_level_run_resolution(self) -> None:
        from Scripts.tools import bf42_tool

        bridge = rfa_bridge.RfaBridge()
        try:
            bridge.probe()
        except rfa_bridge.RfaBridgeError as exc:
            self.skipTest(f"External RFA backend unavailable in this Python env: {exc.message}")

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gdir = root / "Game"
            lvls_rfa_dir = gdir / "Mods" / "bf1942" / "Archives" / "bf1942" / "levels"
            lvls_rfa_dir.mkdir(parents=True)

            # Pack MapA.rfa containing a cross-level template script
            mapa_disk = root / "src_mapa"
            (mapa_disk / "Objects").mkdir(parents=True)
            (mapa_disk / "Init.con").write_text("rem mapa\n", encoding="utf-8")
            (mapa_disk / "Objects" / "CustomTank.con").write_text(
                "ObjectTemplate.create SimpleObject CustomMapATank\n", encoding="utf-8"
            )
            pairs_a, _ = rfa_bridge.collect_packable_files(mapa_disk, "bf1942/levels/MapA")
            bridge.pack_files(lvls_rfa_dir / "MapA.rfa", pairs_a, compressed=True)

            # Pack MapB.rfa that (a) runs bf1942/levels/MapA/Objects/CustomTank and places CustomMapATank,
            # AND (b) includes a polluting root file 'Objects/Hijack.con' outside bf1942/levels/MapB/!
            mapb_init = root / "mapb_init.con"
            mapb_init.write_text(
                "run bf1942/levels/MapA/Objects/CustomTank\n"
                "Object.create CustomMapATank\n",
                encoding="utf-8",
            )
            hijack = root / "hijack.con"
            hijack.write_text("rem root polluting file\n", encoding="utf-8")
            mapb_rfa = lvls_rfa_dir / "MapB.rfa"
            bridge.pack_files(
                mapb_rfa,
                [
                    ("bf1942/levels/MapB/Init.con", mapb_init),
                    ("Objects/Hijack.con", hijack),
                ],
                compressed=True,
            )

            vfs = bf42_tool.VFSIndex(
                level_rfas=[mapb_rfa],
                rfa_bridge=bridge,
                game_dir=gdir,
                mod_name="bf1942",
            )
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            codes = [d.code for d in analyzer.diagnostics]
            self.assertIn("POLLUTING_LEVEL_ARCHIVE", codes)
            self.assertIn("CROSS_LEVEL_DEPENDENCY", codes)
            # Cross-level run was resolved from MapA.rfa -> NO false UNRESOLVED_RUN or MISSING_TEMPLATE!
            self.assertNotIn("UNRESOLVED_RUN", codes)
            self.assertNotIn("MISSING_TEMPLATE", codes)

    def test_cross_level_envmap_and_orphan_rcm(self) -> None:
        """Foreign envmap .rcm must not fall back to own .rcm, and unreferenced own .rcm must emit ORPHAN_FILE."""
        from Scripts.tools import bf42_tool

        bridge = rfa_bridge.RfaBridge()
        try:
            bridge.probe()
        except rfa_bridge.RfaBridgeError as exc:
            self.skipTest(f"External RFA backend unavailable in this Python env: {exc.message}")

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gdir = root / "Game"
            lvls_rfa_dir = gdir / "Mods" / "bf1942" / "Archives" / "bf1942" / "levels"
            lvls_rfa_dir.mkdir(parents=True)

            # Pack DonorMap.rfa with its own valid ENVMAP_G_.rcm
            donor_dir = root / "src_donor"
            (donor_dir / "Textures").mkdir(parents=True)
            (donor_dir / "Init.con").write_text(
                "ShaderManager.setTextureParam envmap bf1942\\levels\\DonorMap\\Textures\\ENVMAP_G_.rcm\n",
                encoding="utf-8",
            )
            (donor_dir / "Textures" / "ENVMAP_G_.rcm").write_text(
                "[CubeMap]\nPositiveX = bf1942\\levels\\DonorMap\\Textures\\face.dds\n",
                encoding="utf-8",
            )
            (donor_dir / "Textures" / "face.dds").write_bytes(b"DDS ")
            pairs_d, _ = rfa_bridge.collect_packable_files(donor_dir, "bf1942/levels/DonorMap")
            donor_rfa = lvls_rfa_dir / "DonorMap.rfa"
            bridge.pack_files(donor_rfa, pairs_d, compressed=True)

            # Pack TargetMap.rfa: loads DonorMap's .rcm, leaving its own ENVMAP_G_.rcm unused
            target_dir = root / "src_target"
            (target_dir / "Textures").mkdir(parents=True)
            (target_dir / "Init.con").write_text(
                "ShaderManager.setTextureParam envmap bf1942\\levels\\DonorMap\\Textures\\ENVMAP_G_.rcm\n",
                encoding="utf-8",
            )
            (target_dir / "Textures" / "ENVMAP_G_.rcm").write_text(
                "[CubeMap]\nPositiveX = bf1942\\levels\\MissingMap\\Textures\\missing.dds\n",
                encoding="utf-8",
            )
            pairs_t, _ = rfa_bridge.collect_packable_files(target_dir, "bf1942/levels/TargetMap")
            target_rfa = lvls_rfa_dir / "TargetMap.rfa"
            bridge.pack_files(target_rfa, pairs_t, compressed=True)

            # 1) DonorMap loads its own .rcm -> NO ORPHAN_FILE and NO CROSS_LEVEL_DEPENDENCY
            vfs_d = bf42_tool.VFSIndex(level_rfas=[donor_rfa], rfa_bridge=bridge, game_dir=gdir, mod_name="bf1942")
            an_d = bf42_tool.BF42Analyzer(vfs_d)
            an_d.load_level()
            an_d.validate_references()
            rcm_orphans_d = [d for d in an_d.diagnostics if d.code == "ORPHAN_FILE" and ".rcm" in d.file_path.lower()]
            self.assertEqual(rcm_orphans_d, [])

            # 2) TargetMap loads DonorMap's .rcm -> CROSS_LEVEL_DEPENDENCY on DonorMap,
            #    ORPHAN_FILE on TargetMap's own unused ENVMAP_G_.rcm, and NO MISSING_ENVMAP_RCM
            vfs_t = bf42_tool.VFSIndex(level_rfas=[target_rfa], rfa_bridge=bridge, game_dir=gdir, mod_name="bf1942")
            an_t = bf42_tool.BF42Analyzer(vfs_t)
            an_t.load_level()
            an_t.validate_references()
            codes_t = [d.code for d in an_t.diagnostics]
            self.assertIn("CROSS_LEVEL_DEPENDENCY", codes_t)
            self.assertNotIn("MISSING_ENVMAP_RCM", codes_t)
            rcm_orphans_t = [d for d in an_t.diagnostics if d.code == "ORPHAN_FILE" and "envmap_g_.rcm" in d.file_path.lower()]
            self.assertEqual(len(rcm_orphans_t), 1)
            # And _resolve_vfs_asset must return DonorMap's .rcm, NOT TargetMap's!
            resolved = an_t._resolve_vfs_asset("bf1942\\levels\\DonorMap\\Textures\\ENVMAP_G_.rcm")
            self.assertIsNotNone(resolved)
            self.assertTrue(resolved.layer.startswith("FOREIGN_LEVEL:"))

    def test_alternative_path_empty_folder_warning(self) -> None:
        """Warn on empty level-specific alternativePath, never on Texture/Europe or populated folders."""
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "AltMap"
            (lvl / "Texture").mkdir(parents=True)
            (lvl / "Texture" / "custom_tank.dds").write_bytes(b"DDS ")
            (lvl / "Init.con").write_text(
                "\n".join([
                    "textureManager.alternativePath Texture/Europe",
                    "textureManager.alternativePath bf1942/levels/AltMap/Texture",
                    "textureManager.alternativePath bf1942/levels/AltMap/MissingTex",
                ]) + "\n",
                encoding="utf-8",
            )

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            empty_diags = [d for d in analyzer.diagnostics if d.code == "EMPTY_ALTERNATIVE_PATH"]
            self.assertEqual(len(empty_diags), 1)
            self.assertEqual(empty_diags[0].line_no, 3)
            self.assertIn("MissingTex", empty_diags[0].message)

    def test_loose_bik_menu_texture_validation(self) -> None:
        """Loose .bik video textures on disk resolve for game.setLoadPicture, warn on music/, and hint if missing."""
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gdir = root / "BF1942"
            (gdir / "Mods" / "interstate" / "movies").mkdir(parents=True)
            (gdir / "Mods" / "interstate" / "movies" / "happycactus.bik").write_bytes(b"BIKi")
            (gdir / "Mods" / "interstate" / "music").mkdir(parents=True)
            (gdir / "Mods" / "interstate" / "music" / "badvid.bik").write_bytes(b"BIKi")

            lvl = root / "HappyMap"
            (lvl / "Menu").mkdir(parents=True)
            (lvl / "Init.con").write_text("rem minimal\n", encoding="utf-8")
            (lvl / "Menu" / "Init.con").write_text(
                "\n".join([
                    "game.setLoadPicture ../../mods/interstate/movies/happycactus.bik",
                    "game.setLoadPicture ../../mods/interstate/movies/happycactus",
                    "game.setLoadPicture ../../mods/interstate/music/badvid.bik",
                    "game.setLoadPicture ../../mods/interstate/movies/does_not_exist.bik",
                ]) + "\n",
                encoding="utf-8",
            )

            vfs = bf42_tool.VFSIndex(level_dir=lvl, game_dir=gdir, mod_name="interstate")
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()

            missing = [d for d in analyzer.diagnostics if d.code == "MISSING_MENU_TEXTURE"]
            self.assertEqual(len(missing), 1)
            self.assertEqual(missing[0].line_no, 4)
            self.assertIn("loose files on disk", missing[0].message)

            music_blocked = [d for d in analyzer.diagnostics if d.code == "BINK_MUSIC_PATH_BLOCKED"]
            self.assertEqual(len(music_blocked), 1)
            self.assertEqual(music_blocked[0].line_no, 3)

    def test_diagnostic_severity_tiers(self) -> None:
        """Verify INFO downgrades (Vec3 scalar, ORPHAN_FILE, EMPTY_ALTERNATIVE_PATH), BFV ERROR, and UNWIRED_LEVEL_OBJECT WARN."""
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "SevMap"
            (lvl / "Objects" / "MyBuggy").mkdir(parents=True)
            (lvl / "Textures").mkdir(parents=True)
            (lvl / "Init.con").write_text(
                "\n".join([
                    "water.deepColor 0.3",
                    "water.getDeepColor",
                    "textureManager.alternativePath bf1942/levels/SevMap/MissingTex",
                    "ShaderManager.setTextureParam envmap bf1942/levels/El_Alamein/Textures/ENVMAP_G_.rcm",
                    "ShaderManager.setTextureParam envmap bf1942/levels/CustomMapX/Textures/ENVMAP_G_.rcm",
                    "GeometryTemplate.create StandardMesh TestMeshX",
                    "GeometryTemplate.file ../bf1942/levels/El_Alamein/StandardMesh/foo",
                    "ObjectTemplate.create LensFlare SunFlare",
                    "ObjectTemplate.setFlareScale 0.5",
                    "ObjectTemplate.setCoronaScale 1.0",
                    "ObjectTemplate.create Hook BadBfvHook",
                    "ObjectTemplate.create SimpleObject SevTestObj",
                    "ObjectTemplate.fakePropXYZ 1",
                    "ai.createSAI",
                    "ai.definitelyFakeMethodXYZ",
                ]) + "\n",
                encoding="utf-8",
            )
            (lvl / "Leftover.con").write_text("rem unused root script\n", encoding="utf-8")
            (lvl / "Objects" / "MyBuggy" / "Objects.con").write_text("rem unwired custom object\n", encoding="utf-8")
            (lvl / "Textures" / "ENVMAP_G_.rcm").write_text("[CubeMap]\n", encoding="utf-8")

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)  # check_class_methods enabled by default
            analyzer.load_level()
            analyzer.validate_references()

            by_code = {}
            for d in analyzer.diagnostics:
                by_code.setdefault(d.code, []).append(d)

            self.assertEqual(by_code["VEC3_SCALAR_SHORTHAND"][0].severity, "INFO")
            self.assertEqual(by_code["EMPTY_ALTERNATIVE_PATH"][0].severity, "INFO")
            self.assertTrue(all(d.severity == "INFO" for d in by_code["ORPHAN_FILE"]))
            self.assertEqual(len(by_code["ORPHAN_FILE"]), 2)  # Leftover.con + unused ENVMAP_G_.rcm
            self.assertEqual(by_code["UNWIRED_LEVEL_OBJECT"][0].severity, "WARN")
            self.assertEqual(by_code["BFV_ONLY_TYPE"][0].severity, "ERROR")
            # Cross-level deps: vanilla texture -> INFO; custom map texture & vanilla mesh -> WARN
            cl_diags = by_code["CROSS_LEVEL_DEPENDENCY"]
            cl_by_hint = {
                "vanilla_tex": [d for d in cl_diags if "El_Alamein/Textures" in d.message],
                "custom_tex": [d for d in cl_diags if "CustomMapX" in d.message],
                "vanilla_mesh": [d for d in cl_diags if "El_Alamein/StandardMesh" in d.message],
            }
            self.assertEqual(cl_by_hint["vanilla_tex"][0].severity, "INFO")
            self.assertEqual(cl_by_hint["custom_tex"][0].severity, "WARN")
            self.assertEqual(cl_by_hint["vanilla_mesh"][0].severity, "WARN")
            # Obsolete SkyAndSun flare props -> OBSOLETE_ENGINE_PROPERTY (INFO); real typo ObjectTemplate.fakePropXYZ -> UNKNOWN_ENGINE_PROPERTY (WARN)
            flare_info = [d for d in by_code.get("OBSOLETE_ENGINE_PROPERTY", []) if d.severity == "INFO"]
            real_warn = [d for d in by_code.get("UNKNOWN_ENGINE_PROPERTY", []) if d.severity == "WARN"]
            self.assertEqual(len(flare_info), 2)
            self.assertEqual(len(real_warn), 1)
            self.assertIn("fakePropXYZ", real_warn[0].message)
            self.assertEqual(len(by_code["UNKNOWN_CLASS_METHOD"]), 1)
            self.assertEqual(by_code["UNKNOWN_CLASS_METHOD"][0].severity, "WARN")
            self.assertIn("definitelyFakeMethodXYZ", by_code["UNKNOWN_CLASS_METHOD"][0].message)

    def test_mod_root_standalone_file_no_self_collision(self) -> None:
        """Checking a standalone --file inside --mod-root must not self-collide with MOD or duplicate MISSING_TEMPLATE."""
        import json
        import subprocess

        tool_script = REPO_ROOT / "Scripts" / "tools" / "bf42_tool.py"
        with tempfile.TemporaryDirectory() as td:
            mod_root = Path(td) / "TestMod"
            (mod_root / "Objects" / "Effects" / "MyFx").mkdir(parents=True)
            (mod_root / "Objects" / "Effects" / "OtherFx").mkdir(parents=True)
            (mod_root / "Init.con").write_text("rem mod init\n", encoding="utf-8")

            other_fx = mod_root / "Objects" / "Effects" / "OtherFx" / "Effects.con"
            other_fx.write_text(
                "\n".join([
                    "ObjectTemplate.create Emitter SharedDupEmitter",
                    "ObjectTemplate.create SimpleObject ValidSibling",
                ]) + "\n",
                encoding="utf-8",
            )

            target_fx = mod_root / "Objects" / "Effects" / "MyFx" / "Effects.con"
            target_fx.write_text(
                "\n".join([
                    "ObjectTemplate.create EffectBundle MyUniqueFx",
                    "ObjectTemplate.addTemplate ValidSibling",
                    "ObjectTemplate.addTemplate MissingChildTemplate",
                    "ObjectTemplate.create Emitter SharedDupEmitter",
                ]) + "\n",
                encoding="utf-8",
            )

            cp = subprocess.run(
                [
                    sys.executable,
                    str(tool_script),
                    "--mod-root", str(mod_root),
                    "--file", str(target_fx),
                    "check", "--json",
                ],
                capture_output=True,
                text=True,
            )
            payload = json.loads(cp.stdout)
            diags = payload["diagnostics"]
            dup_diags = [d for d in diags if d["code"] == "DUPLICATE_TEMPLATE_CREATE"]
            miss_diags = [d for d in diags if d["code"] == "MISSING_TEMPLATE"]

            # MyUniqueFx must NOT self-collide with itself, while SharedDupEmitter MUST still collide with OtherFx
            self.assertEqual(len(dup_diags), 1)
            self.assertIn("SharedDupEmitter", dup_diags[0]["message"])
            self.assertNotIn("MyUniqueFx", dup_diags[0]["message"])

            # MissingChildTemplate must be reported exactly once (not duplicated across MOD + FILE)
            self.assertEqual(len(miss_diags), 1)
            self.assertIn("missingchildtemplate", miss_diags[0]["message"].lower())

    def test_file_callers_and_entry_files_export(self) -> None:
        """export_symbols_data() must record reverse file callers for run/include/sound/envmap and mark entry files."""
        from Scripts.tools import bf42_tool

        with tempfile.TemporaryDirectory() as td:
            lvl = Path(td) / "CallerMap"
            (lvl / "Init").mkdir(parents=True)
            (lvl / "Sounds").mkdir(parents=True)
            (lvl / "Textures").mkdir(parents=True)

            init_con = lvl / "Init.con"
            sky_con = lvl / "Init" / "SkyAndSun.con"
            env_ssc = lvl / "Sounds" / "Environment.ssc"
            env_rcm = lvl / "Textures" / "ENVMAP_G_.rcm"
            orphan_con = lvl / "Unused.con"

            init_con.write_text(
                "\n".join([
                    "run Init/SkyAndSun",
                    "EnvironmentSound.load Sounds/Environment.ssc",
                    "ShaderManager.setTextureParam envmap bf1942/levels/CallerMap/Textures/ENVMAP_G_.rcm",
                ]) + "\n",
                encoding="utf-8",
            )
            sky_con.write_text("rem sky settings\n", encoding="utf-8")
            env_ssc.write_text("newPatch\n", encoding="utf-8")
            env_rcm.write_text("[CubeMap]\n", encoding="utf-8")
            orphan_con.write_text("rem unused\n", encoding="utf-8")

            vfs = bf42_tool.VFSIndex(level_dir=lvl)
            analyzer = bf42_tool.BF42Analyzer(vfs)
            analyzer.load_level()
            analyzer.validate_references()
            syms = analyzer.export_symbols_data()

            def fk(p: Path) -> str:
                return f"file::{str(p.resolve()).replace(chr(92), '/').lower()}"

            self.assertIn(fk(init_con), syms["entry_files"])
            self.assertNotIn(fk(sky_con), syms["entry_files"])

            sky_callers = syms["file_callers"].get(fk(sky_con), [])
            self.assertEqual(len(sky_callers), 1)
            self.assertEqual(sky_callers[0][0], 1)  # line 1
            self.assertEqual(sky_callers[0][4], "run")

            ssc_callers = syms["file_callers"].get(fk(env_ssc), [])
            self.assertEqual(len(ssc_callers), 1)
            self.assertEqual(ssc_callers[0][0], 2)
            self.assertEqual(ssc_callers[0][4], "EnvironmentSound.load")

            rcm_callers = syms["file_callers"].get(fk(env_rcm), [])
            self.assertEqual(len(rcm_callers), 1)
            self.assertEqual(rcm_callers[0][0], 3)
            self.assertEqual(rcm_callers[0][4], "envmap")

            self.assertNotIn(fk(orphan_con), syms["file_callers"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
