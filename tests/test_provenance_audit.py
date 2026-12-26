#!/usr/bin/env python3
"""
Automated Command Provenance & Anti-Poisoning Audit Test Suite.

Verifies deterministically (using tracked repo files only, zero local game paths
required) that:
  1. Every property and type in data/mdt-docs.json carries a valid 5-tier provenance.
  2. Real retail commands mislabeled by MDT (e.g. Game.EnableFreeCamera, ObjectTemplate.torque)
     remain `retail_exe`, while BFV-only / obsolete / typo entries are `bfv_or_obsolete`.
  3. 100% of .con commands in snippets/bf1942.code-snippets resolve to `retail_exe`
     or `archive_verified` (zero unverified, BFV, or hallucinated commands).
  4. All cross-link command tables in src/vfs_integration.js and Scripts/tools/bf42_tool.py
     (aiStrategy.*, aiSettings.*, MaterialManager.*, Game.addLevel) are `retail_exe`.
  5. Zero Battlefield 2 (Refractor 2) constructs appear in snippets/ or src/scaffold.js.
"""

from __future__ import annotations

import json
import re
import unittest
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


REPO_ROOT = Path(__file__).resolve().parents[1]
MDT_DOCS_PATH = REPO_ROOT / "data" / "mdt-docs.json"
SNIPPETS_PATH = REPO_ROOT / "snippets" / "bf1942.code-snippets"
SCAFFOLD_PATH = REPO_ROOT / "src" / "scaffold.js"
VFS_JS_PATH = REPO_ROOT / "src" / "vfs_integration.js"
BF42_TOOL_PATH = REPO_ROOT / "Scripts" / "tools" / "bf42_tool.py"

VALID_PROVENANCES = {
    "retail_exe",
    "debug_exe_only",
    "unsupported",
}

RE_TABSTOP_CHOICE = re.compile(r"\$\{\d+\|([^|}]+)[^}]*\}")
RE_TABSTOP_DEFAULT = re.compile(r"\$\{\d+:([^}]*)\}")
RE_TABSTOP_SIMPLE = re.compile(r"\$\d+|\$\{\d+\}")
RE_CON_CMD = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z_][A-Za-z0-9_]*)\b")
RE_BF2_POISON = re.compile(
    r"\b(?:activeSafe|ETNewCar2|newCar2|GenericFireArm|host\.registerHandler|import\s+bf2)\b|\.tweak\b",
    re.IGNORECASE,
)


def _strip_snippet_placeholders(line: str) -> str:
    s = line
    for _ in range(4):
        s2 = RE_TABSTOP_CHOICE.sub(r"\1", s)
        s2 = RE_TABSTOP_DEFAULT.sub(r"\1", s2)
        s2 = RE_TABSTOP_SIMPLE.sub("placeholder", s2)
        if s2 == s:
            break
        s = s2
    return s


def _resolve_prop(props: Dict[str, Dict[str, Any]], cls_name: str, method_name: str) -> Optional[Tuple[str, Dict[str, Any]]]:
    c = cls_name.lower()
    m = method_name.lower()
    k = f"{c}.{m}"
    if k in props:
        return k, props[k]
    # Refractor 1 one-way set/get stripping (setFoo -> foo, getFoo -> foo)
    if m.startswith("set") and len(m) > 3:
        k2 = f"{c}.{m[3:]}"
        if k2 in props:
            return k2, props[k2]
    if m.startswith("get") and len(m) > 3:
        k2 = f"{c}.{m[3:]}"
        if k2 in props:
            return k2, props[k2]
    # MDT sometimes indexes bare property under setFoo
    if not m.startswith("set"):
        k3 = f"{c}.set{m}"
        if k3 in props:
            return k3, props[k3]
    return None


