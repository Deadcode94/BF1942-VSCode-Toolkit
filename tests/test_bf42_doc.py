#!/usr/bin/env python3
"""Unit and vanilla-corpus verification suite for Scripts/tools/bf42_doc.py.

Runs with pure Python stdlib anywhere (`python tests/test_bf42_doc.py`).
When `local-paths.json`, `BF1942-Extraction-Readout-Scripts`, and a local
BF1942 install are available, also cross-checks `bf42_doc.py`'s type-matrix
validation against every `.con` file in vanilla `Mods/bf1942/Archives/objects*.rfa`.
"""

from __future__ import annotations

import contextlib
import io
import json
import re
import sys
import unittest
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

TEST_DIR = Path(__file__).resolve().parent
REPO_ROOT = TEST_DIR.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from Scripts.tools import bf42_doc  # noqa: E402


def run_cli(*argv: str) -> Tuple[int, str]:
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = bf42_doc.main(list(argv))
    return code, buf.getvalue()


class TestBf42DocUnit(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = bf42_doc.load_mdt_docs()

    def test_doc_exact_and_set_prefix_equivalence(self) -> None:
        code, out = run_cli("doc", "setTorque", "--json")
        self.assertEqual(code, 0)
        payload = json.loads(out)
        self.assertIn("objecttemplate.settorque", payload)
        self.assertIn("objecttemplate.torque", payload)

        code_full, out_full = run_cli("doc", "ObjectTemplate.setTorque", "--json")
        self.assertEqual(code_full, 0)
        self.assertIn("objecttemplate.settorque", json.loads(out_full))

        code_bare, out_bare = run_cli("doc", "ObjectTemplate.torque", "--json")
        self.assertEqual(code_bare, 0)
        self.assertIn("objecttemplate.torque", json.loads(out_bare))

        code_eff, out_eff = run_cli("doc", "colorRGBAOverTime")
        self.assertEqual(code_eff, 0)
        self.assertIn("SpriteParticle", out_eff)
        self.assertIn("[retail_exe]", out_eff)

        code_miss, _ = run_cli("doc", "definitely_not_a_real_bf42_prop_xyz")
        self.assertEqual(code_miss, 1)

    def test_type_list_and_filter(self) -> None:
        code, out = run_cli("type", "--list", "--json")
        self.assertEqual(code, 0)
        summary = json.loads(out)
        self.assertEqual(len(summary["objectTemplate"]), 46)
        self.assertEqual(len(summary["geometryTemplate"]), 7)
        self.assertIn("ActiveKitPart", summary["objectTemplate"])
        self.assertIn("StandardMesh", summary["geometryTemplate"])

        code_f, out_f = run_cli("type", "Emitter", "--filter", "speed", "--json")
        self.assertEqual(code_f, 0)
        filtered = json.loads(out_f)
        self.assertGreater(filtered["count"], 0)
        for prop in filtered["props"]:
            self.assertIn("speed", prop.lower())

        code_akp, out_akp = run_cli("type", "ActiveKitPart", "--json")
        self.assertEqual(code_akp, 0)
        akp_props = set(p.lower() for p in json.loads(out_akp)["props"])
        for expected in (
            "setactiveacceleration",
            "settrigger",
            "overrideairmovementinhibitations",
        ):
            self.assertIn(expected, akp_props)

        code_bad, _ = run_cli("type", "NonExistentTemplateType")
        self.assertEqual(code_bad, 1)

    def test_const_parity_with_reference_constants_txt(self) -> None:
        const_file = REPO_ROOT / "reference" / "constants.txt"
        self.assertTrue(const_file.is_file(), f"Missing {const_file}")

        expected: Dict[str, str] = {}
        for raw in const_file.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or line.lower().startswith("rem "):
                continue
            parts = line.split()
            if len(parts) >= 2:
                expected[parts[0].lower()] = parts[1]

        self.assertEqual(len(expected), 184)

        code, out = run_cli("const", "--list", "--limit", "500", "--json")
        self.assertEqual(code, 0)
        all_consts = json.loads(out)
        missing = [name for name in expected if name not in all_consts]
        self.assertEqual(missing, [], f"Constants missing from bf42_doc: {missing[:10]}")

        # Spot-check canonical constants
        self.assertEqual(str(all_consts["c_pifire"]["value"]), expected["c_pifire"])
        self.assertEqual(
            str(all_consts["c_nighostalways"]["value"]), expected["c_nighostalways"]
        )

        code_miss, _ = run_cli("const", "c_DefinitelyNotARealConstantXYZ")
        self.assertEqual(code_miss, 1)

    def test_search_filters_and_regression_guards(self) -> None:
        # Must include both SetTorque and Torque when filtering by --type Engine
        code, out = run_cli("search", "torque", "--type", "Engine", "--json")
        self.assertEqual(code, 0)
        payload = json.loads(out)
        self.assertIn("objecttemplate.settorque", payload)
        self.assertIn("objecttemplate.torque", payload)
        for key in payload:
            self.assertTrue(key.startswith("objecttemplate."), key)

        # Must NOT leak unrelated properties whose `types` metadata mentions "FloatingBundle"
        code_fl, out_fl = run_cli("search", "float", "--type", "FloatingBundle", "--json")
        self.assertEqual(code_fl, 0)
        fl_payload = json.loads(out_fl)
        self.assertIn("objecttemplate.setfloatmaxlift", fl_payload)
        self.assertNotIn("objecttemplate.acceleration", fl_payload)

        # Class filter
        code_cls, out_cls = run_cli("search", "gravity", "--class", "physics", "--json")
        self.assertEqual(code_cls, 0)
        cls_payload = json.loads(out_cls)
        self.assertIn("physics.gravity", cls_payload)
        for entry in cls_payload.values():
            self.assertEqual(str(entry.get("class", "")).lower(), "physics")

        # Unknown type filter fails cleanly
        code_bad, _ = run_cli("search", "gravity", "--type", "BogusType")
        self.assertEqual(code_bad, 1)

    def test_check_valid_invalid_and_bf2_rejection(self) -> None:
        # Direct match
        code, out = run_cli("check", "Engine", "torque", "--json")
        self.assertEqual(code, 0)
        res = json.loads(out)
        self.assertTrue(res["valid"])
        self.assertEqual(res["matchedForm"], "torque")

        # set-prefix equivalence (both bare and qualified)
        for prop_arg in ("setTorque", "ObjectTemplate.setTorque"):
            code_eq, out_eq = run_cli("check", "Engine", prop_arg, "--json")
            self.assertEqual(code_eq, 0)
            res_eq = json.loads(out_eq)
            self.assertTrue(res_eq["valid"])
            self.assertEqual(res_eq["matchedForm"], "torque")

        # GeometryTemplate matrix check
        code_geo, out_geo = run_cli("check", "StandardMesh", "file", "--json")
        self.assertEqual(code_geo, 0)
        self.assertTrue(json.loads(out_geo)["valid"])

        # Real property on wrong template type
        code_inv, out_inv = run_cli("check", "FireArms", "startoneffects", "--json")
        self.assertEqual(code_inv, 1)
        res_inv = json.loads(out_inv)
        self.assertFalse(res_inv["valid"])
        self.assertIn("EffectBundle", res_inv["supportedOn"])

        # Unknown template type returns exit 2
        code_unk, _ = run_cli("check", "BogusType", "torque")
        self.assertEqual(code_unk, 2)

        # BF2 anti-poisoning checks: BF2 constructs must never validate
        code_bf2_prop, out_bf2_prop = run_cli(
            "check", "PlayerControlObject", "activeSafe", "--json"
        )
        self.assertEqual(code_bf2_prop, 1)
        self.assertEqual(json.loads(out_bf2_prop)["supportedOn"], [])

        # Deprecated/obsolete vanilla commands fail check AND surface MDT note
        code_dep, out_dep = run_cli("check", "HandFireArms", "setAmomBarPosX", "--json")
        self.assertEqual(code_dep, 1)
        res_dep = json.loads(out_dep)
        self.assertFalse(res_dep["valid"])
        self.assertIn("SetAmmoBarPosX", res_dep.get("mdtNote", ""))

        code_bf2_type, _ = run_cli("type", "GenericFireArm")
        self.assertEqual(code_bf2_type, 1)

        code_bf2_const, _ = run_cli("const", "c_ETNewCar2")
        self.assertEqual(code_bf2_const, 1)

    def test_binary_extracted_additive_commands(self) -> None:
        # Commands extracted directly from BF1942_r.exe + retail BF1942.exe (missing from allCMD.html / MDT)
        for full_name, expected_sig in (
            ("AI.createSAI", "-> void"),
            ("AI.deactivateBot", "int -> bool"),
            ("weaponTemplate.soundSphereRadius", "[float] -> float"),
            ("objectiveManager.attackerLoseTicketsOnDeath", "[bool] -> bool"),
            ("Object.geometry.applySway", "Vec2 float -> void"),
            ("Object.addItem", "string int -> void"),
            ("Game.showVersion", "-> void"),
        ):
            code, out = run_cli("doc", full_name, "--json")
            self.assertEqual(code, 0, f"Expected {full_name} to resolve in mdt-docs.json")
            payload = json.loads(out)
            key = full_name.lower()
            self.assertIn(key, payload)
            self.assertEqual(payload[key].get("sig"), expected_sig)
            self.assertTrue(payload[key].get("engine"))
            self.assertEqual(payload[key].get("source"), "bf1942_r")


class TestBf42DocVanillaCorpus(unittest.TestCase):
    """Optional cross-check against real vanilla BF1942 `.rfa` scripts.

    Uses `local-paths.json` (gitignored) and the built-in pure-JS RFA engine via `RfaBridge`.
    Skips cleanly when local game files are not configured on this machine.
    """

    # Audited vanilla DICE script leftovers in shipped `bf1942/Archives/objects*.rfa`
    # that `BF1942_r.exe` itself does not register on these template types:
    #   - Wrong template type (e.g. Projectile props left inside HandFireArms)
    #   - Vanilla typos (e.g. setAmomBarPosX, canBeRepaiedAsDestroyed, stalingradhouse)
    #   - Pre-release / obsolete commands removed from BF1942_r.exe (e.g. addDev*, setLodPercent)
    KNOWN_VANILLA_DICE_QUIRKS: Set[Tuple[str, str, str]] = {
        # Wrong template type in vanilla scripts
        ("geometrytemplate", "skeletoncollisionmesh", "file"),
        ("geometrytemplate", "standardmesh", "swayenable"),
        ("geometrytemplate", "standardmesh", "swayrangedegrees"),
        ("objecttemplate", "bundle", "startoneffects"),
        ("objecttemplate", "effectbundle", "loddistance"),
        ("objecttemplate", "firearms", "startoneffects"),
        ("objecttemplate", "handfirearms", "disttomindamage"),
        ("objecttemplate", "handfirearms", "disttostartlosedamage"),
        ("objecttemplate", "handfirearms", "forceonexplosion"),
        ("objecttemplate", "handfirearms", "mindamage"),
        ("objecttemplate", "handfirearms", "startoneffects"),
        ("objecttemplate", "projectile", "ammotype"),
        ("objecttemplate", "simpleobject", "addtemplate"),
        ("objecttemplate", "simpleobject", "startoneffects"),
        # Vanilla typos
        ("objecttemplate", "bundle", "nocollisionsasdestroyed"),
        ("objecttemplate", "handfirearms", "setamombarposx"),
        ("objecttemplate", "handfirearms", "setamombarposy"),
        ("objecttemplate", "handfirearms", "setamombartextposx"),
        ("objecttemplate", "handfirearms", "setamombartextposy"),
        ("objecttemplate", "playercontrolobject", "canberepaiedasdestroyed"),
        ("objecttemplate", "simpleobject", "stalingradhouse"),
        # Pre-release / obsolete commands not present in BF1942_r.exe
        ("geometrytemplate", "animatedmesh", "setlodpercent"),
        ("objecttemplate", "bundle", "setinputid"),
        ("objecttemplate", "firearms", "adddevfire"),
        ("objecttemplate", "floatingbundle", "setsinkingspeedmod"),
        ("objecttemplate", "handfirearms", "adddevfire"),
        ("objecttemplate", "handfirearms", "adddevjump"),
        ("objecttemplate", "handfirearms", "adddevpitch"),
        ("objecttemplate", "handfirearms", "adddevrun"),
        ("objecttemplate", "handfirearms", "adddevstrafe"),
        ("objecttemplate", "handfirearms", "adddevwalk"),
        ("objecttemplate", "handfirearms", "adddevyaw"),
        ("objecttemplate", "handfirearms", "maxdeviation"),
        ("objecttemplate", "handfirearms", "mindevcrouching"),
        ("objecttemplate", "handfirearms", "mindeviation"),
        ("objecttemplate", "handfirearms", "mindevlying"),
        ("objecttemplate", "handfirearms", "mindevstanding"),
        ("objecttemplate", "handfirearms", "projectilevisible"),
        ("objecttemplate", "handfirearms", "setinputid"),
        ("objecttemplate", "handfirearms", "subdev"),
        ("objecttemplate", "handfirearms", "subdevcrouching"),
        ("objecttemplate", "handfirearms", "subdevlying"),
        ("objecttemplate", "handfirearms", "subdevstanding"),
        ("objecttemplate", "playercontrolobject", "deatheffectname"),
        ("objecttemplate", "playercontrolobject", "exittimer"),
        ("objecttemplate", "projectile", "hasstarteffect"),
        ("objecttemplate", "projectile", "timeonendeffect"),
        ("objecttemplate", "spriteparticle", "usemipmap"),
    }

    @staticmethod
    def _load_local_paths() -> Optional[Dict[str, str]]:
        lp = REPO_ROOT / "local-paths.json"
        if not lp.is_file():
            return None
        return json.loads(lp.read_text(encoding="utf-8"))

    def test_vanilla_objects_rfa_properties_validate(self) -> None:
        paths = self._load_local_paths()
        if not paths:
            self.skipTest("local-paths.json not present; skipping local RFA corpus check")

        game_dir = paths.get("BF1942-Game-Install")
        if not game_dir:
            self.skipTest("Local game install path not configured")

        from Scripts.tools import rfa_bridge

        bridge = rfa_bridge.RfaBridge()
        try:
            bridge.probe()
        except rfa_bridge.RfaBridgeError as exc:
            self.skipTest(f"RFA bridge unavailable ({exc.message}); skipping RFA check")

        archives_dir = Path(game_dir) / "Mods" / "bf1942" / "Archives"
        rfa_files = rfa_bridge.sort_rfa_paths(
            [p for p in archives_dir.iterdir() if p.is_file() and p.name.lower().startswith("objects") and p.suffix.lower() == ".rfa"]
        ) if archives_dir.is_dir() else []
        if not rfa_files:
            self.skipTest(f"No vanilla objects*.rfa found in {archives_dir}")

        data = bf42_doc.load_mdt_docs()
        matrices = data["typeMatrices"]
        obj_matrix = {
            k.lower(): set(p.lower() for p in v.get("props", []))
            for k, v in matrices["objectTemplate"].items()
        }
        geo_matrix = {
            k.lower(): set(p.lower() for p in v.get("props", []))
            for k, v in matrices["geometryTemplate"].items()
        }

        # Pass 1: collect template name -> type across all vanilla objects*.rfa
        con_texts: List[Tuple[str, str]] = []
        obj_types: Dict[str, str] = {}
        geo_types: Dict[str, str] = {}

        create_re = re.compile(
            r"^(objecttemplate|geometrytemplate)\.create\s+(\S+)\s+(\S+)",
            re.IGNORECASE,
        )
        active_re = re.compile(
            r"^(objecttemplate|geometrytemplate)\.active\s+(\S+)",
            re.IGNORECASE,
        )
        prop_re = re.compile(
            r"^(objecttemplate|geometrytemplate)\.([a-z0-9_]+)\b",
            re.IGNORECASE,
        )

        for rfa_path in rfa_files:
            entries = bridge.list_entries(rfa_path)
            con_paths = [e["path"] for e in entries if e["path"].lower().endswith(".con")]
            batch_texts = bridge.read_files_batch(rfa_path, con_paths)
            for entry_path in con_paths:
                norm_key = entry_path.replace("\\", "/").lstrip("/").lower()
                text = batch_texts.get(norm_key, "")
                if not text:
                    continue
                con_texts.append((f"{rfa_path.name}:{entry_path}", text))
                in_rem = False
                for raw in text.splitlines():
                    line = raw.strip()
                    low = line.lower()
                    if not line or low.startswith("rem ") or low == "rem":
                        continue
                    if low.startswith("beginrem"):
                        in_rem = True
                        continue
                    if low.startswith("endrem"):
                        in_rem = False
                        continue
                    if in_rem:
                        continue
                    m = create_re.match(line)
                    if m:
                        ns, ttype, tname = m.group(1).lower(), m.group(2).lower(), m.group(3).lower()
                        if ns == "objecttemplate":
                            obj_types[tname] = ttype
                        else:
                            geo_types[tname] = ttype

        # Pass 2: verify every (type, property) pair observed in vanilla `.con` files
        checked_pairs: Set[Tuple[str, str, str]] = set()
        failures: Dict[Tuple[str, str, str], str] = {}

        for source, text in con_texts:
            cur_obj: Optional[str] = None
            cur_geo: Optional[str] = None
            in_rem = False
            for raw in text.splitlines():
                line = raw.strip()
                low = line.lower()
                if not line or low.startswith("rem ") or low == "rem":
                    continue
                if low.startswith("beginrem"):
                    in_rem = True
                    continue
                if low.startswith("endrem"):
                    in_rem = False
                    continue
                if in_rem:
                    continue

                m_cr = create_re.match(line)
                if m_cr:
                    ns, ttype = m_cr.group(1).lower(), m_cr.group(2).lower()
                    if ns == "objecttemplate":
                        cur_obj = ttype
                    else:
                        cur_geo = ttype
                    continue

                m_act = active_re.match(line)
                if m_act:
                    ns, tname = m_act.group(1).lower(), m_act.group(2).lower()
                    if ns == "objecttemplate":
                        cur_obj = obj_types.get(tname)
                    else:
                        cur_geo = geo_types.get(tname)
                    continue

                m_prop = prop_re.match(line)
                if not m_prop:
                    continue
                ns, prop = m_prop.group(1).lower(), m_prop.group(2).lower()
                cur_type = cur_obj if ns == "objecttemplate" else cur_geo
                if not cur_type:
                    continue
                if (ns, cur_type, prop) in self.KNOWN_VANILLA_DICE_QUIRKS:
                    continue

                matrix = obj_matrix if ns == "objecttemplate" else geo_matrix
                valid_props = matrix.get(cur_type)
                if valid_props is None:
                    failures[(ns, cur_type, "<unknown-type>")] = source
                    continue

                checked_pairs.add((ns, cur_type, prop))
                alt = prop[3:] if prop.startswith("set") else f"set{prop}"
                if prop not in valid_props and alt not in valid_props:
                    failures.setdefault((ns, cur_type, prop), source)

        self.assertGreater(len(checked_pairs), 600, "Expected >600 unique vanilla (type, prop) pairs")
        self.assertEqual(
            failures,
            {},
            f"Vanilla properties rejected by bf42_doc typeMatrices ({len(failures)}): "
            + ", ".join(f"{ns}:{t}.{p} ({src})" for (ns, t, p), src in sorted(failures.items())[:20]),
        )

        # Spot-check CLI `check` directly on a stride of 25 real vanilla pairs
        sorted_pairs = sorted(checked_pairs)
        step = max(1, len(sorted_pairs) // 25)
        for _, ttype, prop in sorted_pairs[::step][:25]:
            code, out = run_cli("check", ttype, prop)
            self.assertEqual(code, 0, f"CLI check failed on vanilla {ttype}.{prop}: {out}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