class TestProvenanceAudit(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = json.loads(MDT_DOCS_PATH.read_text(encoding="utf-8"))
        cls.props: Dict[str, Dict[str, Any]] = cls.data["properties"]
        cls.types: Dict[str, Dict[str, Any]] = cls.data["types"]

    def test_all_mdt_docs_have_valid_provenance(self) -> None:
        counts = Counter()
        for k, p in self.props.items():
            prov = p.get("provenance")
            self.assertIn(prov, VALID_PROVENANCES, f"Invalid provenance on property '{k}': {prov!r}")
            counts[prov] += 1
        meta_counts = self.data.get("meta", {}).get("provenanceCounts", {})
        self.assertEqual(dict(counts), meta_counts, "meta.provenanceCounts out of sync with properties")

        for tk, t in self.types.items():
            prov = t.get("provenance")
            self.assertIn(prov, VALID_PROVENANCES, f"Invalid provenance on type '{tk}': {prov!r}")

    def test_known_retail_vs_invalid_spot_checks(self) -> None:
        must_be_retail = [
            "game.enablefreecamera",
            "objecttemplate.torque",
            "objecttemplate.setacceleration",
            "shadermanager.settextureparam",
            "ai.saienable",
            "ai.addinterpreterentry",
            "soldiersound.setrunfrequency",
            "materialmanager.setcell",
            "materialmanager.seteffecttemplate",
            "aistrategy.createstrategy",
            "aisettings.createbehaviourmodifiers",
        ]
        for key in must_be_retail:
            self.assertIn(key, self.props, f"Missing expected retail command: {key}")
            self.assertEqual(self.props[key].get("provenance"), "retail_exe", f"Expected retail_exe for {key}")
            self.assertTrue(self.props[key].get("engine"), f"Expected engine=True for {key}")

        must_be_unsupported = [
            "objecttemplate.altweapon",
            "objecttemplate.entryradius",
            "objecttemplate.setamombarposx",
            "objecttemplate.setamombarposy",
            "objecttemplate.canberepaiedasdestroyed",
            "objecttemplate.nocollisionsasdestroyed",
            "ai.setsmoothin",
            "water.basetex",
            "objecttemplate.adddevjump",
            "objecttemplate.setcoronascale",
            "animationstatemachine.setuserrandomstarttime",
            "musicmanager.creategroup",
        ]
        for key in must_be_unsupported:
            self.assertIn(key, self.props, f"Expected legacy doc entry present for hover warning: {key}")
            self.assertEqual(self.props[key].get("provenance"), "unsupported", f"Expected unsupported for {key}")

    def test_all_con_snippets_use_verified_commands(self) -> None:
        snippets = json.loads(SNIPPETS_PATH.read_text(encoding="utf-8"))
        bad: List[str] = []
        checked = 0
        for snip_name, snip in snippets.items():
            body = snip.get("body", [])
            if isinstance(body, str):
                body = body.splitlines()
            for idx, raw_line in enumerate(body, 1):
                line = _strip_snippet_placeholders(raw_line).strip()
                if not line or line.lower().startswith(("rem ", "rem\t", "beginrem", "endrem", "if ", "elseif ", "else", "endif", "run ", "include ", "var ", "const ", "echo ")):
                    continue
                m = RE_CON_CMD.match(line)
                if not m:
                    continue
                cls_name, meth_name = m.group(1), m.group(2)
                if cls_name.lower().startswith("v_"):
                    continue
                checked += 1
                hit = _resolve_prop(self.props, cls_name, meth_name)
                if hit is None:
                    bad.append(f"{snip_name}:{idx} -> {cls_name}.{meth_name} (NOT FOUND)")
                    continue
                _, pdoc = hit
                if pdoc.get("provenance") != "retail_exe":
                    bad.append(f"{snip_name}:{idx} -> {cls_name}.{meth_name} (provenance={pdoc.get('provenance')})")
        self.assertGreater(checked, 100, "Expected >100 .con commands checked across snippets")
        self.assertEqual(bad, [], "Unverified or invalid snippet commands:\n" + "\n".join(bad))

    def test_vfs_ai_and_material_cross_link_commands_are_retail(self) -> None:
        # Verify all retail-grounded aiStrategy / aiSettings / MaterialManager cross-link methods
        # referenced in src/vfs_integration.js and Scripts/tools/bf42_tool.py
        expected_cross_links = [
            ("aiStrategy", "createConstantCondition"),
            ("aiStrategy", "createHomogenousCondition"),
            ("aiStrategy", "createHeterogeneousCondition"),
            ("aiStrategy", "createAreaCondition"),
            ("aiStrategy", "createPrerequisite"),
            ("aiStrategy", "createStrategy"),
            ("aiStrategy", "addCondition"),
            ("aiStrategy", "setPrerequisite"),
            ("aiStrategy", "setActiveCondition"),
            ("aiStrategy", "setActivePrerequisite"),
            ("aiStrategy", "setActiveStrategy"),
            ("aiStrategy", "addRequiredPrecedingStrategy"),
            ("aiStrategy", "addProhibitedPrecedingStrategy"),
            ("aiStrategy", "forceStrategy"),
            ("aiSettings", "createBehaviourModifiers"),
            ("aiSettings", "setBasicBotWeights"),
            ("aiSettings", "activeBehaviourModifiers"),
            ("ai", "addSAIStrategy"),
            ("MaterialManager", "setEffectTemplate"),
            ("MaterialManager", "setCell"),
            ("Game", "addLevel"),
            ("renderer", "playBink"),
        ]
        for cls_name, meth_name in expected_cross_links:
            hit = _resolve_prop(self.props, cls_name, meth_name)
            self.assertIsNotNone(hit, f"Cross-link command missing from mdt-docs.json: {cls_name}.{meth_name}")
            _, pdoc = hit  # type: ignore[misc]
            self.assertEqual(
                pdoc.get("provenance"),
                "retail_exe",
                f"Cross-link command not retail_exe: {cls_name}.{meth_name} ({pdoc.get('provenance')})",
            )

        # Also guard against accidentally reintroducing known non-existent commands in JS/Python source
        forbidden_hallucinations = [
            "createTimeCondition",
            "aiStrategy.setStrategy",
            "setUnitWeights",
            "MaterialManager.createEffect",
            "MaterialManager.setSoundTemplate",
            "setBeforeSpawnCameraRotation",
            "customGameFlushArchives",
        ]
        for src_path in (VFS_JS_PATH, BF42_TOOL_PATH, SNIPPETS_PATH, SCAFFOLD_PATH):
            text = src_path.read_text(encoding="utf-8")
            for bad_tok in forbidden_hallucinations:
                self.assertNotIn(bad_tok, text, f"Forbidden non-existent command '{bad_tok}' found in {src_path.name}")

    def test_no_bf2_poisoning_in_snippets_or_scaffold(self) -> None:
        for p in sorted((REPO_ROOT / "snippets").glob("*.code-snippets")):
            snippets = json.loads(p.read_text(encoding="utf-8"))
            for name, snip in snippets.items():
                body = snip.get("body", [])
                txt = "\n".join(body) if isinstance(body, list) else str(body)
                m = RE_BF2_POISON.search(txt)
                self.assertIsNone(m, f"BF2 construct '{m.group(0) if m else ''}' found in snippet '{name}' ({p.name})")
        sc_txt = SCAFFOLD_PATH.read_text(encoding="utf-8")
        m = RE_BF2_POISON.search(sc_txt)
        self.assertIsNone(m, f"BF2 construct '{m.group(0) if m else ''}' found in {SCAFFOLD_PATH.name}")

    def test_all_knowledge_docs_have_provenance_header(self) -> None:
        knowledge_root = REPO_ROOT / "docs" / "knowledge"
        md_files = sorted(knowledge_root.rglob("*.md"))
        self.assertGreaterEqual(len(md_files), 40, "Expected >= 40 markdown files under docs/knowledge/")
        re_badge = re.compile(r"\[(?:EXE|DBG|RFA|MDT|INVALID)\]")
        missing_header: List[str] = []
        missing_badge: List[str] = []
        for p in md_files:
            rel = p.relative_to(knowledge_root).as_posix()
            head_lines = p.read_text(encoding="utf-8", errors="replace").splitlines()[:22]
            prov_lines = [ln for ln in head_lines if "**Provenance:**" in ln]
            if not prov_lines:
                missing_header.append(rel)
            elif not any(re_badge.search(ln) for ln in prov_lines):
                missing_badge.append(rel)
        self.assertEqual(missing_header, [], "Knowledge docs missing `> **Provenance:**` header:\n" + "\n".join(missing_header))
        self.assertEqual(missing_badge, [], "Knowledge docs missing provenance badge ([EXE]/[DBG]/[RFA]/[MDT]/[INVALID]):\n" + "\n".join(missing_badge))

    def test_ssc_docs_json_schema_provenance_and_md_parity(self) -> None:
        ssc_json_path = REPO_ROOT / "data" / "ssc-docs.json"
        ssc_md_path = REPO_ROOT / "docs" / "knowledge" / "vanilla-bf1942" / "07-sound-and-music.md"
        self.assertTrue(ssc_json_path.is_file(), "data/ssc-docs.json must exist")
        ssc = json.loads(ssc_json_path.read_text(encoding="utf-8"))
        md_text = ssc_md_path.read_text(encoding="utf-8")

        directives = ssc.get("directives", {})
        self.assertGreaterEqual(len(directives), 20)
        for key, entry in directives.items():
            self.assertEqual(key, key.lower())
            self.assertIn(entry.get("provenance"), VALID_PROVENANCES, f"Invalid provenance on SSC directive '{key}'")
            self.assertTrue(entry.get("label") and entry.get("usage") and entry.get("desc"))
            if not entry.get("hideFromCompletions"):
                self.assertIn(
                    f"`{entry['label']}`",
                    md_text,
                    f"SSC directive '{entry['label']}' in data/ssc-docs.json is missing from 07-sound-and-music.md",
                )

        enums = ssc.get("enums", {})
        for e_name in ("controlDestination", "controlSource", "envelope", "trigger", "stop", "#templateLevel"):
            grp = enums.get(e_name)
            self.assertIsInstance(grp, dict, f"Missing enum group '{e_name}' in data/ssc-docs.json")
            self.assertTrue(grp.get("valid"), f"Empty valid list for enum '{e_name}'")
            for v in grp["valid"]:
                v_doc = grp.get("values", {}).get(v.lower())
                self.assertIsNotNone(v_doc, f"Missing value doc for {e_name}.{v}")
                self.assertIn(v_doc.get("provenance"), VALID_PROVENANCES)


if __name__ == "__main__":
    unittest.main()
