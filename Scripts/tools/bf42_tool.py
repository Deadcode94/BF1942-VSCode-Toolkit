#!/usr/bin/env python3
"""
Battlefield 1942 (Refractor 1) Static Validator, Layered .rfa VFS Engine,
Level Dependency Tracer, Context Bundler, and Command Schema Extractor.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import marshal
import os
import posixpath
import re
import struct
import sys
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

# Support running directly (`python Scripts/tools/bf42_tool.py`) or importing as a module
_THIS_DIR = str(Path(__file__).resolve().parent)
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)

from rfa_bridge import (  # noqa: E402
    RfaBridge,
    RfaBridgeError,
    collect_packable_files,
    compile_mod_xmls,
    compute_next_patch_name,
    diff_dir_against_rfas,
    discover_game_archive_layers,
    discover_level_rfas,
    discover_mod_levels,
    discover_mod_root_layers,
    list_installed_mods,
    load_local_paths_config,
    merge_rfa_stack_entries,
    normalize_rfa_member,
    pack_mod_release,
    parse_rfa_patch_key,
    plan_mod_pack,
    resolve_unpacked_mod_root,
    sort_rfa_paths,
)


CACHE_SCHEMA_VERSION = 15

# Expected PCM sample rates for BF1942's three audio quality tier folders (verified in BF1942_r.exe)
WAV_TIER_SAMPLE_RATES: Dict[str, int] = {
    "11khz": 11025,
    "22khz": 22050,
    "44khz": 44100,
}

# Valid dotless keywords / directives in Refractor 1 .con scripts (verified in BF1942.exe FUN_0059D950)
CON_DOTLESS_KEYWORDS: Set[str] = {
    "rem", "beginrem", "endrem", "beginnoexecution", "endnoexecution",
    "if", "elseif", "else", "endif", "while", "endwhile",
    "var", "const", "run", "include", "return", "quit", "exit",
    "alias", "unalias", "listalias", "echo",
}


def _wav_folder_expected_rate(rel_path: str) -> Optional[Tuple[str, int]]:
    """Return (tier_folder, expected_hz) when rel_path sits under sound/{11khz|22khz|44khz}/..."""
    norm = rel_path.replace("\\", "/").lstrip("/").lower()
    if not norm.endswith(".wav"):
        return None
    parts = norm.split("/")
    for i in range(len(parts) - 2):
        if parts[i] == "sound" and parts[i + 1] in WAV_TIER_SAMPLE_RATES:
            tier = parts[i + 1]
            return (tier, WAV_TIER_SAMPLE_RATES[tier])
    return None


def _parse_wav_sample_rate_bytes(raw: bytes) -> Optional[int]:
    """Parse PCM sample rate (Hz) from RIFF/WAVE header bytes."""
    if not raw or len(raw) < 28 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        return None
    off = 12
    nlen = len(raw)
    while off + 8 <= nlen:
        cid = raw[off:off + 4]
        csz = struct.unpack_from("<I", raw, off + 4)[0]
        if cid == b"fmt " and off + 16 <= nlen:
            return int(struct.unpack_from("<I", raw, off + 12)[0])
        off += 8 + csz + (csz & 1)
    return None


def _read_wav_sample_rate_file(path: Path) -> Optional[int]:
    try:
        with path.open("rb") as fh:
            hdr = fh.read(256)
        rate = _parse_wav_sample_rate_bytes(hdr)
        if rate is not None:
            return rate
        # Fallback for unusually large metadata chunks before `fmt `
        if len(hdr) == 256 and hdr[:4] == b"RIFF" and hdr[8:12] == b"WAVE":
            with path.open("rb") as fh:
                return _parse_wav_sample_rate_bytes(fh.read(4096))
    except OSError:
        return None
    return None
FILE_PARSE_CACHE_VERSION = 8

_SM_COL_MAGIC = b"\xfa\xc2\x97\xeb\x05\x00\x00\x00"


def _scan_sm_bytes_col_mats(raw: bytes) -> List[List[int]]:
    """Extract sorted unique material IDs per COL block from a StandardMesh (.sm) binary buffer."""
    if not raw:
        return []
    pos = 0
    cols: List[List[int]] = []
    nlen = len(raw)
    while True:
        idx = raw.find(_SM_COL_MAGIC, pos)
        if idx < 0:
            break
        off = idx + 8
        if off + 4 > nlen:
            break
        nv = struct.unpack_from("<I", raw, off)[0]
        off += 4 + nv * 16
        if nv > 500000 or off + 4 > nlen:
            pos = idx + 4
            continue
        nf = struct.unpack_from("<I", raw, off)[0]
        off += 4
        if nf > 1000000 or off + nf * 8 > nlen:
            pos = idx + 4
            continue
        mats = sorted({struct.unpack_from("<H", raw, off + fi * 8 + 6)[0] for fi in range(nf)})
        cols.append(mats)
        pos = off + nf * 8
    return cols

# --- Regex Patterns ---

RE_LINE_COMMENT = re.compile(r"^rem(?:\s|$)", re.IGNORECASE)
RE_BEGIN_REM = re.compile(r"^beginrem(?:\s|$)", re.IGNORECASE)
RE_END_REM = re.compile(r"^endrem(?:\s|$)", re.IGNORECASE)
RE_IF = re.compile(r"^if(?:\s|$)", re.IGNORECASE)
RE_ELSEIF = re.compile(r"^elseif(?:\s|$)", re.IGNORECASE)
RE_ELSE = re.compile(r"^else(?:\s|$)", re.IGNORECASE)
RE_ENDIF = re.compile(r"^endif(?:\s|$)", re.IGNORECASE)
RE_VAR_DECL = re.compile(r"^(?:var|const)\s+([A-Za-z_][A-Za-z0-9_]*)", re.IGNORECASE)
RE_RETURN_BIND = re.compile(r"\s*->\s*([A-Za-z_][A-Za-z0-9_]*)\s*$")
RE_RUN = re.compile(r"^(?:run|include)\s+(.+)$", re.IGNORECASE)
RE_STATEMENT = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$")
RE_CONST_C = re.compile(r"\bc_[A-Za-z0-9_]+\b")
RE_VEC3 = re.compile(r"^-?(?:\d+(?:\.\d+)?|\.\d+)/-?(?:\d+(?:\.\d+)?|\.\d+)/-?(?:\d+(?:\.\d+)?|\.\d+)$")
RE_VEC2 = re.compile(r"^-?(?:\d+(?:\.\d+)?|\.\d+)/-?(?:\d+(?:\.\d+)?|\.\d+)$")
RE_INT = re.compile(r"^-?\d+$")
RE_FLOAT = re.compile(r"^-?(?:\d+\.\d+|\.\d+)(?:[eE][+-]?\d+)?$")
RE_LEVEL_RFA_PREFIX = re.compile(r"^bf1942/levels/[^/]+/", re.IGNORECASE)
RE_NON_BF42_LEVELS_PREFIX = re.compile(r"^(?:\.\./)*([A-Za-z0-9_-]+)/levels/([^/]+)/(.+)$", re.IGNORECASE)
RE_RCM_FACE = re.compile(r"^(Positive|Negative)[XYZ]\s*=\s*(.+)$", re.IGNORECASE)
RE_CROSS_LEVEL_REF = re.compile(r"(?:^|[\s\"'(=])((?:\.\.[/\\])*bf1942[/\\]levels[/\\]([^/\\\"'\s]+)[/\\][^\s\"']+)", re.IGNORECASE)
RE_EXPLICIT_LEVEL_PATH = re.compile(r"(?:^|/)bf1942/levels/([^/]+)/(.+)$", re.IGNORECASE)

# Patterns indicating Battlefield 2 (Refractor 2) contamination
BF2_CONTAMINATION_RULES: List[Tuple[re.Pattern, str]] = [
    (re.compile(r"\bObjectTemplate\.activeSafe\b", re.IGNORECASE), "BF2 syntax 'activeSafe' does not exist in BF1942; use 'ObjectTemplate.active'."),
    (re.compile(r"\bETNewCar2\b|\bnewCar2\.", re.IGNORECASE), "BF2 physics engine 'ETNewCar2/newCar2' does not exist in BF1942; use 'c_ETCar'."),
    (re.compile(r"\bGenericFireArm\b", re.IGNORECASE), "BF2 template type 'GenericFireArm' does not exist in BF1942; use 'FireArms'."),
    (re.compile(r"\.tweak\b", re.IGNORECASE), "BF2 '.tweak' files are not used in BF1942."),
    (re.compile(r"\bimport\s+bf2\b|\bhost\.registerHandler\b", re.IGNORECASE), "BF2 Python scripting is not natively supported in BF1942 .con files."),
]

# BF Vietnam-only ObjectTemplate types present in MDT AllTypes.htm
BFV_ONLY_OBJECT_TYPES: Set[str] = {
    "clusterprojectile",
    "hook",
    "musicplayer",
    "turbulence",
    "winch",
    "wirelink",
}

# Official 21 shipped vanilla Battlefield 1942 maps (always present in every base BF1942 install)
VANILLA_BF1942_LEVELS: Set[str] = {
    "aberdeen",
    "battle_of_britain",
    "battle_of_the_bulge",
    "battleaxe",
    "berlin",
    "bocage",
    "coral_sea",
    "el_alamein",
    "gazala",
    "guadalcanal",
    "invasion_of_the_philippines",
    "iwo_jima",
    "kharkov",
    "kursk",
    "liberation_of_caen",
    "market_garden",
    "midway",
    "omaha_beach",
    "stalingrad",
    "tobruk",
    "wake",
}

# Pre-release lens-flare commands copied into vanilla & Battlecraft SkyAndSun.con files
# (removed before BF1942 shipped; ignored harmlessly by BF1942.exe)
OBSOLETE_VANILLA_FLARE_PROPERTIES: Set[str] = {
    "setbackflarecount",
    "setvisibilityangledeg",
    "setflaresrcblend",
    "setflaredestblend",
    "setflarescale",
    "setflaredistfadescale",
    "setcoronasrcblend",
    "setcoronadestblend",
    "setcoronascale",
    "setflarefadeall",
    "setcoronafadeall",
}


def _is_vanilla_texture_cross_dep(ref_level: str, raw_path: str) -> bool:
    """Return True when a cross-level path points to a texture/envmap in one of the 21 vanilla BF1942 levels."""
    if not ref_level or ref_level.strip().lower() not in VANILLA_BF1942_LEVELS:
        return False
    norm = raw_path.strip().strip('"').replace("\\", "/").lower()
    if "/textures/" in norm or "/texture/" in norm or norm.endswith(("/textures", "/texture")):
        return True
    return norm.endswith((".dds", ".tga", ".rcm", ".bmp"))

# Verified BF1942 (Refractor 1) ObjectTemplate types (BF1942_r.exe + MDT + vanilla/mod corpus)
VALID_BF1942_OBJECT_TYPES: Set[str] = {
    "activekitpart",
    "andcompositeobjective",
    "andcompositeobjectivetemplate",
    "animatedbundle",
    "areaobject",
    "assault",
    "assault_alt",
    "at",
    "at_alt",
    "bfsoldier",
    "bundle",
    "camera",
    "controlpoint",
    "destroytargetobjective",
    "destroytargetobjectivetemplate",
    "dummyobject",
    "effectbundle",
    "emitter",
    "engine",
    "engineer",
    "engineer_alt",
    "entrypoint",
    "firearms",
    "firearmsbundle",
    "flag",
    "flagbase",
    "flagpole",
    "floatingbundle",
    "freecamera",
    "handfirearms",
    "item",
    "kit",
    "kitpart",
    "landinggear",
    "lensflare",
    "light",
    "lodobject",
    "medic",
    "objectspawner",
    "obstacle",
    "particle",
    "playercontrolobject",
    "projectile",
    "rocketpack",
    "rotationalbundle",
    "scout",
    "scout_alt",
    "seatobject",
    "simpleobject",
    "sonarobject",
    "spawnpoint",
    "spring",
    "spriteparticle",
    "supplydepot",
    "timerobjective",
    "timerobjectivetemplate",
    "wing",
}

# Standard level entry scripts automatically loaded by Refractor 1
LEVEL_ENTRY_FILES = (
    "init.con",
    "conquest.con",
    "ctf.con",
    "tdm.con",
    "coop.con",
    "objectivemode.con",
    "singleplayer.con",
    "singleplayerallied.con",
    "singleplayeraxis.con",
    "singleplayer/bots.con",
    "singleplayer/skirmish.con",
    "staticobjects.con",
    "precache.con",
    "cullradius.con",
    "ai.con",
    "aipathfinding.con",
    "menu/init.con",
    "terrainlightmap.con",
    "objectslightmap.con",
)

# Bf1942/Game/ entry scripts loaded directly by retail BF1942.exe ([EXE] verified)
GAME_ENTRY_FILES = (
    "bf1942/game/startup.con",
    "bf1942/game/startupfrench.con",
    "bf1942/game/init.con",
    "bf1942/game/materialmanagersettings.con",
    "bf1942/game/aibehaviours.con",
    "bf1942/game/aidefault.con",
    "bf1942/game/campaignmaplist.con",
    "bf1942/game/globalspawngroups.con",
    "bf1942/game/scoremanagersettings.con",
    "bf1942/game/scoremanagersettingsctf.con",
    "bf1942/game/scoremanagersettingstdm.con",
    "bf1942/game/heartbeats.ssc",
    "bf1942/game/ctf.ssc",
    "bf1942/game/gameplay.ssc",
)

# Standard top-level asset folders under a BF1942 base/mod root
BASE_ASSET_SUBDIRS = (
    "objects",
    "standardmesh",
    "treemesh",
    "texture",
    "textures",
    "sound",
    "sounds",
    "ai",
    "animations",
    "menu",
    "aimeshes",
)


# --- Reference Knowledge Loader ---

class ReferenceData:
    """Loads ground-truth BF1942 constants and MDT/BF1942_r.exe property/type indexes."""

    def __init__(self, repo_root: Optional[Path] = None) -> None:
        self.repo_root = repo_root or Path(__file__).resolve().parents[2]
        self.constants: Set[str] = set()
        self.mdt_properties: Set[str] = set()
        self.mdt_prop_names: Dict[str, str] = {}
        self.mdt_classes: Set[str] = set()
        self.object_types: Set[str] = set(VALID_BF1942_OBJECT_TYPES)
        self.obj_type_props: Dict[str, Set[str]] = {}
        self.geom_type_props: Dict[str, Set[str]] = {}
        self.obj_type_props_orig: Dict[str, Dict[str, str]] = {}
        self.geom_type_props_orig: Dict[str, Dict[str, str]] = {}
        self.all_matrix_obj_props: Set[str] = set()
        self.all_matrix_geom_props: Set[str] = set()
        self.vec3_properties: Set[str] = set()
        self.obsolete_properties: Set[str] = {f"objecttemplate.{p}" for p in OBSOLETE_VANILLA_FLARE_PROPERTIES}
        self.bfv_only_properties: Set[str] = set()
        self.ssc_preprocessor_directives: Set[str] = {
            "#include", "#templatelevel", "#beginmap", "#endmap", "#map",
            "#define", "#ifdef", "#ifndef", "#else", "#endif", "#undef", "#pragma",
        }
        self.ssc_valid_dests: Set[str] = {"volume", "pitch"}
        self.ssc_valid_envelopes: Set[str] = {"ramp", "linear"}
        self.ssc_valid_triggers: Set[str] = {"volume", "release"}
        self.ssc_valid_stops: Set[str] = {"finishsample", "immediate", "immediatereset"}
        self.loaded_constants = False
        self._cache_fp: Optional[str] = None
        self.loaded_mdt = False
        self.loaded_ssc = False
        self._load()

    def _load(self) -> None:
        const_path = self.repo_root / "reference" / "constants.txt"
        if const_path.is_file():
            try:
                for line in const_path.read_text(encoding="utf-8", errors="replace").splitlines():
                    parts = line.strip().split()
                    if parts and parts[0].lower().startswith("c_"):
                        self.constants.add(parts[0].lower())
                self.loaded_constants = True
            except OSError:
                pass

        mdt_path = self.repo_root / "data" / "mdt-docs.json"
        if mdt_path.is_file():
            try:
                data = json.loads(mdt_path.read_text(encoding="utf-8"))
                for c_key in data.get("constants", {}).keys():
                    self.constants.add(c_key.lower())
                for prop_key, pdoc in data.get("properties", {}).items():
                    key_l = prop_key.lower()
                    self.mdt_properties.add(key_l)
                    if pdoc.get("name"):
                        self.mdt_prop_names[key_l] = str(pdoc["name"])
                    cls = (pdoc.get("class") or key_l.split(".", 1)[0]).lower()
                    self.mdt_classes.add(cls)
                    sig = str(pdoc.get("sig") or pdoc.get("signature") or "").strip()
                    if re.match(r"^\[?Vec3\]?\s*->", sig):
                        self.vec3_properties.add(key_l)
                    if pdoc.get("engine") is not True:
                        desc_l = (
                            str(pdoc.get("description") or "")
                            + " "
                            + str(pdoc.get("warning") or "")
                        ).lower()
                        if pdoc.get("bfvOnly") or "vietnam" in desc_l or "bfv" in desc_l:
                            self.bfv_only_properties.add(key_l)
                        elif "typo" not in desc_l and any(w in desc_l for w in ("obsolete", "deprecated", "not implemented", "removed")):
                            self.obsolete_properties.add(key_l)
                matrices = data.get("typeMatrices", {})
                for tkey, tinfo in matrices.get("objectTemplate", {}).items():
                    raw_props = list(tinfo.get("props", []))
                    pset = {p.lower() for p in raw_props}
                    self.obj_type_props[tkey.lower()] = pset
                    self.obj_type_props_orig[tkey.lower()] = {p.lower(): p for p in raw_props}
                    self.all_matrix_obj_props.update(pset)
                    self.object_types.add(tkey.lower())
                for tkey, tinfo in matrices.get("geometryTemplate", {}).items():
                    raw_props = list(tinfo.get("props", []))
                    pset = {p.lower() for p in raw_props}
                    self.geom_type_props[tkey.lower()] = pset
                    self.geom_type_props_orig[tkey.lower()] = {p.lower(): p for p in raw_props}
                    self.all_matrix_geom_props.update(pset)
                self.loaded_mdt = True
            except (OSError, json.JSONDecodeError):
                pass

        ssc_path = self.repo_root / "data" / "ssc-docs.json"
        if ssc_path.is_file():
            try:
                ssc_data = json.loads(ssc_path.read_text(encoding="utf-8"))
                pre = ssc_data.get("preprocessor_directives")
                if isinstance(pre, list) and pre:
                    self.ssc_preprocessor_directives = {str(x).lower() for x in pre}
                enums = ssc_data.get("enums", {})
                if isinstance(enums, dict):
                    def _enum_set(name: str, default_set: Set[str]) -> Set[str]:
                        grp = enums.get(name)
                        vals = grp.get("valid") if isinstance(grp, dict) else None
                        return {str(v).lower() for v in vals} if isinstance(vals, list) and vals else default_set
                    self.ssc_valid_dests = _enum_set("controlDestination", self.ssc_valid_dests)
                    self.ssc_valid_envelopes = _enum_set("envelope", self.ssc_valid_envelopes)
                    self.ssc_valid_triggers = _enum_set("trigger", self.ssc_valid_triggers)
                    self.ssc_valid_stops = _enum_set("stop", self.ssc_valid_stops)
                self.loaded_ssc = True
            except (OSError, json.JSONDecodeError):
                pass

    def check_property_for_type(
        self,
        kind: str,
        type_name: Optional[str],
        method_lower: str,
    ) -> Tuple[str, str]:
        """
        Validate an ObjectTemplate/GeometryTemplate method against the BF1942_r.exe engine matrix
        using Refractor 1's empirically verified one-way 'set'-prefix rule:
          - Properties registered bare in BF1942_r.exe (e.g. 'geometry') accept BOTH 'geometry' and 'setGeometry'.
          - Methods registered WITH 'set' (e.g. 'setStartOnEffects') ONLY accept 'setStartOnEffects';
            stripping 'set' ('startOnEffects') fails with 'Unknown object or method!'.
        Returns (status, hint) where status is 'ok', 'missing_set_prefix', 'wrong_type', or 'unknown'.
        """
        if not type_name:
            return ("ok", "")
        matrix = self.obj_type_props if kind == "objectTemplate" else self.geom_type_props
        orig_map = self.obj_type_props_orig if kind == "objectTemplate" else self.geom_type_props_orig
        known_all = self.all_matrix_obj_props if kind == "objectTemplate" else self.all_matrix_geom_props
        t_low = type_name.lower()
        allowed = matrix.get(t_low)
        if allowed is None or not known_all:
            return ("ok", "")

        direct_cands = [method_lower]
        if method_lower.startswith("set") and len(method_lower) > 3:
            direct_cands.append(method_lower[3:])

        if any(c in allowed for c in direct_cands):
            return ("ok", "")

        # One-way 'set' check: engine requires 'set<Method>' on this exact type
        if not method_lower.startswith("set"):
            set_key = f"set{method_lower}"
            if set_key in allowed:
                cls_prefix = "objecttemplate" if kind == "objectTemplate" else "geometrytemplate"
                exact_name = self.mdt_prop_names.get(f"{cls_prefix}.{set_key}") or orig_map.get(t_low, {}).get(set_key, set_key)
                return ("missing_set_prefix", exact_name)

        # Exists on another BF1942_r.exe template type, but NOT on this one
        if any(c in known_all for c in direct_cands) or (
            not method_lower.startswith("set") and f"set{method_lower}" in known_all
        ):
            return ("wrong_type", "")

        # Completely absent from BF1942_r.exe's method matrix (typo, BFV-only, or obsolete command)
        return ("unknown", "")

    def classify_unknown_property(
        self,
        cls_orig: str,
        method_orig: str,
        method_lower: str,
    ) -> Tuple[str, str, str]:
        """Classify a property absent from BF1942.exe as OBSOLETE_ENGINE_PROPERTY (INFO), BFV_ONLY_PROPERTY (WARN), or UNKNOWN_ENGINE_PROPERTY (WARN)."""
        cls_l = cls_orig.lower()
        cands = [f"{cls_l}.{method_lower}"]
        if method_lower.startswith("set") and len(method_lower) > 3:
            cands.append(f"{cls_l}.{method_lower[3:]}")
        else:
            cands.append(f"{cls_l}.set{method_lower}")

        if cls_l == "objecttemplate" and method_lower in OBSOLETE_VANILLA_FLARE_PROPERTIES:
            return (
                "OBSOLETE_ENGINE_PROPERTY",
                "INFO",
                f"Obsolete pre-release lens-flare property '{cls_orig}.{method_orig}' (copied by Battlecraft/vanilla SkyAndSun.con templates; ignored by BF1942.exe).",
            )
        if any(c in self.obsolete_properties for c in cands):
            return (
                "OBSOLETE_ENGINE_PROPERTY",
                "INFO",
                f"Obsolete/deprecated property '{cls_orig}.{method_orig}' is not registered in BF1942.exe / BF1942_r.exe (ignored at runtime).",
            )
        if any(c in self.bfv_only_properties for c in cands):
            return (
                "BFV_ONLY_PROPERTY",
                "WARN",
                f"Property '{cls_orig}.{method_orig}' is Battlefield Vietnam-only and not registered in BF1942.exe / BF1942_r.exe.",
            )
        return (
            "UNKNOWN_ENGINE_PROPERTY",
            "WARN",
            f"Unknown property '{cls_orig}.{method_orig}' is not registered in BF1942_r.exe (typo or removed command — logs 'Unknown object or method!').",
        )

    def is_property_valid_for_type(self, kind: str, type_name: Optional[str], method_lower: str) -> Optional[bool]:
        """Backwards-compatible boolean wrapper around check_property_for_type."""
        status, _ = self.check_property_for_type(kind, type_name, method_lower)
        return status == "ok"

    def is_vec3_property(self, cls_lower: str, method_lower: str) -> bool:
        """Return True if Class.method expects a single Vec3 (x/y/z) argument in BF1942_r.exe."""
        if not self.vec3_properties:
            return False
        if f"{cls_lower}.{method_lower}" in self.vec3_properties:
            return True
        if method_lower.startswith("set") and len(method_lower) > 3:
            return f"{cls_lower}.{method_lower[3:]}" in self.vec3_properties
        return False

    def is_known_constant(self, token: str) -> bool:
        if not self.constants:
            return True
        return token.lower() in self.constants

    def is_known_mdt_property(self, cls_lower: str, method_lower: str) -> bool:
        """Checks Class.method against MDT/engine docs with Refractor 1 set/get-prefix equivalence."""
        if not self.mdt_properties:
            return True
        if f"{cls_lower}.{method_lower}" in self.mdt_properties:
            return True
        if method_lower.startswith(("set", "get")) and len(method_lower) > 3:
            if f"{cls_lower}.{method_lower[3:]}" in self.mdt_properties:
                return True
        elif f"{cls_lower}.set{method_lower}" in self.mdt_properties:
            return True
        return False

    def cache_fingerprint(self) -> str:
        """Deterministic fingerprint of loaded reference files for parse-cache invalidation (memoized)."""
        if self._cache_fp is not None:
            return self._cache_fp
        parts: List[Any] = [FILE_PARSE_CACHE_VERSION]
        for rel in ("reference/constants.txt", "data/mdt-docs.json", "data/ssc-docs.json"):
            p = self.repo_root / rel
            if p.is_file():
                try:
                    st = p.stat()
                    parts.append([rel, st.st_size, st.st_mtime_ns])
                except OSError:
                    parts.append([rel, 0, 0])
            else:
                parts.append([rel, -1, -1])
        self._cache_fp = hashlib.sha256(json.dumps(parts, separators=(",", ":")).encode("utf-8")).hexdigest()[:16]
        return self._cache_fp


def load_local_base_path(repo_root: Optional[Path] = None) -> Optional[Path]:
    """Reads optional 'bf-dev' path from gitignored local-paths.json if present."""
    cfg = load_local_paths_config(repo_root)
    val = cfg.get("bf-dev")
    if val:
        p = Path(val)
        if p.exists():
            return p
    return None


def load_local_game_install_path(repo_root: Optional[Path] = None) -> Optional[Path]:
    """Reads optional 'BF1942-Game-Install' path from gitignored local-paths.json if present."""
    cfg = load_local_paths_config(repo_root)
    val = cfg.get("BF1942-Game-Install")
    if val:
        p = Path(val)
        if p.exists():
            return p
    return None


# --- Data Models ---

@dataclass
class VFSEntry:
    """Unified file handle for either an unpacked file on disk or a member inside a .rfa archive."""
    layer: str                         # "BF1942", "MOD:<name>", "BASE", "LEVEL", "FILE"
    rel_path: str                      # normalized lowercase posix relative path
    source_kind: str                   # "disk" | "rfa"
    disk_path: Optional[Path] = None
    rfa_path: Optional[Path] = None
    rfa_member: Optional[str] = None
    _abs_cache: Optional[str] = field(default=None, init=False, repr=False, compare=False)
    _rfa_cache: Optional[str] = field(default=None, init=False, repr=False, compare=False)
    _stat_cache: Optional[Tuple[int, int]] = field(default=None, init=False, repr=False, compare=False)

    @property
    def suffix(self) -> str:
        name = self.rel_path.rsplit("/", 1)[-1]
        if "." in name:
            return "." + name.rsplit(".", 1)[-1].lower()
        return ""

    @property
    def parent_rel(self) -> str:
        if "/" in self.rel_path:
            return self.rel_path.rsplit("/", 1)[0]
        return ""

    def rfa_path_str(self) -> str:
        if self._rfa_cache is None:
            self._rfa_cache = os.path.abspath(str(self.rfa_path)) if self.rfa_path else ""
        return self._rfa_cache

    def unique_id(self) -> str:
        if self.source_kind == "rfa" and self.rfa_path and self.rfa_member:
            return f"rfa://{self.rfa_path_str()}::{self.rfa_member.lower()}"
        if self.disk_path:
            return self.abs_path_str()
        return f"{self.layer}::{self.rel_path}"

    def display_path(self) -> str:
        if self.source_kind == "rfa" and self.rfa_path:
            return f"[{self.layer}:{self.rfa_path.name}]/{self.rel_path}"
        return f"[{self.layer}]/{self.rel_path}"

    def abs_path_str(self) -> str:
        if self._abs_cache is None:
            self._abs_cache = os.path.abspath(str(self.disk_path)) if self.disk_path else ""
        return self._abs_cache

    def to_source_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "layer": self.layer,
            "source_kind": self.source_kind,
            "rel_path": self.rel_path,
            "display": self.display_path(),
        }
        if self.disk_path:
            out["abs_path"] = self.abs_path_str()
        if self.rfa_path:
            out["rfa_path"] = self.rfa_path_str()
            out["rfa_member"] = self.rfa_member or self.rel_path
        return out


@dataclass
class Diagnostic:
    code: str
    severity: str  # "ERROR" or "WARN"
    file_path: str
    line_no: int
    message: str
    abs_path: str = ""
    rfa_path: str = ""
    rfa_member: str = ""

    def format(self) -> str:
        return f"{self.file_path}:{self.line_no}: [{self.severity}] ({self.code}) {self.message}"

    def to_dict(self) -> Dict[str, Any]:
        d: Dict[str, Any] = {
            "code": self.code,
            "severity": self.severity,
            "file": self.file_path,
            "abs_path": self.abs_path,
            "line": self.line_no,
            "message": self.message,
        }
        if self.rfa_path:
            d["rfa_path"] = self.rfa_path
            d["rfa_member"] = self.rfa_member
        return d


@dataclass
class CodeBlock:
    layer: str
    file_path: str
    start_line: int
    end_line: int
    action: str  # "create" or "active"
    lines: List[str] = field(default_factory=list)
    abs_path: str = ""
    rfa_path: str = ""
    rfa_member: str = ""


@dataclass
class TemplateRecord:
    name: str
    kind: str  # "ObjectTemplate" | "GeometryTemplate" | "NetworkableInfo" | "LodSelectorTemplate" | "aiTemplate"
    template_type: Optional[str] = None
    defined_layers: List[str] = field(default_factory=list)
    children: List[Tuple[str, str, int, str, str, str, str]] = field(default_factory=list)      # (child_lower, disp, line, rel, abs, rfa, member)
    geometries: List[Tuple[str, str, int, str, str, str]] = field(default_factory=list)         # (geom_lower, disp, line, abs, rfa, member)
    mesh_files: List[Tuple[str, str, int, str, str, str]] = field(default_factory=list)         # (mesh_name, disp, line, abs, rfa, member)
    networkables: List[Tuple[str, str, int, str, str, str]] = field(default_factory=list)       # (net_lower, disp, line, abs, rfa, member)
    lod_selectors: List[Tuple[str, str, int, str, str, str]] = field(default_factory=list)      # (sel_lower, disp, line, abs, rfa, member)
    sound_scripts: List[Tuple[str, str, int, Optional[VFSEntry]]] = field(default_factory=list) # (raw_path, disp, line, source_entry)
    ai_templates: List[Tuple[str, str, int, str, str, str]] = field(default_factory=list)       # (ai_lower, disp, line, abs, rfa, member)
    child_xforms: List[Tuple[List[float], List[float]]] = field(default_factory=list)          # 1:1 with children: (pos[3], rot[3])
    entry_radius: Optional[float] = None
    blocks: List[CodeBlock] = field(default_factory=list)


def _parse_vec3_slash(tok: str) -> Optional[List[float]]:
    parts = tok.strip().split("/")
    if len(parts) != 3:
        return None
    try:
        return [round(float(parts[0]), 5), round(float(parts[1]), 5), round(float(parts[2]), 5)]
    except ValueError:
        return None


# --- Lightweight Per-File Parser (for Per-Layer .rfa Caching) ---

def _is_base_script_rel(rel_lower: str) -> bool:
    if not (rel_lower.endswith(".con") or rel_lower.endswith(".inc")):
        return False
    return (
        rel_lower.startswith("objects/")
        or rel_lower.startswith("ai/")
        or rel_lower.startswith("bf1942/game/")
        or rel_lower.startswith("animations/")
    )


def _is_base_aux_script_rel(rel_lower: str) -> bool:
    """True for mod-level .ssc/.rs files under valid BF1942 VFS roots (ignores junk accidentally packed under texture/)."""
    if rel_lower.endswith(".ssc"):
        return (
            rel_lower.startswith("objects/")
            or rel_lower.startswith("bf1942/game/")
            or rel_lower.startswith("menu/")
            or rel_lower.startswith("sound/")
            or rel_lower.startswith("sounds/")
        )
    if rel_lower.endswith(".rs"):
        return (
            rel_lower.startswith("standardmesh/")
            or rel_lower.startswith("objects/")
            or rel_lower.startswith("treemesh/")
            or rel_lower.startswith("aimeshes/")
            or rel_lower.startswith("bf1942/game/")
        )
    return False


def parse_con_text_to_summary(text: str) -> Dict[str, Any]:
    """
    Parse a base/mod .con/.inc file into a compact JSON-serializable summary so each
    RFA layer can be cached per-file (preventing stale ghosts when a higher mod replaces a file).
    """
    objs: List[Dict[str, Any]] = []
    geoms: List[Dict[str, Any]] = []
    nets: List[Dict[str, Any]] = []
    lods: List[Dict[str, Any]] = []
    ais: List[Dict[str, Any]] = []
    ai_plugins: List[Dict[str, Any]] = []
    ai_plugin_refs: List[List[Any]] = []
    ai_strats: List[Dict[str, Any]] = []
    ai_strat_refs: List[List[Any]] = []
    mat_eff_refs: List[List[Any]] = []
    mat_refs: List[List[Any]] = []
    mat_sounds: List[List[Any]] = []
    mat_defs: List[int] = []
    mat_att_defs: List[int] = []
    mat_def_defs: List[int] = []

    in_block_comment = False
    cur_obj: Optional[Dict[str, Any]] = None
    cur_add_slot: Optional[int] = None
    cur_geom: Optional[Dict[str, Any]] = None
    cur_other: Optional[Dict[str, Any]] = None

    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if in_block_comment:
            if RE_END_REM.match(stripped):
                in_block_comment = False
            continue
        if not stripped:
            continue
        if RE_BEGIN_REM.match(stripped):
            in_block_comment = True
            continue
        if RE_END_REM.match(stripped) or RE_LINE_COMMENT.match(stripped):
            continue
        if RE_IF.match(stripped) or RE_ELSEIF.match(stripped) or RE_ELSE.match(stripped) or RE_ENDIF.match(stripped) or RE_VAR_DECL.match(stripped):
            if cur_obj is not None:
                cur_obj["end"] = line_no
            elif cur_geom is not None:
                cur_geom["end"] = line_no
            elif cur_other is not None:
                cur_other["end"] = line_no
            continue
        if RE_RUN.match(stripped):
            continue

        stmt_text = RE_RETURN_BIND.sub("", stripped)
        m_stmt = RE_STATEMENT.match(stmt_text)
        if not m_stmt:
            continue

        cls_name = m_stmt.group(1).lower()
        method_name = m_stmt.group(2).lower()
        args_str = (m_stmt.group(3) or "").strip()
        args = args_str.split()

        if cls_name == "objecttemplate":
            if method_name == "create" and len(args) >= 2:
                cur_obj = {
                    "name": args[1],
                    "type": args[0],
                    "action": "create",
                    "start": line_no,
                    "end": line_no,
                    "ch": [],
                    "gm": [],
                    "nt": [],
                    "ld": [],
                    "sc": [],
                    "ai": [],
                }
                objs.append(cur_obj)
                cur_add_slot = None
                cur_geom = cur_other = None
                continue
            if method_name == "active" and len(args) >= 1:
                cur_obj = {
                    "name": args[0],
                    "type": None,
                    "action": "active",
                    "start": line_no,
                    "end": line_no,
                    "ch": [],
                    "gm": [],
                    "nt": [],
                    "ld": [],
                    "sc": [],
                    "ai": [],
                }
                objs.append(cur_obj)
                cur_add_slot = None
                cur_geom = cur_other = None
                continue
            if cur_obj is not None:
                cur_obj["end"] = line_no
                if method_name == "addtemplate" and len(args) >= 1:
                    cur_obj["ch"].append([args[0].lower(), line_no, "addTemplate", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]])
                    cur_add_slot = len(cur_obj["ch"]) - 1
                elif method_name == "setactivetemplate" and len(args) >= 1 and RE_INT.match(args[0]):
                    slot_i = int(args[0])
                    add_indices = [i for i, ch in enumerate(cur_obj["ch"]) if ch[2] == "addTemplate"]
                    if 0 <= slot_i < len(add_indices):
                        cur_add_slot = add_indices[slot_i]
                    else:
                        cur_add_slot = None
                        cur_obj.setdefault("xf", []).append(["act", slot_i])
                elif method_name in ("setposition", "position") and len(args) >= 1:
                    vec = _parse_vec3_slash(args[0])
                    if vec is not None:
                        if cur_add_slot is not None and 0 <= cur_add_slot < len(cur_obj["ch"]):
                            cur_obj["ch"][cur_add_slot][3] = vec
                        elif cur_obj.get("xf"):
                            cur_obj["xf"].append(["pos", vec])
                elif method_name in ("setrotation", "rotation") and len(args) >= 1:
                    vec = _parse_vec3_slash(args[0])
                    if vec is not None:
                        if cur_add_slot is not None and 0 <= cur_add_slot < len(cur_obj["ch"]):
                            cur_obj["ch"][cur_add_slot][4] = vec
                        elif cur_obj.get("xf"):
                            cur_obj["xf"].append(["rot", vec])
                elif method_name in ("setentryradius", "entryradius") and len(args) >= 1:
                    try:
                        cur_obj["er"] = round(float(args[0]), 4)
                    except ValueError:
                        pass
                elif method_name in ("setrandomgeometries", "randomgeometries") and len(args) >= 1 and RE_INT.match(args[0]):
                    count = int(args[0])
                    if 2 <= count <= 64:
                        for idx in range(len(cur_obj["ch"]) - 1, -1, -1):
                            if cur_obj["ch"][idx][2] == "addTemplate":
                                entry_c = cur_obj["ch"].pop(idx)
                                base_key, add_ln = entry_c[0], entry_c[1]
                                c_pos = entry_c[3] if len(entry_c) > 3 else [0.0, 0.0, 0.0]
                                c_rot = entry_c[4] if len(entry_c) > 4 else [0.0, 0.0, 0.0]
                                expanded = [[f"{base_key}{i}", add_ln, f"addTemplate(random {i}/{count})", list(c_pos), list(c_rot)] for i in range(1, count + 1)]
                                cur_obj["ch"][idx:idx] = expanded
                                cur_add_slot = None
                                break
                elif method_name == "removetemplate" and len(args) >= 1 and RE_INT.match(args[0]):
                    idx = int(args[0])
                    add_indices = [i for i, ch in enumerate(cur_obj["ch"]) if ch[2] == "addTemplate"]
                    if 0 <= idx < len(add_indices):
                        cur_obj["ch"].pop(add_indices[idx])
                        cur_add_slot = None
                elif method_name == "setobjecttemplate" and len(args) >= 2:
                    cur_obj["ch"].append([args[1].lower(), line_no, f"setObjectTemplate(team {args[0]})", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]])
                elif method_name in ("template", "settemplate") and len(args) >= 1:
                    cur_obj["ch"].append([args[0].lower(), line_no, "template(Emitter)", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]])
                elif method_name in ("projectiletemplate", "setprojectiletemplate") and len(args) >= 1:
                    cur_obj["ch"].append([args[0].lower(), line_no, "projectileTemplate", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]])
                elif method_name == "addarmoreffect" and len(args) >= 2:
                    cur_obj["ch"].append([args[1].lower(), line_no, f"addArmorEffect({args[0]})", [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]])
                elif method_name in ("geometry", "setgeometry") and len(args) >= 1:
                    cur_obj["gm"].append([args[0].lower(), line_no])
                elif method_name == "setteamgeometry" and len(args) >= 2:
                    cur_obj["gm"].append([args[1].lower(), line_no])
                elif method_name in ("networkableinfo", "setnetworkableinfo") and len(args) >= 1:
                    cur_obj["nt"].append([args[0].lower(), line_no])
                elif method_name in ("lodselector", "setlodselector") and len(args) >= 1:
                    cur_obj["ld"].append([args[0].lower(), line_no])
                elif method_name == "loadsoundscript" and len(args) >= 1:
                    cur_obj["sc"].append([args_str, line_no])
                elif method_name in ("aitemplate", "setaitemplate") and len(args) >= 1:
                    cur_obj["ai"].append([args[0].lower(), line_no])
                elif method_name in ("material", "setmaterial") and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    if mid >= 0:
                        mat_refs.append([mid, cur_obj["name"], cur_obj.get("type") or "", "direct", line_no])
                elif method_name in ("material2", "setmaterial2") and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    if mid >= 0:
                        mat_refs.append([mid, cur_obj["name"], cur_obj.get("type") or "", "splash", line_no])
                elif method_name == "addworkonmaterial" and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    if mid >= 0:
                        mat_refs.append([mid, cur_obj["name"], cur_obj.get("type") or "", "emitter", line_no])

        elif cls_name == "geometrytemplate":
            if method_name == "create" and len(args) >= 2:
                cur_geom = {"name": args[1], "type": args[0], "action": "create", "start": line_no, "end": line_no, "mf": []}
                geoms.append(cur_geom)
                cur_obj = cur_other = None
                continue
            if method_name == "active" and len(args) >= 1:
                cur_geom = {"name": args[0], "type": None, "action": "active", "start": line_no, "end": line_no, "mf": []}
                geoms.append(cur_geom)
                cur_obj = cur_other = None
                continue
            if cur_geom is not None:
                cur_geom["end"] = line_no
                if method_name in ("file", "setfile") and len(args) >= 1:
                    cur_geom["mf"].append([args[0], line_no])

        elif cls_name == "networkableinfo":
            if method_name == "createnewinfo" and len(args) >= 1:
                cur_other = {"name": args[0], "start": line_no, "end": line_no}
                nets.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if cur_other is not None:
                cur_other["end"] = line_no

        elif cls_name == "lodselectortemplate":
            if method_name == "create" and len(args) >= 2:
                cur_other = {"name": args[1], "type": args[0], "start": line_no, "end": line_no}
                lods.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if cur_other is not None:
                cur_other["end"] = line_no

        elif cls_name == "aitemplate":
            if method_name == "create" and len(args) >= 1:
                cur_other = {"name": args[0], "start": line_no, "end": line_no}
                ais.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if method_name == "addplugin" and len(args) >= 1:
                ai_plugin_refs.append([args[0].lower(), line_no])
            if cur_other is not None:
                cur_other["end"] = line_no

        elif cls_name == "aitemplateplugin":
            if method_name == "create" and len(args) >= 2:
                cur_other = {"name": args[1], "type": args[0], "start": line_no, "end": line_no}
                ai_plugins.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if cur_other is not None:
                cur_other["end"] = line_no

        elif cls_name == "aistrategy":
            if method_name in ("createconstantcondition", "createhomogenouscondition", "createheterogeneouscondition", "createareacondition") and len(args) >= 1:
                cur_other = {"name": args[0], "type": "Condition", "start": line_no, "end": line_no}
                ai_strats.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if method_name == "createprerequisite" and len(args) >= 1:
                cur_other = {"name": args[0], "type": "Prerequisite", "start": line_no, "end": line_no}
                ai_strats.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if method_name == "createstrategy" and len(args) >= 1:
                cur_other = {"name": args[0], "type": "Strategy", "start": line_no, "end": line_no}
                ai_strats.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if method_name in (
                "addcondition",
                "setprerequisite",
                "setactivecondition",
                "setactiveprerequisite",
                "setactivestrategy",
                "addrequiredprecedingstrategy",
                "addprohibitedprecedingstrategy",
                "forcestrategy",
            ) and len(args) >= 1:
                ai_strat_refs.append([args[0].lower(), line_no])
            if cur_other is not None:
                cur_other["end"] = line_no

        elif cls_name == "aisettings":
            if method_name == "createbehaviourmodifiers" and len(args) >= 1:
                cur_other = {"name": args[0], "type": "BehaviourModifiers", "start": line_no, "end": line_no}
                ai_strats.append(cur_other)
                cur_obj = cur_geom = None
                continue
            if method_name in ("setbasicbotweights", "activebehaviourmodifiers") and len(args) >= 1:
                ai_strat_refs.append([args[0].lower(), line_no])

        elif cls_name == "ai" and method_name == "addsaistrategy" and len(args) >= 2:
            ai_strat_refs.append([args[1].lower(), line_no])

        elif cls_name == "materialmanager":
            if method_name == "material" and len(args) >= 1 and RE_INT.match(args[0]):
                mid = int(args[0])
                mat_defs.append(mid)
                mat_att_defs.append(mid)
                mat_def_defs.append(mid)
            elif method_name == "materialattgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                mat_att_defs.append(int(args[0]))
            elif method_name == "materialdefgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                mat_def_defs.append(int(args[0]))
            elif method_name == "seteffecttemplate" and len(args) >= 1:
                mat_eff_refs.append([args[0].lower(), line_no])
            elif method_name == "setcell" and len(args) >= 3:
                mat_eff_refs.append([args[2].lower(), line_no])

        elif cls_name == "soldiersound" and method_name == "addmaterialtosound" and len(args) >= 2 and RE_INT.match(args[0]):
            mid = int(args[0])
            if mid >= 0:
                mat_sounds.append([mid, args[1]])

    out: Dict[str, Any] = {}
    if objs:
        out["obj"] = objs
    if geoms:
        out["geom"] = geoms
    if nets:
        out["net"] = nets
    if lods:
        out["lod"] = lods
    if ais:
        out["ai"] = ais
    if ai_plugins:
        out["aip"] = ai_plugins
    if ai_plugin_refs:
        out["aip_ref"] = ai_plugin_refs
    if ai_strats:
        out["ais"] = ai_strats
    if ai_strat_refs:
        out["ais_ref"] = ai_strat_refs
    if mat_eff_refs:
        out["meff_ref"] = mat_eff_refs
    if mat_refs:
        out["mr"] = mat_refs
    if mat_sounds:
        out["ms"] = mat_sounds
    if mat_defs:
        out["md"] = sorted(set(mat_defs))
    if mat_att_defs:
        out["mag"] = sorted(set(mat_att_defs))
    if mat_def_defs:
        out["mdg"] = sorted(set(mat_def_defs))
    return out


def compile_con_text_to_ir(text: str, ref: ReferenceData) -> Tuple[Any, ...]:
    """
    Phase-1 whole-file compiler for a single .con/.inc script.

    Extracts a compact, marshal-serializable tuple of opcode tuples preserving 100% exact
    diagnostic order, CodeBlock start/end lines, and semantic mutations while folding away
    comments, blanks, and valid non-structural properties on locally-typed create blocks.
    """
    ops: List[Any] = []
    in_block_comment = False
    block_comment_start = 0
    if_stack: List[int] = []

    # Local cursor state for folding known-type property checks & CodeBlock end_line
    cur_kind = ""          # "", "obj", "geom", "net", "lod", "ai"
    cur_type = ""          # known template_type if created earlier in this file, else ""
    active_block_idx = -1  # index in `ops` of the active block op whose [2] is end_line
    local_obj_types: Dict[str, str] = {}
    local_geom_types: Dict[str, str] = {}

    def _touch_block(ln: int) -> None:
        if active_block_idx >= 0:
            ops[active_block_idx][2] = ln

    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()

        if in_block_comment:
            if RE_END_REM.match(stripped):
                in_block_comment = False
            continue

        if not stripped:
            continue

        if RE_BEGIN_REM.match(stripped):
            in_block_comment = True
            block_comment_start = line_no
            continue

        if RE_END_REM.match(stripped):
            ops.append(("D", "SYNTAX_UNEXPECTED_ENDREM", "INFO", line_no, "Unexpected 'endrem' without matching 'beginrem' (harmless single-line no-op in BF1942.exe)."))
            continue

        if RE_LINE_COMMENT.match(stripped):
            continue

        for pattern, msg in BF2_CONTAMINATION_RULES:
            if pattern.search(stripped):
                ops.append(("D", "BF2_CONTAMINATION", "ERROR", line_no, msg))

        for c_tok in RE_CONST_C.findall(stripped):
            if not ref.is_known_constant(c_tok):
                ops.append((
                    "D",
                    "UNKNOWN_CONSTANT",
                    "WARN",
                    line_no,
                    f"Unknown engine constant '{c_tok}' (not found in reference/constants.txt).",
                ))

        if RE_IF.match(stripped):
            if_stack.append(line_no)
            _touch_block(line_no)
            continue

        if RE_ELSEIF.match(stripped):
            if not if_stack:
                ops.append(("D", "SYNTAX_UNEXPECTED_ELSEIF", "WARN", line_no, "Unexpected 'elseif' without matching 'if'."))
            _touch_block(line_no)
            continue

        if RE_ELSE.match(stripped):
            if not if_stack:
                ops.append(("D", "SYNTAX_UNEXPECTED_ELSE", "WARN", line_no, "Unexpected 'else' without matching 'if'."))
            _touch_block(line_no)
            continue

        if RE_ENDIF.match(stripped):
            if if_stack:
                if_stack.pop()
            else:
                ops.append(("D", "SYNTAX_UNEXPECTED_ENDIF", "INFO", line_no, "Unexpected 'endif' without matching 'if' (harmless single-line no-op in BF1942.exe)."))
            _touch_block(line_no)
            continue

        if RE_VAR_DECL.match(stripped):
            _touch_block(line_no)
            continue

        for m_cl in RE_CROSS_LEVEL_REF.finditer(stripped):
            ops.append(("CL", line_no, m_cl.group(1), m_cl.group(2)))

        m_run = RE_RUN.match(stripped)
        if m_run:
            ops.append(("RUN", line_no, stripped.lower().startswith("include"), m_run.group(1)))
            continue

        stmt_text = RE_RETURN_BIND.sub("", stripped)
        m_stmt = RE_STATEMENT.match(stmt_text)
        if not m_stmt:
            tok0 = stmt_text.split(None, 1)[0].lower() if stmt_text else ""
            is_dotted_cmd = bool(re.match(r"^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+$", tok0))
            if tok0 and not is_dotted_cmd and tok0 not in CON_DOTLESS_KEYWORDS and not tok0.startswith(("v_", "c_", "pb_")):
                preview = stripped if len(stripped) <= 72 else (stripped[:69] + "...")
                if tok0.startswith("rem") and len(tok0) > 3:
                    msg = (
                        f"Missing space after 'rem' in '{preview}' — Refractor 1 splits tokens on whitespace, "
                        "so 'rem...' without a space is rejected as 'Unknown object or method!'."
                    )
                else:
                    msg = (
                        f"Unrecognized statement '{preview}' — expected 'Class.method' or a keyword/'rem ' comment "
                        "(BF1942_r.exe logs 'Unknown object or method!')."
                    )
                ops.append(("D", "UNKNOWN_CON_STATEMENT", "INFO", line_no, msg))
            continue

        cls_orig = m_stmt.group(1)
        method_orig = m_stmt.group(2)
        cls_name = cls_orig.lower()
        method_name = method_orig.lower()
        args_str = (m_stmt.group(3) or "").strip()
        args = args_str.split()

        if len(args) == 1 and RE_FLOAT.match(args[0]):
            if ref.is_vec3_property(cls_name, method_name):
                val = args[0]
                ops.append((
                    "D",
                    "VEC3_SCALAR_SHORTHAND",
                    "INFO",
                    line_no,
                    f"Property '{cls_orig}.{method_orig}' expects a Vec3 (x/y/z), got single number '{val}'. BF1942 accepts this shorthand, but '{val}/{val}/{val}' is explicit and enables the color picker.",
                ))

        # Check UNKNOWN_CLASS_METHOD unless handled by matrix (or deferred for active block with unknown local type)
        is_deferred_active_prop = (
            (cls_name == "objecttemplate" and cur_kind == "obj" and not cur_type and method_name not in ("create", "active"))
            or (cls_name == "geometrytemplate" and cur_kind == "geom" and not cur_type and method_name not in ("create", "active", "setactive"))
        )
        handled_by_matrix_known = (
            (cls_name == "objecttemplate" and cur_kind == "obj" and bool(cur_type) and method_name not in ("create", "active"))
            or (cls_name == "geometrytemplate" and cur_kind == "geom" and bool(cur_type) and method_name not in ("create", "active", "setactive"))
        )
        if not is_deferred_active_prop and not handled_by_matrix_known and ref.loaded_mdt:
            if cls_name in ref.mdt_classes and not ref.is_known_mdt_property(cls_name, method_name):
                ops.append(("DC", line_no, cls_orig, method_orig))

        if cls_name == "objecttemplate":
            if method_name == "create" and len(args) >= 2:
                t_type, t_name = args[0], args[1]
                t_type_l = t_type.lower()
                if t_type_l in BFV_ONLY_OBJECT_TYPES:
                    ops.append(("D", "BFV_ONLY_TYPE", "ERROR", line_no, f"ObjectTemplate type '{t_type}' is Battlefield Vietnam-only and not supported in BF1942."))
                elif t_type_l != "genericfirearm" and t_type_l not in ref.object_types:
                    ops.append(("D", "UNKNOWN_TEMPLATE_TYPE", "WARN", line_no, f"Unknown ObjectTemplate type '{t_type}'."))
                t_key = t_name.lower()
                local_obj_types.setdefault(t_key, t_type)
                cur_kind = "obj"
                cur_type = local_obj_types[t_key]
                active_block_idx = len(ops)
                ops.append(["OC", line_no, line_no, t_type, t_name])
                continue

            if method_name == "active" and len(args) >= 1:
                t_name = args[0]
                t_key = t_name.lower()
                cur_kind = "obj"
                cur_type = local_obj_types.get(t_key, "")
                active_block_idx = len(ops)
                ops.append(["OA", line_no, line_no, t_name])
                continue

            if cur_kind == "obj":
                _touch_block(line_no)
                if cur_type:
                    prop_status, prop_hint = ref.check_property_for_type("objectTemplate", cur_type, method_name)
                    if prop_status == "missing_set_prefix":
                        ops.append((
                            "D",
                            "UNKNOWN_ENGINE_PROPERTY",
                            "WARN",
                            line_no,
                            f"Property 'ObjectTemplate.{method_orig}' requires the 'set' prefix in BF1942_r.exe — use 'ObjectTemplate.{prop_hint}' instead (bare form fails with 'Unknown object or method!').",
                        ))
                    elif prop_status == "wrong_type":
                        ops.append((
                            "D",
                            "PROPERTY_TYPE_MISMATCH",
                            "WARN",
                            line_no,
                            f"Property 'ObjectTemplate.{method_orig}' is not supported on '{cur_type}' in BF1942_r.exe (likely a silent no-op).",
                        ))
                    elif prop_status == "unknown":
                        u_code, u_sev, u_msg = ref.classify_unknown_property("ObjectTemplate", method_orig, method_name)
                        ops.append(("D", u_code, u_sev, line_no, u_msg))
                else:
                    ops.append(("PA", False, line_no, cls_orig, method_orig, method_name))

                if method_name == "addtemplate" and len(args) >= 1:
                    ops.append(("AT", line_no, args[0].lower()))
                elif method_name == "setactivetemplate" and len(args) >= 1 and RE_INT.match(args[0]):
                    ops.append(("SAT", int(args[0])))
                elif method_name in ("setposition", "position") and len(args) >= 1:
                    vec = _parse_vec3_slash(args[0])
                    if vec is not None:
                        ops.append(("POS", (vec[0], vec[1], vec[2])))
                elif method_name in ("setrotation", "rotation") and len(args) >= 1:
                    vec = _parse_vec3_slash(args[0])
                    if vec is not None:
                        ops.append(("ROT", (vec[0], vec[1], vec[2])))
                elif method_name in ("setentryradius", "entryradius") and len(args) >= 1:
                    try:
                        ops.append(("ER", round(float(args[0]), 4)))
                    except ValueError:
                        pass
                elif method_name in ("setrandomgeometries", "randomgeometries") and len(args) >= 1 and RE_INT.match(args[0]):
                    count = int(args[0])
                    if 2 <= count <= 64:
                        ops.append(("RG", count))
                elif method_name == "removetemplate" and len(args) >= 1 and RE_INT.match(args[0]):
                    ops.append(("RT", int(args[0])))
                elif method_name == "setobjecttemplate" and len(args) >= 2:
                    ops.append(("CH", line_no, args[1].lower(), f"setObjectTemplate(team {args[0]})"))
                elif method_name in ("template", "settemplate") and len(args) >= 1:
                    ops.append(("CH", line_no, args[0].lower(), "template(Emitter)"))
                elif method_name in ("projectiletemplate", "setprojectiletemplate") and len(args) >= 1:
                    ops.append(("CH", line_no, args[0].lower(), "projectileTemplate"))
                elif method_name == "addarmoreffect" and len(args) >= 2:
                    ops.append(("CH", line_no, args[1].lower(), f"addArmorEffect({args[0]})"))
                elif method_name in ("geometry", "setgeometry") and len(args) >= 1:
                    ops.append(("GM", line_no, args[0].lower()))
                elif method_name == "setteamgeometry" and len(args) >= 2:
                    ops.append(("GM", line_no, args[1].lower()))
                elif method_name in ("networkableinfo", "setnetworkableinfo") and len(args) >= 1:
                    ops.append(("NT", line_no, args[0].lower()))
                elif method_name in ("lodselector", "setlodselector") and len(args) >= 1:
                    ops.append(("LD", line_no, args[0].lower()))
                elif method_name == "loadsoundscript" and len(args) >= 1:
                    ops.append(("SC", line_no, args_str))
                elif method_name in ("aitemplate", "setaitemplate") and len(args) >= 1:
                    ops.append(("AI", line_no, args[0].lower()))
                elif method_name in ("material", "setmaterial") and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    if mid >= 0:
                        ops.append(("MU", line_no, mid, "direct"))
                elif method_name in ("material2", "setmaterial2") and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    if mid >= 0:
                        ops.append(("MU", line_no, mid, "splash"))
                elif method_name == "addworkonmaterial" and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    if mid >= 0:
                        ops.append(("MU", line_no, mid, "emitter"))

        elif cls_name == "geometrytemplate":
            if method_name == "create" and len(args) >= 2:
                g_type, g_name = args[0], args[1]
                g_key = g_name.lower()
                local_geom_types.setdefault(g_key, g_type)
                cur_kind = "geom"
                cur_type = local_geom_types[g_key]
                active_block_idx = len(ops)
                ops.append(["GC", line_no, line_no, g_type, g_name])
                continue

            if method_name in ("active", "setactive") and len(args) >= 1:
                g_name = args[0]
                g_key = g_name.lower()
                cur_kind = "geom"
                cur_type = local_geom_types.get(g_key, "")
                active_block_idx = len(ops)
                ops.append(["GA", line_no, line_no, g_name])
                continue

            if cur_kind == "geom":
                _touch_block(line_no)
                if cur_type:
                    prop_status, prop_hint = ref.check_property_for_type("geometryTemplate", cur_type, method_name)
                    if prop_status == "missing_set_prefix":
                        ops.append((
                            "D",
                            "UNKNOWN_ENGINE_PROPERTY",
                            "WARN",
                            line_no,
                            f"Property 'GeometryTemplate.{method_orig}' requires the 'set' prefix in BF1942_r.exe — use 'GeometryTemplate.{prop_hint}' instead.",
                        ))
                    elif prop_status == "wrong_type":
                        ops.append((
                            "D",
                            "PROPERTY_TYPE_MISMATCH",
                            "WARN",
                            line_no,
                            f"Property 'GeometryTemplate.{method_orig}' is not supported on '{cur_type}' in BF1942_r.exe (likely a silent no-op).",
                        ))
                    elif prop_status == "unknown":
                        u_code, u_sev, u_msg = ref.classify_unknown_property("GeometryTemplate", method_orig, method_name)
                        ops.append(("D", u_code, u_sev, line_no, u_msg))
                else:
                    ops.append(("PA", True, line_no, cls_orig, method_orig, method_name))

                if method_name in ("file", "setfile") and len(args) >= 1:
                    ops.append(("MF", line_no, args[0]))

        elif cls_name == "networkableinfo":
            if method_name == "createnewinfo" and len(args) >= 1:
                cur_kind = "net"
                cur_type = ""
                active_block_idx = len(ops)
                ops.append(["NC", line_no, line_no, args[0]])
                continue
            if cur_kind == "net":
                _touch_block(line_no)

        elif cls_name == "lodselectortemplate":
            if method_name == "create" and len(args) >= 2:
                cur_kind = "lod"
                cur_type = ""
                active_block_idx = len(ops)
                ops.append(["LC", line_no, line_no, args[0], args[1]])
                continue
            if cur_kind == "lod":
                _touch_block(line_no)

        elif cls_name == "aitemplate":
            if method_name == "create" and len(args) >= 1:
                cur_kind = "ai"
                cur_type = ""
                active_block_idx = len(ops)
                ops.append(["AC", line_no, line_no, args[0]])
                continue
            if method_name == "addplugin" and len(args) >= 1:
                ops.append(("APL", line_no, args[0].lower()))
            if cur_kind == "ai":
                _touch_block(line_no)

        elif cls_name == "aitemplateplugin":
            if method_name == "create" and len(args) >= 2:
                cur_kind = "ai"
                cur_type = ""
                active_block_idx = len(ops)
                ops.append(["AP", line_no, line_no, args[0], args[1]])
                continue
            if cur_kind == "ai":
                _touch_block(line_no)

        elif cls_name == "aistrategy":
            if method_name in ("createconstantcondition", "createhomogenouscondition", "createheterogeneouscondition", "createareacondition", "createprerequisite", "createstrategy") and len(args) >= 1:
                st_type = "Prerequisite" if method_name == "createprerequisite" else ("Strategy" if method_name == "createstrategy" else "Condition")
                cur_kind = "ai"
                cur_type = ""
                active_block_idx = len(ops)
                ops.append(["AS", line_no, line_no, st_type, args[0]])
                continue
            if method_name in (
                "addcondition",
                "setprerequisite",
                "setactivecondition",
                "setactiveprerequisite",
                "setactivestrategy",
                "addrequiredprecedingstrategy",
                "addprohibitedprecedingstrategy",
                "forcestrategy",
            ) and len(args) >= 1:
                ops.append(("ASR", line_no, args[0].lower()))
            if cur_kind == "ai":
                _touch_block(line_no)

        elif cls_name == "aisettings":
            if method_name == "createbehaviourmodifiers" and len(args) >= 1:
                cur_kind = "ai"
                cur_type = ""
                active_block_idx = len(ops)
                ops.append(["AB", line_no, line_no, args[0]])
                continue
            if method_name in ("setbasicbotweights", "activebehaviourmodifiers") and len(args) >= 1:
                ops.append(("ASR", line_no, args[0].lower()))

        elif cls_name == "ai" and method_name == "addsaistrategy" and len(args) >= 2:
            ops.append(("ASR", line_no, args[1].lower()))

        elif cls_name == "materialmanager":
            if method_name == "material" and len(args) >= 1 and RE_INT.match(args[0]):
                ops.append(("MM", 0, int(args[0]), None, line_no))
            elif method_name == "materialattgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                ops.append(("MM", 1, int(args[0]), None, line_no))
            elif method_name == "materialdefgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                ops.append(("MM", 2, int(args[0]), None, line_no))
            elif method_name == "attgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                ops.append(("MM", 3, int(args[0]), None, line_no))
            elif method_name == "defgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                ops.append(("MM", 4, int(args[0]), None, line_no))
            elif method_name == "seteffecttemplate" and len(args) >= 1:
                ops.append(("MM", 5, args[0].lower(), None, line_no))
            elif method_name == "setcell" and len(args) >= 2:
                a0 = int(args[0]) if RE_INT.match(args[0]) else None
                a1 = int(args[1]) if RE_INT.match(args[1]) else None
                ops.append(("MM", 6, a0, a1, line_no))
                if len(args) >= 3:
                    ops.append(("MM", 5, args[2].lower(), None, line_no))

        elif cls_name == "soldiersound" and method_name == "addmaterialtosound" and len(args) >= 2 and RE_INT.match(args[0]):
            mid = int(args[0])
            if mid >= 0:
                ops.append(("SS", mid, args[1]))

        elif cls_name == "game" and method_name == "setkit" and len(args) >= 3:
            ops.append(("PO", line_no, args[2].lower()))

        elif cls_name == "game" and method_name in ("setloadpicture", "loadpicture", "setserverinfoicon", "serverinfoicon") and len(args) >= 1:
            raw_tex = args_str.strip().strip('"').strip("'")
            if raw_tex:
                ops.append(("MT", line_no, method_orig, raw_tex))

        elif cls_name == "environmentsound" and method_name == "load" and len(args) >= 1:
            raw_ssc = args_str.strip().strip('"').strip("'")
            if raw_ssc:
                ops.append(("ES", line_no, raw_ssc))

        elif cls_name == "texturemanager" and method_name in ("alternativepath", "setalternativepath", "addalternativepath") and len(args) >= 1:
            raw_alt = args_str.strip().strip('"').strip("'")
            if raw_alt:
                ops.append(("TP", line_no, raw_alt))

        elif cls_name == "shadermanager" and method_name == "settextureparam" and len(args) >= 2:
            if args[0].lower() == "envmap":
                raw_env = args_str[len(args[0]):].strip().strip('"').strip("'")
                if raw_env:
                    ops.append(("EM", line_no, raw_env))

        elif cls_name == "object" and method_name == "create" and len(args) >= 1:
            ops.append(("PO", line_no, args[0].lower()))
            active_block_idx = -1

    if in_block_comment:
        ops.append(("D", "SYNTAX_UNCLOSED_REM", "WARN", block_comment_start, "Unclosed 'beginrem' block comment (eats remaining lines in this file; does not crash or leak to callers)."))
    for open_if_line in if_stack:
        ops.append(("D", "SYNTAX_UNCLOSED_IF", "WARN", open_if_line, "Unclosed 'if' statement (missing 'endif'; cleaned up at EOF without crashing)."))

    return tuple(tuple(op) if isinstance(op, list) else op for op in ops)


# --- Per-Layer RFA Cache + Whole-File Disk Parse Cache ---

class LayerCacheManager:
    """Builds and loads per-layer mtime+size JSON caches for static base/mod .rfa stacks
    plus a deterministic whole-file (path, size, mtime_ns) marshal cache for disk .con/.sm files."""

    def __init__(self, cache_dir: Optional[Path] = None, enabled: bool = True) -> None:
        self.enabled = enabled
        self.cache_dir = cache_dir or (Path(__file__).resolve().parents[2] / ".cache")
        self._file_cache_loaded = False
        self._file_cache_dirty = False
        self._file_cache_ref_fp = ""
        self._sm_disk_cache: Dict[str, Tuple[int, int, Tuple[Tuple[int, ...], ...]]] = {}
        self._con_disk_cache: Dict[str, Tuple[int, int, Tuple[Any, ...]]] = {}
        self.stats: Dict[str, int] = {"sm_hits": 0, "sm_misses": 0, "con_hits": 0, "con_misses": 0}

    def _file_cache_path(self) -> Path:
        py_tag = f"py{sys.version_info[0]}{sys.version_info[1]}"
        return self.cache_dir / f"file_parse_cache_v{FILE_PARSE_CACHE_VERSION}_{py_tag}.marshal"

    def _ensure_file_cache_loaded(self, ref_fp: str = "") -> None:
        if not self.enabled:
            return
        if self._file_cache_loaded:
            if ref_fp and self._file_cache_ref_fp and self._file_cache_ref_fp != ref_fp:
                self._con_disk_cache.clear()
                self._file_cache_ref_fp = ref_fp
                self._file_cache_dirty = True
            elif ref_fp and not self._file_cache_ref_fp:
                self._file_cache_ref_fp = ref_fp
            return
        self._file_cache_loaded = True
        cfile = self._file_cache_path()
        if cfile.is_file():
            try:
                raw = marshal.loads(cfile.read_bytes())
                if isinstance(raw, dict) and raw.get("v") == FILE_PARSE_CACHE_VERSION:
                    sm_data = raw.get("sm")
                    if isinstance(sm_data, dict):
                        self._sm_disk_cache = sm_data
                    saved_ref_fp = str(raw.get("ref_fp") or "")
                    con_data = raw.get("con")
                    if isinstance(con_data, dict) and (not ref_fp or saved_ref_fp == ref_fp):
                        self._con_disk_cache = con_data
                        self._file_cache_ref_fp = saved_ref_fp or ref_fp
                    else:
                        self._file_cache_ref_fp = ref_fp
                    return
            except Exception:
                pass
        self._file_cache_ref_fp = ref_fp

    def get_or_scan_disk_sm(
        self,
        fpath: Path,
        abs_str: Optional[str] = None,
        stat_pair: Optional[Tuple[int, int]] = None,
    ) -> List[List[int]]:
        """Return COL material IDs for a disk .sm file using (path, size, mtime_ns) whole-file cache."""
        if not self.enabled:
            return _scan_sm_bytes_col_mats(fpath.read_bytes())
        self._ensure_file_cache_loaded()
        try:
            if stat_pair is None:
                st = os.stat(abs_str or fpath)
                sz, mt = st.st_size, st.st_mtime_ns
            else:
                sz, mt = stat_pair
            key = (abs_str or os.path.abspath(str(fpath))).lower()
        except OSError:
            return []
        hit = self._sm_disk_cache.get(key)
        if hit is not None and hit[0] == sz and hit[1] == mt:
            self.stats["sm_hits"] += 1
            return [list(c) for c in hit[2]]
        self.stats["sm_misses"] += 1
        cols = _scan_sm_bytes_col_mats(fpath.read_bytes())
        self._sm_disk_cache[key] = (sz, mt, tuple(tuple(c) for c in cols))
        self._file_cache_dirty = True
        return cols

    def get_or_parse_disk_con(
        self,
        fpath: Path,
        ref: ReferenceData,
        abs_str: Optional[str] = None,
        stat_pair: Optional[Tuple[int, int]] = None,
    ) -> Tuple[Any, ...]:
        """Return compiled Phase-1 IR ops for a disk .con/.inc file using (path, size, mtime_ns) whole-file cache."""
        ref_fp = ref.cache_fingerprint()
        self._ensure_file_cache_loaded(ref_fp)
        path_str = abs_str or os.path.abspath(str(fpath))
        if stat_pair is None:
            st = os.stat(path_str)
            sz, mt = st.st_size, st.st_mtime_ns
        else:
            sz, mt = stat_pair
        key = path_str.lower()
        hit = self._con_disk_cache.get(key)
        if hit is not None and hit[0] == sz and hit[1] == mt:
            self.stats["con_hits"] += 1
            return hit[2]
        self.stats["con_misses"] += 1
        with open(path_str, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read()
        ir_ops = compile_con_text_to_ir(text, ref)
        self._con_disk_cache[key] = (sz, mt, ir_ops)
        self._file_cache_dirty = True
        return ir_ops

    def flush_file_cache(self) -> None:
        """Atomically persist the whole-file disk parse cache if any entries were added/updated."""
        if not self.enabled or not self._file_cache_dirty:
            return
        try:
            if len(self._sm_disk_cache) > 40000:
                self._sm_disk_cache = dict(list(self._sm_disk_cache.items())[-30000:])
            if len(self._con_disk_cache) > 60000:
                self._con_disk_cache = dict(list(self._con_disk_cache.items())[-45000:])
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            cfile = self._file_cache_path()
            tmp = cfile.with_suffix(".tmp")
            payload = {
                "v": FILE_PARSE_CACHE_VERSION,
                "ref_fp": self._file_cache_ref_fp,
                "sm": self._sm_disk_cache,
                "con": self._con_disk_cache,
            }
            tmp.write_bytes(marshal.dumps(payload, 4))
            os.replace(tmp, cfile)
            self._file_cache_dirty = False
        except OSError:
            pass

    @staticmethod
    def fingerprint_rfas(rfa_paths: List[Path]) -> str:
        items = []
        for p in rfa_paths:
            rp = p.resolve()
            st = rp.stat()
            items.append([str(rp).lower(), st.st_size, st.st_mtime_ns])
        blob = json.dumps({"v": CACHE_SCHEMA_VERSION, "rfas": items}, separators=(",", ":")).encode("utf-8")
        return hashlib.sha256(blob).hexdigest()

    def _cache_file(self, layer_label: str, fp: str) -> Path:
        safe = re.sub(r"[^A-Za-z0-9_-]+", "_", layer_label.lower()).strip("_") or "layer"
        return self.cache_dir / f"layer_{safe}_{fp[:12]}.json"

    def load_or_build_layer(
        self,
        layer_label: str,
        rfa_paths: List[Path],
        bridge: RfaBridge,
    ) -> Tuple[Dict[str, Any], bool]:
        """Returns (layer_data_dict, was_cache_hit)."""
        fp = self.fingerprint_rfas(rfa_paths)
        cfile = self._cache_file(layer_label, fp)

        if self.enabled and cfile.is_file():
            try:
                cached = json.loads(cfile.read_text(encoding="utf-8"))
                if cached.get("schema_version") == CACHE_SCHEMA_VERSION and cached.get("fingerprint") == fp:
                    return cached, True
            except (OSError, json.JSONDecodeError):
                pass

        # Cache miss: 1 batched header-only subprocess call for ALL .rfa files in this layer
        listed = bridge.list_entries_multi(rfa_paths)
        files_map: Dict[str, List[str]] = {}  # rel_lower -> [rfa_path_str, original_member]
        mesh_stems: Set[str] = set()
        mesh_relpaths: Set[str] = set()

        for rfa_path in rfa_paths:
            rfa_str = str(rfa_path.resolve())
            for item in listed.get(rfa_str, []):
                rel = item["norm"]
                orig = item["path"]
                files_map[rel] = [rfa_str, orig]
                _collect_mesh_from_rel(rel, mesh_stems, mesh_relpaths)

        # Group winning script entries by their winning .rfa for 1 batched extraction per script .rfa
        scripts_by_rfa: Dict[str, List[str]] = defaultdict(list)
        for rel, (rfa_str, _) in files_map.items():
            if _is_base_script_rel(rel):
                scripts_by_rfa[rfa_str].append(rel)

        parsed_files: Dict[str, Dict[str, Any]] = {}
        for rfa_str, rel_list in scripts_by_rfa.items():
            texts = bridge.read_files_batch(Path(rfa_str), rel_list)
            for rel in rel_list:
                content = texts.get(rel, "")
                parsed_files[rel] = parse_con_text_to_summary(content)

        # Scan winning .sm collision meshes in 1 batched call per layer (cached on disk!)
        sm_by_rfa: Dict[Path, List[str]] = defaultdict(list)
        for rel, (rfa_str, _) in files_map.items():
            if rel.endswith(".sm"):
                sm_by_rfa[Path(rfa_str)].append(rel)
        sm_col_mats: Dict[str, List[List[int]]] = {}
        if sm_by_rfa:
            scanned_sm = bridge.scan_sm_col_mats_multi(sm_by_rfa)
            for _rfa_str, rel_map in scanned_sm.items():
                for rel, cols in rel_map.items():
                    if cols:
                        sm_col_mats[rel] = cols

        payload: Dict[str, Any] = {
            "schema_version": CACHE_SCHEMA_VERSION,
            "layer": layer_label,
            "fingerprint": fp,
            "archives": [str(p.resolve()) for p in rfa_paths],
            "files": files_map,
            "mesh_stems": sorted(mesh_stems),
            "mesh_relpaths": sorted(mesh_relpaths),
            "parsed": parsed_files,
            "sm_col_mats": sm_col_mats,
        }

        if self.enabled:
            try:
                self.cache_dir.mkdir(parents=True, exist_ok=True)
                tmp_path = cfile.with_suffix(".tmp")
                tmp_path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
                os.replace(tmp_path, cfile)
            except OSError:
                pass

        return payload, False


def _collect_mesh_from_rel(rel_lower: str, stems: Set[str], relpaths: Set[str]) -> None:
    basename = rel_lower.rsplit("/", 1)[-1]
    if "." not in basename:
        return
    stem, ext = basename.rsplit(".", 1)
    if ext in ("sm", "rs", "tm", "msh"):
        stems.add(stem)
        for prefix in ("standardmesh/", "aimeshes/", "treemesh/"):
            if rel_lower.startswith(prefix):
                sub = rel_lower[len(prefix):]
                relpaths.add(sub)
                relpaths.add(sub.rsplit(".", 1)[0])


# --- Virtual File System Index ---

class VFSIndex:
    """Case-insensitive layered VFS combining .rfa archive stacks, unpacked base dirs, and level layers."""

    def __init__(
        self,
        base_dirs: Optional[List[Path]] = None,
        level_dir: Optional[Path] = None,
        rfa_layers: Optional[List[Tuple[str, List[Path]]]] = None,
        level_rfas: Optional[List[Path]] = None,
        rfa_bridge: Optional[RfaBridge] = None,
        cache_mgr: Optional[LayerCacheManager] = None,
        preloaded_base: Optional["VFSIndex"] = None,
        preloaded_rfa_listings: Optional[Dict[str, List[Dict[str, Any]]]] = None,
        preloaded_rfa_texts: Optional[Dict[str, Dict[str, str]]] = None,
        preloaded_level_sm_cols: Optional[Dict[str, Dict[str, List[List[int]]]]] = None,
        preloaded_level_wav_rates: Optional[Dict[str, Dict[str, int]]] = None,
        base_dir_layers: Optional[List[Tuple[str, Path]]] = None,
        game_dir: Optional[Path] = None,
        mod_name: Optional[str] = None,
    ) -> None:
        if base_dir_layers is not None:
            self.base_dir_layers: List[Tuple[str, Path]] = [(lbl, d.resolve()) for lbl, d in base_dir_layers]
            self.base_dirs = [d for _, d in self.base_dir_layers]
        else:
            resolved_bases = [d.resolve() for d in (base_dirs or [])]
            self.base_dirs = resolved_bases
            self.base_dir_layers = [
                ("BASE" if len(resolved_bases) == 1 else f"BASE_{idx + 1}", d)
                for idx, d in enumerate(resolved_bases)
            ]
        self.level_dir = level_dir.resolve() if level_dir else None
        self.rfa_layers = rfa_layers or []
        self.level_rfas = sort_rfa_paths([p.resolve() for p in (level_rfas or [])])
        self.rfa_bridge = rfa_bridge
        self.cache_mgr = cache_mgr or LayerCacheManager(enabled=True)
        self._preloaded_base = preloaded_base
        self._preloaded_rfa_listings = preloaded_rfa_listings
        self._preloaded_rfa_texts = preloaded_rfa_texts
        self._preloaded_level_sm_cols = preloaded_level_sm_cols
        self._preloaded_level_wav_rates = preloaded_level_wav_rates
        self.game_dir: Optional[Path] = game_dir.resolve() if game_dir else (preloaded_base.game_dir if preloaded_base else None)
        self.mod_name: Optional[str] = mod_name or (preloaded_base.mod_name if preloaded_base else None)
        self._foreign_level_entries: Dict[str, Dict[str, VFSEntry]] = {}
        self.polluting_level_entries: List[Tuple[Path, str]] = []

        # Winning normalized rel_lower -> VFSEntry
        self.base_files: Dict[str, VFSEntry] = preloaded_base.base_files if preloaded_base else {}
        self.level_files: Dict[str, VFSEntry] = {}

        # Override/shadow history per rel_lower (lowest -> highest) for vfs-resolve diagnostics
        self.layer_history: Dict[str, List[VFSEntry]] = defaultdict(list)

        # Pre-parsed per-file summaries loaded from per-layer RFA caches: (layer, rel_lower) -> summary
        self.cached_parsed: Dict[Tuple[str, str], Dict[str, Any]] = preloaded_base.cached_parsed if preloaded_base else {}
        self.cache_stats: List[Dict[str, Any]] = list(preloaded_base.cache_stats) if preloaded_base else []
        # Winning .sm collision material IDs per COL block: rel_lower -> [[col0_mats], [col1_mats], ...]
        # Share read-only references when preloaded_base is supplied (avoids 30x copies across levels).
        self.sm_col_mats: Dict[str, List[List[int]]] = preloaded_base.sm_col_mats if preloaded_base else {}
        self.level_sm_col_mats: Dict[str, List[List[int]]] = {}

        # Mesh lookup by lowercase stem (e.g. "willy_m1") and relative path under standardmesh/treemesh/aimeshes
        self.mesh_stems: Set[str] = preloaded_base.mesh_stems if preloaded_base else set()
        self.mesh_relpaths: Set[str] = preloaded_base.mesh_relpaths if preloaded_base else set()
        self.level_mesh_stems: Set[str] = set()
        self.level_mesh_relpaths: Set[str] = set()
        self.level_name: Optional[str] = self.level_dir.name if self.level_dir else None

        # In-memory cache of extracted level .rfa texts so we only extract each level .rfa once
        self._rfa_text_cache: Dict[str, str] = {}

        self._index_all()

    def _record_entry(self, target_map: Dict[str, VFSEntry], rel: str, entry: VFSEntry) -> None:
        target_map[rel] = entry
        self.layer_history[rel].append(entry)

    def _index_all(self) -> None:
        # 1. Base / Mod .rfa layers (lowest -> highest, per-layer cached)
        if self._preloaded_base is None:
            for layer_label, rfa_paths in self.rfa_layers:
                if not rfa_paths:
                    continue
                if self.rfa_bridge is None:
                    raise RfaBridgeError("RFA_BACKEND_UNAVAILABLE", "RfaBridge is required to read .rfa layers.")
                layer_data, hit = self.cache_mgr.load_or_build_layer(layer_label, rfa_paths, self.rfa_bridge)
                self.cache_stats.append({
                    "layer": layer_label,
                    "archives": len(rfa_paths),
                    "files": len(layer_data.get("files", {})),
                    "cache_hit": hit,
                })
                self.mesh_stems.update(layer_data.get("mesh_stems", []))
                self.mesh_relpaths.update(layer_data.get("mesh_relpaths", []))

                for rel, pair in layer_data.get("files", {}).items():
                    rfa_str, orig_member = pair[0], pair[1]
                    entry = VFSEntry(
                        layer=layer_label,
                        rel_path=rel,
                        source_kind="rfa",
                        rfa_path=Path(rfa_str),
                        rfa_member=orig_member,
                    )
                    self._record_entry(self.base_files, rel, entry)
                    if rel.endswith(".sm"):
                        # Higher .rfa layer overrides any lower layer's .sm (even if the new mesh has no COL blocks)
                        self.sm_col_mats.pop(rel, None)

                for rel, summary in layer_data.get("parsed", {}).items():
                    self.cached_parsed[(layer_label, rel)] = summary

                for rel, cols in layer_data.get("sm_col_mats", {}).items():
                    self.sm_col_mats[rel] = cols

            # 2. Unpacked --base / --mod-root directories (layered on top of .rfa base layers)
            for label, bdir in self.base_dir_layers:
                if not bdir.exists():
                    continue

                asset_roots: List[Path] = []
                try:
                    for entry in bdir.iterdir():
                        if entry.is_dir() and entry.name.lower() in BASE_ASSET_SUBDIRS:
                            asset_roots.append(entry)
                        elif entry.is_dir() and entry.name.lower() == "bf1942":
                            for sub in entry.iterdir():
                                if sub.is_dir() and sub.name.lower() == "game":
                                    asset_roots.append(sub)
                except OSError:
                    pass

                walk_targets = asset_roots if asset_roots else [bdir]
                prefix_as_objects = (not asset_roots and bdir.name.lower().startswith("objects"))
                bdir_resolved = bdir.resolve()
                bdir_str = str(bdir_resolved)

                def _walk_base_dir(dir_str: str, rel_prefix: str) -> None:
                    try:
                        with os.scandir(dir_str) as it:
                            for de in it:
                                name = de.name
                                rel = f"{rel_prefix}/{name.lower()}" if rel_prefix else name.lower()
                                if de.is_dir(follow_symlinks=True):
                                    _walk_base_dir(de.path, rel)
                                elif de.is_file(follow_symlinks=True):
                                    final_rel = f"objects/{rel}" if (prefix_as_objects and not rel.startswith("objects/")) else rel
                                    abs_p = de.path
                                    fpath = Path(abs_p)
                                    vfs_entry = VFSEntry(layer=label, rel_path=final_rel, source_kind="disk", disk_path=fpath)
                                    vfs_entry._abs_cache = abs_p
                                    try:
                                        st = de.stat(follow_symlinks=True)
                                        vfs_entry._stat_cache = (st.st_size, st.st_mtime_ns)
                                    except OSError:
                                        pass
                                    self._record_entry(self.base_files, final_rel, vfs_entry)
                                    _collect_mesh_from_rel(final_rel, self.mesh_stems, self.mesh_relpaths)
                                    if final_rel.endswith(".sm"):
                                        try:
                                            cols = self.cache_mgr.get_or_scan_disk_sm(fpath, abs_str=abs_p, stat_pair=vfs_entry._stat_cache)
                                            if cols:
                                                self.sm_col_mats[final_rel] = cols
                                            else:
                                                self.sm_col_mats.pop(final_rel, None)
                                        except OSError:
                                            pass
                    except OSError:
                        return

                for target in walk_targets:
                    t_resolved = target.resolve()
                    t_str = str(t_resolved)
                    init_rel = "" if t_str == bdir_str else t_resolved.relative_to(bdir_resolved).as_posix().lower()
                    _walk_base_dir(t_str, init_rel)

        # 3. Packed level .rfa archives (e.g., aberdeen.rfa -> aberdeen_003.rfa)
        if self.level_rfas:
            if self._preloaded_rfa_listings is not None:
                listed = self._preloaded_rfa_listings
            else:
                if self.rfa_bridge is None:
                    raise RfaBridgeError("RFA_BACKEND_UNAVAILABLE", "RfaBridge is required to read level .rfa archives.")
                listed = self.rfa_bridge.list_entries_multi(self.level_rfas)
            expected_lvl_stem = parse_rfa_patch_key(self.level_rfas[0])[0] if self.level_rfas else (self.level_name.lower() if self.level_name else "")
            expected_lvl_prefix = f"bf1942/levels/{expected_lvl_stem}/" if expected_lvl_stem else ""
            for rfa_path in self.level_rfas:
                rfa_str = str(rfa_path.resolve())
                for item in listed.get(rfa_str, []):
                    raw_norm = item["norm"]
                    orig = item["path"]
                    if expected_lvl_prefix and not raw_norm.startswith(expected_lvl_prefix):
                        self.polluting_level_entries.append((rfa_path, orig))
                    if not self.level_name:
                        m_lvl = RE_EXPLICIT_LEVEL_PATH.search(raw_norm)
                        if m_lvl:
                            self.level_name = m_lvl.group(1)
                    rel = RE_LEVEL_RFA_PREFIX.sub("", raw_norm)
                    entry = VFSEntry(
                        layer="LEVEL",
                        rel_path=rel,
                        source_kind="rfa",
                        rfa_path=rfa_path,
                        rfa_member=orig,
                    )
                    self._record_entry(self.level_files, rel, entry)
                    if self._preloaded_base is None:
                        _collect_mesh_from_rel(rel, self.mesh_stems, self.mesh_relpaths)
                    _collect_mesh_from_rel(rel, self.level_mesh_stems, self.level_mesh_relpaths)

            # Pre-batch extract all winning .con/.inc/.ssc/.rs files from level .rfa archives (fast!)
            lvl_scripts_by_rfa: Dict[str, List[Tuple[str, str]]] = defaultdict(list)
            for rel, entry in self.level_files.items():
                if entry.source_kind == "rfa" and entry.rfa_path and entry.rfa_member and entry.suffix in (".con", ".inc", ".ssc", ".rs"):
                    lvl_scripts_by_rfa[str(entry.rfa_path.resolve())].append((normalize_rfa_member(entry.rfa_member), entry.unique_id()))
            for rfa_str, pairs in lvl_scripts_by_rfa.items():
                if self._preloaded_rfa_texts is not None and rfa_str in self._preloaded_rfa_texts:
                    batch = self._preloaded_rfa_texts[rfa_str]
                else:
                    if self.rfa_bridge is None:
                        raise RfaBridgeError("RFA_BACKEND_UNAVAILABLE", "RfaBridge is required to read level .rfa archives.")
                    batch = self.rfa_bridge.read_files_batch(Path(rfa_str), [p[0] for p in pairs])
                for norm_member, uid in pairs:
                    if norm_member in batch:
                        self._rfa_text_cache[uid] = batch[norm_member]

            # Scan winning .sm collision material IDs inside packed level .rfa archives (matches unpacked disk levels)
            lvl_sm_by_rfa: Dict[Path, List[Tuple[str, str]]] = defaultdict(list)
            for rel, entry in self.level_files.items():
                if entry.source_kind == "rfa" and entry.rfa_path and entry.rfa_member and rel.endswith(".sm"):
                    lvl_sm_by_rfa[entry.rfa_path].append((rel, normalize_rfa_member(entry.rfa_member)))
            if lvl_sm_by_rfa:
                missing_sm_jobs: Dict[Path, List[str]] = {}
                for rfa_p, pairs in lvl_sm_by_rfa.items():
                    rfa_str = str(rfa_p.resolve())
                    if self._preloaded_level_sm_cols is not None and rfa_str in self._preloaded_level_sm_cols:
                        col_map = self._preloaded_level_sm_cols[rfa_str]
                        for rel, norm_m in pairs:
                            cols = col_map.get(norm_m)
                            if cols:
                                self.level_sm_col_mats[rel] = cols
                    else:
                        missing_sm_jobs[rfa_p] = [norm_m for _, norm_m in pairs]
                if missing_sm_jobs and self.rfa_bridge is not None:
                    scanned_lvl_sm = self.rfa_bridge.scan_sm_col_mats_multi(missing_sm_jobs)
                    for rfa_p, pairs in lvl_sm_by_rfa.items():
                        if rfa_p not in missing_sm_jobs:
                            continue
                        col_map = scanned_lvl_sm.get(str(rfa_p.resolve()), {})
                        for rel, norm_m in pairs:
                            cols = col_map.get(norm_m)
                            if cols:
                                self.level_sm_col_mats[rel] = cols

        # 4. Unpacked --level directory (highest priority)
        if self.level_dir and self.level_dir.exists():
            ldir_str = str(self.level_dir.resolve())

            def _walk_level_dir(dir_str: str, rel_prefix: str) -> None:
                try:
                    with os.scandir(dir_str) as it:
                        for de in it:
                            name = de.name
                            rel = f"{rel_prefix}/{name.lower()}" if rel_prefix else name.lower()
                            if de.is_dir(follow_symlinks=True):
                                _walk_level_dir(de.path, rel)
                            elif de.is_file(follow_symlinks=True):
                                abs_p = de.path
                                fpath = Path(abs_p)
                                vfs_entry = VFSEntry(layer="LEVEL", rel_path=rel, source_kind="disk", disk_path=fpath)
                                vfs_entry._abs_cache = abs_p
                                try:
                                    st = de.stat(follow_symlinks=True)
                                    vfs_entry._stat_cache = (st.st_size, st.st_mtime_ns)
                                except OSError:
                                    pass
                                self._record_entry(self.level_files, rel, vfs_entry)
                                if self._preloaded_base is None:
                                    _collect_mesh_from_rel(rel, self.mesh_stems, self.mesh_relpaths)
                                _collect_mesh_from_rel(rel, self.level_mesh_stems, self.level_mesh_relpaths)
                                if rel.endswith(".sm"):
                                    try:
                                        cols = self.cache_mgr.get_or_scan_disk_sm(fpath, abs_str=abs_p, stat_pair=vfs_entry._stat_cache)
                                        if cols:
                                            self.level_sm_col_mats[rel] = cols
                                    except OSError:
                                        pass
                except OSError:
                    return

            _walk_level_dir(ldir_str, "")

    def read_entry_text(self, entry: VFSEntry) -> str:
        if entry.source_kind == "disk" and entry.disk_path:
            return entry.disk_path.read_text(encoding="utf-8", errors="replace")
        if entry.source_kind == "rfa" and entry.rfa_path and entry.rfa_member:
            uid = entry.unique_id()
            if uid in self._rfa_text_cache:
                return self._rfa_text_cache[uid]
            if self.rfa_bridge is None:
                raise RfaBridgeError("RFA_BACKEND_UNAVAILABLE", "RfaBridge not configured.")
            txt = self.rfa_bridge.read_file(entry.rfa_path, entry.rfa_member)
            self._rfa_text_cache[uid] = txt
            return txt
        raise OSError(f"Cannot read VFSEntry: {entry.display_path()}")

    def has_mesh(self, mesh_ref: str) -> bool:
        cleaned = mesh_ref.strip().strip('"').replace("\\", "/").lstrip("/").lower()
        if not cleaned:
            return True

        m_lvl = RE_EXPLICIT_LEVEL_PATH.search(cleaned)
        if m_lvl:
            ref_lvl, sub_rel = m_lvl.group(1), m_lvl.group(2)
            if self.level_name and ref_lvl.lower() != self.level_name.lower():
                # Foreign level reference is reported directly via CROSS_LEVEL_DEPENDENCY
                return True
            # Explicit path into the current level must exist inside the level's own meshes
            sub_clean = sub_rel.lstrip("/")
            for prefix in ("standardmesh/", "treemesh/", "aimeshes/"):
                if sub_clean.startswith(prefix):
                    sub_clean = sub_clean[len(prefix):]
                    break
            sub_base = sub_clean.rsplit("/", 1)[-1]
            if sub_clean in self.level_mesh_relpaths or sub_base in self.level_mesh_stems:
                return True
            if "." in sub_base and sub_base.rsplit(".", 1)[0] in self.level_mesh_stems:
                return True
            return False

        if cleaned in self.level_mesh_stems or cleaned in self.level_mesh_relpaths or cleaned in self.mesh_stems or cleaned in self.mesh_relpaths:
            return True
        basename = cleaned.rsplit("/", 1)[-1]
        if basename in self.level_mesh_stems or basename in self.mesh_stems:
            return True
        if "." in basename:
            stem = basename.rsplit(".", 1)[0]
            if stem in self.level_mesh_stems or stem in self.mesh_stems:
                return True
        return False

    def resolve_path_lookup(self, raw_rel: str) -> Dict[str, Any]:
        """Resolve a relative path across level + base layers, returning winner and shadowed copies."""
        norm = RE_LEVEL_RFA_PREFIX.sub("", normalize_rfa_member(raw_rel))
        raw_norm = normalize_rfa_member(raw_rel)

        winner: Optional[VFSEntry] = self.level_files.get(norm) or self.base_files.get(raw_norm) or self.base_files.get(norm)
        history = list(self.layer_history.get(norm, []))
        if raw_norm != norm and raw_norm in self.layer_history:
            for e in self.layer_history[raw_norm]:
                if e not in history:
                    history.append(e)

        if not winner:
            return {"found": False, "query": raw_rel, "normalized": norm}

        shadowed = [e.to_source_dict() for e in history if e.unique_id() != winner.unique_id()]
        return {
            "found": True,
            "query": raw_rel,
            "normalized": winner.rel_path,
            "winner": winner.to_source_dict(),
            "shadowed_layers": shadowed,
        }

    def resolve_relative_entry(
        self,
        current_entry: VFSEntry,
        raw_target: str,
        in_level: bool,
        allow_con_suffix: bool = True,
    ) -> Optional[VFSEntry]:
        """Resolves a 'run', 'include', or 'loadSoundScript' path across disk and .rfa layers."""
        target = raw_target.strip().replace("\\", "/")
        if not target:
            return None

        if target.startswith('"'):
            end_quote = target.find('"', 1)
            target = target[1:end_quote] if end_quote != -1 else target.strip('"')
        else:
            target = target.split()[0]

        if not target:
            return None

        t_lower = target.lower()
        candidates_suffix = [t_lower]
        if allow_con_suffix and not t_lower.endswith((".con", ".inc", ".ssc", ".rs")):
            candidates_suffix.append(t_lower + ".con")

        # 1. Try relative to current file's parent directory (in VFS first, then direct disk)
        parent_rel = current_entry.parent_rel
        virt_lvl_parent = ""
        if in_level and self.level_name:
            lvl_root_virt = f"bf1942/levels/{self.level_name.lower()}"
            virt_lvl_parent = f"{lvl_root_virt}/{parent_rel}" if parent_rel else lvl_root_virt
        for cand in candidates_suffix:
            joined = os.path.normpath(f"{parent_rel}/{cand}" if parent_rel else cand).replace("\\", "/").lstrip("./").lower()
            if in_level and joined in self.level_files:
                return self.level_files[joined]
            if joined in self.base_files:
                return self.base_files[joined]
            if virt_lvl_parent and cand.startswith(".."):
                # Resolve '../../Game/AIdefault.con' from packed level .rfa identically to unpacked disk layout
                virt_joined = os.path.normpath(f"{virt_lvl_parent}/{cand}").replace("\\", "/").lstrip("./").lower()
                if virt_joined in self.base_files:
                    return self.base_files[virt_joined]

            if current_entry.source_kind == "disk" and current_entry.disk_path:
                direct = current_entry.disk_path.parent / cand
                try:
                    if direct.is_file():
                        resolved = direct.resolve()
                        if self.level_dir and self._is_under(resolved, self.level_dir):
                            rel = resolved.relative_to(self.level_dir).as_posix().lower()
                            return self.level_files.get(rel) or VFSEntry("LEVEL", rel, "disk", disk_path=resolved)
                        return VFSEntry("FILE" if current_entry.layer == "FILE" else "BASE", resolved.name.lower(), "disk", disk_path=resolved)
                except OSError:
                    pass

        # 2. Try relative to level root (ONLY strip bf1942/levels/<Name>/ if <Name> matches current level!)
        if in_level and self.level_files:
            for cand in candidates_suffix:
                norm = os.path.normpath(cand).replace("\\", "/").lstrip("./").lower()
                if norm in self.level_files:
                    return self.level_files[norm]
                m_lvl = RE_EXPLICIT_LEVEL_PATH.match(norm)
                if m_lvl:
                    if not self.level_name or m_lvl.group(1).lower() == self.level_name.lower():
                        sub_rel = m_lvl.group(2).lstrip("/")
                        if sub_rel in self.level_files:
                            return self.level_files[sub_rel]

        # 3. Try relative to base / mod VFS layers
        for cand in candidates_suffix:
            norm = os.path.normpath(cand).replace("\\", "/").lstrip("./").lower()
            if norm in self.base_files:
                return self.base_files[norm]
            for anchor in ("objects/", "sound/", "sounds/"):
                if anchor in norm:
                    sub = norm[norm.find(anchor):]
                    if sub in self.base_files:
                        return self.base_files[sub]
            if "common/sounds/" in norm:
                suffix = "/" + norm[norm.find("common/sounds/"):]
                for rel_key, val in self.base_files.items():
                    if rel_key.endswith(suffix):
                        return val

        # 4. Cross-level 'run bf1942/levels/<OtherMap>/...' resolution from installed cascade .rfa(s)
        if self.game_dir and self.rfa_bridge:
            for cand in candidates_suffix:
                norm = os.path.normpath(cand).replace("\\", "/").lstrip("./").lower()
                m_xlvl = RE_EXPLICIT_LEVEL_PATH.search(norm)
                if not m_xlvl:
                    continue
                other_lvl, sub_rel = m_xlvl.group(1), m_xlvl.group(2).lstrip("/")
                if self.level_name and other_lvl.lower() == self.level_name.lower():
                    continue
                foreign_map = self._load_foreign_level_index(other_lvl)
                if sub_rel in foreign_map:
                    return foreign_map[sub_rel]

        return None

    def _load_foreign_level_index(self, other_level: str) -> Dict[str, VFSEntry]:
        key = other_level.lower()
        if key in self._foreign_level_entries:
            return self._foreign_level_entries[key]
        entries_map: Dict[str, VFSEntry] = {}
        if self.game_dir and self.rfa_bridge:
            rfas = discover_level_rfas(self.game_dir, other_level, self.mod_name)
            if rfas:
                try:
                    listings = self.rfa_bridge.list_entries_multi(rfas)
                    for rfa_p in rfas:
                        for item in listings.get(str(rfa_p.resolve()), []):
                            rel = RE_LEVEL_RFA_PREFIX.sub("", item["norm"])
                            entries_map[rel] = VFSEntry(
                                layer=f"FOREIGN_LEVEL:{other_level}",
                                rel_path=rel,
                                source_kind="rfa",
                                rfa_path=rfa_p,
                                rfa_member=item["path"],
                            )
                except RfaBridgeError:
                    pass
        self._foreign_level_entries[key] = entries_map
        return entries_map

    @staticmethod
    def _is_under(path: Path, parent: Path) -> bool:
        try:
            path.resolve().relative_to(parent.resolve())
            return True
        except ValueError:
            return False


# --- Analyzer Engine ---

class BF42Analyzer:
    """Parses BF1942 .con/.inc files (disk & .rfa), validates syntax/references, and builds dependency graphs."""

    def __init__(
        self,
        vfs: VFSIndex,
        ref: Optional[ReferenceData] = None,
        check_class_methods: bool = True,
        base_snapshot: Optional["BF42Analyzer"] = None,
    ) -> None:
        self.vfs = vfs
        self.ref = ref or (base_snapshot.ref if base_snapshot else ReferenceData())
        self.check_class_methods = check_class_methods

        if base_snapshot is not None:
            self.object_templates: Dict[str, TemplateRecord] = dict(base_snapshot.object_templates)
            self.geometry_templates: Dict[str, TemplateRecord] = dict(base_snapshot.geometry_templates)
            self.networkable_infos: Dict[str, TemplateRecord] = dict(base_snapshot.networkable_infos)
            self.lod_selectors: Dict[str, TemplateRecord] = dict(base_snapshot.lod_selectors)
            self.ai_templates: Dict[str, TemplateRecord] = dict(base_snapshot.ai_templates)
            self.ai_plugins: Dict[str, TemplateRecord] = dict(base_snapshot.ai_plugins)
            self.ai_plugin_refs: List[Tuple[str, int, str, str, str]] = list(base_snapshot.ai_plugin_refs)
            self.ai_strategies: Dict[str, TemplateRecord] = dict(base_snapshot.ai_strategies)
            self.ai_strategy_refs: List[Tuple[str, int, str, str, str]] = list(base_snapshot.ai_strategy_refs)
            self.material_effect_refs: List[Tuple[str, int, str, str, str]] = list(base_snapshot.material_effect_refs)
            self.material_users: List[Tuple[int, str, str, str, str, int, str, str, str]] = list(base_snapshot.material_users)
            self.material_sounds: Dict[int, str] = dict(base_snapshot.material_sounds)
            self.defined_material_ids: Set[int] = set(base_snapshot.defined_material_ids)
            self.defined_att_groups: Set[int] = set(base_snapshot.defined_att_groups)
            self.defined_def_groups: Set[int] = set(base_snapshot.defined_def_groups)
            self._created_sites: Dict[Tuple[str, str], List[Tuple[str, str, str, int, str]]] = {
                k: list(v) for k, v in base_snapshot._created_sites.items()
            }
            self._shared_records: Set[int] = set()
            for reg in (self.object_templates, self.geometry_templates, self.networkable_infos, self.lod_selectors, self.ai_templates, self.ai_plugins, self.ai_strategies):
                for rec in reg.values():
                    self._shared_records.add(id(rec))
        else:
            self.object_templates = {}
            self.geometry_templates = {}
            self.networkable_infos = {}
            self.lod_selectors = {}
            self.ai_templates = {}
            self.ai_plugins = {}
            self.ai_plugin_refs = []
            self.ai_strategies = {}
            self.ai_strategy_refs = []
            self.material_effect_refs = []
            self.material_users = []
            self.material_sounds = {}
            self.defined_material_ids = set()
            self.defined_att_groups = set()
            self.defined_def_groups = set()
            self._created_sites = defaultdict(list)
            self._shared_records = set()

        self.material_group_refs: List[Tuple[str, int, str, int, str, str, str]] = []
        self.placed_objects: List[Tuple[str, str, int, str, str, str]] = []  # (tpl_lower, disp, line, abs, rfa, member)
        self.envmap_refs: List[Tuple[str, str, int, str, str, str, VFSEntry]] = []  # (raw_path, disp, line, abs, rfa, member, entry)
        self.menu_tex_refs: List[Tuple[str, str, str, int, str, str, str]] = []  # (method, raw_path, disp, line, abs, rfa, member)
        self.alt_texture_paths: List[Tuple[str, str, int, str, str, str]] = []  # (raw_path, disp, line, abs, rfa, member)
        self.env_sound_refs: List[Tuple[str, str, int, VFSEntry]] = []  # (raw_ssc, disp, line, entry)
        self.diagnostics: List[Diagnostic] = []
        self.executed_level_files: Set[str] = set()
        self.entry_files: List[VFSEntry] = list(base_snapshot.entry_files) if base_snapshot is not None else []
        # Map target_entry -> list of (line_no, caller_abs, caller_rfa, caller_rfa_mem, kind, caller_rel, caller_layer)
        self._file_caller_targets: Dict[str, VFSEntry] = dict(base_snapshot._file_caller_targets) if base_snapshot is not None else {}
        self.file_callers: Dict[str, List[Tuple[int, str, str, str, str, str, str]]] = (
            defaultdict(list, {k: list(v) for k, v in base_snapshot.file_callers.items()})
            if base_snapshot is not None
            else defaultdict(list)
        )
        self._file_caller_seen: Set[Tuple[str, str, int, str]] = set(base_snapshot._file_caller_seen) if base_snapshot is not None else set()
        self.checked_standalone_files: List[Path] = []
        self.overrides: Dict[str, List[str]] = defaultdict(list)
        # Lazy asset indexes for .ssc / .rs validation (shared read-only base tables when base_snapshot is supplied)
        self._base_snapshot: Optional[BF42Analyzer] = base_snapshot
        self._wav_index_built: bool = False
        self._wav_all_paths: Set[str] = set()
        self._level_wav_paths: Set[str] = set()
        self._wav_lang_by_tail: Dict[str, List[str]] = {}
        self._ssc_wav_resolve_cache: Dict[Tuple[str, str], bool] = {}
        self._tex_index_built: bool = False
        self._tex_all_paths: Set[str] = set()
        self._tex_theater_alt_paths: Set[str] = set()
        self._level_tex_paths: Set[str] = set()
        self._rs_tex_resolve_cache: Dict[Tuple[str, str], bool] = {}
        self._ci_dir_cache: Dict[str, Dict[str, Tuple[Path, bool]]] = (
            base_snapshot._ci_dir_cache if base_snapshot is not None else {}
        )
        self._loose_bik_cache: Dict[str, Optional[Path]] = (
            base_snapshot._loose_bik_cache if base_snapshot is not None else {}
        )

    def _record_file_caller(
        self,
        target_entry: VFSEntry,
        line_no: int,
        kind: str,
        caller_abs: str,
        caller_rfa: str,
        caller_rfa_mem: str,
        caller_rel: str,
        caller_layer: str,
    ) -> None:
        t_uid = target_entry.unique_id()
        c_id = f"rfa://{caller_rfa}::{caller_rfa_mem.lower()}" if caller_rfa else caller_abs.lower()
        sig = (t_uid, c_id, line_no, kind)
        if sig in self._file_caller_seen:
            return
        self._file_caller_seen.add(sig)
        self._file_caller_targets[t_uid] = target_entry
        self.file_callers[t_uid].append(
            (line_no, caller_abs, caller_rfa, caller_rfa_mem, kind, caller_rel, caller_layer)
        )

    def _record_file_caller_entry(
        self,
        target_entry: VFSEntry,
        caller_entry: Optional[VFSEntry],
        line_no: int,
        kind: str,
    ) -> None:
        if caller_entry is None:
            return
        self._record_file_caller(
            target_entry=target_entry,
            line_no=line_no,
            kind=kind,
            caller_abs=caller_entry.abs_path_str(),
            caller_rfa=caller_entry.rfa_path_str(),
            caller_rfa_mem=caller_entry.rfa_member or "",
            caller_rel=caller_entry.rel_path,
            caller_layer=caller_entry.layer,
        )

    def load_base_objects(
        self,
        skip_disk_paths: Optional[Set[str]] = None,
        skip_rfa_members: Optional[Set[Tuple[str, str]]] = None,
    ) -> None:
        """Loads all winning base/mod .con/.inc scripts (hydrating cached RFA summaries instantly).

        When ``skip_disk_paths`` or ``skip_rfa_members`` is provided (for ``--file`` / ``--rfa-member`` targets),
        those entries are skipped here so they are parsed once under the ``FILE`` layer with full validation
        instead of self-colliding against ``MOD`` / ``BF1942``.
        """
        for rel, entry in sorted(self.vfs.base_files.items()):
            if not _is_base_script_rel(rel):
                continue
            if (
                skip_disk_paths
                and entry.source_kind == "disk"
                and entry.disk_path is not None
                and str(entry.disk_path.resolve()).lower() in skip_disk_paths
            ):
                continue
            if (
                skip_rfa_members
                and entry.source_kind == "rfa"
                and entry.rfa_path is not None
                and (
                    str(entry.rfa_path.resolve()).lower(),
                    (entry.rfa_member or "").replace("\\", "/").lstrip("/").lower(),
                )
                in skip_rfa_members
            ):
                continue
            if entry.source_kind == "rfa":
                summary = self.vfs.cached_parsed.get((entry.layer, rel))
                if summary is not None:
                    self._hydrate_cached_summary(entry, summary)
                    continue
            self._parse_entry(entry, follow_runs=False, record_syntax_warnings=False)
        self._trace_game_entry_callers()

    def _trace_game_entry_callers(self) -> None:
        """Register retail BF1942.exe Bf1942/Game/ entry scripts and record their run/include caller edges."""
        visited: Set[str] = set()
        queue: List[VFSEntry] = []
        for rel in GAME_ENTRY_FILES:
            ent = self.vfs.base_files.get(rel)
            if ent is None:
                continue
            self.entry_files.append(ent)
            if ent.suffix in (".con", ".inc"):
                queue.append(ent)

        while queue:
            cur = queue.pop(0)
            uid = cur.unique_id()
            if uid in visited:
                continue
            visited.add(uid)
            try:
                text = self.vfs.read_entry_text(cur)
            except (OSError, RfaBridgeError):
                continue
            in_block = False
            for line_no, raw_line in enumerate(text.splitlines(), start=1):
                stripped = raw_line.strip()
                if in_block:
                    if RE_END_REM.match(stripped):
                        in_block = False
                    continue
                if not stripped or RE_LINE_COMMENT.match(stripped):
                    continue
                if RE_BEGIN_REM.match(stripped):
                    in_block = True
                    continue
                m_run = RE_RUN.match(stripped)
                if not m_run:
                    continue
                raw_target = m_run.group(1)
                resolved_target = self.vfs.resolve_relative_entry(cur, raw_target, in_level=False, allow_con_suffix=True)
                if resolved_target is not None:
                    directive = "include" if stripped.lower().startswith("include") else "run"
                    self._record_file_caller_entry(resolved_target, cur, line_no, directive)
                    if resolved_target.unique_id() not in visited and resolved_target.suffix in (".con", ".inc"):
                        queue.append(resolved_target)

    def _hydrate_cached_summary(self, entry: VFSEntry, summary: Dict[str, Any]) -> None:
        layer = entry.layer
        disp = entry.display_path()
        abs_str = entry.abs_path_str()
        rfa_str = entry.rfa_path_str()
        rfa_mem = entry.rfa_member or ""

        for o in summary.get("obj", []):
            t_name = o["name"]
            t_key = t_name.lower()
            rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", o.get("type"), layer, disp)
            if o.get("action") == "create" and not entry.rel_path.startswith("ai/"):
                self._created_sites[("ObjectTemplate", t_key)].append(
                    (layer, "common", disp, int(o.get("start") or 1), str(o.get("type") or ""))
                )
            rec.blocks.append(CodeBlock(layer, disp, o["start"], o["end"], o["action"], [], abs_str, rfa_str, rfa_mem))
            if o.get("er") is not None:
                rec.entry_radius = float(o["er"])
            for ch_item in o.get("ch", []):
                ch_key, ln, rel = ch_item[0], ch_item[1], ch_item[2]
                c_pos = list(ch_item[3]) if len(ch_item) > 3 and ch_item[3] else [0.0, 0.0, 0.0]
                c_rot = list(ch_item[4]) if len(ch_item) > 4 and ch_item[4] else [0.0, 0.0, 0.0]
                rec.children.append((ch_key, disp, ln, rel, abs_str, rfa_str, rfa_mem))
                rec.child_xforms.append((c_pos, c_rot))
            if o.get("xf"):
                xf_slot: Optional[int] = None
                add_indices = [i for i, ch in enumerate(rec.children) if ch[3] == "addTemplate"]
                for op_item in o["xf"]:
                    op_kind, op_val = op_item[0], op_item[1]
                    if op_kind == "act" and isinstance(op_val, int) and 0 <= op_val < len(add_indices):
                        xf_slot = add_indices[op_val]
                    elif op_kind == "pos" and xf_slot is not None and xf_slot < len(rec.child_xforms):
                        rec.child_xforms[xf_slot] = (list(op_val), rec.child_xforms[xf_slot][1])
                    elif op_kind == "rot" and xf_slot is not None and xf_slot < len(rec.child_xforms):
                        rec.child_xforms[xf_slot] = (rec.child_xforms[xf_slot][0], list(op_val))
            for gm_key, ln in o.get("gm", []):
                rec.geometries.append((gm_key, disp, ln, abs_str, rfa_str, rfa_mem))
            for nt_key, ln in o.get("nt", []):
                rec.networkables.append((nt_key, disp, ln, abs_str, rfa_str, rfa_mem))
            for ld_key, ln in o.get("ld", []):
                rec.lod_selectors.append((ld_key, disp, ln, abs_str, rfa_str, rfa_mem))
            for raw_sc, ln in o.get("sc", []):
                rec.sound_scripts.append((raw_sc, disp, ln, entry))
            for ai_key, ln in o.get("ai", []):
                rec.ai_templates.append((ai_key, disp, ln, abs_str, rfa_str, rfa_mem))

        for g in summary.get("geom", []):
            g_name = g["name"]
            g_key = g_name.lower()
            rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", g.get("type"), layer, disp)
            if g.get("action") == "create":
                self._created_sites[("GeometryTemplate", g_key)].append(
                    (layer, "common", disp, int(g.get("start") or 1), str(g.get("type") or ""))
                )
            rec.blocks.append(CodeBlock(layer, disp, g["start"], g["end"], g["action"], [], abs_str, rfa_str, rfa_mem))
            for mf, ln in g.get("mf", []):
                rec.mesh_files.append((mf, disp, ln, abs_str, rfa_str, rfa_mem))

        for n in summary.get("net", []):
            n_name = n["name"]
            n_key = n_name.lower()
            rec = self._get_or_create_template(self.networkable_infos, n_key, n_name, "NetworkableInfo", "NetworkableInfo", layer, disp)
            rec.blocks.append(CodeBlock(layer, disp, n["start"], n["end"], "create", [], abs_str, rfa_str, rfa_mem))

        for l in summary.get("lod", []):
            l_name = l["name"]
            l_key = l_name.lower()
            rec = self._get_or_create_template(self.lod_selectors, l_key, l_name, "LodSelectorTemplate", l.get("type"), layer, disp)
            rec.blocks.append(CodeBlock(layer, disp, l["start"], l["end"], "create", [], abs_str, rfa_str, rfa_mem))

        for a in summary.get("ai", []):
            a_name = a["name"]
            a_key = a_name.lower()
            rec = self._get_or_create_template(self.ai_templates, a_key, a_name, "aiTemplate", "aiTemplate", layer, disp)
            rec.blocks.append(CodeBlock(layer, disp, a["start"], a["end"], "create", [], abs_str, rfa_str, rfa_mem))

        for ap in summary.get("aip", []):
            ap_name = ap["name"]
            ap_key = ap_name.lower()
            rec = self._get_or_create_template(self.ai_plugins, ap_key, ap_name, "aiTemplatePlugIn", ap.get("type"), layer, disp)
            rec.blocks.append(CodeBlock(layer, disp, ap["start"], ap["end"], "create", [], abs_str, rfa_str, rfa_mem))

        for ap_key, ln in summary.get("aip_ref", []):
            self.ai_plugin_refs.append((ap_key, ln, abs_str, rfa_str, rfa_mem))

        for st in summary.get("ais", []):
            st_name = st["name"]
            st_key = st_name.lower()
            rec = self._get_or_create_template(self.ai_strategies, st_key, st_name, "aiStrategy", st.get("type"), layer, disp)
            rec.blocks.append(CodeBlock(layer, disp, st["start"], st["end"], "create", [], abs_str, rfa_str, rfa_mem))

        for st_key, ln in summary.get("ais_ref", []):
            self.ai_strategy_refs.append((st_key, ln, abs_str, rfa_str, rfa_mem))

        for eff_key, ln in summary.get("meff_ref", []):
            self.material_effect_refs.append((eff_key, ln, abs_str, rfa_str, rfa_mem))

        for mid, tpl_name, tpl_type, role, ln in summary.get("mr", []):
            self.material_users.append((int(mid), tpl_name, tpl_type, role, layer, int(ln), abs_str, rfa_str, rfa_mem))

        for mid, surf in summary.get("ms", []):
            self.material_sounds[int(mid)] = str(surf)

        for mid in summary.get("md", []):
            iv = int(mid)
            self.defined_material_ids.add(iv)
            self.defined_att_groups.add(iv)
            self.defined_def_groups.add(iv)
        for grp in summary.get("mag", []):
            self.defined_att_groups.add(int(grp))
        for grp in summary.get("mdg", []):
            self.defined_def_groups.add(int(grp))

    def load_standalone_files(self, files: List[Path]) -> None:
        """Parses and validates one or more standalone .con/.inc/.ssc/.rs files."""
        visited: Set[str] = set()
        for fpath in files:
            resolved = fpath.resolve()
            self.checked_standalone_files.append(resolved)
            rel_path = resolved.name.lower()
            if self.vfs.level_dir and self.vfs._is_under(resolved, self.vfs.level_dir):
                rel_path = resolved.relative_to(self.vfs.level_dir).as_posix().lower()
            else:
                for bdir in self.vfs.base_dirs:
                    if self.vfs._is_under(resolved, bdir):
                        rel_path = resolved.relative_to(bdir).as_posix().lower()
                        break
            entry = VFSEntry(layer="FILE", rel_path=rel_path, source_kind="disk", disk_path=resolved)
            if entry.suffix == ".ssc":
                self.validate_ssc_entry(entry)
            elif entry.suffix == ".rs":
                self.validate_rs_entry(entry)
            else:
                self._execute_recursive(entry, visited=visited, record_warnings=True)

    def load_rfa_members(self, members: List[Tuple[Path, str]]) -> None:
        """Parses and validates one or more packed .rfa .con/.inc/.ssc/.rs members under the FILE layer."""
        visited: Set[str] = set()
        for rfa_path, raw_member in members:
            resolved_rfa = rfa_path.resolve()
            norm_rel = raw_member.replace("\\", "/").lstrip("/").lower()
            entry = VFSEntry(
                layer="FILE",
                rel_path=norm_rel,
                source_kind="rfa",
                rfa_path=resolved_rfa,
                rfa_member=raw_member.replace("\\", "/").lstrip("/"),
            )
            if entry.suffix == ".ssc":
                self.validate_ssc_entry(entry)
            elif entry.suffix == ".rs":
                self.validate_rs_entry(entry)
            else:
                self._execute_recursive(entry, visited=visited, record_warnings=True)

    @staticmethod
    def _strip_c_comments_preserve_lines(text: str) -> str:
        """Strip /* ... */ and // ... comments outside double-quoted strings while preserving line numbers."""
        out: List[str] = []
        i = 0
        n = len(text)
        in_str = False
        while i < n:
            ch = text[i]
            if in_str:
                out.append(ch)
                if ch == '"' and (i == 0 or text[i - 1] != "\\"):
                    in_str = False
                elif ch == "\n":
                    in_str = False
                i += 1
                continue
            if ch == '"':
                in_str = True
                out.append(ch)
                i += 1
                continue
            if ch == "/" and i + 1 < n and text[i + 1] == "*":
                out.append("  ")
                i += 2
                while i < n:
                    if text[i] == "*" and i + 1 < n and text[i + 1] == "/":
                        out.append("  ")
                        i += 2
                        break
                    out.append("\n" if text[i] == "\n" else " ")
                    i += 1
                continue
            if ch == "/" and i + 1 < n and text[i + 1] == "/":
                while i < n and text[i] != "\n":
                    out.append(" ")
                    i += 1
                continue
            out.append(ch)
            i += 1
        return "".join(out)

    def _ensure_ssc_wav_index(self) -> None:
        if self._wav_index_built:
            return
        self._wav_index_built = True
        re_lang_wav = re.compile(r"^(?:sound/)?(?:44khz|22khz|11khz)/([^/]+)/(.+\.wav)$")

        def _index_wav(rel: str, target_set: Set[str], lang_map: Dict[str, List[str]]) -> None:
            target_set.add(rel)
            m_dyn = re_lang_wav.match(rel)
            if m_dyn:
                folder, tail = m_dyn.group(1), m_dyn.group(2)
                lst = lang_map.get(tail)
                if lst is None:
                    lang_map[tail] = [folder]
                elif folder not in lst:
                    lst.append(folder)

        if self._base_snapshot is not None:
            self._base_snapshot._ensure_ssc_wav_index()
            self._wav_all_paths = self._base_snapshot._wav_all_paths
            self._wav_lang_by_tail = self._base_snapshot._wav_lang_by_tail
            if self.vfs.level_files:
                lvl_lang: Dict[str, List[str]] = {}
                for rel in self.vfs.level_files:
                    if rel.endswith(".wav"):
                        _index_wav(rel, self._level_wav_paths, lvl_lang)
                if lvl_lang:
                    merged = {k: list(v) for k, v in self._wav_lang_by_tail.items()}
                    for tail, folders in lvl_lang.items():
                        cur = merged.setdefault(tail, [])
                        for f in folders:
                            if f not in cur:
                                cur.append(f)
                    self._wav_lang_by_tail = merged
        else:
            for file_map in (self.vfs.base_files, self.vfs.level_files):
                for rel in file_map:
                    if rel.endswith(".wav"):
                        _index_wav(rel, self._wav_all_paths, self._wav_lang_by_tail)

    def _resolve_ssc_wav(self, entry: VFSEntry, raw_wav: str) -> bool:
        """Resolve a .ssc `load <wav>` target across @ROOT, @RTD, @Language, relative paths, and VFS."""
        self._ensure_ssc_wav_index()
        cleaned = raw_wav.strip().strip('"').strip("'").replace("\\", "/")
        if not cleaned:
            return False

        parent_rel = entry.parent_rel
        cache_key = ("" if cleaned.startswith("@") else parent_rel, cleaned.lower())
        cached = self._ssc_wav_resolve_cache.get(cache_key)
        if cached is not None:
            return cached

        has_rtd = bool(re.search(r"@rtd\b", cleaned, re.IGNORECASE))
        has_lang = bool(re.search(r"@lang(?:uage)?\b", cleaned, re.IGNORECASE))
        rtd_rates = ["44khz", "22khz", "11khz", ""] if has_rtd else [""]
        langs = (
            ["english", "usenglish", "german", "russian", "japanese", "canadian", "italian", "french", ""]
            if has_lang
            else [""]
        )

        # Dynamically discover custom mod @Language faction folders (O(1) via pre-indexed _wav_lang_by_tail)
        if has_lang:
            m_tail = re.search(r"@lang(?:uage)?/(.+)$", cleaned, re.IGNORECASE)
            if m_tail:
                tail = m_tail.group(1).lstrip("/").lower()
                if not tail.endswith(".wav"):
                    tail += ".wav"
                dyn_folders = self._wav_lang_by_tail.get(tail)
                if dyn_folders:
                    known_langs = set(langs)
                    for folder in dyn_folders:
                        if folder not in known_langs:
                            known_langs.add(folder)
                            langs.insert(len(langs) - 1, folder)

        parent_stripped = RE_LEVEL_RFA_PREFIX.sub("", parent_rel).strip("/") if parent_rel else ""

        candidates: List[str] = []
        seen: Set[str] = set()

        def _push(p: str) -> None:
            norm = posixpath.normpath(re.sub(r"/+", "/", p)).lstrip("/").lstrip("./").lower()
            if not norm or norm == ".":
                return
            if norm not in seen:
                seen.add(norm)
                candidates.append(norm)
            if not norm.endswith(".wav"):
                w = f"{norm}.wav"
                if w not in seen:
                    seen.add(w)
                    candidates.append(w)

        for rate in rtd_rates:
            for lang in langs:
                expanded = re.sub(r"^@root/?", "", cleaned, flags=re.IGNORECASE)
                expanded = re.sub(r"@rtd/?", f"{rate}/" if rate else "", expanded, flags=re.IGNORECASE)
                expanded = re.sub(r"@lang(?:uage)?/?", f"{lang}/" if lang else "", expanded, flags=re.IGNORECASE)
                low_exp = expanded.lstrip("/").lower()
                _push(low_exp)
                stripped_lvl = re.sub(r"^(?:\.\./)*bf1942/levels/[^/]+/", "", low_exp, flags=re.IGNORECASE)
                if stripped_lvl != low_exp:
                    _push(stripped_lvl)
                if not cleaned.startswith("@"):
                    if parent_rel:
                        _push(f"{parent_rel}/{low_exp}")
                    if parent_stripped and parent_stripped != parent_rel:
                        _push(f"{parent_stripped}/{low_exp}")
                if not low_exp.startswith("sound/"):
                    _push(f"sound/{low_exp}")
                    if not has_rtd:
                        _push(f"sound/44khz/{low_exp}")
                        _push(f"sound/22khz/{low_exp}")
                        _push(f"sound/11khz/{low_exp}")

        found = False
        for cand in candidates:
            if cand in self._wav_all_paths or cand in self._level_wav_paths:
                found = True
                break
            if "bf1942/levels/" in cand and self._resolve_vfs_asset(cand) is not None:
                found = True
                break
            if entry.source_kind == "disk" and entry.disk_path is not None and not cleaned.startswith("@"):
                try:
                    if (entry.disk_path.parent / cand).is_file():
                        found = True
                        break
                except OSError:
                    pass

        self._ssc_wav_resolve_cache[cache_key] = found
        return found

    def validate_ssc_entry(self, entry: VFSEntry) -> None:
        """Deterministically validate a standalone BF1942 SoundScript (.ssc) file."""
        disp = entry.display_path()
        abs_str = entry.abs_path_str()
        rfa_str = entry.rfa_path_str()
        rfa_mem = entry.rfa_member or ""
        try:
            raw_text = self.vfs.read_entry_text(entry)
        except (OSError, RfaBridgeError) as exc:
            self.diagnostics.append(
                Diagnostic("UNREADABLE_FILE", "ERROR", disp, 1, f"Could not read sound script: {exc}", abs_str, rfa_str, rfa_mem)
            )
            return

        self._ensure_ssc_wav_index()
        has_wav_assets = bool(self._wav_all_paths or self._level_wav_paths)
        has_base = bool(self.vfs.base_files or self.vfs.level_files)
        in_level = bool(self.vfs.level_files) or entry.layer == "LEVEL"

        _SSC_DIRECTIVES = self.ref.ssc_preprocessor_directives
        _SSC_VALID_DESTS = self.ref.ssc_valid_dests
        _SSC_VALID_ENVELOPES = self.ref.ssc_valid_envelopes
        _SSC_VALID_TRIGGERS = self.ref.ssc_valid_triggers
        _SSC_VALID_STOPS = self.ref.ssc_valid_stops
        # All 22 patch-requiring commands registered in BF1942-henk.exe FUN_007fde70 / FUN_007fe0d0
        _SSC_PATCH_COMMANDS = frozenset({
            "load", "stream", "stereo", "loop", "volume", "pan", "mindistance",
            "priority", "trigger", "randomstartpitch", "begineffect", "endeffect",
            "controlsource", "controldestination", "envelope", "param",
            "paramcontroller", "randomplay", "relativeposition", "doppleroff",
            "stop", "addgroup",
        })

        stripped = self._strip_c_comments_preserve_lines(raw_text)
        effect_stack: List[int] = []
        current_template_level: str = ""
        in_map_block = False
        in_skip_block = False
        seen_patch = False
        seen_include = False
        has_new_patch = False
        pre_patch_cmd: Optional[Tuple[int, str]] = None

        for line_no, raw_line in enumerate(stripped.splitlines(), 1):
            # Strip inline *** comments (BF1942 .ssc convention) outside quotes
            s = raw_line.strip()
            if not s:
                continue
            if "***" in s:
                # Truncate from first *** outside quotes
                in_q = False
                cut = -1
                for idx in range(len(s)):
                    if s[idx] == '"':
                        in_q = not in_q
                    elif not in_q and s[idx:idx + 3] == "***":
                        cut = idx
                        break
                if cut != -1:
                    s = s[:cut].strip()
                    if not s:
                        continue

            if s.startswith(";"):
                continue
            if re.match(r"^rem(?:\s|$)", s, re.IGNORECASE):
                continue

            parts = s.split()
            if not parts:
                continue
            kw_low = parts[0].lower()

            # Stage 1 (FUN_0090ce7b): beginSkip / endSkip block comments
            if kw_low == "endskip":
                in_skip_block = False
                continue
            if in_skip_block:
                continue
            if kw_low == "beginskip":
                in_skip_block = True
                continue

            # Stage 3 (FUN_0090e688): #beginMap <Name> ... #endMap enum declarations
            if kw_low == "#endmap":
                in_map_block = False
                continue
            if in_map_block:
                continue
            if kw_low == "#beginmap":
                in_map_block = True
                continue

            if kw_low.startswith("#"):
                if kw_low not in _SSC_DIRECTIVES:
                    # Standard '#' comment line
                    continue
                if kw_low == "#templatelevel":
                    current_template_level = parts[1].upper() if len(parts) > 1 else ""
                    continue
                if kw_low == "#include":
                    seen_include = True
                    m_inc = re.match(r'^#include\s+("[^"]+"|\S+)', s, re.IGNORECASE)
                    if not m_inc:
                        self.diagnostics.append(
                            Diagnostic("SSC_MISSING_INCLUDE", "ERROR", disp, line_no, "'#include' directive is missing a target path.", abs_str, rfa_str, rfa_mem)
                        )
                        continue
                    raw_inc = m_inc.group(1).strip().strip('"')
                    resolved = self.vfs.resolve_relative_entry(entry, raw_inc, in_level=in_level, allow_con_suffix=False)
                    if resolved is None and in_level:
                        # Retry with stripped level prefix if entry came from packed bf1942/levels/<Map>/...
                        stripped_rel = RE_LEVEL_RFA_PREFIX.sub("", entry.rel_path)
                        if stripped_rel != entry.rel_path:
                            alt_ent = VFSEntry(
                                layer="LEVEL",
                                rel_path=stripped_rel,
                                source_kind=entry.source_kind,
                                disk_path=entry.disk_path,
                                rfa_path=entry.rfa_path,
                                rfa_member=entry.rfa_member,
                            )
                            resolved = self.vfs.resolve_relative_entry(alt_ent, raw_inc, in_level=True, allow_con_suffix=False)
                    if resolved is None:
                        if has_base or entry.source_kind == "disk":
                            is_low_tier = current_template_level == "LOW"
                            sev = "WARN" if (is_low_tier or not has_base) else "ERROR"
                            low_note = " (under #templateLevel LOW — BF1942 falls back if LOW is absent)" if is_low_tier else ""
                            self.diagnostics.append(
                                Diagnostic(
                                    "SSC_MISSING_INCLUDE",
                                    sev,
                                    disp,
                                    line_no,
                                    f"Included sound script '{raw_inc}' not found in VFS{low_note}.",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                    else:
                        self._record_file_caller_entry(resolved, entry, line_no, "#include")
                continue

            if kw_low == "newpatch":
                seen_patch = True
                has_new_patch = True
                continue

            if kw_low in _SSC_PATCH_COMMANDS and not seen_patch and not seen_include and pre_patch_cmd is None:
                pre_patch_cmd = (line_no, parts[0])

            if kw_low == "begineffect":
                effect_stack.append(line_no)
            elif kw_low == "endeffect":
                if not effect_stack:
                    self.diagnostics.append(
                        Diagnostic(
                            "SSC_UNEXPECTED_END_EFFECT",
                            "INFO",
                            disp,
                            line_no,
                            "'endEffect' without a matching 'beginEffect'.",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                else:
                    effect_stack.pop()
            elif kw_low == "controldestination":
                val = parts[1] if len(parts) > 1 else ""
                if val.lower() not in _SSC_VALID_DESTS:
                    self.diagnostics.append(
                        Diagnostic(
                            "SSC_INVALID_EFFECT_DEST",
                            "WARN",
                            disp,
                            line_no,
                            f"Invalid controlDestination '{val}' (expected 'Volume' or 'Pitch'; asserts in BF1942_r.exe, does not CTD retail).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
            elif kw_low == "envelope":
                val = parts[1] if len(parts) > 1 else ""
                if val.lower() not in _SSC_VALID_ENVELOPES:
                    self.diagnostics.append(
                        Diagnostic(
                            "SSC_INVALID_ENVELOPE",
                            "WARN",
                            disp,
                            line_no,
                            f"Invalid envelope '{val}' (expected 'Ramp' or 'Linear'; asserts in BF1942_r.exe, does not CTD retail).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
            elif kw_low == "trigger":
                val = parts[1] if len(parts) > 1 else ""
                if val.lower() not in _SSC_VALID_TRIGGERS:
                    self.diagnostics.append(
                        Diagnostic(
                            "SSC_INVALID_TRIGGER",
                            "WARN",
                            disp,
                            line_no,
                            f"Invalid trigger '{val}' (expected 'Volume' or 'Release'; asserts in BF1942_r.exe, does not CTD retail).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
            elif kw_low == "stop":
                val = parts[1] if len(parts) > 1 else ""
                if val.lower() not in _SSC_VALID_STOPS:
                    self.diagnostics.append(
                        Diagnostic(
                            "SSC_INVALID_STOP",
                            "WARN",
                            disp,
                            line_no,
                            f"Invalid stop mode '{val}' (expected 'FinishSample', 'Immediate', or 'ImmediateReset'; silently ignored by engine).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
            elif kw_low == "randomstartpitch":
                rest = s[len(parts[0]):].strip()
                m_rp = re.match(r"^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*/\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))$", rest)
                if not m_rp:
                    self.diagnostics.append(
                        Diagnostic(
                            "SSC_INVALID_RANDOM_PITCH",
                            "WARN",
                            disp,
                            line_no,
                            f"Malformed randomStartPitch '{rest}' (expected '<down> / <up>', e.g. '0.05 / 0.0').",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
            elif kw_low == "load":
                m_load = re.match(r'^load\s+("[^"]+"|\S+)', s, re.IGNORECASE)
                if m_load and has_wav_assets:
                    raw_wav = m_load.group(1).strip().strip('"')
                    if raw_wav and not self._resolve_ssc_wav(entry, raw_wav):
                        self.diagnostics.append(
                            Diagnostic(
                                "SSC_MISSING_WAV",
                                "WARN",
                                disp,
                                line_no,
                                f"Sound file '{raw_wav}' not found in VFS (checked @RTD/@Language and relative sound/ paths).",
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )

        if has_new_patch and pre_patch_cmd is not None:
            bad_ln, bad_kw = pre_patch_cmd
            self.diagnostics.append(
                Diagnostic(
                    "SSC_COMMAND_BEFORE_PATCH",
                    "ERROR",
                    disp,
                    bad_ln,
                    f"Sound command '{bad_kw}' appears before 'newPatch' — dereferences NULL soundTemplate and causes a retail CTD in BF1942.",
                    abs_str,
                    rfa_str,
                    rfa_mem,
                )
            )

        for open_ln in effect_stack:
            self.diagnostics.append(
                Diagnostic(
                    "SSC_UNCLOSED_EFFECT",
                    "WARN",
                    disp,
                    open_ln,
                    "'beginEffect' is never closed by a matching 'endEffect' (asserts in BF1942_r.exe and discards the unclosed effect; does not CTD).",
                    abs_str,
                    rfa_str,
                    rfa_mem,
                )
            )

    def _ensure_rs_tex_index(self) -> None:
        if self._tex_index_built:
            return
        self._tex_index_built = True
        _TEX_EXTS = (".dds", ".tga", ".bmp", ".rtx", ".rcm")

        def _index_tex_map(file_map: Dict[str, VFSEntry], out_all: Set[str], out_alt: Set[str]) -> None:
            for rel in file_map:
                if not rel.endswith(_TEX_EXTS):
                    continue
                out_all.add(rel)
                stem = rel.rsplit(".", 1)[0]
                out_all.add(stem)
                # Index theater/alternative subfolders: texture/<theater>/<rest> -> texture/<rest>
                parts = stem.split("/")
                if len(parts) >= 3 and parts[0] in ("texture", "textures"):
                    out_alt.add("texture/" + "/".join(parts[2:]))
                if len(parts) >= 2 and parts[0] == "textures":
                    out_alt.add("texture/" + "/".join(parts[1:]))
                # Also index level-prefixed paths (bf1942/levels/<map>/texture(s)/<rest>)
                stripped = RE_LEVEL_RFA_PREFIX.sub("", stem)
                if stripped != stem:
                    out_all.add(stripped)
                    s_parts = stripped.split("/")
                    if len(s_parts) >= 2 and s_parts[0] in ("texture", "textures"):
                        out_alt.add("texture/" + "/".join(s_parts[1:]))
                        if len(s_parts) >= 3:
                            out_alt.add("texture/" + "/".join(s_parts[2:]))

        if self._base_snapshot is not None:
            self._base_snapshot._ensure_rs_tex_index()
            self._tex_all_paths = self._base_snapshot._tex_all_paths
            self._tex_theater_alt_paths = self._base_snapshot._tex_theater_alt_paths
            if self.vfs.level_files:
                _index_tex_map(self.vfs.level_files, self._level_tex_paths, self._level_tex_paths)
        else:
            for file_map in (self.vfs.base_files, self.vfs.level_files):
                _index_tex_map(file_map, self._tex_all_paths, self._tex_theater_alt_paths)

    @staticmethod
    def _bf42_collapse_dir(path_norm: str) -> str:
        """Exact port of BF1942 FileManager::normalizeDir (BF1942-henk.exe FUN_006242b0)
        on dirname(path) + '/'. Returning '' triggers FUN_00624c40's resize(size() - 1) CTD."""
        slash = path_norm.rfind("/")
        if slash < 0:
            return ""
        s = path_norm[: slash + 1]
        while True:
            if s.startswith("/"):
                s = s[1:]
            idx = s.find("/../")
            if idx < 0:
                break
            prev = s.rfind("/", 0, idx)
            start = 0 if prev < 0 else prev
            s = s[:start] + s[idx + 3 :]
        return s

    @classmethod
    def _classify_rs_texture_traversal(cls, tex_norm: str) -> Tuple[str, str]:
        """Classify '..' in a .rs texture path using verified BF1942 engine mechanics:
        - ('ctd', '') when path has a trailing extension (survives FUN_0060207d find_last_of('.'))
          AND FUN_006242b0 collapses dirname+'/' to '' -> FUN_00624c40 resize(0xFFFFFFFF) CTD.
        - ('dot_trunc', stem) when path has no extension after last '/', so FUN_0060207d
          find_last_of('.') chops the path at '..' -> guaranteed defaultTexture fallback (no CTD).
        - ('safe', collapsed_path) when path has an extension and dirname remains non-empty.
        - ('none', tex_norm) when no '..' segment is present.
        """
        if not re.search(r"(?:^|/)\.\.(?:/|$)", tex_norm):
            return ("none", tex_norm)
        last_slash = tex_norm.rfind("/")
        last_dot = tex_norm.rfind(".")
        # FUN_0060207d splits at find_last_of('.'); if there is no dot after the last '/'
        # (or the dot belongs to a trailing '..'), the path is truncated at '..' before FileManager.
        tail = tex_norm[last_slash + 1 :]
        if last_dot <= last_slash or tail in (".", ".."):
            stem = tex_norm[:last_dot] if last_dot >= 0 else tex_norm
            return ("dot_trunc", stem)
        collapsed_dir = cls._bf42_collapse_dir(tex_norm)
        if collapsed_dir == "":
            return ("ctd", "")
        return ("safe", collapsed_dir + tail)

    def _resolve_rs_texture(self, entry: VFSEntry, raw_tex: str) -> bool:
        """Resolve a .rs `texture "<path>"` reference across VFS textures, theater folders, and loose .bik."""
        self._ensure_rs_tex_index()
        cleaned = raw_tex.strip().replace("\\", "/").lstrip("/")
        if not cleaned or cleaned.endswith("/"):
            return False

        low = cleaned.lower()
        # Normalize non-empty collapsed '..' paths (e.g. ../../bf1942/levels/Map/Textures/Sky.dds)
        if re.search(r"(?:^|/)\.\.(?:/|$)", low):
            kind, collapsed = self._classify_rs_texture_traversal(low)
            if kind == "safe" and collapsed:
                low = collapsed.lstrip("/")
        cache_key = (entry.parent_rel if entry.layer == "FILE" else "", low)
        cached = self._rs_tex_resolve_cache.get(cache_key)
        if cached is not None:
            return cached

        low_stem = re.sub(r"\.(?:dds|tga|bmp|rtx|rcm)$", "", low)
        stripped_lvl = re.sub(r"^(?:\.\./)*bf1942/levels/[^/]+/", "", low, flags=re.IGNORECASE)
        stripped_lvl_stem = re.sub(r"\.(?:dds|tga|bmp|rtx|rcm)$", "", stripped_lvl)

        cands = [low, low_stem]
        if stripped_lvl != low:
            cands.extend([stripped_lvl, stripped_lvl_stem])
        if not low_stem.startswith("texture/"):
            cands.extend([f"texture/{low}", f"texture/{low_stem}"])
        if not stripped_lvl_stem.startswith("texture/"):
            cands.extend([f"texture/{stripped_lvl}", f"texture/{stripped_lvl_stem}"])

        found = False
        for cand in cands:
            if cand in self._tex_all_paths or cand in self._tex_theater_alt_paths or cand in self._level_tex_paths:
                found = True
                break

        # Check foreign level explicit paths (e.g. bf1942/levels/<OtherMap>/textures/...)
        if not found and "bf1942/levels/" in low_stem:
            for ext in ("", ".dds", ".tga", ".bmp"):
                if self._resolve_vfs_asset(f"{low_stem}{ext}") is not None:
                    found = True
                    break

        # Check loose Bink (.bik) video textures on disk relative to BF1942 install root
        if not found and self._resolve_loose_disk_bik(low) is not None:
            found = True

        # Check direct disk sibling for unpacked standalone .rs files (only outside full VFS)
        if not found and entry.layer == "FILE" and entry.source_kind == "disk" and entry.disk_path is not None:
            for ext in ("", ".dds", ".tga", ".bmp"):
                try:
                    if (entry.disk_path.parent / f"{low_stem}{ext}").is_file():
                        found = True
                        break
                except OSError:
                    pass

        self._rs_tex_resolve_cache[cache_key] = found
        return found

    def validate_rs_entry(self, entry: VFSEntry) -> None:
        """Deterministically validate a standalone BF1942 Refractor Shader (.rs) file."""
        disp = entry.display_path()
        abs_str = entry.abs_path_str()
        rfa_str = entry.rfa_path_str()
        rfa_mem = entry.rfa_member or ""
        try:
            raw_text = self.vfs.read_entry_text(entry)
        except (OSError, RfaBridgeError) as exc:
            self.diagnostics.append(
                Diagnostic("UNREADABLE_FILE", "ERROR", disp, 1, f"Could not read shader file: {exc}", abs_str, rfa_str, rfa_mem)
            )
            return

        self._ensure_rs_tex_index()
        has_tex_assets = bool(self._tex_all_paths or self._level_tex_paths)

        _RS_VALID_CLASSES = {"standardmesh/default", "patchterrain/water"}
        _RS_BOOL_PROPS = {
            "lighting", "lightingspecular", "envmap", "transparent",
            "depthwrite", "twosided", "texturefade",
        }
        _RS_COLOR_PROPS = {"materialdiffuse", "materialambient", "materialspecular"}
        _RS_FLOAT_PROPS = {"materialspecularpower", "alphatestref"}
        _RS_BLEND_PROPS = {"blendsrc", "blenddest"}
        _RS_VALID_BLEND_MODES = {
            "zero", "one",
            "sourcecolor", "invsourcecolor",
            "sourcealpha", "invsourcealpha", "sourcealphasat",
            "destcolor", "invdestcolor",
            "destalpha", "invdestalpha",
        }
        _RS_KNOWN_STANDARDMESH_PROPS = (
            _RS_BOOL_PROPS | _RS_COLOR_PROPS | _RS_FLOAT_PROPS | _RS_BLEND_PROPS | {"texture"}
        )

        stripped = self._strip_c_comments_preserve_lines(raw_text)

        # 1. Brace balance check (outside double-quoted strings)
        brace_stack: List[int] = []
        cur_line = 1
        in_str = False
        for idx, ch in enumerate(stripped):
            if ch == "\n":
                cur_line += 1
                in_str = False
                continue
            if ch == '"' and (idx == 0 or stripped[idx - 1] != "\\"):
                in_str = not in_str
                continue
            if in_str:
                continue
            if ch == "{":
                brace_stack.append(cur_line)
            elif ch == "}":
                if not brace_stack:
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_UNBALANCED_BRACES",
                            "ERROR",
                            disp,
                            cur_line,
                            "Unexpected closing brace '}' with no matching '{'.",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                else:
                    brace_stack.pop()
        for open_ln in brace_stack:
            self.diagnostics.append(
                Diagnostic(
                    "RS_UNBALANCED_BRACES",
                    "ERROR",
                    disp,
                    open_ln,
                    "Unclosed opening brace '{' — missing matching '}'.",
                    abs_str,
                    rfa_str,
                    rfa_mem,
                )
            )

        # 2. Walk lines tracking block depth & current subshader/legacy shader context
        seen_subshaders: Dict[str, int] = {}
        depth = 0
        pending_block: Optional[Tuple[str, str, str, int]] = None  # (kind, name, cls, header_line)
        active_block: Optional[Tuple[str, str, str, int]] = None   # (kind, name, cls, header_line)
        active_block_depth = 0
        legacy_reported = False
        is_water_file = "water" in entry.rel_path.lower()

        def _split_rs_stmts(text_chunk: str) -> List[str]:
            stmts: List[str] = []
            buf: List[str] = []
            q = False
            for c in text_chunk:
                if c == '"':
                    q = not q
                    buf.append(c)
                elif c == ";" and not q:
                    seg = "".join(buf).strip()
                    if seg:
                        stmts.append(seg)
                    buf = []
                else:
                    buf.append(c)
            tail = "".join(buf).strip()
            if tail:
                stmts.append(tail)
            return stmts

        def _validate_rs_stmt(stmt: str, line_no: int, block_cls_low: str) -> None:
            m_prop = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$", stmt)
            if not m_prop:
                return
            prop_orig = m_prop.group(1)
            prop_low = prop_orig.lower()
            val_raw = (m_prop.group(2) or "").strip()

            if prop_low == "texture":
                m_tex = re.match(r'^"([^"]*)"$', val_raw)
                tex_val = m_tex.group(1) if m_tex else val_raw.strip('"')
                tex_norm = tex_val.replace("\\", "/")
                trav_kind, trav_info = self._classify_rs_texture_traversal(tex_norm)
                if trav_kind == "ctd":
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_TEXTURE_PARENT_TRAVERSAL",
                            "ERROR",
                            disp,
                            line_no,
                            f"Texture path '{tex_val}' collapses its directory to empty via '../', triggering a FileManager size()-1 underflow crash-to-desktop (CTD) in BF1942.",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                    return
                if trav_kind == "dot_trunc":
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_TEXTURE_PARENT_TRAVERSAL",
                            "WARN",
                            disp,
                            line_no,
                            f"Texture path '{tex_val}' contains '../' without a file extension — BF1942's TextureManager (find_last_of('.')) truncates it to '{trav_info}' and falls back to defaultTexture (no CTD). Start from mod root (e.g. 'texture/...' or 'bf1942/levels/...').",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                    return
                if has_tex_assets and not self._resolve_rs_texture(entry, tex_val):
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_MISSING_TEXTURE",
                            "WARN",
                            disp,
                            line_no,
                            f"Texture '{tex_val}' not found in VFS (checked .dds/.tga/.bmp, theater texture/ subfolders, and loose .bik).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                return

            if prop_low in _RS_BLEND_PROPS:
                if val_raw.lower() not in _RS_VALID_BLEND_MODES:
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_INVALID_BLEND_MODE",
                            "WARN",
                            disp,
                            line_no,
                            f"Invalid {prop_orig} mode '{val_raw}' (expected zero, one, sourceAlpha, invSourceAlpha, sourceColor, invSourceColor, destColor, invDestColor, destAlpha, invDestAlpha, or sourceAlphaSat; leaves blend enum corrupted without crashing).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                return

            if prop_low in _RS_BOOL_PROPS:
                if val_raw.lower() not in ("true", "false"):
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_INVALID_BOOL",
                            "WARN",
                            disp,
                            line_no,
                            f"Property '{prop_orig}' expects boolean 'true' or 'false' (got '{val_raw}').",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                return

            if prop_low in _RS_FLOAT_PROPS:
                try:
                    fval = float(val_raw)
                except ValueError:
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_INVALID_NUMBER",
                            "WARN",
                            disp,
                            line_no,
                            f"Property '{prop_orig}' expects a numeric value (got '{val_raw}').",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                    return
                if prop_low == "alphatestref" and (fval < 0.0 or fval > 1.0):
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_ALPHATEST_OUT_OF_RANGE",
                            "WARN",
                            disp,
                            line_no,
                            f"alphaTestRef value '{val_raw}' is outside the valid [0.0, 1.0] range.",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                return

            if prop_low in _RS_COLOR_PROPS:
                nums = val_raw.split()
                ok_color = len(nums) in (3, 4)
                if ok_color:
                    for tok in nums:
                        try:
                            float(tok)
                        except ValueError:
                            ok_color = False
                            break
                if not ok_color:
                    self.diagnostics.append(
                        Diagnostic(
                            "RS_INVALID_COLOR",
                            "WARN",
                            disp,
                            line_no,
                            f"Property '{prop_orig}' expects 3 numeric RGB values (got '{val_raw}').",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
                return

            if block_cls_low == "standardmesh/default" and prop_low not in _RS_KNOWN_STANDARDMESH_PROPS:
                self.diagnostics.append(
                    Diagnostic(
                        "RS_UNKNOWN_PROPERTY",
                        "WARN",
                        disp,
                        line_no,
                        f"Unknown StandardMesh/Default shader property '{prop_orig}'.",
                        abs_str,
                        rfa_str,
                        rfa_mem,
                    )
                )

        for line_no, raw_line in enumerate(stripped.splitlines(), 1):
            s = raw_line.strip()
            if not s:
                continue

            if depth == 0:
                m_sub = re.match(r'^subshader\s+"([^"]*)"\s+"([^"]*)"\s*(.*)$', s, re.IGNORECASE)
                if m_sub:
                    mat_name, cls_name, rest = m_sub.group(1), m_sub.group(2), m_sub.group(3).strip()
                    mat_key = mat_name.lower()
                    if mat_key in seen_subshaders:
                        self.diagnostics.append(
                            Diagnostic(
                                "RS_DUPLICATE_SUBSHADER",
                                "WARN",
                                disp,
                                line_no,
                                f"Duplicate subshader '{mat_name}' (already defined at line {seen_subshaders[mat_key]}).",
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )
                    else:
                        seen_subshaders[mat_key] = line_no
                    cls_low = cls_name.lower()
                    if cls_low not in _RS_VALID_CLASSES:
                        self.diagnostics.append(
                            Diagnostic(
                                "RS_UNKNOWN_SHADER_CLASS",
                                "WARN",
                                disp,
                                line_no,
                                f"Unknown subshader class '{cls_name}' (BF1942 supports 'StandardMesh/Default' and 'PatchTerrain/Water').",
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )
                    elif cls_low == "patchterrain/water" and not is_water_file:
                        self.diagnostics.append(
                            Diagnostic(
                                "RS_WATER_SHADER_ON_MESH",
                                "WARN",
                                disp,
                                line_no,
                                "Subshader class 'PatchTerrain/Water' is only valid for terrain WaterShader.rs; using it on a StandardMesh corrupts rendering.",
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )
                    pending_block = ("subshader", mat_name, cls_low, line_no)
                    s = rest
                    if not s:
                        continue
                else:
                    m_leg = re.match(r'^shader\s+"([^"]*)"\s*(.*)$', s, re.IGNORECASE)
                    if m_leg:
                        if not legacy_reported:
                            legacy_reported = True
                            self.diagnostics.append(
                                Diagnostic(
                                    "RS_LEGACY_SHADER_SYNTAX",
                                    "INFO",
                                    disp,
                                    line_no,
                                    "Legacy pre-release 'shader { technique { pass { ... } } }' syntax — unsupported by active StandardMesh rendering; use 'subshader \"<MatName>\" \"StandardMesh/Default\" { ... }'.",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                        pending_block = ("legacy", m_leg.group(1), "", line_no)
                        s = m_leg.group(2).strip()
                        if not s:
                            continue

            # Process braces and body text on this line
            seg_buf: List[str] = []
            q = False
            for ci, ch in enumerate(s):
                if ch == '"' and (ci == 0 or s[ci - 1] != "\\"):
                    q = not q
                    seg_buf.append(ch)
                    continue
                if q:
                    seg_buf.append(ch)
                    continue
                if ch == "{":
                    if active_block is not None and active_block[0] == "subshader" and depth == active_block_depth:
                        chunk = "".join(seg_buf).strip()
                        for stmt in _split_rs_stmts(chunk):
                            _validate_rs_stmt(stmt, line_no, active_block[2])
                    seg_buf = []
                    depth += 1
                    if pending_block is not None and active_block is None:
                        active_block = pending_block
                        active_block_depth = depth
                        pending_block = None
                elif ch == "}":
                    if active_block is not None and active_block[0] == "subshader" and depth == active_block_depth:
                        chunk = "".join(seg_buf).strip()
                        for stmt in _split_rs_stmts(chunk):
                            _validate_rs_stmt(stmt, line_no, active_block[2])
                    seg_buf = []
                    if depth > 0:
                        if active_block is not None and depth == active_block_depth:
                            active_block = None
                            active_block_depth = 0
                        depth -= 1
                else:
                    seg_buf.append(ch)

            rem_chunk = "".join(seg_buf).strip()
            if rem_chunk and active_block is not None and active_block[0] == "subshader" and depth == active_block_depth:
                for stmt in _split_rs_stmts(rem_chunk):
                    _validate_rs_stmt(stmt, line_no, active_block[2])

    def load_level(self) -> None:
        """Executes level entry scripts (unpacked and/or packed level .rfa) and follows all 'run'/'include' chains."""
        if not self.vfs.level_files:
            return

        # Warn on polluting level .rfa entries outside bf1942/levels/<ThisLevel>/
        if self.vfs.polluting_level_entries:
            by_rfa: Dict[Path, List[str]] = defaultdict(list)
            for rp, orig in self.vfs.polluting_level_entries:
                by_rfa[rp].append(orig)
            for rp, bad_paths in sorted(by_rfa.items(), key=lambda kv: kv[0].name.lower()):
                sample = ", ".join(bad_paths[:5])
                more = f" (+{len(bad_paths) - 5} more)" if len(bad_paths) > 5 else ""
                self.diagnostics.append(
                    Diagnostic(
                        "POLLUTING_LEVEL_ARCHIVE",
                        "WARN",
                        f"[LEVEL:{rp.name}]",
                        1,
                        f"Level archive '{rp.name}' contains {len(bad_paths)} file(s) outside 'bf1942/levels/{self.vfs.level_name or rp.stem}/' "
                        f"({sample}{more}). Because Refractor 1 mounts all level .rfa archives in one merged VFS, these paths can silently overwrite other maps or base files.",
                        str(rp.resolve()),
                        str(rp.resolve()),
                        bad_paths[0],
                    )
                )

        visited_runs: Set[str] = set()
        entry_list: List[VFSEntry] = []

        for entry_name in LEVEL_ENTRY_FILES:
            if entry_name in self.vfs.level_files:
                entry_list.append(self.vfs.level_files[entry_name])

        for rel, entry in sorted(self.vfs.level_files.items()):
            if rel.startswith("gametypes/") and rel.endswith(".con"):
                entry_list.append(entry)

        if not entry_list:
            lvl_label = str(self.vfs.level_dir or (self.vfs.level_rfas[0] if self.vfs.level_rfas else "level"))
            self.diagnostics.append(
                Diagnostic(
                    "MISSING_LEVEL_ENTRY",
                    "ERROR",
                    lvl_label,
                    1,
                    "No Init.con or gamemode entry file found in level.",
                    str(self.vfs.level_dir) if self.vfs.level_dir else "",
                )
            )
            return

        for entry in entry_list:
            self.entry_files.append(entry)
            self._execute_recursive(entry, visited=visited_runs, record_warnings=True)

        # Detect orphan / unwired .con/.inc files, validate level .ssc / .rs scripts, and check level WAV sample rates
        self.validate_wav_sample_rates(in_level=True)
        for rel, entry in sorted(self.vfs.level_files.items()):
            if entry.suffix == ".ssc":
                self.validate_ssc_entry(entry)
                continue
            if entry.suffix == ".rs":
                self.validate_rs_entry(entry)
                continue
            if entry.suffix in (".con", ".inc") and entry.unique_id() not in self.executed_level_files:
                if "/ai/" in rel or rel.startswith("ai/"):
                    continue
                is_obj_dir = rel.startswith("objects/")
                code = "UNWIRED_LEVEL_OBJECT" if is_obj_dir else "ORPHAN_FILE"
                sev = "WARN" if is_obj_dir else "INFO"
                msg = (
                    "Unwired level object script: never reached by any 'run' chain from Init.con."
                    if is_obj_dir
                    else "Orphan file: never reached by any 'run' or 'include' from level entry points."
                )
                self.diagnostics.append(
                    Diagnostic(
                        code,
                        sev,
                        entry.display_path(),
                        1,
                        msg,
                        entry.abs_path_str(),
                        str(entry.rfa_path.resolve()) if entry.rfa_path else "",
                        entry.rfa_member or "",
                    )
                )

    def _execute_recursive(
        self,
        entry: VFSEntry,
        visited: Set[str],
        record_warnings: bool,
    ) -> None:
        uid = entry.unique_id()
        if uid in visited:
            return
        visited.add(uid)
        if entry.layer == "LEVEL":
            self.executed_level_files.add(uid)

        run_targets = self._parse_entry(
            entry,
            follow_runs=True,
            record_syntax_warnings=record_warnings and entry.layer in ("LEVEL", "FILE"),
        )
        for target_entry in run_targets:
            self._execute_recursive(
                target_entry,
                visited=visited,
                record_warnings=(target_entry.layer in ("LEVEL", "FILE")),
            )

    def _replay_con_ir(
        self,
        entry: VFSEntry,
        ops: Tuple[Any, ...],
        follow_runs: bool,
        record_syntax_warnings: bool,
    ) -> Optional[List[VFSEntry]]:
        """Phase-2 deterministic replay of a cached per-file .con/.inc IR into live analyzer state.
        Returns None if a rare duplicate-create type collision requires live type-matrix checking."""
        if record_syntax_warnings:
            for op in ops:
                t = op[0]
                if t == "OC":
                    ex = self.object_templates.get(op[4].lower())
                    if ex is not None and ex.template_type and ex.template_type.lower() != op[3].lower():
                        return None
                elif t == "GC":
                    ex = self.geometry_templates.get(op[4].lower())
                    if ex is not None and ex.template_type and ex.template_type.lower() != op[3].lower():
                        return None

        layer = entry.layer
        disp = entry.display_path()
        abs_str = entry.abs_path_str()
        rfa_str = entry.rfa_path_str()
        rfa_mem = entry.rfa_member or ""
        cur_lvl_lower = self.vfs.level_name.lower() if (layer == "LEVEL" and self.vfs.level_name) else ""

        current_obj: Optional[TemplateRecord] = None
        active_add_slot: Optional[int] = None
        current_geom: Optional[TemplateRecord] = None
        discovered_runs: List[VFSEntry] = []

        for op in ops:
            tag = op[0]
            if tag == "D":
                if record_syntax_warnings:
                    self.diagnostics.append(Diagnostic(op[1], op[2], disp, op[3], op[4], abs_str, rfa_str, rfa_mem))
            elif tag == "DC":
                if record_syntax_warnings and self.check_class_methods and self.ref.loaded_mdt:
                    self.diagnostics.append(
                        Diagnostic(
                            "UNKNOWN_CLASS_METHOD",
                            "WARN",
                            disp,
                            op[1],
                            f"Unknown command '{op[2]}.{op[3]}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )
            elif tag == "PA":
                if record_syntax_warnings:
                    is_geom, line_no, cls_orig, method_orig, method_name = op[1], op[2], op[3], op[4], op[5]
                    if not is_geom and current_obj is not None:
                        if current_obj.template_type:
                            prop_status, prop_hint = self.ref.check_property_for_type("objectTemplate", current_obj.template_type, method_name)
                            if prop_status == "missing_set_prefix":
                                self.diagnostics.append(
                                    Diagnostic(
                                        "UNKNOWN_ENGINE_PROPERTY",
                                        "WARN",
                                        disp,
                                        line_no,
                                        f"Property 'ObjectTemplate.{method_orig}' requires the 'set' prefix in BF1942_r.exe — use 'ObjectTemplate.{prop_hint}' instead (bare form fails with 'Unknown object or method!').",
                                        abs_str,
                                        rfa_str,
                                        rfa_mem,
                                    )
                                )
                            elif prop_status == "wrong_type":
                                self.diagnostics.append(
                                    Diagnostic(
                                        "PROPERTY_TYPE_MISMATCH",
                                        "WARN",
                                        disp,
                                        line_no,
                                        f"Property 'ObjectTemplate.{method_orig}' is not supported on '{current_obj.template_type}' in BF1942_r.exe (likely a silent no-op).",
                                        abs_str,
                                        rfa_str,
                                        rfa_mem,
                                    )
                                )
                            elif prop_status == "unknown":
                                u_code, u_sev, u_msg = self.ref.classify_unknown_property("ObjectTemplate", method_orig, method_name)
                                self.diagnostics.append(
                                    Diagnostic(u_code, u_sev, disp, line_no, u_msg, abs_str, rfa_str, rfa_mem)
                                )
                        elif self.check_class_methods and self.ref.loaded_mdt and "objecttemplate" in self.ref.mdt_classes and not self.ref.is_known_mdt_property("objecttemplate", method_name):
                            self.diagnostics.append(
                                Diagnostic(
                                    "UNKNOWN_CLASS_METHOD",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Unknown command '{cls_orig}.{method_orig}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                    elif is_geom and current_geom is not None:
                        if current_geom.template_type:
                            prop_status, prop_hint = self.ref.check_property_for_type("geometryTemplate", current_geom.template_type, method_name)
                            if prop_status == "missing_set_prefix":
                                self.diagnostics.append(
                                    Diagnostic(
                                        "UNKNOWN_ENGINE_PROPERTY",
                                        "WARN",
                                        disp,
                                        line_no,
                                        f"Property 'GeometryTemplate.{method_orig}' requires the 'set' prefix in BF1942_r.exe — use 'GeometryTemplate.{prop_hint}' instead.",
                                        abs_str,
                                        rfa_str,
                                        rfa_mem,
                                    )
                                )
                            elif prop_status == "wrong_type":
                                self.diagnostics.append(
                                    Diagnostic(
                                        "PROPERTY_TYPE_MISMATCH",
                                        "WARN",
                                        disp,
                                        line_no,
                                        f"Property 'GeometryTemplate.{method_orig}' is not supported on '{current_geom.template_type}' in BF1942_r.exe (likely a silent no-op).",
                                        abs_str,
                                        rfa_str,
                                        rfa_mem,
                                    )
                                )
                            elif prop_status == "unknown":
                                u_code, u_sev, u_msg = self.ref.classify_unknown_property("GeometryTemplate", method_orig, method_name)
                                self.diagnostics.append(
                                    Diagnostic(u_code, u_sev, disp, line_no, u_msg, abs_str, rfa_str, rfa_mem)
                                )
                        elif self.check_class_methods and self.ref.loaded_mdt and "geometrytemplate" in self.ref.mdt_classes and not self.ref.is_known_mdt_property("geometrytemplate", method_name):
                            self.diagnostics.append(
                                Diagnostic(
                                    "UNKNOWN_CLASS_METHOD",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Unknown command '{cls_orig}.{method_orig}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
            elif tag == "CL":
                if record_syntax_warnings and cur_lvl_lower:
                    line_no, raw_ref_path, ref_lvl_name = op[1], op[2], op[3]
                    if ref_lvl_name.lower() != cur_lvl_lower:
                        is_vanilla_tex = _is_vanilla_texture_cross_dep(ref_lvl_name, raw_ref_path)
                        cl_sev = "INFO" if is_vanilla_tex else "WARN"
                        cl_msg = (
                            f"Cross-level reference to vanilla BF1942 texture in '{ref_lvl_name}': path '{raw_ref_path}' (always present in base BF1942)."
                            if is_vanilla_tex
                            else f"Cross-level dependency on '{ref_lvl_name}': path '{raw_ref_path}' points to another level's archive and will fail if '{ref_lvl_name}.rfa' is not installed."
                        )
                        self.diagnostics.append(Diagnostic("CROSS_LEVEL_DEPENDENCY", cl_sev, disp, line_no, cl_msg, abs_str, rfa_str, rfa_mem))
            elif tag == "RUN":
                if follow_runs:
                    line_no, is_include, raw_target = op[1], op[2], op[3]
                    resolved_target = self.vfs.resolve_relative_entry(entry, raw_target, in_level=(layer == "LEVEL"), allow_con_suffix=True)
                    if resolved_target is None:
                        if record_syntax_warnings:
                            target_token = raw_target.strip().strip('"').split()[0].lower() if raw_target.strip() else ""
                            src_basename = os.path.basename(entry.rel_path.replace("\\", "/")).lower()
                            is_optional_mp_ai = (
                                layer == "LEVEL"
                                and target_token in ("ai", "ai.con")
                                and src_basename in ("conquest.con", "tdm.con", "ctf.con", "objectivemode.con")
                            )
                            if not is_optional_mp_ai:
                                self.diagnostics.append(
                                    Diagnostic("UNRESOLVED_RUN", "ERROR", disp, line_no, f"Unresolved 'run'/'include' target: '{raw_target}'.", abs_str, rfa_str, rfa_mem)
                                )
                    else:
                        self._record_file_caller_entry(resolved_target, entry, line_no, "include" if is_include else "run")
                        discovered_runs.append(resolved_target)
            elif tag == "OC":
                line_no, end_line, t_type, t_name = op[1], op[2], op[3], op[4]
                t_key = t_name.lower()
                if record_syntax_warnings:
                    self._check_duplicate_create("ObjectTemplate", t_key, t_name, t_type, layer, entry.rel_path, disp, line_no, abs_str, rfa_str, rfa_mem)
                else:
                    self._created_sites[("ObjectTemplate", t_key)].append((layer, self._gamemode_bucket(entry.rel_path), disp, line_no, t_type))
                rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", t_type, layer, disp)
                current_obj = rec
                active_add_slot = None
                current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "OA":
                line_no, end_line, t_name = op[1], op[2], op[3]
                t_key = t_name.lower()
                rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", None, layer, disp)
                current_obj = rec
                active_add_slot = None
                current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "active", [], abs_str, rfa_str, rfa_mem))
            elif tag == "AT":
                if current_obj is not None:
                    current_obj.children.append((op[2], disp, op[1], "addTemplate", abs_str, rfa_str, rfa_mem))
                    current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
                    active_add_slot = len(current_obj.children) - 1
            elif tag == "SAT":
                if current_obj is not None:
                    slot_i = op[1]
                    add_indices = [i for i, ch in enumerate(current_obj.children) if ch[3] == "addTemplate"]
                    active_add_slot = add_indices[slot_i] if 0 <= slot_i < len(add_indices) else None
            elif tag == "POS":
                if current_obj is not None and active_add_slot is not None and 0 <= active_add_slot < len(current_obj.child_xforms):
                    current_obj.child_xforms[active_add_slot] = (list(op[1]), current_obj.child_xforms[active_add_slot][1])
            elif tag == "ROT":
                if current_obj is not None and active_add_slot is not None and 0 <= active_add_slot < len(current_obj.child_xforms):
                    current_obj.child_xforms[active_add_slot] = (current_obj.child_xforms[active_add_slot][0], list(op[1]))
            elif tag == "ER":
                if current_obj is not None:
                    current_obj.entry_radius = op[1]
            elif tag == "RG":
                if current_obj is not None:
                    count = op[1]
                    for idx in range(len(current_obj.children) - 1, -1, -1):
                        if current_obj.children[idx][3] == "addTemplate":
                            base_key, c_disp, c_ln, _, c_abs, c_rfa, c_mem = current_obj.children.pop(idx)
                            c_pos, c_rot = current_obj.child_xforms.pop(idx) if idx < len(current_obj.child_xforms) else ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0])
                            expanded = [
                                (f"{base_key}{i}", c_disp, c_ln, f"addTemplate(random {i}/{count})", c_abs, c_rfa, c_mem)
                                for i in range(1, count + 1)
                            ]
                            expanded_xf = [(list(c_pos), list(c_rot)) for _ in range(count)]
                            current_obj.children[idx:idx] = expanded
                            current_obj.child_xforms[idx:idx] = expanded_xf
                            active_add_slot = None
                            break
            elif tag == "RT":
                if current_obj is not None:
                    idx = op[1]
                    add_indices = [i for i, ch in enumerate(current_obj.children) if ch[3] == "addTemplate"]
                    if 0 <= idx < len(add_indices):
                        pop_i = add_indices[idx]
                        current_obj.children.pop(pop_i)
                        if pop_i < len(current_obj.child_xforms):
                            current_obj.child_xforms.pop(pop_i)
                        active_add_slot = None
            elif tag == "CH":
                if current_obj is not None:
                    current_obj.children.append((op[2], disp, op[1], op[3], abs_str, rfa_str, rfa_mem))
                    current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
            elif tag == "GM":
                if current_obj is not None:
                    current_obj.geometries.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "NT":
                if current_obj is not None:
                    current_obj.networkables.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "LD":
                if current_obj is not None:
                    current_obj.lod_selectors.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "SC":
                if current_obj is not None:
                    current_obj.sound_scripts.append((op[2], disp, op[1], entry))
            elif tag == "AI":
                if current_obj is not None:
                    current_obj.ai_templates.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "MU":
                if current_obj is not None:
                    self.material_users.append((op[2], current_obj.name, current_obj.template_type or "", op[3], layer, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "GC":
                line_no, end_line, g_type, g_name = op[1], op[2], op[3], op[4]
                g_key = g_name.lower()
                if record_syntax_warnings:
                    self._check_duplicate_create("GeometryTemplate", g_key, g_name, g_type, layer, entry.rel_path, disp, line_no, abs_str, rfa_str, rfa_mem)
                else:
                    self._created_sites[("GeometryTemplate", g_key)].append((layer, self._gamemode_bucket(entry.rel_path), disp, line_no, g_type))
                rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", g_type, layer, disp)
                current_geom = rec
                current_obj = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "GA":
                line_no, end_line, g_name = op[1], op[2], op[3]
                g_key = g_name.lower()
                rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", None, layer, disp)
                current_geom = rec
                current_obj = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "active", [], abs_str, rfa_str, rfa_mem))
            elif tag == "MF":
                if current_geom is not None:
                    current_geom.mesh_files.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "NC":
                line_no, end_line, n_name = op[1], op[2], op[3]
                rec = self._get_or_create_template(self.networkable_infos, n_name.lower(), n_name, "NetworkableInfo", "NetworkableInfo", layer, disp)
                current_obj = current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "LC":
                line_no, end_line, l_type, l_name = op[1], op[2], op[3], op[4]
                rec = self._get_or_create_template(self.lod_selectors, l_name.lower(), l_name, "LodSelectorTemplate", l_type, layer, disp)
                current_obj = current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "AC":
                line_no, end_line, a_name = op[1], op[2], op[3]
                rec = self._get_or_create_template(self.ai_templates, a_name.lower(), a_name, "aiTemplate", "aiTemplate", layer, disp)
                current_obj = current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "AP":
                line_no, end_line, ap_type, ap_name = op[1], op[2], op[3], op[4]
                rec = self._get_or_create_template(self.ai_plugins, ap_name.lower(), ap_name, "aiTemplatePlugIn", ap_type, layer, disp)
                current_obj = current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "AS":
                line_no, end_line, st_type, st_name = op[1], op[2], op[3], op[4]
                rec = self._get_or_create_template(self.ai_strategies, st_name.lower(), st_name, "aiStrategy", st_type, layer, disp)
                current_obj = current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "AB":
                line_no, end_line, bm_name = op[1], op[2], op[3]
                rec = self._get_or_create_template(self.ai_strategies, bm_name.lower(), bm_name, "aiSettings", "BehaviourModifiers", layer, disp)
                current_obj = current_geom = None
                rec.blocks.append(CodeBlock(layer, disp, line_no, end_line, "create", [], abs_str, rfa_str, rfa_mem))
            elif tag == "APL":
                self.ai_plugin_refs.append((op[2], op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "ASR":
                self.ai_strategy_refs.append((op[2], op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "MM":
                mk, a1, a2, line_no = op[1], op[2], op[3], op[4]
                if mk == 0:
                    self.defined_material_ids.add(a1)
                    self.defined_att_groups.add(a1)
                    self.defined_def_groups.add(a1)
                elif mk == 1:
                    self.defined_att_groups.add(a1)
                elif mk == 2:
                    self.defined_def_groups.add(a1)
                elif mk == 3:
                    if record_syntax_warnings:
                        self.material_group_refs.append(("attGroup", a1, disp, line_no, abs_str, rfa_str, rfa_mem))
                elif mk == 4:
                    if record_syntax_warnings:
                        self.material_group_refs.append(("defGroup", a1, disp, line_no, abs_str, rfa_str, rfa_mem))
                elif mk == 5:
                    self.material_effect_refs.append((a1, line_no, abs_str, rfa_str, rfa_mem))
                elif mk == 6:
                    if record_syntax_warnings:
                        if a1 is not None:
                            self.material_group_refs.append(("attGroup", a1, disp, line_no, abs_str, rfa_str, rfa_mem))
                        if a2 is not None:
                            self.material_group_refs.append(("defGroup", a2, disp, line_no, abs_str, rfa_str, rfa_mem))
            elif tag == "SS":
                self.material_sounds[op[1]] = op[2]
            elif tag == "PO":
                if layer in ("LEVEL", "FILE"):
                    self.placed_objects.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "MT":
                if record_syntax_warnings:
                    self.menu_tex_refs.append((op[2], op[3], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "ES":
                if record_syntax_warnings:
                    self.env_sound_refs.append((op[2], disp, op[1], entry))
            elif tag == "TP":
                if record_syntax_warnings:
                    self.alt_texture_paths.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem))
            elif tag == "EM":
                if record_syntax_warnings:
                    self.envmap_refs.append((op[2], disp, op[1], abs_str, rfa_str, rfa_mem, entry))

        return discovered_runs

    def _parse_entry(
        self,
        entry: VFSEntry,
        follow_runs: bool,
        record_syntax_warnings: bool,
    ) -> List[VFSEntry]:
        if entry.source_kind == "disk" and entry.disk_path is not None and self.vfs.cache_mgr.enabled:
            try:
                ir_ops = self.vfs.cache_mgr.get_or_parse_disk_con(
                    entry.disk_path,
                    self.ref,
                    abs_str=entry.abs_path_str(),
                    stat_pair=entry._stat_cache,
                )
            except OSError as exc:
                self.diagnostics.append(
                    Diagnostic("FILE_READ_ERROR", "ERROR", entry.display_path(), 1, f"Could not read file: {exc}", entry.abs_path_str(), entry.rfa_path_str(), entry.rfa_member or "")
                )
                return []
            replayed = self._replay_con_ir(entry, ir_ops, follow_runs=follow_runs, record_syntax_warnings=record_syntax_warnings)
            if replayed is not None:
                return replayed

        layer = entry.layer
        disp = entry.display_path()
        abs_str = entry.abs_path_str()
        rfa_str = entry.rfa_path_str()
        rfa_mem = entry.rfa_member or ""

        in_block_comment = False
        block_comment_start = 0
        if_stack: List[int] = []

        current_obj: Optional[TemplateRecord] = None
        active_add_slot: Optional[int] = None
        current_geom: Optional[TemplateRecord] = None
        current_net: Optional[TemplateRecord] = None
        current_lod: Optional[TemplateRecord] = None
        current_ai: Optional[TemplateRecord] = None
        active_block: Optional[CodeBlock] = None
        discovered_runs: List[VFSEntry] = []

        try:
            raw_lines = self.vfs.read_entry_text(entry).splitlines()
        except (OSError, RfaBridgeError) as exc:
            self.diagnostics.append(Diagnostic("FILE_READ_ERROR", "ERROR", disp, 1, f"Could not read file: {exc}", abs_str, rfa_str, rfa_mem))
            return discovered_runs

        for line_no, raw_line in enumerate(raw_lines, start=1):
            stripped = raw_line.strip()

            if in_block_comment:
                if RE_END_REM.match(stripped):
                    in_block_comment = False
                continue

            if not stripped:
                continue

            if RE_BEGIN_REM.match(stripped):
                in_block_comment = True
                block_comment_start = line_no
                continue

            if RE_END_REM.match(stripped):
                if record_syntax_warnings:
                    self.diagnostics.append(
                        Diagnostic("SYNTAX_UNEXPECTED_ENDREM", "INFO", disp, line_no, "Unexpected 'endrem' without matching 'beginrem' (harmless single-line no-op in BF1942.exe).", abs_str, rfa_str, rfa_mem)
                    )
                continue

            if RE_LINE_COMMENT.match(stripped):
                continue

            if record_syntax_warnings:
                for pattern, msg in BF2_CONTAMINATION_RULES:
                    if pattern.search(stripped):
                        self.diagnostics.append(Diagnostic("BF2_CONTAMINATION", "ERROR", disp, line_no, msg, abs_str, rfa_str, rfa_mem))

                for c_tok in RE_CONST_C.findall(stripped):
                    if not self.ref.is_known_constant(c_tok):
                        self.diagnostics.append(
                            Diagnostic(
                                "UNKNOWN_CONSTANT",
                                "WARN",
                                disp,
                                line_no,
                                f"Unknown engine constant '{c_tok}' (not found in reference/constants.txt).",
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )

            if RE_IF.match(stripped):
                if_stack.append(line_no)
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ELSEIF.match(stripped):
                if not if_stack and record_syntax_warnings:
                    self.diagnostics.append(
                        Diagnostic("SYNTAX_UNEXPECTED_ELSEIF", "WARN", disp, line_no, "Unexpected 'elseif' without matching 'if'.", abs_str, rfa_str, rfa_mem)
                    )
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ELSE.match(stripped):
                if not if_stack and record_syntax_warnings:
                    self.diagnostics.append(
                        Diagnostic("SYNTAX_UNEXPECTED_ELSE", "WARN", disp, line_no, "Unexpected 'else' without matching 'if'.", abs_str, rfa_str, rfa_mem)
                    )
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ENDIF.match(stripped):
                if if_stack:
                    if_stack.pop()
                elif record_syntax_warnings:
                    self.diagnostics.append(
                        Diagnostic("SYNTAX_UNEXPECTED_ENDIF", "INFO", disp, line_no, "Unexpected 'endif' without matching 'if' (harmless single-line no-op in BF1942.exe).", abs_str, rfa_str, rfa_mem)
                    )
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_VAR_DECL.match(stripped):
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            # Detect cross-level VFS dependencies (e.g. ../bf1942/levels/other_map/StandardMesh/...)
            if record_syntax_warnings and layer == "LEVEL" and self.vfs.level_name:
                cur_lvl_lower = self.vfs.level_name.lower()
                for m_cl in RE_CROSS_LEVEL_REF.finditer(stripped):
                    raw_ref_path = m_cl.group(1)
                    ref_lvl_name = m_cl.group(2)
                    if ref_lvl_name.lower() != cur_lvl_lower:
                        is_vanilla_tex = _is_vanilla_texture_cross_dep(ref_lvl_name, raw_ref_path)
                        cl_sev = "INFO" if is_vanilla_tex else "WARN"
                        cl_msg = (
                            f"Cross-level reference to vanilla BF1942 texture in '{ref_lvl_name}': path '{raw_ref_path}' (always present in base BF1942)."
                            if is_vanilla_tex
                            else f"Cross-level dependency on '{ref_lvl_name}': path '{raw_ref_path}' points to another level's archive and will fail if '{ref_lvl_name}.rfa' is not installed."
                        )
                        self.diagnostics.append(
                            Diagnostic(
                                "CROSS_LEVEL_DEPENDENCY",
                                cl_sev,
                                disp,
                                line_no,
                                cl_msg,
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )

            m_run = RE_RUN.match(stripped)
            if m_run:
                raw_target = m_run.group(1)
                if follow_runs:
                    resolved_target = self.vfs.resolve_relative_entry(entry, raw_target, in_level=(layer == "LEVEL"), allow_con_suffix=True)
                    if resolved_target is None:
                        if record_syntax_warnings:
                            # Battlecraft 1942 emits `run ai` boilerplate inside MP-only mode scripts
                            # (Conquest/TDM/CTF/ObjectiveMode) even when the level has no AI.con;
                            # BF1942 ignores it harmlessly, whereas Coop/SinglePlayer genuinely need AI.con.
                            target_token = raw_target.strip().strip('"').split()[0].lower() if raw_target.strip() else ""
                            src_basename = os.path.basename(entry.rel_path.replace("\\", "/")).lower()
                            is_optional_mp_ai = (
                                layer == "LEVEL"
                                and target_token in ("ai", "ai.con")
                                and src_basename in ("conquest.con", "tdm.con", "ctf.con", "objectivemode.con")
                            )
                            if not is_optional_mp_ai:
                                self.diagnostics.append(
                                    Diagnostic("UNRESOLVED_RUN", "ERROR", disp, line_no, f"Unresolved 'run'/'include' target: '{raw_target}'.", abs_str, rfa_str, rfa_mem)
                                )
                    else:
                        directive = "include" if stripped.lower().startswith("include") else "run"
                        self._record_file_caller_entry(resolved_target, entry, line_no, directive)
                        discovered_runs.append(resolved_target)
                continue

            stmt_text = RE_RETURN_BIND.sub("", stripped)
            m_stmt = RE_STATEMENT.match(stmt_text)
            if not m_stmt:
                if record_syntax_warnings:
                    tok0 = stmt_text.split(None, 1)[0].lower() if stmt_text else ""
                    is_dotted_cmd = bool(re.match(r"^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+$", tok0))
                    if tok0 and not is_dotted_cmd and tok0 not in CON_DOTLESS_KEYWORDS and not tok0.startswith(("v_", "c_", "pb_")):
                        preview = stripped if len(stripped) <= 72 else (stripped[:69] + "...")
                        if tok0.startswith("rem") and len(tok0) > 3:
                            msg = (
                                f"Missing space after 'rem' in '{preview}' — Refractor 1 splits tokens on whitespace, "
                                "so 'rem...' without a space is rejected as 'Unknown object or method!'."
                            )
                        else:
                            msg = (
                                f"Unrecognized statement '{preview}' — expected 'Class.method' or a keyword/'rem ' comment "
                                "(BF1942_r.exe logs 'Unknown object or method!')."
                            )
                        self.diagnostics.append(
                            Diagnostic("UNKNOWN_CON_STATEMENT", "INFO", disp, line_no, msg, abs_str, rfa_str, rfa_mem)
                        )
                continue

            cls_orig = m_stmt.group(1)
            method_orig = m_stmt.group(2)
            cls_name = cls_orig.lower()
            method_name = method_orig.lower()
            args_str = (m_stmt.group(3) or "").strip()
            args = args_str.split()

            if record_syntax_warnings and len(args) == 1 and RE_FLOAT.match(args[0]):
                if self.ref.is_vec3_property(cls_name, method_name):
                    val = args[0]
                    self.diagnostics.append(
                        Diagnostic(
                            "VEC3_SCALAR_SHORTHAND",
                            "INFO",
                            disp,
                            line_no,
                            f"Property '{cls_orig}.{method_orig}' expects a Vec3 (x/y/z), got single number '{val}'. BF1942 accepts this shorthand, but '{val}/{val}/{val}' is explicit and enables the color picker.",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )

            if record_syntax_warnings and self.check_class_methods and self.ref.loaded_mdt:
                handled_by_matrix = (
                    (cls_name == "objecttemplate" and current_obj is not None and bool(current_obj.template_type) and method_name not in ("create", "active"))
                    or (cls_name == "geometrytemplate" and current_geom is not None and bool(current_geom.template_type) and method_name not in ("create", "active", "setactive"))
                )
                if not handled_by_matrix and cls_name in self.ref.mdt_classes and not self.ref.is_known_mdt_property(cls_name, method_name):
                    self.diagnostics.append(
                        Diagnostic(
                            "UNKNOWN_CLASS_METHOD",
                            "WARN",
                            disp,
                            line_no,
                            f"Unknown command '{cls_orig}.{method_orig}' is not registered in BF1942.exe / BF1942_r.exe (typo or removed command).",
                            abs_str,
                            rfa_str,
                            rfa_mem,
                        )
                    )

            if cls_name == "objecttemplate":
                if method_name == "create" and len(args) >= 2:
                    t_type, t_name = args[0], args[1]
                    t_type_l = t_type.lower()
                    if record_syntax_warnings:
                        if t_type_l in BFV_ONLY_OBJECT_TYPES:
                            self.diagnostics.append(
                                Diagnostic("BFV_ONLY_TYPE", "ERROR", disp, line_no, f"ObjectTemplate type '{t_type}' is Battlefield Vietnam-only and not supported in BF1942.", abs_str, rfa_str, rfa_mem)
                            )
                        elif t_type_l != "genericfirearm" and t_type_l not in self.ref.object_types:
                            self.diagnostics.append(
                                Diagnostic("UNKNOWN_TEMPLATE_TYPE", "WARN", disp, line_no, f"Unknown ObjectTemplate type '{t_type}'.", abs_str, rfa_str, rfa_mem)
                            )

                    t_key = t_name.lower()
                    if record_syntax_warnings:
                        self._check_duplicate_create("ObjectTemplate", t_key, t_name, t_type, layer, entry.rel_path, disp, line_no, abs_str, rfa_str, rfa_mem)
                    else:
                        self._created_sites[("ObjectTemplate", t_key)].append((layer, self._gamemode_bucket(entry.rel_path), disp, line_no, t_type))
                    rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", t_type, layer, disp)
                    current_obj = rec
                    active_add_slot = None
                    current_geom = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue

                if method_name == "active" and len(args) >= 1:
                    t_name = args[0]
                    t_key = t_name.lower()
                    rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", None, layer, disp)
                    current_obj = rec
                    active_add_slot = None
                    current_geom = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "active", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue

                if current_obj is not None:
                    if active_block:
                        active_block.lines.append(raw_line)
                        active_block.end_line = line_no

                    if record_syntax_warnings and current_obj.template_type:
                        prop_status, prop_hint = self.ref.check_property_for_type("objectTemplate", current_obj.template_type, method_name)
                        if prop_status == "missing_set_prefix":
                            self.diagnostics.append(
                                Diagnostic(
                                    "UNKNOWN_ENGINE_PROPERTY",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Property 'ObjectTemplate.{method_orig}' requires the 'set' prefix in BF1942_r.exe — use 'ObjectTemplate.{prop_hint}' instead (bare form fails with 'Unknown object or method!').",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                        elif prop_status == "wrong_type":
                            self.diagnostics.append(
                                Diagnostic(
                                    "PROPERTY_TYPE_MISMATCH",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Property 'ObjectTemplate.{method_orig}' is not supported on '{current_obj.template_type}' in BF1942_r.exe (likely a silent no-op).",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                        elif prop_status == "unknown":
                            u_code, u_sev, u_msg = self.ref.classify_unknown_property("ObjectTemplate", method_orig, method_name)
                            self.diagnostics.append(
                                Diagnostic(u_code, u_sev, disp, line_no, u_msg, abs_str, rfa_str, rfa_mem)
                            )

                    if method_name == "addtemplate" and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "addTemplate", abs_str, rfa_str, rfa_mem))
                        current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
                        active_add_slot = len(current_obj.children) - 1
                    elif method_name == "setactivetemplate" and len(args) >= 1 and RE_INT.match(args[0]):
                        slot_i = int(args[0])
                        add_indices = [i for i, ch in enumerate(current_obj.children) if ch[3] == "addTemplate"]
                        active_add_slot = add_indices[slot_i] if 0 <= slot_i < len(add_indices) else None
                    elif method_name in ("setposition", "position") and len(args) >= 1:
                        vec = _parse_vec3_slash(args[0])
                        if vec is not None and active_add_slot is not None and 0 <= active_add_slot < len(current_obj.child_xforms):
                            current_obj.child_xforms[active_add_slot] = (vec, current_obj.child_xforms[active_add_slot][1])
                    elif method_name in ("setrotation", "rotation") and len(args) >= 1:
                        vec = _parse_vec3_slash(args[0])
                        if vec is not None and active_add_slot is not None and 0 <= active_add_slot < len(current_obj.child_xforms):
                            current_obj.child_xforms[active_add_slot] = (current_obj.child_xforms[active_add_slot][0], vec)
                    elif method_name in ("setentryradius", "entryradius") and len(args) >= 1:
                        try:
                            current_obj.entry_radius = round(float(args[0]), 4)
                        except ValueError:
                            pass
                    elif method_name in ("setrandomgeometries", "randomgeometries") and len(args) >= 1 and RE_INT.match(args[0]):
                        count = int(args[0])
                        if 2 <= count <= 64:
                            for idx in range(len(current_obj.children) - 1, -1, -1):
                                if current_obj.children[idx][3] == "addTemplate":
                                    base_key, c_disp, c_ln, _, c_abs, c_rfa, c_mem = current_obj.children.pop(idx)
                                    c_pos, c_rot = current_obj.child_xforms.pop(idx) if idx < len(current_obj.child_xforms) else ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0])
                                    expanded = [
                                        (f"{base_key}{i}", c_disp, c_ln, f"addTemplate(random {i}/{count})", c_abs, c_rfa, c_mem)
                                        for i in range(1, count + 1)
                                    ]
                                    expanded_xf = [(list(c_pos), list(c_rot)) for _ in range(count)]
                                    current_obj.children[idx:idx] = expanded
                                    current_obj.child_xforms[idx:idx] = expanded_xf
                                    active_add_slot = None
                                    break
                    elif method_name == "removetemplate" and len(args) >= 1 and RE_INT.match(args[0]):
                        idx = int(args[0])
                        add_indices = [i for i, ch in enumerate(current_obj.children) if ch[3] == "addTemplate"]
                        if 0 <= idx < len(add_indices):
                            pop_i = add_indices[idx]
                            current_obj.children.pop(pop_i)
                            if pop_i < len(current_obj.child_xforms):
                                current_obj.child_xforms.pop(pop_i)
                            active_add_slot = None
                    elif method_name == "setobjecttemplate" and len(args) >= 2:
                        current_obj.children.append((args[1].lower(), disp, line_no, f"setObjectTemplate(team {args[0]})", abs_str, rfa_str, rfa_mem))
                        current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
                    elif method_name in ("template", "settemplate") and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "template(Emitter)", abs_str, rfa_str, rfa_mem))
                        current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
                    elif method_name in ("projectiletemplate", "setprojectiletemplate") and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "projectileTemplate", abs_str, rfa_str, rfa_mem))
                        current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
                    elif method_name == "addarmoreffect" and len(args) >= 2:
                        current_obj.children.append((args[1].lower(), disp, line_no, f"addArmorEffect({args[0]})", abs_str, rfa_str, rfa_mem))
                        current_obj.child_xforms.append(([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
                    elif method_name in ("geometry", "setgeometry") and len(args) >= 1:
                        current_obj.geometries.append((args[0].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name == "setteamgeometry" and len(args) >= 2:
                        current_obj.geometries.append((args[1].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name in ("networkableinfo", "setnetworkableinfo") and len(args) >= 1:
                        current_obj.networkables.append((args[0].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name in ("lodselector", "setlodselector") and len(args) >= 1:
                        current_obj.lod_selectors.append((args[0].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name == "loadsoundscript" and len(args) >= 1:
                        current_obj.sound_scripts.append((args_str, disp, line_no, entry))
                    elif method_name in ("aitemplate", "setaitemplate") and len(args) >= 1:
                        current_obj.ai_templates.append((args[0].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name in ("material", "setmaterial") and len(args) >= 1 and RE_INT.match(args[0]):
                        mid = int(args[0])
                        if mid >= 0:
                            self.material_users.append((mid, current_obj.name, current_obj.template_type or "", "direct", layer, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name in ("material2", "setmaterial2") and len(args) >= 1 and RE_INT.match(args[0]):
                        mid = int(args[0])
                        if mid >= 0:
                            self.material_users.append((mid, current_obj.name, current_obj.template_type or "", "splash", layer, line_no, abs_str, rfa_str, rfa_mem))
                    elif method_name == "addworkonmaterial" and len(args) >= 1 and RE_INT.match(args[0]):
                        mid = int(args[0])
                        if mid >= 0:
                            self.material_users.append((mid, current_obj.name, current_obj.template_type or "", "emitter", layer, line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "geometrytemplate":
                if method_name == "create" and len(args) >= 2:
                    g_type, g_name = args[0], args[1]
                    g_key = g_name.lower()
                    if record_syntax_warnings:
                        self._check_duplicate_create("GeometryTemplate", g_key, g_name, g_type, layer, entry.rel_path, disp, line_no, abs_str, rfa_str, rfa_mem)
                    else:
                        self._created_sites[("GeometryTemplate", g_key)].append((layer, self._gamemode_bucket(entry.rel_path), disp, line_no, g_type))
                    rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", g_type, layer, disp)
                    current_geom = rec
                    current_obj = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue

                if method_name in ("active", "setactive") and len(args) >= 1:
                    g_name = args[0]
                    g_key = g_name.lower()
                    rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", None, layer, disp)
                    current_geom = rec
                    current_obj = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "active", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue

                if current_geom is not None:
                    if active_block:
                        active_block.lines.append(raw_line)
                        active_block.end_line = line_no

                    if record_syntax_warnings and current_geom.template_type:
                        prop_status, prop_hint = self.ref.check_property_for_type("geometryTemplate", current_geom.template_type, method_name)
                        if prop_status == "missing_set_prefix":
                            self.diagnostics.append(
                                Diagnostic(
                                    "UNKNOWN_ENGINE_PROPERTY",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Property 'GeometryTemplate.{method_orig}' requires the 'set' prefix in BF1942_r.exe — use 'GeometryTemplate.{prop_hint}' instead.",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                        elif prop_status == "wrong_type":
                            self.diagnostics.append(
                                Diagnostic(
                                    "PROPERTY_TYPE_MISMATCH",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Property 'GeometryTemplate.{method_orig}' is not supported on '{current_geom.template_type}' in BF1942_r.exe (likely a silent no-op).",
                                    abs_str,
                                    rfa_str,
                                    rfa_mem,
                                )
                            )
                        elif prop_status == "unknown":
                            u_code, u_sev, u_msg = self.ref.classify_unknown_property("GeometryTemplate", method_orig, method_name)
                            self.diagnostics.append(
                                Diagnostic(u_code, u_sev, disp, line_no, u_msg, abs_str, rfa_str, rfa_mem)
                            )

                    if method_name in ("file", "setfile") and len(args) >= 1:
                        current_geom.mesh_files.append((args[0], disp, line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "networkableinfo":
                if method_name == "createnewinfo" and len(args) >= 1:
                    n_name = args[0]
                    n_key = n_name.lower()
                    rec = self._get_or_create_template(self.networkable_infos, n_key, n_name, "NetworkableInfo", "NetworkableInfo", layer, disp)
                    current_net = rec
                    current_obj = current_geom = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue
                if current_net is not None and active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no

            elif cls_name == "lodselectortemplate":
                if method_name == "create" and len(args) >= 2:
                    l_type, l_name = args[0], args[1]
                    l_key = l_name.lower()
                    rec = self._get_or_create_template(self.lod_selectors, l_key, l_name, "LodSelectorTemplate", l_type, layer, disp)
                    current_lod = rec
                    current_obj = current_geom = current_net = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue
                if current_lod is not None and active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no

            elif cls_name == "aitemplate":
                if method_name == "create" and len(args) >= 1:
                    a_name = args[0]
                    a_key = a_name.lower()
                    rec = self._get_or_create_template(self.ai_templates, a_key, a_name, "aiTemplate", "aiTemplate", layer, disp)
                    current_ai = rec
                    current_obj = current_geom = current_net = current_lod = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue
                if method_name == "addplugin" and len(args) >= 1:
                    self.ai_plugin_refs.append((args[0].lower(), line_no, abs_str, rfa_str, rfa_mem))
                if current_ai is not None and active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no

            elif cls_name == "aitemplateplugin":
                if method_name == "create" and len(args) >= 2:
                    ap_type, ap_name = args[0], args[1]
                    ap_key = ap_name.lower()
                    rec = self._get_or_create_template(self.ai_plugins, ap_key, ap_name, "aiTemplatePlugIn", ap_type, layer, disp)
                    current_ai = rec
                    current_obj = current_geom = current_net = current_lod = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue
                if current_ai is not None and active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no

            elif cls_name == "aistrategy":
                if method_name in ("createconstantcondition", "createhomogenouscondition", "createheterogeneouscondition", "createareacondition", "createprerequisite", "createstrategy") and len(args) >= 1:
                    st_name = args[0]
                    st_type = "Prerequisite" if method_name == "createprerequisite" else ("Strategy" if method_name == "createstrategy" else "Condition")
                    rec = self._get_or_create_template(self.ai_strategies, st_name.lower(), st_name, "aiStrategy", st_type, layer, disp)
                    current_ai = rec
                    current_obj = current_geom = current_net = current_lod = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue
                if method_name in (
                    "addcondition",
                    "setprerequisite",
                    "setactivecondition",
                    "setactiveprerequisite",
                    "setactivestrategy",
                    "addrequiredprecedingstrategy",
                    "addprohibitedprecedingstrategy",
                    "forcestrategy",
                ) and len(args) >= 1:
                    self.ai_strategy_refs.append((args[0].lower(), line_no, abs_str, rfa_str, rfa_mem))
                if current_ai is not None and active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no

            elif cls_name == "aisettings":
                if method_name == "createbehaviourmodifiers" and len(args) >= 1:
                    bm_name = args[0]
                    rec = self._get_or_create_template(self.ai_strategies, bm_name.lower(), bm_name, "aiSettings", "BehaviourModifiers", layer, disp)
                    current_ai = rec
                    current_obj = current_geom = current_net = current_lod = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line], abs_str, rfa_str, rfa_mem)
                    rec.blocks.append(active_block)
                    continue
                if method_name in ("setbasicbotweights", "activebehaviourmodifiers") and len(args) >= 1:
                    self.ai_strategy_refs.append((args[0].lower(), line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "ai" and method_name == "addsaistrategy" and len(args) >= 2:
                self.ai_strategy_refs.append((args[1].lower(), line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "materialmanager":
                if method_name == "material" and len(args) >= 1 and RE_INT.match(args[0]):
                    mid = int(args[0])
                    self.defined_material_ids.add(mid)
                    self.defined_att_groups.add(mid)
                    self.defined_def_groups.add(mid)
                elif method_name == "materialattgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                    self.defined_att_groups.add(int(args[0]))
                elif method_name == "materialdefgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                    self.defined_def_groups.add(int(args[0]))
                elif method_name == "attgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                    if record_syntax_warnings:
                        self.material_group_refs.append(("attGroup", int(args[0]), disp, line_no, abs_str, rfa_str, rfa_mem))
                elif method_name == "defgroup" and len(args) >= 1 and RE_INT.match(args[0]):
                    if record_syntax_warnings:
                        self.material_group_refs.append(("defGroup", int(args[0]), disp, line_no, abs_str, rfa_str, rfa_mem))
                elif method_name == "seteffecttemplate" and len(args) >= 1:
                    self.material_effect_refs.append((args[0].lower(), line_no, abs_str, rfa_str, rfa_mem))
                elif method_name == "setcell" and len(args) >= 2:
                    if record_syntax_warnings:
                        if RE_INT.match(args[0]):
                            self.material_group_refs.append(("attGroup", int(args[0]), disp, line_no, abs_str, rfa_str, rfa_mem))
                        if RE_INT.match(args[1]):
                            self.material_group_refs.append(("defGroup", int(args[1]), disp, line_no, abs_str, rfa_str, rfa_mem))
                    if len(args) >= 3:
                        self.material_effect_refs.append((args[2].lower(), line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "soldiersound" and method_name == "addmaterialtosound" and len(args) >= 2 and RE_INT.match(args[0]):
                mid = int(args[0])
                if mid >= 0:
                    self.material_sounds[mid] = args[1]

            elif cls_name == "game" and method_name == "setkit" and len(args) >= 3:
                if layer in ("LEVEL", "FILE"):
                    self.placed_objects.append((args[2].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "game" and method_name in ("setloadpicture", "loadpicture", "setserverinfoicon", "serverinfoicon") and len(args) >= 1:
                if record_syntax_warnings:
                    raw_tex = args_str.strip().strip('"').strip("'")
                    if raw_tex:
                        self.menu_tex_refs.append((method_orig, raw_tex, disp, line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "environmentsound" and method_name == "load" and len(args) >= 1:
                if record_syntax_warnings:
                    raw_ssc = args_str.strip().strip('"').strip("'")
                    if raw_ssc:
                        self.env_sound_refs.append((raw_ssc, disp, line_no, entry))

            elif cls_name == "texturemanager" and method_name in ("alternativepath", "setalternativepath", "addalternativepath") and len(args) >= 1:
                if record_syntax_warnings:
                    raw_alt = args_str.strip().strip('"').strip("'")
                    if raw_alt:
                        self.alt_texture_paths.append((raw_alt, disp, line_no, abs_str, rfa_str, rfa_mem))

            elif cls_name == "shadermanager" and method_name == "settextureparam" and len(args) >= 2:
                if record_syntax_warnings and args[0].lower() == "envmap":
                    raw_env = args_str[len(args[0]):].strip().strip('"').strip("'")
                    if raw_env:
                        self.envmap_refs.append((raw_env, disp, line_no, abs_str, rfa_str, rfa_mem, entry))

            elif cls_name == "object" and method_name == "create" and len(args) >= 1:
                if layer in ("LEVEL", "FILE"):
                    self.placed_objects.append((args[0].lower(), disp, line_no, abs_str, rfa_str, rfa_mem))
                active_block = None

        if record_syntax_warnings:
            if in_block_comment:
                self.diagnostics.append(
                    Diagnostic("SYNTAX_UNCLOSED_REM", "WARN", disp, block_comment_start, "Unclosed 'beginrem' block comment (eats remaining lines in this file; does not crash or leak to callers).", abs_str, rfa_str, rfa_mem)
                )
            for open_if_line in if_stack:
                self.diagnostics.append(
                    Diagnostic("SYNTAX_UNCLOSED_IF", "WARN", disp, open_if_line, "Unclosed 'if' statement (missing 'endif'; cleaned up at EOF without crashing).", abs_str, rfa_str, rfa_mem)
                )

        return discovered_runs

    @staticmethod
    def _gamemode_bucket(rel_path: str) -> str:
        norm = RE_LEVEL_RFA_PREFIX.sub("", rel_path.replace("\\", "/").lstrip("/").lower())
        if norm.startswith("gametypes/"):
            norm = norm[len("gametypes/"):]
        head = norm.split("/", 1)[0]
        if head in ("conquest", "conquest.con"):
            return "conquest"
        if head in ("coop", "coop.con"):
            return "coop"
        if head in ("ctf", "ctf.con"):
            return "ctf"
        if head in ("tdm", "tdm.con"):
            return "tdm"
        if head in ("singleplayer", "singleplayer.con", "singleplayerallied.con", "singleplayeraxis.con"):
            return "singleplayer"
        if head in ("objectivemode", "objectivemode.con"):
            return "objectivemode"
        return "common"

    def _check_duplicate_create(
        self,
        kind: str,
        key: str,
        display_name: str,
        t_type: str,
        layer: str,
        rel_path: str,
        disp: str,
        line_no: int,
        abs_str: str,
        rfa_str: str,
        rfa_mem: str,
    ) -> None:
        bucket = self._gamemode_bucket(rel_path) if layer == "LEVEL" else "common"
        sites = self._created_sites.setdefault((kind, key), [])
        for prev_layer, prev_bucket, prev_disp, prev_line, prev_type in sites:
            # Skip mutually exclusive gamemode folders within the same level (e.g. Conquest/ vs Coop/)
            if layer == "LEVEL" and prev_layer == "LEVEL" and bucket != "common" and prev_bucket != "common" and bucket != prev_bucket:
                continue
            # Ignore exact same file & line (re-parsed)
            if prev_disp == disp and prev_line == line_no:
                return
            type_conflict = bool(prev_type and t_type and prev_type.lower() != t_type.lower())
            sev = "ERROR" if type_conflict else "WARN"
            active_cmd = f"{kind}.active" if kind == "ObjectTemplate" else f"{kind}.setActive"
            rel_base = os.path.basename(rel_path.replace("\\", "/")).lower()
            is_init_level_preempt = (
                layer == "LEVEL"
                and prev_layer != "LEVEL"
                and not type_conflict
                and bucket == "common"
                and rel_base not in ("staticobjects.con", "cullradius.con")
            )
            if is_init_level_preempt:
                msg = (
                    f"Level Init.con pre-empts {prev_layer} {kind} '{display_name}' ({prev_type or 'unknown'} at {prev_disp}:{prev_line}): "
                    f"because BF1942 runs level Init.con before Objects.rfa, this level definition wins on this map while the {prev_layer} copy logs "
                    "'create fails.' in BF1942_r.exe. Verify this override is intentional and not a stale copy."
                )
                self.diagnostics.append(
                    Diagnostic("LEVEL_TEMPLATE_OVERRIDE", "INFO", disp, line_no, msg, abs_str, rfa_str, rfa_mem)
                )
                break
            if type_conflict and prev_layer != layer:
                msg = (
                    f"Duplicate {kind}.create '{display_name}' with conflicting type '{t_type}' "
                    f"(already created as '{prev_type}' in {prev_layer} at {prev_disp}:{prev_line}) — "
                    f"type mismatch across layers can break scripts, spawners, or child attachments expecting '{prev_type}'."
                )
            elif prev_layer != layer:
                msg = (
                    f"Duplicate {kind}.create '{display_name}' (type '{t_type}') collides with existing {prev_layer} template "
                    f"({prev_type or 'unknown'} at {prev_disp}:{prev_line}) — BF1942_r.exe fails 'create' on existing names ('create fails.'); "
                    f"use '{active_cmd} {display_name}' to edit it."
                )
            elif type_conflict:
                msg = (
                    f"Duplicate {kind}.create '{display_name}' with conflicting type '{t_type}' (already created as '{prev_type}' at {prev_disp}:{prev_line}) — "
                    f"BF1942_r.exe fails 'create' on existing names and drops the active cursor."
                )
            else:
                msg = (
                    f"Duplicate {kind}.create '{display_name}' (already created at {prev_disp}:{prev_line}) — "
                    f"BF1942_r.exe fails 'create' on existing names ('create fails.'); use '{active_cmd} {display_name}' instead."
                )
            self.diagnostics.append(
                Diagnostic("DUPLICATE_TEMPLATE_CREATE", sev, disp, line_no, msg, abs_str, rfa_str, rfa_mem)
            )
            break
        sites.append((layer, bucket, disp, line_no, t_type))

    def validate_wav_sample_rates(
        self,
        in_level: bool = False,
        target_layers: Optional[Set[str]] = None,
    ) -> None:
        """Check that .wav files under sound/11khz, 22khz, 44khz match their folder's expected sample rate."""
        pool = self.vfs.level_files if in_level else self.vfs.base_files
        disk_checks: List[Tuple[VFSEntry, str, int]] = []
        rfa_checks: List[Tuple[VFSEntry, str, int, Path, str]] = []
        for rel, entry in sorted(pool.items()):
            if target_layers is not None and entry.layer not in target_layers:
                continue
            tier_info = _wav_folder_expected_rate(rel)
            if tier_info is None:
                continue
            tier, expected_hz = tier_info
            if entry.source_kind == "disk" and entry.disk_path:
                disk_checks.append((entry, tier, expected_hz))
            elif entry.source_kind == "rfa" and entry.rfa_path and entry.rfa_member:
                rfa_checks.append((entry, tier, expected_hz, entry.rfa_path, normalize_rfa_member(entry.rfa_member)))

        def _emit_mismatch(entry: VFSEntry, tier: str, expected_hz: int, actual_hz: int) -> None:
            abs_str = str(entry.disk_path) if entry.disk_path else ""
            rfa_str = str(entry.rfa_path) if entry.rfa_path else ""
            rfa_mem = entry.rfa_member or ""
            self.diagnostics.append(
                Diagnostic(
                    "WAV_SAMPLE_RATE_MISMATCH",
                    "INFO",
                    entry.display_path(),
                    1,
                    f"WAV sample rate is {actual_hz} Hz inside '{tier}/' folder (expected {expected_hz} Hz; BF1942_r.exe logs 'has different sample rate').",
                    abs_str,
                    rfa_str,
                    rfa_mem,
                )
            )

        for entry, tier, expected_hz in disk_checks:
            if not entry.disk_path:
                continue
            actual = _read_wav_sample_rate_file(entry.disk_path)
            if actual is not None and actual != expected_hz:
                _emit_mismatch(entry, tier, expected_hz, actual)

        if rfa_checks:
            preloaded = self.vfs._preloaded_level_wav_rates if in_level else None
            missing_jobs: Dict[Path, List[str]] = defaultdict(list)
            for _, _, _, rfa_p, norm_m in rfa_checks:
                rfa_str = str(rfa_p.resolve())
                if preloaded is not None and rfa_str in preloaded:
                    continue
                missing_jobs[rfa_p].append(norm_m)
            scanned: Dict[str, Dict[str, int]] = {}
            if missing_jobs and self.vfs.rfa_bridge is not None:
                try:
                    scanned = self.vfs.rfa_bridge.scan_wav_sample_rates_multi(missing_jobs)
                except RfaBridgeError:
                    scanned = {}
            for entry, tier, expected_hz, rfa_p, norm_m in rfa_checks:
                rfa_str = str(rfa_p.resolve())
                rate_map = (preloaded.get(rfa_str) if (preloaded is not None and rfa_str in preloaded) else scanned.get(rfa_str)) or {}
                actual = rate_map.get(norm_m)
                if actual is not None and actual != expected_hz:
                    _emit_mismatch(entry, tier, expected_hz, actual)

    def _get_or_create_template(
        self,
        registry: Dict[str, TemplateRecord],
        key: str,
        display_name: str,
        kind: str,
        t_type: Optional[str],
        layer: str,
        disp_file: str,
    ) -> TemplateRecord:
        if key not in registry:
            registry[key] = TemplateRecord(name=display_name, kind=kind, template_type=t_type)
        rec = registry[key]
        if id(rec) in self._shared_records:
            rec = TemplateRecord(
                name=rec.name,
                kind=rec.kind,
                template_type=rec.template_type,
                defined_layers=list(rec.defined_layers),
                blocks=list(rec.blocks),
                children=list(rec.children),
                geometries=list(rec.geometries),
                networkables=list(rec.networkables),
                lod_selectors=list(rec.lod_selectors),
                sound_scripts=list(rec.sound_scripts),
                ai_templates=list(rec.ai_templates),
                mesh_files=list(rec.mesh_files),
            )
            registry[key] = rec
        if t_type and not rec.template_type:
            rec.template_type = t_type

        if layer == "LEVEL" and any(ly not in ("LEVEL", "FILE") for ly in rec.defined_layers):
            if disp_file not in self.overrides[key]:
                self.overrides[key].append(disp_file)

        if layer not in rec.defined_layers:
            rec.defined_layers.append(layer)
        return rec

    def validate_references(self, target_layers: Tuple[str, ...] = ("LEVEL", "FILE")) -> None:
        """Validates all references originating strictly from the requested target_layers."""
        has_base = bool(self.vfs.base_files)
        missing_ref_sev = "ERROR" if has_base else "WARN"
        target_layer_set = set(target_layers)
        target_prefixes = tuple(f"[{ly}]" for ly in target_layers) + tuple(f"[{ly}:" for ly in target_layers)

        def _in_target_layer(disp_path: str) -> bool:
            return not target_prefixes or disp_path.startswith(target_prefixes)

        for tpl_key, disp, line_no, abs_str, rfa_str, rfa_mem in self.placed_objects:
            if tpl_key not in self.object_templates and _in_target_layer(disp):
                self.diagnostics.append(
                    Diagnostic("MISSING_TEMPLATE", missing_ref_sev, disp, line_no, f"Placed object references unknown ObjectTemplate '{tpl_key}'.", abs_str, rfa_str, rfa_mem)
                )

        for rec in self.object_templates.values():
            if not any(ly in rec.defined_layers for ly in target_layers):
                continue

            for child_key, disp, line_no, rel, abs_str, rfa_str, rfa_mem in rec.children:
                if child_key not in self.object_templates and _in_target_layer(disp):
                    self.diagnostics.append(
                        Diagnostic("MISSING_TEMPLATE", missing_ref_sev, disp, line_no, f"Missing template '{child_key}' referenced via {rel} in '{rec.name}'.", abs_str, rfa_str, rfa_mem)
                    )

            for geom_key, disp, line_no, abs_str, rfa_str, rfa_mem in rec.geometries:
                if geom_key not in self.geometry_templates and _in_target_layer(disp):
                    self.diagnostics.append(
                        Diagnostic("MISSING_GEOMETRY", "WARN", disp, line_no, f"GeometryTemplate '{geom_key}' not found in indexed .con files (used by '{rec.name}').", abs_str, rfa_str, rfa_mem)
                    )

            for net_key, disp, line_no, abs_str, rfa_str, rfa_mem in rec.networkables:
                if net_key not in self.networkable_infos and _in_target_layer(disp):
                    self.diagnostics.append(
                        Diagnostic("MISSING_NETWORKABLE", "WARN", disp, line_no, f"NetworkableInfo '{net_key}' not found via NetworkableInfo.createNewInfo (used by '{rec.name}').", abs_str, rfa_str, rfa_mem)
                    )

            for lod_key, disp, line_no, abs_str, rfa_str, rfa_mem in rec.lod_selectors:
                if lod_key not in self.lod_selectors and _in_target_layer(disp):
                    self.diagnostics.append(
                        Diagnostic("MISSING_LOD_SELECTOR", "WARN", disp, line_no, f"LodSelectorTemplate '{lod_key}' not found (used by '{rec.name}').", abs_str, rfa_str, rfa_mem)
                    )

            for raw_ssc, disp, line_no, src_entry in rec.sound_scripts:
                if src_entry is None:
                    continue
                in_level = src_entry.layer == "LEVEL"
                resolved = self.vfs.resolve_relative_entry(src_entry, raw_ssc, in_level=in_level, allow_con_suffix=False)
                if resolved is None:
                    if src_entry.layer in target_layer_set:
                        self.diagnostics.append(
                            Diagnostic(
                                "MISSING_SOUND_SCRIPT",
                                "WARN",
                                disp,
                                line_no,
                                f"Sound script '{raw_ssc}' not found in VFS (used by '{rec.name}').",
                                src_entry.abs_path_str(),
                                str(src_entry.rfa_path.resolve()) if src_entry.rfa_path else "",
                                src_entry.rfa_member or "",
                            )
                        )
                else:
                    self._record_file_caller_entry(resolved, src_entry, line_no, "loadSoundScript")

        for raw_ssc, disp, line_no, src_entry in self.env_sound_refs:
            in_level = src_entry.layer == "LEVEL"
            resolved = self.vfs.resolve_relative_entry(src_entry, raw_ssc, in_level=in_level, allow_con_suffix=False)
            if resolved is None:
                if src_entry.layer in target_layer_set:
                    self.diagnostics.append(
                        Diagnostic(
                            "MISSING_SOUND_SCRIPT",
                            "WARN",
                            disp,
                            line_no,
                            f"Environment sound script '{raw_ssc}' not found in VFS (EnvironmentSound.load).",
                            src_entry.abs_path_str(),
                            str(src_entry.rfa_path.resolve()) if src_entry.rfa_path else "",
                            src_entry.rfa_member or "",
                        )
                    )
            else:
                self._record_file_caller_entry(resolved, src_entry, line_no, "EnvironmentSound.load")

        if self.vfs.mesh_stems or self.vfs.level_mesh_stems:
            for rec in self.geometry_templates.values():
                if not any(ly in rec.defined_layers for ly in target_layers):
                    continue
                if (rec.template_type or "").lower() == "patchterrain":
                    continue
                for mesh_ref, disp, line_no, abs_str, rfa_str, rfa_mem in rec.mesh_files:
                    if not self.vfs.has_mesh(mesh_ref):
                        if _in_target_layer(disp):
                            self.diagnostics.append(
                                Diagnostic("MISSING_MESH", "WARN", disp, line_no, f"Mesh file '{mesh_ref}' not found in standardmesh/treemesh/aimeshes (used by GeometryTemplate '{rec.name}').", abs_str, rfa_str, rfa_mem)
                            )
                    else:
                        # Record caller for matching .rs shader file if present in VFS
                        stem = os.path.splitext(mesh_ref.replace("\\", "/").lstrip("/"))[0].lower()
                        rs_cands = [f"standardmesh/{stem}.rs", f"{stem}.rs"]
                        for rc in rs_cands:
                            rs_ent = self.vfs.level_files.get(rc) or self.vfs.base_files.get(rc)
                            if rs_ent is not None:
                                short_disp = re.sub(r"^\[[^\]]+\]/", "", disp)
                                caller_ly = "LEVEL" if "[LEVEL" in disp else ("FILE" if "[FILE" in disp else "BASE")
                                self._record_file_caller(rs_ent, line_no, "GeometryTemplate.file", abs_str, rfa_str, rfa_mem, short_disp, caller_ly)
                                break

        self._validate_envmaps_and_rcms()
        self._validate_menu_textures()
        self._validate_alternative_paths()
        self._validate_sm_col_materials(target_layers)
        self._validate_material_groups()

    def _validate_alternative_paths(self) -> None:
        """Warn when a level-specific textureManager.alternativePath folder contains 0 textures in VFS."""
        if not self.alt_texture_paths:
            return
        if not (self.vfs.level_files or self.vfs.base_files):
            return

        _KNOWN_THEATERS = {
            "texture/europe", "texture/africa", "texture/pacific", "texture/russia",
            "texture/italy", "texture/french", "texture/canadian", "texture/british",
            "texture/winter", "texture/italybritish", "texture/italybritts",
        }
        _TEX_EXTS = (".dds", ".tga", ".rcm")

        for raw_alt, disp, line_no, abs_str, rfa_str, rfa_mem in self.alt_texture_paths:
            norm = raw_alt.replace("\\", "/").strip("/")
            low = norm.lower()
            if not low or low in _KNOWN_THEATERS or low in (".", "..", "bf1942", "bf1942/levels"):
                continue

            m_lvl = RE_EXPLICIT_LEVEL_PATH.match(low)
            if not m_lvl:
                # Only warn on level-specific custom folders (not generic mod/theater paths)
                continue
            target_lvl, sub_rel = m_lvl.group(1), m_lvl.group(2).strip("/")
            if self.vfs.level_name and target_lvl.lower() != self.vfs.level_name.lower():
                # Foreign level path already flagged as CROSS_LEVEL_DEPENDENCY
                continue

            sub_prefix = f"{sub_rel}/" if sub_rel else ""
            full_prefix = f"{low}/"
            tex_count = 0
            for rel, ent in self.vfs.level_files.items():
                if ent.suffix in _TEX_EXTS and (not sub_prefix or rel.startswith(sub_prefix)):
                    tex_count += 1
                    break
            if tex_count == 0:
                for rel, ent in self.vfs.base_files.items():
                    if ent.suffix in _TEX_EXTS and rel.startswith(full_prefix):
                        tex_count += 1
                        break

            if tex_count == 0:
                self.diagnostics.append(
                    Diagnostic(
                        "EMPTY_ALTERNATIVE_PATH",
                        "INFO",
                        disp,
                        line_no,
                        f"Alternative texture path '{raw_alt}' contains 0 textures in the active VFS (check folder spelling or packed files).",
                        abs_str,
                        rfa_str,
                        rfa_mem,
                    )
                )

    def _validate_sm_col_materials(self, target_layers: Tuple[str, ...]) -> None:
        """Flag .sm collision meshes whose COL face material IDs are not defined in Game.rfa."""
        if not self.defined_material_ids:
            return

        def _check_sm_col_map(entry_map: Dict[str, VFSEntry], col_map: Dict[str, List[List[int]]]) -> None:
            for rel, cols in sorted(col_map.items()):
                ent = entry_map.get(rel)
                if ent is None or ent.layer not in target_layers:
                    continue
                bad_parts: List[str] = []
                for ci, mats in enumerate(cols):
                    missing_ids = [mid for mid in mats if mid not in self.defined_material_ids]
                    if missing_ids:
                        bad_parts.append(f"COL{ci}: {', '.join(f'#{m}' for m in missing_ids)}")
                if bad_parts:
                    sev = "INFO" if ent.layer == "BF1942" else "WARN"
                    self.diagnostics.append(
                        Diagnostic(
                            "UNDEFINED_COL_MATERIAL",
                            sev,
                            ent.display_path(),
                            1,
                            f"Collision mesh uses material ID(s) not defined in Game.rfa ({'; '.join(bad_parts)}) — faces are solid but take 0 damage with no FX/sound.",
                            ent.abs_path_str(),
                            ent.rfa_path_str(),
                            ent.rfa_member or "",
                        )
                    )

        _check_sm_col_map(self.vfs.base_files, self.vfs.sm_col_mats)
        if "LEVEL" in target_layers and self.vfs.level_sm_col_mats:
            _check_sm_col_map(self.vfs.level_files, self.vfs.level_sm_col_mats)

    def _validate_material_groups(self) -> None:
        """Warn when MaterialManager.attGroup / defGroup / setCell references an ID not defined in Game.rfa."""
        if not self.material_group_refs or not (self.defined_att_groups or self.defined_def_groups):
            return
        # Deduplicate per (file, kind, groupId) so a table with 25 rules for one missing ID emits one clear warning
        grouped: Dict[Tuple[str, str, int], Tuple[int, str, int, str, str, str]] = {}
        for kind, gid, disp, line_no, abs_str, rfa_str, rfa_mem in self.material_group_refs:
            known = self.defined_att_groups if kind == "attGroup" else self.defined_def_groups
            if gid in known:
                continue
            k = (disp, kind, gid)
            if k not in grouped:
                grouped[k] = (1, disp, line_no, abs_str, rfa_str, rfa_mem)
            else:
                cnt, d0, l0, a0, r0, m0 = grouped[k]
                grouped[k] = (cnt + 1, d0, l0, a0, r0, m0)
        for (_disp, kind, gid), (cnt, disp, line_no, abs_str, rfa_str, rfa_mem) in sorted(
            grouped.items(), key=lambda kv: (kv[1][1], kv[1][2])
        ):
            role_label = "attack group" if kind == "attGroup" else "defense group"
            prop_name = "materialAttGroup" if kind == "attGroup" else "materialDefGroup"
            cnt_note = f" (referenced {cnt}x in this file)" if cnt > 1 else ""
            self.diagnostics.append(
                Diagnostic(
                    "UNDEFINED_MATERIAL_GROUP",
                    "WARN",
                    disp,
                    line_no,
                    f"MaterialManager.{kind} {gid} references undefined {role_label} #{gid}{cnt_note} — "
                    f"no MaterialManager.material / {prop_name} {gid} defined in Game.rfa (rule will deal 0 damage / never match).",
                    abs_str,
                    rfa_str,
                    rfa_mem,
                )
            )

    def _resolve_loose_disk_bik(self, resolved_norm: str) -> Optional[Path]:
        """Resolve a loose Bink (.bik) video texture on disk relative to the BF1942 install root.

        Verified in BF1942_r.exe (TextureHandlerBink): .bik textures bypass the .rfa VFS and
        open directly via BinkOpen(path, 0) relative to the game install directory, with
        extensionless texture paths automatically probing '.bik'.
        """
        norm = resolved_norm.replace("\\", "/").lstrip("/")
        if not norm:
            return None
        cache_key = norm.lower()
        if cache_key in self._loose_bik_cache:
            return self._loose_bik_cache[cache_key]
        if cache_key.endswith(".bik"):
            cands = [norm]
        else:
            no_ext = re.sub(r"\.(?:dds|tga|rcm|bmp|rtx)$", "", norm, flags=re.IGNORECASE)
            cands = [f"{no_ext}.bik"]

        def _walk_ci(base_dir: Path, rel_path: str) -> Optional[Path]:
            cur = base_dir
            parts = [p for p in rel_path.split("/") if p]
            if not parts:
                return None
            for idx, part in enumerate(parts):
                want_dir = idx < len(parts) - 1
                direct = cur / part
                if (direct.is_dir() if want_dir else direct.is_file()):
                    cur = direct
                    continue
                cur_str = str(cur)
                dir_map = self._ci_dir_cache.get(cur_str)
                if dir_map is None:
                    dir_map = {}
                    try:
                        with os.scandir(cur_str) as it:
                            for de in it:
                                dir_map[de.name.lower()] = (Path(de.path), de.is_dir(follow_symlinks=True))
                    except OSError:
                        pass
                    self._ci_dir_cache[cur_str] = dir_map
                hit_pair = dir_map.get(part.lower())
                if hit_pair is None or hit_pair[1] != want_dir:
                    return None
                cur = hit_pair[0]
            return cur

        mod_low = (self.vfs.mod_name or "").lower()
        res_path: Optional[Path] = None
        for cand in cands:
            low_cand = cand.lower()
            if mod_low and low_cand.startswith(f"mods/{mod_low}/"):
                sub = cand[len(f"mods/{mod_low}/"):]
                for lbl, bdir in self.vfs.base_dir_layers:
                    if lbl.startswith("MOD_DEV:") or lbl == "BASE":
                        hit = _walk_ci(bdir, sub)
                        if hit is not None:
                            res_path = hit
                            break
                if res_path is not None:
                    break
            if self.vfs.game_dir:
                hit = _walk_ci(self.vfs.game_dir, cand)
                if hit is not None:
                    res_path = hit
                    break
        self._loose_bik_cache[cache_key] = res_path
        return res_path

    def _validate_menu_textures(self) -> None:
        """Validate game.setLoadPicture and game.setServerInfoIcon paths (resolved relative to Menu/Texture/)."""
        if not self.menu_tex_refs:
            return
        if not (self.vfs.level_files or self.vfs.base_files):
            return

        for method_orig, raw_tex, disp, line_no, abs_str, rfa_str, rfa_mem in self.menu_tex_refs:
            raw_clean = raw_tex.replace("\\", "/").lstrip("/")
            if not raw_clean:
                continue
            resolved_norm = posixpath.normpath(f"menu/texture/{raw_clean}").lstrip("/").lower()
            # Foreign level path (e.g. ../../bf1942/levels/<OtherMap>/...) is handled by CROSS_LEVEL_DEPENDENCY
            m_x = RE_EXPLICIT_LEVEL_PATH.search(resolved_norm)
            if m_x and self.vfs.level_name and m_x.group(1).lower() != self.vfs.level_name.lower():
                continue

            # Build lookup candidates (exact + .tga <-> .dds equivalence + extensionless fallback)
            base_cands = [resolved_norm]
            if resolved_norm.endswith(".tga"):
                base_cands.append(resolved_norm[:-4] + ".dds")
            elif resolved_norm.endswith(".dds"):
                base_cands.append(resolved_norm[:-4] + ".tga")
            elif not resolved_norm.endswith((".bmp", ".rtx", ".bik")):
                base_cands.extend([resolved_norm + ".dds", resolved_norm + ".tga"])

            found = False
            for cand in base_cands:
                if cand in self.vfs.base_files:
                    found = True
                    break
                if cand.startswith("bf1942/levels/"):
                    m_lvl = RE_EXPLICIT_LEVEL_PATH.match(cand)
                    if m_lvl and (not self.vfs.level_name or m_lvl.group(1).lower() == self.vfs.level_name.lower()):
                        sub_rel = m_lvl.group(2).lstrip("/")
                        if sub_rel in self.vfs.level_files:
                            found = True
                            break
                elif cand in self.vfs.level_files:
                    found = True
                    break

            if not found:
                bik_hit = self._resolve_loose_disk_bik(resolved_norm)
                if bik_hit is not None:
                    found = True
                    if re.search(r"(?:^|/)music/", resolved_norm):
                        self.diagnostics.append(
                            Diagnostic(
                                "BINK_MUSIC_PATH_BLOCKED",
                                "WARN",
                                disp,
                                line_no,
                                f"Bink video texture '{raw_tex}' contains 'music/' — BF1942's TextureHandlerBink treats 'music/' paths as audio-only and will not create a render texture.",
                                abs_str,
                                rfa_str,
                                rfa_mem,
                            )
                        )

            if not found:
                forgot_prefix = raw_clean.lower().startswith("bf1942/levels/")
                looks_like_bik = resolved_norm.endswith(".bik") or resolved_norm.startswith(("mods/", "movies/"))
                if forgot_prefix:
                    hint = " (did you forget the leading '../../' prefix? Menu textures resolve relative to 'Menu/Texture/')"
                elif looks_like_bik:
                    hint = " (Bink .bik video textures must be loose files on disk under the BF1942 install root, never packed inside .rfa)"
                else:
                    hint = ""
                self.diagnostics.append(
                    Diagnostic(
                        "MISSING_MENU_TEXTURE",
                        "WARN",
                        disp,
                        line_no,
                        f"Menu texture '{raw_tex}' in 'game.{method_orig}' (resolved to '{resolved_norm}') not found in VFS{hint}.",
                        abs_str,
                        rfa_str,
                        rfa_mem,
                    )
                )

    def _resolve_vfs_asset(self, raw_path: str) -> Optional[VFSEntry]:
        norm = raw_path.strip().strip('"').strip("'").replace("\\", "/").lstrip("/")
        while norm.startswith("../"):
            norm = norm[3:]
        low = norm.lower()
        m_lvl = RE_EXPLICIT_LEVEL_PATH.match(low)
        if m_lvl:
            target_lvl, sub_rel = m_lvl.group(1), m_lvl.group(2).lstrip("/")
            if self.vfs.level_name and target_lvl.lower() != self.vfs.level_name.lower():
                # Foreign level path — NEVER fall back to current level's files!
                foreign_map = self.vfs._load_foreign_level_index(target_lvl)
                return foreign_map.get(sub_rel)
            if sub_rel in self.vfs.level_files:
                return self.vfs.level_files[sub_rel]
            return self.vfs.base_files.get(low)
        if low in self.vfs.level_files:
            return self.vfs.level_files[low]
        if low in self.vfs.base_files:
            return self.vfs.base_files[low]
        return None

    def _validate_envmaps_and_rcms(self) -> None:
        """Validate ShaderManager.setTextureParam envmap paths, .rcm [CubeMap] faces, and unreferenced level .rcm files."""
        checked_rcms: Set[str] = set()
        referenced_level_rcms: Set[str] = set()
        has_vfs_assets = bool(self.vfs.level_files or self.vfs.base_files)

        for raw_env, disp, line_no, abs_str, rfa_str, rfa_mem, _src_entry in self.envmap_refs:
            norm = raw_env.replace("\\", "/").lstrip("/")
            m_prefix = RE_NON_BF42_LEVELS_PREFIX.match(norm)
            if m_prefix and m_prefix.group(1).lower() != "bf1942":
                self.diagnostics.append(
                    Diagnostic(
                        "BAD_ENVMAP_PREFIX",
                        "WARN",
                        disp,
                        line_no,
                        f"Envmap path '{raw_env}' uses '{m_prefix.group(1)}/levels/...' instead of 'bf1942/levels/...' (known Battlecraft bug; level VFS paths always start with 'bf1942/levels/').",
                        abs_str,
                        rfa_str,
                        rfa_mem,
                    )
                )

            if not has_vfs_assets:
                continue

            rcm_entry = self._resolve_vfs_asset(raw_env)
            if rcm_entry is None:
                m_x = RE_CROSS_LEVEL_REF.search(norm)
                if m_x and self.vfs.level_name and m_x.group(2).lower() != self.vfs.level_name.lower():
                    # Foreign level .rcm already flagged as CROSS_LEVEL_DEPENDENCY
                    continue
                self.diagnostics.append(
                    Diagnostic(
                        "MISSING_ENVMAP_RCM",
                        "WARN",
                        disp,
                        line_no,
                        f"Envmap cubemap '{raw_env}' not found in level or base VFS.",
                        abs_str,
                        rfa_str,
                        rfa_mem,
                    )
                )
                continue

            uid = rcm_entry.unique_id()
            self._record_file_caller_entry(rcm_entry, _src_entry, line_no, "envmap")
            if rcm_entry.layer == "LEVEL":
                referenced_level_rcms.add(uid)
            # Do not report diagnostics on a foreign level's own .rcm faces
            if rcm_entry.layer.startswith("FOREIGN_LEVEL:"):
                continue
            if uid in checked_rcms or rcm_entry.suffix != ".rcm":
                continue
            checked_rcms.add(uid)
            try:
                rcm_text = self.vfs.read_entry_text(rcm_entry)
            except (OSError, RfaBridgeError):
                continue

            rcm_disp = rcm_entry.display_path()
            rcm_abs = rcm_entry.abs_path_str()
            rcm_rfa = str(rcm_entry.rfa_path.resolve()) if rcm_entry.rfa_path else ""
            rcm_mem = rcm_entry.rfa_member or ""

            for r_ln, r_raw in enumerate(rcm_text.splitlines(), 1):
                m_face = RE_RCM_FACE.match(r_raw.strip())
                if not m_face:
                    continue
                face_path = m_face.group(2).strip().strip('"').strip("'")
                if not face_path:
                    continue
                face_norm = face_path.replace("\\", "/").lstrip("/")
                m_fp = RE_NON_BF42_LEVELS_PREFIX.match(face_norm)
                if m_fp and m_fp.group(1).lower() != "bf1942":
                    self.diagnostics.append(
                        Diagnostic(
                            "BAD_RCM_FACE_PREFIX",
                            "WARN",
                            rcm_disp,
                            r_ln,
                            f"CubeMap face '{face_path}' uses '{m_fp.group(1)}/levels/...' instead of 'bf1942/levels/...' (Battlecraft bug).",
                            rcm_abs,
                            rcm_rfa,
                            rcm_mem,
                        )
                    )
                else:
                    m_x = RE_CROSS_LEVEL_REF.search(face_norm)
                    if m_x and self.vfs.level_name and m_x.group(2).lower() != self.vfs.level_name.lower():
                        ref_lvl = m_x.group(2)
                        is_vanilla_tex = _is_vanilla_texture_cross_dep(ref_lvl, face_norm)
                        self.diagnostics.append(
                            Diagnostic(
                                "CROSS_LEVEL_DEPENDENCY",
                                "INFO" if is_vanilla_tex else "WARN",
                                rcm_disp,
                                r_ln,
                                (
                                    f"CubeMap face uses vanilla BF1942 texture from '{ref_lvl}': '{face_path}' (always present in base BF1942)."
                                    if is_vanilla_tex
                                    else f"CubeMap face depends on another level '{ref_lvl}': '{face_path}' (loads at runtime if '{ref_lvl}' is installed in the mod, breaks standalone)."
                                ),
                                rcm_abs,
                                rcm_rfa,
                                rcm_mem,
                            )
                        )
                    elif self._resolve_vfs_asset(face_path) is None:
                        self.diagnostics.append(
                            Diagnostic(
                                "MISSING_RCM_FACE",
                                "WARN",
                                rcm_disp,
                                r_ln,
                                f"CubeMap face texture '{face_path}' referenced in '{os.path.basename(rcm_entry.rel_path)}' not found in VFS.",
                                rcm_abs,
                                rcm_rfa,
                                rcm_mem,
                            )
                        )

        # Flag unreferenced .rcm files inside the level (e.g. Init.con points envmap to another map)
        for rel, entry in sorted(self.vfs.level_files.items()):
            if entry.suffix == ".rcm" and entry.unique_id() not in referenced_level_rcms:
                self.diagnostics.append(
                    Diagnostic(
                        "ORPHAN_FILE",
                        "INFO",
                        entry.display_path(),
                        1,
                        "Unreferenced cubemap file (.rcm): never loaded by any 'ShaderManager.setTextureParam envmap' in this level.",
                        entry.abs_path_str(),
                        str(entry.rfa_path.resolve()) if entry.rfa_path else "",
                        entry.rfa_member or "",
                    )
                )

    def export_symbols_data(self) -> Dict[str, Any]:
        """Export compact symbol & VFS script lookup tables for VS Code navigation & completion."""
        rfa_table: List[str] = []
        rfa_idx_map: Dict[str, int] = {}

        def rfa_id(rfa_str: str) -> int:
            if not rfa_str:
                return -1
            idx = rfa_idx_map.get(rfa_str)
            if idx is None:
                idx = len(rfa_table)
                rfa_idx_map[rfa_str] = idx
                rfa_table.append(rfa_str)
            return idx

        # Build reverse reference maps so Ctrl+Click / Shift+F12 on create names can jump to usages
        obj_refs: Dict[str, List[List[Any]]] = defaultdict(list)
        geom_refs: Dict[str, List[List[Any]]] = defaultdict(list)
        net_refs: Dict[str, List[List[Any]]] = defaultdict(list)
        lod_refs: Dict[str, List[List[Any]]] = defaultdict(list)
        ai_refs: Dict[str, List[List[Any]]] = defaultdict(list)
        aip_refs: Dict[str, List[List[Any]]] = defaultdict(list)
        ais_refs: Dict[str, List[List[Any]]] = defaultdict(list)

        def add_ref(bucket: Dict[str, List[List[Any]]], key: str, line_no: int, abs_str: str, rfa_str: str, rfa_mem: str) -> None:
            lst = bucket[key]
            if len(lst) >= 60:
                return
            rid = rfa_id(rfa_str)
            item = [line_no, abs_str, rid, rfa_mem]
            if item not in lst:
                lst.append(item)

        # Put LEVEL/FILE references first so local usages show at the top
        for tpl_key, _, line_no, abs_str, rfa_str, rfa_mem in self.placed_objects:
            add_ref(obj_refs, tpl_key, line_no, abs_str, rfa_str, rfa_mem)
        for eff_key, line_no, abs_str, rfa_str, rfa_mem in self.material_effect_refs:
            add_ref(obj_refs, eff_key, line_no, abs_str, rfa_str, rfa_mem)
        for ap_key, line_no, abs_str, rfa_str, rfa_mem in self.ai_plugin_refs:
            add_ref(aip_refs, ap_key, line_no, abs_str, rfa_str, rfa_mem)
        for st_key, line_no, abs_str, rfa_str, rfa_mem in self.ai_strategy_refs:
            add_ref(ais_refs, st_key, line_no, abs_str, rfa_str, rfa_mem)

        # Two passes: disk/level templates first, then .rfa base/mod templates
        for only_disk in (True, False):
            for rec in self.object_templates.values():
                for c_key, _, ln, _, abs_str, rfa_str, rfa_mem in rec.children:
                    if bool(abs_str) == only_disk:
                        add_ref(obj_refs, c_key, ln, abs_str, rfa_str, rfa_mem)
                for g_key, _, ln, abs_str, rfa_str, rfa_mem in rec.geometries:
                    if bool(abs_str) == only_disk:
                        add_ref(geom_refs, g_key, ln, abs_str, rfa_str, rfa_mem)
                for n_key, _, ln, abs_str, rfa_str, rfa_mem in rec.networkables:
                    if bool(abs_str) == only_disk:
                        add_ref(net_refs, n_key, ln, abs_str, rfa_str, rfa_mem)
                for l_key, _, ln, abs_str, rfa_str, rfa_mem in rec.lod_selectors:
                    if bool(abs_str) == only_disk:
                        add_ref(lod_refs, l_key, ln, abs_str, rfa_str, rfa_mem)
                for a_key, _, ln, abs_str, rfa_str, rfa_mem in rec.ai_templates:
                    if bool(abs_str) == only_disk:
                        add_ref(ai_refs, a_key, ln, abs_str, rfa_str, rfa_mem)

        def pack_registry(
            reg: Dict[str, TemplateRecord],
            refs_map: Dict[str, List[List[Any]]],
            include_type: bool = True,
        ) -> Dict[str, Any]:
            out: Dict[str, Any] = {}
            for key, rec in reg.items():
                locs: List[List[Any]] = []
                seen: Set[Tuple[str, str, int]] = set()
                # Emit highest-priority layers first (LEVEL -> MOD:* -> BF1942)
                for blk in reversed(rec.blocks):
                    sig = (blk.layer, blk.file_path, blk.start_line)
                    if sig in seen:
                        continue
                    seen.add(sig)
                    locs.append([
                        blk.layer,
                        blk.start_line,
                        blk.action,
                        blk.abs_path,
                        rfa_id(blk.rfa_path),
                        blk.rfa_member,
                    ])
                item: Dict[str, Any] = {"n": rec.name, "l": locs}
                if include_type and rec.template_type:
                    item["t"] = rec.template_type
                rlist = refs_map.get(key)
                if rlist:
                    item["r"] = rlist
                if rec.children:
                    c_out: List[List[Any]] = []
                    c_seen: Set[Tuple[Any, ...]] = set()
                    for idx_c, (c_key, _, _, rel_lbl, _, _, _) in enumerate(rec.children):
                        c_pos, c_rot = rec.child_xforms[idx_c] if idx_c < len(rec.child_xforms) else ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0])
                        has_xf = any(v != 0.0 for v in c_pos) or any(v != 0.0 for v in c_rot)
                        sig_c = (c_key, rel_lbl, tuple(c_pos), tuple(c_rot))
                        if rel_lbl != "addTemplate" and sig_c in c_seen:
                            continue
                        c_seen.add(sig_c)
                        if has_xf:
                            c_out.append([c_key, rel_lbl, c_pos, c_rot])
                        else:
                            c_out.append([c_key, rel_lbl])
                    if c_out:
                        item["c"] = c_out
                if rec.entry_radius is not None and rec.entry_radius > 0:
                    item["er"] = round(rec.entry_radius, 4)
                if rec.geometries:
                    g_out: List[str] = []
                    g_seen: Set[str] = set()
                    for g_key, _, _, _, _, _ in rec.geometries:
                        if g_key not in g_seen:
                            g_seen.add(g_key)
                            g_out.append(g_key)
                    if g_out:
                        item["g"] = g_out
                if rec.mesh_files:
                    m_out: List[str] = []
                    m_seen: Set[str] = set()
                    for mf_name, _, _, _, _, _ in rec.mesh_files:
                        ml = mf_name.lower()
                        if ml not in m_seen:
                            m_seen.add(ml)
                            m_out.append(mf_name)
                    if m_out:
                        item["m"] = m_out
                if rec.sound_scripts:
                    s_out: List[List[str]] = []
                    s_seen: Set[Tuple[str, str]] = set()
                    for raw_sc, _, _, src_ent in rec.sound_scripts:
                        src_rel = src_ent.rel_path if src_ent is not None else ""
                        sig_s = (raw_sc.lower(), src_rel)
                        if sig_s not in s_seen:
                            s_seen.add(sig_s)
                            s_out.append([raw_sc, src_rel])
                    if s_out:
                        item["s"] = s_out
                if rec.networkables:
                    nt_out = list(dict.fromkeys(n_key for n_key, _, _, _, _, _ in rec.networkables))
                    if nt_out:
                        item["nt"] = nt_out
                if rec.lod_selectors:
                    ld_out = list(dict.fromkeys(l_key for l_key, _, _, _, _, _ in rec.lod_selectors))
                    if ld_out:
                        item["ld"] = ld_out
                if rec.ai_templates:
                    ai_out = list(dict.fromkeys(a_key for a_key, _, _, _, _, _ in rec.ai_templates))
                    if ai_out:
                        item["ai"] = ai_out
                out[key] = item
            return out

        vfs_files: Dict[str, List[Any]] = {}
        vfs_assets: Dict[str, List[Any]] = {}
        _TEXT_VFS_EXTS = (".con", ".inc", ".ssc", ".rs", ".rcm")
        _ASSET_VFS_EXTS = (".sm", ".tm", ".ske", ".skn", ".dds", ".tga", ".raw", ".wav", ".bik", ".baf")
        for rel, entry in self.vfs.base_files.items():
            suf = entry.suffix
            if suf in _TEXT_VFS_EXTS:
                vfs_files[rel] = [
                    entry.layer,
                    entry.abs_path_str(),
                    rfa_id(entry.rfa_path_str()),
                    entry.rfa_member or "",
                ]
            elif suf in _ASSET_VFS_EXTS:
                vfs_assets[rel] = [
                    entry.layer,
                    entry.abs_path_str(),
                    rfa_id(entry.rfa_path_str()),
                    entry.rfa_member or "",
                ]
        for rel, entry in self.vfs.level_files.items():
            suf = entry.suffix
            if suf in _TEXT_VFS_EXTS:
                vfs_files[rel] = [
                    entry.layer,
                    entry.abs_path_str(),
                    rfa_id(entry.rfa_path_str()),
                    entry.rfa_member or "",
                ]
            elif suf in _ASSET_VFS_EXTS:
                vfs_assets[rel] = [
                    entry.layer,
                    entry.abs_path_str(),
                    rfa_id(entry.rfa_path_str()),
                    entry.rfa_member or "",
                ]

        def target_export_key(ent: VFSEntry) -> str:
            if ent.source_kind == "rfa" and ent.rfa_path:
                rid = rfa_id(ent.rfa_path_str())
                mem = (ent.rfa_member or ent.rel_path).replace("\\", "/").lower()
                return f"rfa::{rid}::{mem}"
            if ent.disk_path:
                return f"file::{ent.abs_path_str().replace(chr(92), '/').lower()}"
            return f"rel::{ent.rel_path.lower()}"

        file_callers_out: Dict[str, List[List[Any]]] = {}
        for t_uid, callers in self.file_callers.items():
            t_ent = self._file_caller_targets.get(t_uid)
            if t_ent is None:
                continue
            tk = target_export_key(t_ent)
            packed_callers: List[List[Any]] = []
            for ln, c_abs, c_rfa, c_mem, kind, c_rel, c_layer in callers[:50]:
                packed_callers.append([ln, c_abs, rfa_id(c_rfa), c_mem, kind, c_rel, c_layer])
            if packed_callers:
                file_callers_out[tk] = packed_callers

        entry_files_out: List[str] = sorted({target_export_key(e) for e in self.entry_files})

        # Compact per-material "Used By" map (highest layer wins per (matId, tplKey, role))
        mat_users_dedup: Dict[Tuple[int, str, str], List[Any]] = {}
        for mid, tpl_name, tpl_type, role, u_layer, u_ln, u_abs, u_rfa, u_mem in self.material_users:
            t_key = tpl_name.lower()
            resolved_type = tpl_type
            if not resolved_type:
                o_rec = self.object_templates.get(t_key)
                if o_rec and o_rec.template_type:
                    resolved_type = o_rec.template_type
            mat_users_dedup[(mid, t_key, role)] = [
                tpl_name,
                resolved_type,
                role,
                u_layer,
                u_ln,
                u_abs,
                rfa_id(u_rfa),
                u_mem,
            ]
        mat_users_out: Dict[str, List[List[Any]]] = defaultdict(list)
        for (mid, _tk, _rl), rec_arr in sorted(mat_users_dedup.items(), key=lambda kv: (kv[0][0], kv[0][2], kv[0][1])):
            mat_users_out[str(mid)].append(rec_arr)
        mat_sounds_out: Dict[str, str] = {str(k): v for k, v in sorted(self.material_sounds.items())}

        # Compact per-material .sm COL mesh map: matId -> [[meshName, colIdx, layer, absPath, rfaIdx, rfaMember], ...]
        sm_col_out: Dict[str, List[List[Any]]] = defaultdict(list)
        def _pack_sm_cols(entry_map: Dict[str, VFSEntry], col_map: Dict[str, List[List[int]]]) -> None:
            for rel, cols in sorted(col_map.items()):
                ent = entry_map.get(rel)
                if ent is None:
                    continue
                mesh_name = (ent.rfa_member or ent.rel_path).replace("\\", "/").rsplit("/", 1)[-1]
                abs_s = ent.abs_path_str()
                rid = rfa_id(ent.rfa_path_str())
                rmem = ent.rfa_member or ""
                for ci, mats in enumerate(cols):
                    for mid in mats:
                        sm_col_out[str(mid)].append([mesh_name, ci, ent.layer, abs_s, rid, rmem])

        _pack_sm_cols(self.vfs.base_files, self.vfs.sm_col_mats)
        if self.vfs.level_sm_col_mats:
            _pack_sm_cols(self.vfs.level_files, self.vfs.level_sm_col_mats)

        return {
            "rfa_table": rfa_table,
            "object_templates": pack_registry(self.object_templates, obj_refs, include_type=True),
            "geometry_templates": pack_registry(self.geometry_templates, geom_refs, include_type=True),
            "networkable_infos": pack_registry(self.networkable_infos, net_refs, include_type=False),
            "lod_selectors": pack_registry(self.lod_selectors, lod_refs, include_type=True),
            "ai_templates": pack_registry(self.ai_templates, ai_refs, include_type=False),
            "ai_plugins": pack_registry(self.ai_plugins, aip_refs, include_type=True),
            "ai_strategies": pack_registry(self.ai_strategies, ais_refs, include_type=True),
            "vfs_files": vfs_files,
            "vfs_assets": vfs_assets,
            "file_callers": file_callers_out,
            "entry_files": entry_files_out,
            "material_users": dict(mat_users_out),
            "material_sounds": mat_sounds_out,
            "sm_col_materials": dict(sm_col_out),
        }

    def trace_template_data(self, root_name: str) -> Dict[str, Any]:
        """Builds a structured dependency tree dict for JSON or text output."""
        key = root_name.lower()
        if key not in self.object_templates:
            matches = [r.name for k, r in self.object_templates.items() if key in k][:10]
            return {"found": False, "query": root_name, "suggestions": matches}

        visited: Set[str] = set()

        def build_node(t_key: str, relation: str) -> Dict[str, Any]:
            if t_key not in self.object_templates:
                return {"relation": relation, "name": t_key, "missing": True}
            rec = self.object_templates[t_key]
            already = t_key in visited
            node: Dict[str, Any] = {
                "relation": relation,
                "name": rec.name,
                "type": rec.template_type or "UnknownType",
                "layers": list(rec.defined_layers),
                "already_shown": already,
            }
            if already:
                return node
            visited.add(t_key)

            sources = []
            for blk in rec.blocks:
                s: Dict[str, Any] = {"layer": blk.layer, "file": blk.file_path, "line": blk.start_line, "action": blk.action}
                if blk.abs_path:
                    s["abs_path"] = blk.abs_path
                if blk.rfa_path:
                    s["rfa_path"] = blk.rfa_path
                    s["rfa_member"] = blk.rfa_member
                sources.append(s)
            node["sources"] = sources

            node["geometries"] = []
            for geom_key, _, _, _, _, _ in rec.geometries:
                if geom_key in self.geometry_templates:
                    grec = self.geometry_templates[geom_key]
                    node["geometries"].append({
                        "name": grec.name,
                        "layers": list(grec.defined_layers),
                        "meshes": [
                            {"file": mref, "ok": self.vfs.has_mesh(mref)}
                            for mref, _, _, _, _, _ in grec.mesh_files
                        ],
                    })
                else:
                    node["geometries"].append({"name": geom_key, "missing": True})

            node["networkables"] = [
                {"name": n_key, "missing": n_key not in self.networkable_infos}
                for n_key, _, _, _, _, _ in rec.networkables
            ]
            node["lod_selectors"] = [
                {"name": l_key, "missing": l_key not in self.lod_selectors}
                for l_key, _, _, _, _, _ in rec.lod_selectors
            ]
            node["sound_scripts"] = [
                {
                    "path": raw_ssc,
                    "ok": (
                        self.vfs.resolve_relative_entry(
                            src_e, raw_ssc, in_level=(src_e.layer == "LEVEL"), allow_con_suffix=False
                        ) is not None
                    ) if src_e else False,
                }
                for raw_ssc, _, _, src_e in rec.sound_scripts
            ]
            node["children"] = [
                build_node(c_key, c_rel)
                for c_key, _, _, c_rel, _, _, _ in rec.children
            ]
            return node

        return {"found": True, "root": build_node(key, "ROOT")}

    def trace_template(self, root_name: str) -> str:
        """Builds a human-readable dependency tree for a single ObjectTemplate."""
        data = self.trace_template_data(root_name)
        if not data["found"]:
            matches = data.get("suggestions", [])
            hint = f" Did you mean: {', '.join(matches)}" if matches else ""
            return f"Template '{root_name}' not found.{hint}"

        lines: List[str] = []

        def fmt(node: Dict[str, Any], indent: str) -> None:
            rel = node["relation"]
            if node.get("missing"):
                lines.append(f"{indent}{rel} -> [MISSING] {node['name']}")
                return
            layers_tag = "+".join(node["layers"])
            cycle_marker = " (already shown)" if node.get("already_shown") else ""
            lines.append(f"{indent}{rel} [{layers_tag}] {node['name']} ({node['type']}){cycle_marker}")
            if node.get("already_shown"):
                return

            sub = indent + "    "
            seen_src: Set[str] = set()
            for s in node.get("sources", []):
                tag = f"[{s['layer']}] {s['file']}:{s['line']} ({s['action']})"
                if tag not in seen_src:
                    seen_src.add(tag)
                    lines.append(f"{sub}@ {tag}")

            for g in node.get("geometries", []):
                if g.get("missing"):
                    lines.append(f"{sub}* Geometry [MISSING] {g['name']}")
                else:
                    glayers = "+".join(g["layers"])
                    meshes = [f"{m['file']} ({'OK' if m['ok'] else 'MISSING MESH'})" for m in g.get("meshes", [])]
                    minfo = f" -> {', '.join(meshes)}" if meshes else ""
                    lines.append(f"{sub}* Geometry [{glayers}] {g['name']}{minfo}")

            for n in node.get("networkables", []):
                status = "MISSING" if n["missing"] else "OK"
                lines.append(f"{sub}* NetworkableInfo {n['name']} ({status})")

            for ls in node.get("lod_selectors", []):
                status = "MISSING" if ls["missing"] else "OK"
                lines.append(f"{sub}* LodSelector {ls['name']} ({status})")

            for sc in node.get("sound_scripts", []):
                status = "OK" if sc["ok"] else "MISSING"
                lines.append(f"{sub}* SoundScript {sc['path']} ({status})")

            for ch in node.get("children", []):
                fmt(ch, sub)

        fmt(data["root"], "")
        return "\n".join(lines)

    def _hydrate_block_lines(self, blk: CodeBlock) -> List[str]:
        if blk.lines:
            return blk.lines
        if blk.rfa_path and blk.rfa_member:
            entry = VFSEntry(blk.layer, normalize_rfa_member(blk.rfa_member), "rfa", rfa_path=Path(blk.rfa_path), rfa_member=blk.rfa_member)
            all_lines = self.vfs.read_entry_text(entry).splitlines()
            blk.lines = all_lines[max(0, blk.start_line - 1):blk.end_line]
            return blk.lines
        if blk.abs_path and Path(blk.abs_path).is_file():
            all_lines = Path(blk.abs_path).read_text(encoding="utf-8", errors="replace").splitlines()
            blk.lines = all_lines[max(0, blk.start_line - 1):blk.end_line]
            return blk.lines
        return []

    def build_llm_bundle(self, root_name: str) -> str:
        """Collects all .con blocks for a template and its recursive dependencies into one file."""
        key = root_name.lower()
        if key not in self.object_templates:
            raise KeyError(f"Template '{root_name}' not found.")

        obj_order: List[str] = []
        geom_keys: Set[str] = set()
        net_keys: Set[str] = set()
        lod_keys: Set[str] = set()
        queue: deque[str] = deque([key])
        seen: Set[str] = set()

        while queue:
            cur = queue.popleft()
            if cur in seen or cur not in self.object_templates:
                continue
            seen.add(cur)
            obj_order.append(cur)
            rec = self.object_templates[cur]
            for g_key, _, _, _, _, _ in rec.geometries:
                geom_keys.add(g_key)
            for n_key, _, _, _, _, _ in rec.networkables:
                net_keys.add(n_key)
            for l_key, _, _, _, _, _ in rec.lod_selectors:
                lod_keys.add(l_key)
            for c_key, _, _, _, _, _, _ in rec.children:
                if c_key not in seen:
                    queue.append(c_key)

        out: List[str] = [
            "rem ============================================================================",
            f"rem BF1942 (Refractor 1) Resolved Context Bundle for: {self.object_templates[key].name}",
            f"rem ObjectTemplates: {len(obj_order)} | Geometries: {len(geom_keys)} | NetworkableInfos: {len(net_keys)} | LodSelectors: {len(lod_keys)}",
            "rem STRICT TARGET: Battlefield 1942 (.con). Do NOT use BF2 syntax or Python.",
            "rem ============================================================================",
            "",
        ]

        for t_key in obj_order:
            rec = self.object_templates[t_key]
            out.append(f"rem --- ObjectTemplate: {rec.name} ({rec.template_type or 'Unknown'}) ---")
            for blk in rec.blocks:
                out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                out.extend(self._hydrate_block_lines(blk))
                out.append("")

        for g_key in sorted(geom_keys):
            if g_key in self.geometry_templates:
                grec = self.geometry_templates[g_key]
                out.append(f"rem --- GeometryTemplate: {grec.name} ({grec.template_type or 'Unknown'}) ---")
                for blk in grec.blocks:
                    out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                    out.extend(self._hydrate_block_lines(blk))
                    out.append("")

        for l_key in sorted(lod_keys):
            if l_key in self.lod_selectors:
                lrec = self.lod_selectors[l_key]
                out.append(f"rem --- LodSelectorTemplate: {lrec.name} ({lrec.template_type or 'Unknown'}) ---")
                for blk in lrec.blocks:
                    out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                    out.extend(self._hydrate_block_lines(blk))
                    out.append("")

        for n_key in sorted(net_keys):
            if n_key in self.networkable_infos:
                nrec = self.networkable_infos[n_key]
                out.append(f"rem --- NetworkableInfo: {nrec.name} ---")
                for blk in nrec.blocks:
                    out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                    out.extend(self._hydrate_block_lines(blk))
                    out.append("")

        return "\n".join(out)


# --- Multi-Level Mod Auditor ---

def _scan_text_cross_level_deps(text: str, current_level_name: str) -> List[Tuple[int, str, str]]:
    """Fast scanner for non-comment foreign bf1942/levels/<OtherMap>/... references."""
    cur_lower = current_level_name.lower()
    in_block = False
    hits: List[Tuple[int, str, str]] = []
    for line_no, raw_line in enumerate(text.splitlines(), start=1):
        stripped = raw_line.strip()
        if in_block:
            if RE_END_REM.match(stripped):
                in_block = False
            continue
        if not stripped or RE_LINE_COMMENT.match(stripped):
            continue
        if RE_BEGIN_REM.match(stripped):
            in_block = True
            continue
        if RE_END_REM.match(stripped):
            continue
        for m in RE_CROSS_LEVEL_REF.finditer(stripped):
            raw_path = m.group(1)
            ref_lvl = m.group(2)
            if ref_lvl.lower() != cur_lower:
                hits.append((line_no, ref_lvl, raw_path))
    return hits


_PARTIAL_LEVEL_DIRS = frozenset({
    "conquest", "ctf", "tdm", "coop", "singleplayer", "objectivemode", "gamemodes",
})
_PARTIAL_LEVEL_FILES = frozenset({
    "init.con", "staticobjects.con", "heightmap.raw", "materialmap.raw",
    "conquest.con", "ctf.con", "tdm.con", "coop.con", "singleplayer.con", "objectivemode.con",
})


def _is_unpacked_level_dir(child: Path) -> bool:
    """True for full unpacked levels (Init.con) and partial/SSM patch folders (Conquest/, Materialmap.raw, etc.)."""
    if not child.is_dir():
        return False
    try:
        entries = list(child.iterdir())
    except OSError:
        return False
    if any(p.is_dir() and p.name.lower() == "archives" for p in entries):
        return False
    for p in entries:
        low = p.name.lower()
        if p.is_file() and low in _PARTIAL_LEVEL_FILES:
            return True
        if p.is_dir() and low in _PARTIAL_LEVEL_DIRS:
            return True
    return False


def run_audit_levels(
    bridge: RfaBridge,
    cache_mgr: LayerCacheManager,
    mode: str = "deps",
    game_dir: Optional[Path] = None,
    mod_name: Optional[str] = None,
    levels_dir: Optional[Path] = None,
    check_class_methods: bool = True,
    only_levels: Optional[List[str]] = None,
    single_level_dir: Optional[Path] = None,
    single_level_rfas: Optional[List[Path]] = None,
    mod_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Audit all or selected levels in a mod's Archives/bf1942/levels/ folder, an unpacked
    --levels-dir, or a single unpacked level / standalone level .rfa for cross-level
    dependencies and/or full validation diagnostics.
    Emits 'PROGRESS i/total level_name' lines to stderr for live UI progress tracking.
    """
    active_mod = mod_name or "bf1942"
    installed_levels: Set[str] = set()
    # Targets: list of (level_name, rfa_paths_or_empty, disk_dir_or_None)
    targets: List[Tuple[str, List[Path], Optional[Path]]] = []
    source_label = ""
    only_set: Set[str] = {lvl.strip().lower() for lvl in (only_levels or []) if lvl and lvl.strip()}

    if single_level_dir is not None:
        sdir = single_level_dir.resolve()
        source_label = str(sdir)
        if game_dir:
            _, installed_levels = discover_mod_levels(game_dir, active_mod)
        installed_levels.add(sdir.name.lower())
        targets.append((sdir.name, [], sdir))
    elif single_level_rfas:
        sorted_rfas = sort_rfa_paths([p.resolve() for p in single_level_rfas])
        lvl_stem = sorted_rfas[0].stem if sorted_rfas else "level"
        source_label = str(sorted_rfas[0]) if sorted_rfas else ""
        if game_dir:
            _, installed_levels = discover_mod_levels(game_dir, active_mod)
        installed_levels.add(lvl_stem.lower())
        targets.append((lvl_stem, sorted_rfas, None))
    elif levels_dir is not None:
        ldir = levels_dir.resolve()
        source_label = str(ldir)
        if game_dir:
            _, installed_levels = discover_mod_levels(game_dir, active_mod)
        if ldir.is_dir():
            for child in sorted(ldir.iterdir(), key=lambda p: p.name.lower()):
                if _is_unpacked_level_dir(child):
                    installed_levels.add(child.name.lower())
                    if not only_set or child.name.lower() in only_set:
                        targets.append((child.name, [], child.resolve()))
    elif game_dir is not None:
        grouped, installed_levels = discover_mod_levels(game_dir, active_mod)
        source_label = f"{game_dir.resolve()} (Mod: {active_mod})"
        for lvl_name, rfas in grouped:
            if not only_set or lvl_name.lower() in only_set:
                targets.append((lvl_name, rfas, None))
    else:
        raise ValueError("Provide --game-dir, --levels-dir, --level, or --level-rfa for audit-levels.")

    total = len(targets)
    all_rfa_paths: List[Path] = []
    for _, rfas, _ in targets:
        all_rfa_paths.extend(rfas)

    # 1. Batch-list all packed level .rfa headers in ONE subprocess call (header-only, ~0.2s)
    rfa_listings: Dict[str, List[Dict[str, Any]]] = {}
    if all_rfa_paths:
        print(f"PROGRESS 0/{total} Listing {len(all_rfa_paths)} level archive headers...", file=sys.stderr, flush=True)
        rfa_listings = bridge.list_entries_multi(all_rfa_paths)

    # 2. If full validation mode ('errors' or 'all'), load base+mod cache ONCE and snapshot analyzer
    base_vfs: Optional[VFSIndex] = None
    base_analyzer: Optional[BF42Analyzer] = None
    ref_data: Optional[ReferenceData] = None
    if mode in ("errors", "all") and (game_dir or mod_root):
        print(f"PROGRESS 0/{total} Loading base/mod VFS ({active_mod})...", file=sys.stderr, flush=True)
        if mod_root:
            mod_stack = discover_mod_root_layers(mod_root, mod_name, fallback_game_dir=game_dir)
            active_mod = mod_stack["mod_name"]
            base_vfs = VFSIndex(
                base_dir_layers=mod_stack["base_dir_layers"],
                rfa_layers=mod_stack["rfa_layers"],
                rfa_bridge=bridge,
                cache_mgr=cache_mgr,
                game_dir=game_dir,
                mod_name=active_mod,
            )
        elif game_dir:
            rfa_layers = discover_game_archive_layers(game_dir, active_mod)
            base_vfs = VFSIndex(rfa_layers=rfa_layers, rfa_bridge=bridge, cache_mgr=cache_mgr, game_dir=game_dir, mod_name=active_mod)
        if base_vfs is not None:
            ref_data = ReferenceData()
            base_analyzer = BF42Analyzer(base_vfs, ref=ref_data, check_class_methods=check_class_methods)
            if base_vfs.base_files:
                base_analyzer.load_base_objects()

    # 3. Process levels in chunks of 12 so batched multi-RFA extraction is blazing fast AND gives smooth progress
    chunk_size = 12
    results: List[Dict[str, Any]] = []
    dep_graph: List[Dict[str, Any]] = []
    total_errors = 0
    total_warnings = 0
    levels_with_cross_deps = 0
    done_count = 0

    for start_idx in range(0, total, chunk_size):
        chunk = targets[start_idx:start_idx + chunk_size]

        # Collect winning .con/.inc (and .sm for full-mode COL validation) per .rfa across this chunk
        chunk_jobs: Dict[Path, List[str]] = defaultdict(list)
        chunk_sm_jobs: Dict[Path, List[str]] = defaultdict(list)
        chunk_winning_scripts: Dict[str, Dict[str, Tuple[Path, str, str]]] = {}  # lvl -> {rel: (rfa_path, orig_member, norm_member)}

        for lvl_name, rfas, disk_dir in chunk:
            if not rfas:
                continue
            winning: Dict[str, Tuple[Path, str, str]] = {}
            winning_sm: Dict[str, Tuple[Path, str]] = {}
            for rfa_p in rfas:
                rfa_str = str(rfa_p.resolve())
                for item in rfa_listings.get(rfa_str, []):
                    norm_m = item["norm"]
                    orig_m = item["path"]
                    rel = RE_LEVEL_RFA_PREFIX.sub("", norm_m)
                    if rel.endswith((".con", ".inc", ".rcm", ".ssc", ".rs")):
                        winning[rel] = (rfa_p, orig_m, norm_m)
                    elif mode != "deps" and rel.endswith(".sm"):
                        winning_sm[rel] = (rfa_p, norm_m)
            chunk_winning_scripts[lvl_name] = winning
            by_rfa: Dict[Path, Set[str]] = defaultdict(set)
            for rfa_p, _, norm_m in winning.values():
                by_rfa[rfa_p].add(norm_m)
            for rfa_p, members in by_rfa.items():
                chunk_jobs[rfa_p].extend(sorted(members))
            if winning_sm:
                sm_by_rfa: Dict[Path, Set[str]] = defaultdict(set)
                for rfa_p, norm_m in winning_sm.values():
                    sm_by_rfa[rfa_p].add(norm_m)
                for rfa_p, members in sm_by_rfa.items():
                    chunk_sm_jobs[rfa_p].extend(sorted(members))

        chunk_texts: Dict[str, Dict[str, str]] = bridge.read_files_multi_batch(chunk_jobs) if chunk_jobs else {}
        chunk_sm_cols: Dict[str, Dict[str, List[List[int]]]] = bridge.scan_sm_col_mats_multi(chunk_sm_jobs) if chunk_sm_jobs else {}

        for lvl_name, rfas, disk_dir in chunk:
            done_count += 1
            print(f"PROGRESS {done_count}/{total} {lvl_name}", file=sys.stderr, flush=True)

            diags_dicts: List[Dict[str, Any]] = []
            cross_dep_counts: Dict[str, int] = defaultdict(int)
            cross_dep_names: Dict[str, str] = {}

            if mode == "deps":
                if disk_dir is not None:
                    for root, _, files in os.walk(disk_dir):
                        for fname in files:
                            if not fname.lower().endswith((".con", ".inc")):
                                continue
                            fpath = Path(root) / fname
                            rel = fpath.relative_to(disk_dir).as_posix()
                            try:
                                txt = fpath.read_text(encoding="utf-8", errors="replace")
                            except OSError:
                                continue
                            for ln, ref_lvl, raw_p in _scan_text_cross_level_deps(txt, lvl_name):
                                rl_key = ref_lvl.lower()
                                cross_dep_counts[rl_key] += 1
                                cross_dep_names.setdefault(rl_key, ref_lvl)
                                inst = rl_key in installed_levels
                                is_vanilla_tex = _is_vanilla_texture_cross_dep(ref_lvl, raw_p)
                                status_txt = "vanilla BF1942 texture" if is_vanilla_tex else ("installed in mod" if inst else "NOT installed in mod!")
                                diags_dicts.append({
                                    "code": "CROSS_LEVEL_DEPENDENCY",
                                    "severity": "INFO" if is_vanilla_tex else "WARN",
                                    "file": f"[LEVEL]/{rel}",
                                    "line": ln,
                                    "message": f"Depends on level '{ref_lvl}' ({status_txt}): '{raw_p}'",
                                    "abs_path": str(fpath.resolve()),
                                    "target_level": ref_lvl,
                                    "target_installed": inst,
                                    "raw_path": raw_p,
                                })
                else:
                    winning = chunk_winning_scripts.get(lvl_name, {})
                    for rel, (rfa_p, orig_m, norm_m) in sorted(winning.items()):
                        rfa_str = str(rfa_p.resolve())
                        txt = chunk_texts.get(rfa_str, {}).get(norm_m, "")
                        if not txt:
                            continue
                        for ln, ref_lvl, raw_p in _scan_text_cross_level_deps(txt, lvl_name):
                            rl_key = ref_lvl.lower()
                            cross_dep_counts[rl_key] += 1
                            cross_dep_names.setdefault(rl_key, ref_lvl)
                            inst = rl_key in installed_levels
                            is_vanilla_tex = _is_vanilla_texture_cross_dep(ref_lvl, raw_p)
                            status_txt = "vanilla BF1942 texture" if is_vanilla_tex else ("installed in mod" if inst else "NOT installed in mod!")
                            diags_dicts.append({
                                "code": "CROSS_LEVEL_DEPENDENCY",
                                "severity": "INFO" if is_vanilla_tex else "WARN",
                                "file": f"[LEVEL:{rfa_p.name}]/{rel}",
                                "line": ln,
                                "message": f"Depends on level '{ref_lvl}' ({status_txt}): '{raw_p}'",
                                "rfa_path": rfa_str,
                                "rfa_member": orig_m,
                                "target_level": ref_lvl,
                                "target_installed": inst,
                                "raw_path": raw_p,
                            })
            else:
                # Full check ('errors' or 'all') reusing preloaded base VFS + base analyzer snapshot
                lvl_vfs = VFSIndex(
                    level_dir=disk_dir,
                    level_rfas=rfas,
                    rfa_bridge=bridge,
                    cache_mgr=cache_mgr,
                    preloaded_base=base_vfs,
                    preloaded_rfa_listings=rfa_listings if rfas else None,
                    preloaded_rfa_texts=chunk_texts if rfas else None,
                    preloaded_level_sm_cols=chunk_sm_cols if rfas else None,
                )
                if not lvl_vfs.level_name:
                    lvl_vfs.level_name = lvl_name
                lvl_analyzer = BF42Analyzer(lvl_vfs, ref=ref_data, check_class_methods=check_class_methods, base_snapshot=base_analyzer)
                if lvl_vfs.level_files:
                    lvl_analyzer.load_level()
                    lvl_analyzer.validate_references()

                for d in lvl_analyzer.diagnostics:
                    if d.code == "CROSS_LEVEL_DEPENDENCY":
                        m_ref = RE_CROSS_LEVEL_REF.search(d.message)
                        ref_lvl = m_ref.group(2) if m_ref else ""
                        if ref_lvl:
                            rl_key = ref_lvl.lower()
                            cross_dep_counts[rl_key] += 1
                            cross_dep_names.setdefault(rl_key, ref_lvl)
                    if mode == "errors" and d.severity != "ERROR" and not (d.code == "CROSS_LEVEL_DEPENDENCY" and d.severity != "INFO"):
                        continue
                    dd = d.to_dict()
                    if d.code == "CROSS_LEVEL_DEPENDENCY":
                        m_ref = RE_CROSS_LEVEL_REF.search(d.message)
                        if m_ref:
                            rl = m_ref.group(2)
                            dd["target_level"] = rl
                            dd["target_installed"] = rl.lower() in installed_levels
                    diags_dicts.append(dd)

            err_cnt = sum(1 for d in diags_dicts if d["severity"] == "ERROR")
            warn_cnt = sum(1 for d in diags_dicts if d["severity"] == "WARN")
            total_errors += err_cnt
            total_warnings += warn_cnt

            dep_entries = [
                {
                    "target": cross_dep_names[k],
                    "installed": k in installed_levels,
                    "count": cross_dep_counts[k],
                }
                for k in sorted(cross_dep_counts.keys())
            ]
            if dep_entries:
                levels_with_cross_deps += 1
                dep_graph.append({"level": lvl_name, "depends_on": dep_entries})

            if diags_dicts:
                results.append({
                    "level": lvl_name,
                    "archives": [p.name for p in rfas] if rfas else [str(disk_dir)],
                    "errors": err_cnt,
                    "warnings": warn_cnt,
                    "depends_on": dep_entries,
                    "diagnostics": diags_dicts,
                })

    cache_mgr.flush_file_cache()
    return {
        "ok": True,
        "audit_kind": "levels",
        "mod": active_mod,
        "source": source_label,
        "mode": mode,
        "total_levels": total,
        "levels_with_issues": len(results),
        "levels_with_cross_deps": levels_with_cross_deps,
        "total_errors": total_errors,
        "total_warnings": total_warnings,
        "installed_levels_count": len(installed_levels),
        "dependency_graph": dep_graph,
        "results": results,
    }


_MOD_OBJ_SUBCAT_LABELS = {
    "vehicles": "Vehicles",
    "handweapons": "HandWeapons",
    "effects": "Effects",
    "soldiers": "Soldiers",
    "stationary_weapons": "Stationary_Weapons",
    "buildings": "Buildings",
    "common": "Common",
    "items": "Items",
    "move_files": "Move_Files",
    "vegetation": "Vegetation",
}


def _categorize_mod_relpath(rel_path: str) -> str:
    """Group mod script paths into clean top-level audit sections (e.g. Objects/Vehicles, bf1942/game, AI)."""
    clean = re.sub(r"^\[[^\]]+\]/", "", rel_path).replace("\\", "/").lstrip("/")
    parts = [p for p in clean.split("/") if p]
    if not parts:
        return "Mod Root"
    low0 = parts[0].lower()
    if low0 == "objects" and len(parts) >= 2:
        sub = parts[1].lower()
        pretty_sub = _MOD_OBJ_SUBCAT_LABELS.get(sub, parts[1].title())
        return f"Objects/{pretty_sub}"
    if low0 == "bf1942" and len(parts) >= 2:
        return f"bf1942/{parts[1]}"
    if low0 == "ai":
        return "AI"
    if low0 in ("menu", "sound", "standardmesh", "treemesh", "animations"):
        return parts[0].title()
    if len(parts) == 1:
        return "Mod Manifest"
    return parts[0]


def run_audit_mod(
    bridge: RfaBridge,
    cache_mgr: LayerCacheManager,
    mode: str = "all",
    game_dir: Optional[Path] = None,
    mod_name: Optional[str] = None,
    mod_root: Optional[Path] = None,
    check_class_methods: bool = True,
    include_levels: bool = False,
) -> Dict[str, Any]:
    """
    Audit a mod's own Objects/, bf1942/game/, AI/ scripts and Init.con manifest (either packed
    under Mods/<Mod>/ or unpacked/hybrid via --mod-root) while resolving references against
    the full parent + vanilla BF1942 VFS cascade.
    When include_levels=True, also audits every unpacked and/or packed level belonging to the
    mod in the same pass (reusing the already-loaded base+mod VFS & analyzer snapshot).
    """
    base_dir_layers: List[Tuple[str, Path]] = []
    rfa_layers: List[Tuple[str, List[Path]]] = []
    target_layers: List[str] = []
    manifest_init_path: Optional[Path] = None
    manifest_mods_dir: Optional[Path] = None
    resolved_root: Optional[Path] = None
    source_label = ""
    active_mod = mod_name or "bf1942"

    if mod_root is not None:
        mod_stack = discover_mod_root_layers(mod_root, mod_name, fallback_game_dir=game_dir)
        active_mod = mod_stack["mod_name"]
        resolved_root = mod_stack["mod_root"]
        source_label = f"{resolved_root} (Unpacked Mod: {active_mod})"
        base_dir_layers.extend(mod_stack["base_dir_layers"])
        rfa_layers.extend(mod_stack["rfa_layers"])
        for lbl, _ in mod_stack["base_dir_layers"]:
            target_layers.append(lbl)
        for lbl, _ in mod_stack["rfa_layers"]:
            if lbl.startswith("MOD_HYBRID:"):
                target_layers.append(lbl)
        mods_sub = next((p for p in resolved_root.iterdir() if p.is_dir() and p.name.lower() == "mods"), None) if resolved_root.is_dir() else None
        if mods_sub:
            manifest_mods_dir = mods_sub
            mdir = next((p for p in mods_sub.iterdir() if p.is_dir() and p.name.lower() == active_mod.lower()), None)
            if mdir:
                manifest_init_path = next((p for p in mdir.iterdir() if p.is_file() and p.name.lower() == "init.con"), None)
    elif game_dir is not None:
        rfa_layers.extend(discover_game_archive_layers(game_dir, active_mod))
        if not rfa_layers:
            raise ValueError(f"No archives found for mod '{active_mod}' under {game_dir}.")
        source_label = f"{game_dir.resolve()} (Mod: {active_mod})"
        target_layers.append(rfa_layers[-1][0])
        mods_sub = next((p for p in game_dir.iterdir() if p.is_dir() and p.name.lower() == "mods"), None) if game_dir.is_dir() else None
        if mods_sub:
            manifest_mods_dir = mods_sub
            mdir = next((p for p in mods_sub.iterdir() if p.is_dir() and p.name.lower() == active_mod.lower()), None)
            if mdir:
                manifest_init_path = next((p for p in mdir.iterdir() if p.is_file() and p.name.lower() == "init.con"), None)
    else:
        raise ValueError("Provide --game-dir or --mod-root for audit-mod.")

    target_layer_set = set(target_layers)
    print(f"PROGRESS 0/3 Building VFS for '{active_mod}'...", file=sys.stderr, flush=True)
    vfs = VFSIndex(
        base_dir_layers=base_dir_layers,
        rfa_layers=rfa_layers,
        rfa_bridge=bridge,
        cache_mgr=cache_mgr,
        game_dir=game_dir,
        mod_name=active_mod,
    )

    ref_data = ReferenceData()
    analyzer = BF42Analyzer(vfs, ref=ref_data, check_class_methods=check_class_methods)

    # 1. Hydrate lower baseline layers (BF1942 / parent mods) from cache, collect target mod scripts (.con/.inc/.ssc/.rs)
    target_scripts: List[VFSEntry] = []
    target_aux_scripts: List[VFSEntry] = []
    lower_layers_templates: Set[str] = set()
    for rel, entry in sorted(vfs.base_files.items()):
        if _is_base_script_rel(rel):
            if entry.layer in target_layer_set:
                target_scripts.append(entry)
            else:
                if entry.source_kind == "rfa":
                    summary = vfs.cached_parsed.get((entry.layer, rel))
                    if summary is not None:
                        analyzer._hydrate_cached_summary(entry, summary)
                        continue
                analyzer._parse_entry(entry, follow_runs=False, record_syntax_warnings=False)
        elif entry.layer in target_layer_set and _is_base_aux_script_rel(rel):
            target_aux_scripts.append(entry)

    lower_layers_templates = set(analyzer.object_templates.keys())

    # 2. Batch-extract any winning target mod scripts (.con/.inc/.ssc/.rs) that live inside .rfa archives (1 subprocess call!)
    rfa_jobs: Dict[Path, List[str]] = defaultdict(list)
    rfa_uid_map: Dict[Tuple[str, str], str] = {}
    for entry in target_scripts + target_aux_scripts:
        if entry.source_kind == "rfa" and entry.rfa_path and entry.rfa_member:
            rfa_str = str(entry.rfa_path.resolve())
            norm_m = normalize_rfa_member(entry.rfa_member)
            rfa_jobs[entry.rfa_path].append(norm_m)
            rfa_uid_map[(rfa_str, norm_m)] = entry.unique_id()

    if rfa_jobs:
        print(f"PROGRESS 1/3 Extracting {sum(len(v) for v in rfa_jobs.values())} mod scripts...", file=sys.stderr, flush=True)
        extracted = bridge.read_files_multi_batch(rfa_jobs)
        for rfa_str, member_map in extracted.items():
            for norm_m, txt in member_map.items():
                uid = rfa_uid_map.get((rfa_str, norm_m))
                if uid:
                    vfs._rfa_text_cache[uid] = txt

    # 3. Parse every target mod .con/.inc script and validate target .ssc/.rs scripts
    total_scripts = len(target_scripts) + len(target_aux_scripts)
    print(f"PROGRESS 2/3 Analyzing {total_scripts} mod script(s)...", file=sys.stderr, flush=True)
    for idx, entry in enumerate(target_scripts, start=1):
        if idx == total_scripts or idx % 200 == 0:
            print(f"PROGRESS {idx}/{max(1, total_scripts)} {entry.rel_path}", file=sys.stderr, flush=True)
        analyzer._parse_entry(entry, follow_runs=False, record_syntax_warnings=True)
    for offset, entry in enumerate(target_aux_scripts, start=len(target_scripts) + 1):
        if offset == total_scripts or offset % 200 == 0:
            print(f"PROGRESS {offset}/{max(1, total_scripts)} {entry.rel_path}", file=sys.stderr, flush=True)
        if entry.suffix == ".ssc":
            analyzer.validate_ssc_entry(entry)
        elif entry.suffix == ".rs":
            analyzer.validate_rs_entry(entry)

    # 4. Validate Mod Manifest Init.con (missing parent mods in game.addModPath & BF2 contamination)
    manifest_diags: List[Diagnostic] = []
    if manifest_init_path and manifest_init_path.is_file():
        try:
            init_lines = manifest_init_path.read_text(encoding="utf-8", errors="replace").splitlines()
            init_abs = str(manifest_init_path.resolve())
            init_disp = f"[{target_layers[0]}]/Init.con"
            for ln, raw in enumerate(init_lines, start=1):
                st = raw.strip()
                if not st or RE_LINE_COMMENT.match(st):
                    continue
                for bf2_pat, bf2_msg in BF2_CONTAMINATION_RULES:
                    if bf2_pat.search(st):
                        manifest_diags.append(Diagnostic("BF2_CONTAMINATION", "ERROR", init_disp, ln, bf2_msg, init_abs))
                m_mp = re.match(r"^game\.(?:set)?addmodpath\s+(.+)$", st, re.IGNORECASE)
                if m_mp:
                    val = m_mp.group(1).strip().strip('"').replace("\\", "/").strip("/")
                    parts = [p for p in val.split("/") if p]
                    ref_mod = parts[1] if (len(parts) >= 2 and parts[0].lower() == "mods") else (parts[-1] if parts else "")
                    if ref_mod and ref_mod.lower() not in (active_mod.lower(), "bf1942"):
                        exists_local = bool(manifest_mods_dir and any(p.is_dir() and p.name.lower() == ref_mod.lower() for p in manifest_mods_dir.iterdir()))
                        exists_game = bool(
                            game_dir
                            and (game_dir / "Mods").is_dir()
                            and any(p.is_dir() and p.name.lower() == ref_mod.lower() for p in (game_dir / "Mods").iterdir())
                        )
                        if not exists_local and not exists_game:
                            manifest_diags.append(
                                Diagnostic(
                                    "MISSING_PARENT_MOD",
                                    "ERROR",
                                    init_disp,
                                    ln,
                                    f"game.addModPath references parent mod '{ref_mod}', which was not found under Mods/.",
                                    init_abs,
                                )
                            )
        except OSError:
            pass

    # 5. Validate all references & WAV sample-rate tiers originating strictly from target mod layers (no vanilla bleed-through)
    analyzer.validate_references(target_layers=tuple(target_layers))
    analyzer.validate_wav_sample_rates(in_level=False, target_layers=target_layer_set)

    target_prefixes = tuple(f"[{ly}" for ly in target_layers)
    all_diags: List[Diagnostic] = list(manifest_diags)
    for d in analyzer.diagnostics:
        if not d.file_path.startswith(target_prefixes):
            continue
        if mode == "errors" and d.severity != "ERROR":
            continue
        all_diags.append(d)

    # Collect vanilla/parent templates overridden by this mod (with exact mod & base file locations)
    vanilla_overrides: List[Dict[str, Any]] = []
    for k, rec in analyzer.object_templates.items():
        if k not in lower_layers_templates or not any(ly in target_layer_set for ly in rec.defined_layers):
            continue
        mod_blocks = [b for b in rec.blocks if b.layer in target_layer_set]
        base_blocks = [b for b in rec.blocks if b.layer not in target_layer_set]
        mod_blk = mod_blocks[-1] if mod_blocks else None
        base_blk = next((b for b in base_blocks if b.action == "create"), base_blocks[0] if base_blocks else None)
        vanilla_overrides.append({
            "name": rec.name,
            "type": rec.template_type or "",
            "action": mod_blk.action if mod_blk else "create",
            "mod_file": mod_blk.file_path if mod_blk else "",
            "mod_line": mod_blk.start_line if mod_blk else 1,
            "mod_abs_path": mod_blk.abs_path if mod_blk else "",
            "mod_rfa_path": mod_blk.rfa_path if mod_blk else "",
            "mod_rfa_member": mod_blk.rfa_member if mod_blk else "",
            "base_layer": base_blk.layer if base_blk else "VANILLA",
            "base_file": base_blk.file_path if base_blk else "",
            "base_line": base_blk.start_line if base_blk else 1,
            "base_abs_path": base_blk.abs_path if base_blk else "",
            "base_rfa_path": base_blk.rfa_path if base_blk else "",
            "base_rfa_member": base_blk.rfa_member if base_blk else "",
        })
    vanilla_overrides.sort(key=lambda x: str(x["name"]).lower())
    overrides_count = len(vanilla_overrides)

    # Group findings cleanly by top-level category (Objects/Vehicles, Objects/HandWeapons, bf1942/game, AI, etc.)
    grouped: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for d in all_diags:
        cat = _categorize_mod_relpath(d.file_path)
        grouped[cat].append(d.to_dict())

    results: List[Dict[str, Any]] = []
    total_errors = 0
    total_warnings = 0
    for cat in sorted(grouped.keys(), key=lambda s: s.lower()):
        dlist = grouped[cat]
        err_cnt = sum(1 for d in dlist if d["severity"] == "ERROR")
        warn_cnt = sum(1 for d in dlist if d["severity"] == "WARN")
        total_errors += err_cnt
        total_warnings += warn_cnt
        results.append({
            "level": cat,
            "archives": list(target_layers),
            "errors": err_cnt,
            "warnings": warn_cnt,
            "depends_on": [],
            "diagnostics": dlist,
        })

    # 6. Optional: also audit all levels belonging to this mod reusing the already-built VFS & analyzer snapshot!
    level_targets: List[Tuple[str, List[Path], Optional[Path]]] = []
    installed_levels: Set[str] = set()
    dep_graph: List[Dict[str, Any]] = []
    levels_with_cross_deps = 0

    if include_levels:
        seen_level_keys: Set[str] = set()
        if resolved_root is not None:
            bf_sub = next((p for p in resolved_root.iterdir() if p.is_dir() and p.name.lower() == "bf1942"), None)
            lvls_sub = next((p for p in bf_sub.iterdir() if p.is_dir() and p.name.lower() == "levels"), None) if bf_sub else None
            if lvls_sub and lvls_sub.is_dir():
                for child in sorted(lvls_sub.iterdir(), key=lambda p: p.name.lower()):
                    if _is_unpacked_level_dir(child):
                        key = child.name.lower()
                        seen_level_keys.add(key)
                        installed_levels.add(key)
                        level_targets.append((child.name, [], child.resolve()))
            # Also pick up any packed level .rfa inside a hybrid mod root (for maps not unpacked)
            if manifest_mods_dir is not None:
                grouped_local, inst_local = discover_mod_levels(resolved_root, active_mod)
                installed_levels.update(inst_local)
                for lvl_name, rfas in grouped_local:
                    if lvl_name.lower() not in seen_level_keys:
                        seen_level_keys.add(lvl_name.lower())
                        level_targets.append((lvl_name, rfas, None))
            if game_dir is not None:
                _, inst_game = discover_mod_levels(game_dir, active_mod)
                installed_levels.update(inst_game)
        elif game_dir is not None:
            grouped_mod, inst_mod = discover_mod_levels(game_dir, active_mod)
            installed_levels.update(inst_mod)
            for lvl_name, rfas in grouped_mod:
                level_targets.append((lvl_name, rfas, None))

        total_lvls = len(level_targets)
        all_lvl_rfas: List[Path] = []
        for _, rfas, _ in level_targets:
            all_lvl_rfas.extend(rfas)
        lvl_rfa_listings: Dict[str, List[Dict[str, Any]]] = {}
        if all_lvl_rfas:
            print(f"PROGRESS 0/{max(1, total_lvls)} Listing {len(all_lvl_rfas)} level archive headers...", file=sys.stderr, flush=True)
            lvl_rfa_listings = bridge.list_entries_multi(all_lvl_rfas)

        chunk_size = 12
        done_lvls = 0
        for start_idx in range(0, total_lvls, chunk_size):
            chunk = level_targets[start_idx:start_idx + chunk_size]
            chunk_jobs: Dict[Path, List[str]] = defaultdict(list)
            chunk_sm_jobs: Dict[Path, List[str]] = defaultdict(list)
            chunk_wav_jobs: Dict[Path, List[str]] = defaultdict(list)
            for lvl_name, rfas, _ in chunk:
                if not rfas:
                    continue
                winning: Dict[str, Tuple[Path, str]] = {}
                winning_sm: Dict[str, Tuple[Path, str]] = {}
                winning_wav: Dict[str, Tuple[Path, str]] = {}
                for rfa_p in rfas:
                    rfa_str = str(rfa_p.resolve())
                    for item in lvl_rfa_listings.get(rfa_str, []):
                        norm_m = item["norm"]
                        rel = RE_LEVEL_RFA_PREFIX.sub("", norm_m)
                        if rel.endswith((".con", ".inc", ".rcm", ".ssc", ".rs")):
                            winning[rel] = (rfa_p, norm_m)
                        elif rel.endswith(".sm"):
                            winning_sm[rel] = (rfa_p, norm_m)
                        elif rel.endswith(".wav") and _wav_folder_expected_rate(rel) is not None:
                            winning_wav[rel] = (rfa_p, norm_m)
                by_rfa: Dict[Path, Set[str]] = defaultdict(set)
                for rfa_p, norm_m in winning.values():
                    by_rfa[rfa_p].add(norm_m)
                for rfa_p, members in by_rfa.items():
                    chunk_jobs[rfa_p].extend(sorted(members))
                if winning_sm:
                    sm_by_rfa: Dict[Path, Set[str]] = defaultdict(set)
                    for rfa_p, norm_m in winning_sm.values():
                        sm_by_rfa[rfa_p].add(norm_m)
                    for rfa_p, members in sm_by_rfa.items():
                        chunk_sm_jobs[rfa_p].extend(sorted(members))
                if winning_wav:
                    wav_by_rfa: Dict[Path, Set[str]] = defaultdict(set)
                    for rfa_p, norm_m in winning_wav.values():
                        wav_by_rfa[rfa_p].add(norm_m)
                    for rfa_p, members in wav_by_rfa.items():
                        chunk_wav_jobs[rfa_p].extend(sorted(members))

            chunk_texts: Dict[str, Dict[str, str]] = bridge.read_files_multi_batch(chunk_jobs) if chunk_jobs else {}
            chunk_sm_cols: Dict[str, Dict[str, List[List[int]]]] = bridge.scan_sm_col_mats_multi(chunk_sm_jobs) if chunk_sm_jobs else {}
            chunk_wav_rates: Dict[str, Dict[str, int]] = bridge.scan_wav_sample_rates_multi(chunk_wav_jobs) if chunk_wav_jobs else {}

            for lvl_name, rfas, disk_dir in chunk:
                done_lvls += 1
                print(f"PROGRESS {done_lvls}/{max(1, total_lvls)} Level: {lvl_name}", file=sys.stderr, flush=True)
                lvl_vfs = VFSIndex(
                    level_dir=disk_dir,
                    level_rfas=rfas,
                    rfa_bridge=bridge,
                    cache_mgr=cache_mgr,
                    preloaded_base=vfs,
                    preloaded_rfa_listings=lvl_rfa_listings if rfas else None,
                    preloaded_rfa_texts=chunk_texts if rfas else None,
                    preloaded_level_sm_cols=chunk_sm_cols if rfas else None,
                    preloaded_level_wav_rates=chunk_wav_rates if rfas else None,
                )
                if not lvl_vfs.level_name:
                    lvl_vfs.level_name = lvl_name
                lvl_analyzer = BF42Analyzer(lvl_vfs, ref=ref_data, check_class_methods=check_class_methods, base_snapshot=analyzer)
                if lvl_vfs.level_files:
                    lvl_analyzer.load_level()
                    lvl_analyzer.validate_references()

                diags_dicts: List[Dict[str, Any]] = []
                cross_dep_counts: Dict[str, int] = defaultdict(int)
                cross_dep_names: Dict[str, str] = {}
                for d in lvl_analyzer.diagnostics:
                    if d.code == "CROSS_LEVEL_DEPENDENCY":
                        m_ref = RE_CROSS_LEVEL_REF.search(d.message)
                        ref_lvl = m_ref.group(2) if m_ref else ""
                        if ref_lvl:
                            rl_key = ref_lvl.lower()
                            cross_dep_counts[rl_key] += 1
                            cross_dep_names.setdefault(rl_key, ref_lvl)
                    if mode == "errors" and d.severity != "ERROR" and not (d.code == "CROSS_LEVEL_DEPENDENCY" and d.severity != "INFO"):
                        continue
                    dd = d.to_dict()
                    if d.code == "CROSS_LEVEL_DEPENDENCY":
                        m_ref = RE_CROSS_LEVEL_REF.search(d.message)
                        if m_ref:
                            rl = m_ref.group(2)
                            dd["target_level"] = rl
                            dd["target_installed"] = rl.lower() in installed_levels
                    diags_dicts.append(dd)

                dep_entries = [
                    {
                        "target": cross_dep_names[k],
                        "installed": k in installed_levels,
                        "count": cross_dep_counts[k],
                    }
                    for k in sorted(cross_dep_counts.keys())
                ]
                if dep_entries:
                    levels_with_cross_deps += 1
                    dep_graph.append({"level": lvl_name, "depends_on": dep_entries})

                if diags_dicts:
                    err_cnt = sum(1 for d in diags_dicts if d["severity"] == "ERROR")
                    warn_cnt = sum(1 for d in diags_dicts if d["severity"] == "WARN")
                    total_errors += err_cnt
                    total_warnings += warn_cnt
                    results.append({
                        "level": f"Level: {lvl_name}",
                        "archives": [p.name for p in rfas] if rfas else [str(disk_dir)],
                        "errors": err_cnt,
                        "warnings": warn_cnt,
                        "depends_on": dep_entries,
                        "diagnostics": diags_dicts,
                    })

    total_infos = sum(
        1
        for r in results
        for d in r.get("diagnostics", [])
        if str(d.get("severity", "")).upper() not in ("ERROR", "WARN")
    )
    cache_mgr.flush_file_cache()
    return {
        "ok": True,
        "audit_kind": "full-mod" if include_levels else "mod",
        "mod": active_mod,
        "source": source_label,
        "mode": mode,
        "scripts_scanned": total_scripts,
        "overrides_count": overrides_count,
        "vanilla_overrides": vanilla_overrides,
        "total_levels": len(level_targets) if include_levels else total_scripts,
        "levels_with_issues": len(results),
        "levels_with_cross_deps": levels_with_cross_deps,
        "total_errors": total_errors,
        "total_warnings": total_warnings,
        "total_infos": total_infos,
        "dependency_graph": dep_graph,
        "results": results,
    }


def _classify_usage_role(stripped_line: str, target_low: str) -> str:
    low = stripped_line.lower()
    if re.match(r"^(?:objecttemplate|geometrytemplate|lodselectortemplate|aitemplate|networkableinfo)\.create\b", low):
        return "create"
    if re.match(r"^(?:objecttemplate|geometrytemplate)\.(?:set)?active\b", low):
        return "active"
    if re.match(r"^object\.create\b", low) or re.match(r"^objecttemplate\.setobjecttemplate\b", low):
        return "spawn"
    if re.match(
        r"^(?:objecttemplate\.(?:addtemplate|geometry|(?:set)?projectiletemplate|addarmoreffect|aitemplate|lodselector|(?:set)?visiblebarreltemplate|(?:set)?startoneffects|template)|game\.set(?:kit|teamskin))\b",
        low,
    ):
        return "child"
    return "reference"


def _scan_con_text_for_template(
    text: str,
    tok_re: re.Pattern,
    target_low: str,
    disp: str,
    layer: str,
    abs_path: str = "",
    rfa_path: str = "",
    rfa_member: str = "",
) -> List[Dict[str, Any]]:
    hits: List[Dict[str, Any]] = []
    if target_low not in text.lower():
        return hits
    in_block = False
    for line_no, raw in enumerate(text.splitlines(), start=1):
        s = raw.strip()
        if not s:
            continue
        if in_block:
            if RE_END_REM.match(s):
                in_block = False
            continue
        if RE_BEGIN_REM.match(s):
            in_block = True
            continue
        if RE_LINE_COMMENT.match(s):
            continue
        if not tok_re.search(s):
            continue
        hits.append({
            "file": disp,
            "line": line_no,
            "role": _classify_usage_role(s, target_low),
            "snippet": s if len(s) <= 120 else (s[:117] + "..."),
            "abs_path": abs_path,
            "rfa_path": rfa_path,
            "rfa_member": rfa_member,
            "layer": layer,
        })
    return hits


def run_find_template_usages(
    bridge: RfaBridge,
    template_name: str,
    game_dir: Optional[Path] = None,
    mod_name: Optional[str] = None,
    mod_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """Find all active (.con/.inc) usages of a template across the mod AND every level (unpacked & packed .rfa)."""
    tpl = template_name.strip()
    if not tpl:
        raise ValueError("Template name must not be empty.")
    target_low = tpl.lower()
    tok_re = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(tpl)}(?![A-Za-z0-9_])", re.IGNORECASE)

    resolved_root: Optional[Path] = None
    manifest_mods_dir: Optional[Path] = None
    active_mod = mod_name or "bf1942"
    mod_hits: List[Dict[str, Any]] = []
    level_targets: List[Tuple[str, List[Path], Optional[Path]]] = []
    seen_levels: Set[str] = set()

    if mod_root is not None:
        stack = discover_mod_root_layers(mod_root, mod_name, fallback_game_dir=game_dir)
        resolved_root = stack["mod_root"]
        active_mod = stack["mod_name"]
        manifest_mods_dir = stack.get("manifest_mods_dir")

        # 1a. Scan unpacked mod scripts (objects/, bf1942/game/, animations/)
        for root_sub in ("objects", "animations"):
            sub_dir = next((p for p in resolved_root.iterdir() if p.is_dir() and p.name.lower() == root_sub), None)
            if not sub_dir:
                continue
            for dp, _, fns in os.walk(sub_dir):
                for fn in sorted(fns):
                    if not fn.lower().endswith((".con", ".inc")):
                        continue
                    fp = Path(dp) / fn
                    try:
                        txt = fp.read_text(encoding="latin-1", errors="ignore")
                    except OSError:
                        continue
                    rel = fp.relative_to(resolved_root).as_posix()
                    mod_hits.extend(_scan_con_text_for_template(txt, tok_re, target_low, f"[{active_mod.upper()}]/{rel}", active_mod.upper(), abs_path=str(fp.resolve())))
        bf_sub = next((p for p in resolved_root.iterdir() if p.is_dir() and p.name.lower() == "bf1942"), None)
        game_sub = next((p for p in bf_sub.iterdir() if p.is_dir() and p.name.lower() == "game"), None) if bf_sub else None
        if game_sub:
            for dp, _, fns in os.walk(game_sub):
                for fn in sorted(fns):
                    if not fn.lower().endswith((".con", ".inc")):
                        continue
                    fp = Path(dp) / fn
                    try:
                        txt = fp.read_text(encoding="latin-1", errors="ignore")
                    except OSError:
                        continue
                    rel = fp.relative_to(resolved_root).as_posix()
                    mod_hits.extend(_scan_con_text_for_template(txt, tok_re, target_low, f"[{active_mod.upper()}]/{rel}", active_mod.upper(), abs_path=str(fp.resolve())))

        # 1b. Collect unpacked levels in mod_root
        lvls_sub = next((p for p in bf_sub.iterdir() if p.is_dir() and p.name.lower() == "levels"), None) if bf_sub else None
        if lvls_sub and lvls_sub.is_dir():
            for child in sorted(lvls_sub.iterdir(), key=lambda p: p.name.lower()):
                if _is_unpacked_level_dir(child):
                    seen_levels.add(child.name.lower())
                    level_targets.append((child.name, [], child.resolve()))
        if manifest_mods_dir is not None:
            grouped_local, _ = discover_mod_levels(resolved_root, active_mod)
            for lvl_name, rfas in grouped_local:
                if lvl_name.lower() not in seen_levels:
                    seen_levels.add(lvl_name.lower())
                    level_targets.append((lvl_name, rfas, None))
    elif game_dir is not None:
        # Packed installed mod: scan Objects/Game/Animations .rfa archives of the active mod
        layers = discover_game_archive_layers(game_dir, active_mod)
        mod_rfas: List[Path] = []
        for lbl, rfa_list in layers:
            if lbl.upper() == active_mod.upper() or (active_mod.lower() == "bf1942" and lbl.upper() == "VANILLA"):
                for rp in rfa_list:
                    bn = rp.name.lower()
                    if bn.startswith(("objects", "game", "animations")):
                        mod_rfas.append(rp)
        if mod_rfas:
            listings = bridge.list_entries_multi(mod_rfas)
            winning_mod: Dict[str, Tuple[Path, str]] = {}
            for rp in mod_rfas:
                for item in listings.get(str(rp.resolve()), []):
                    nm = item["norm"]
                    if nm.endswith((".con", ".inc")):
                        winning_mod[nm] = (rp, item.get("path") or nm)
            jobs: Dict[Path, List[str]] = defaultdict(list)
            orig_lookup: Dict[Tuple[str, str], str] = {}
            for nm, (rp, orig) in sorted(winning_mod.items()):
                jobs[rp].append(nm)
                orig_lookup[(str(rp.resolve()), nm)] = orig
            extracted = bridge.read_files_multi_batch(jobs) if jobs else {}
            for rp_str, fmap in extracted.items():
                rp_name = Path(rp_str).name
                for nm, txt in sorted(fmap.items()):
                    orig = orig_lookup.get((rp_str, nm), nm)
                    mod_hits.extend(_scan_con_text_for_template(
                        txt, tok_re, target_low,
                        f"[{active_mod.upper()}:{rp_name}]/{orig}", active_mod.upper(),
                        rfa_path=rp_str, rfa_member=orig,
                    ))
        grouped_mod, _ = discover_mod_levels(game_dir, active_mod)
        for lvl_name, rfas in grouped_mod:
            seen_levels.add(lvl_name.lower())
            level_targets.append((lvl_name, rfas, None))

    # 2. Scan ALL levels (unpacked disk + batched packed .rfa)
    level_hits_out: List[Dict[str, Any]] = []
    packed_rfas: List[Path] = []
    for _, rfas, _ in level_targets:
        packed_rfas.extend(rfas)
    rfa_listings = bridge.list_entries_multi(packed_rfas) if packed_rfas else {}

    # Batch extract all .con/.inc from packed levels in chunks of 15
    chunk_size = 15
    for start in range(0, len(level_targets), chunk_size):
        chunk = level_targets[start:start + chunk_size]
        chunk_jobs: Dict[Path, List[str]] = defaultdict(list)
        chunk_winning: Dict[str, Dict[str, Tuple[Path, str, str]]] = {}
        for lvl_name, rfas, _ in chunk:
            if not rfas:
                continue
            win: Dict[str, Tuple[Path, str, str]] = {}
            for rp in rfas:
                for item in rfa_listings.get(str(rp.resolve()), []):
                    nm = item["norm"]
                    rel = RE_LEVEL_RFA_PREFIX.sub("", nm)
                    if rel.endswith((".con", ".inc")):
                        win[rel] = (rp, nm, item.get("path") or nm)
            chunk_winning[lvl_name] = win
            by_rfa: Dict[Path, Set[str]] = defaultdict(set)
            for rp, nm, _ in win.values():
                by_rfa[rp].add(nm)
            for rp, mems in by_rfa.items():
                chunk_jobs[rp].extend(sorted(mems))
        chunk_texts = bridge.read_files_multi_batch(chunk_jobs) if chunk_jobs else {}

        for lvl_name, rfas, disk_dir in chunk:
            l_hits: List[Dict[str, Any]] = []
            if disk_dir is not None and disk_dir.is_dir():
                for dp, _, fns in os.walk(disk_dir):
                    for fn in sorted(fns):
                        if not fn.lower().endswith((".con", ".inc")):
                            continue
                        fp = Path(dp) / fn
                        try:
                            txt = fp.read_text(encoding="latin-1", errors="ignore")
                        except OSError:
                            continue
                        rel = fp.relative_to(disk_dir).as_posix()
                        l_hits.extend(_scan_con_text_for_template(
                            txt, tok_re, target_low,
                            f"[LEVEL:{lvl_name}]/{rel}", "LEVEL",
                            abs_path=str(fp.resolve()),
                        ))
            elif lvl_name in chunk_winning:
                for rel, (rp, nm, orig) in sorted(chunk_winning[lvl_name].items()):
                    rp_str = str(rp.resolve())
                    txt = chunk_texts.get(rp_str, {}).get(nm, "")
                    if not txt:
                        continue
                    l_hits.extend(_scan_con_text_for_template(
                        txt, tok_re, target_low,
                        f"[LEVEL:{lvl_name}]/{rel}", "LEVEL",
                        rfa_path=rp_str, rfa_member=orig,
                    ))
            if l_hits:
                level_hits_out.append({
                    "level": lvl_name,
                    "count": len(l_hits),
                    "hits": l_hits,
                })

    total_hits = len(mod_hits) + sum(x["count"] for x in level_hits_out)
    return {
        "ok": True,
        "template": tpl,
        "mod": active_mod,
        "levels_scanned": len(level_targets),
        "levels_matched": len(level_hits_out),
        "total_hits": total_hits,
        "mod_hits": mod_hits,
        "level_hits": level_hits_out,
    }


# --- Schema Extractor ---

def infer_arg_type(token: str) -> str:
    if RE_VEC3.match(token):
        return "<vec3>"
    if RE_VEC2.match(token):
        return "<vec2>"
    if RE_INT.match(token):
        return "<int>"
    if RE_FLOAT.match(token):
        return "<float>"
    if token.startswith("c_"):
        return "<const>"
    if token.startswith("CRD_"):
        return "<crd>"
    if "|" in token:
        return "<curve>"
    return "<string>"


def extract_schema(vfs: VFSIndex) -> Dict[str, object]:
    """Scans all winning .con/.inc files (disk & .rfa) to produce a command & constants dictionary."""
    commands: Dict[str, Dict[str, Any]] = {}
    constants: Set[str] = set()

    all_entries: List[VFSEntry] = [
        e for e in vfs.base_files.values() if e.suffix in (".con", ".inc")
    ] + [
        e for e in vfs.level_files.values() if e.suffix in (".con", ".inc")
    ]

    for vfs_entry in all_entries:
        in_block_comment = False
        try:
            lines = vfs.read_entry_text(vfs_entry).splitlines()
        except (OSError, RfaBridgeError):
            continue

        for raw_line in lines:
            stripped = raw_line.strip()
            if in_block_comment:
                if RE_END_REM.match(stripped):
                    in_block_comment = False
                continue
            if not stripped or RE_LINE_COMMENT.match(stripped):
                continue
            if RE_BEGIN_REM.match(stripped):
                in_block_comment = True
                continue

            for c_match in RE_CONST_C.findall(stripped):
                constants.add(c_match)

            stmt_text = RE_RETURN_BIND.sub("", stripped)
            m_stmt = RE_STATEMENT.match(stmt_text)
            if not m_stmt:
                if record_syntax_warnings:
                    tok0 = stmt_text.split(None, 1)[0].lower() if stmt_text else ""
                    is_dotted_cmd = bool(re.match(r"^[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+$", tok0))
                    if tok0 and not is_dotted_cmd and tok0 not in CON_DOTLESS_KEYWORDS and not tok0.startswith(("v_", "c_", "pb_")):
                        preview = stripped if len(stripped) <= 72 else (stripped[:69] + "...")
                        if tok0.startswith("rem") and len(tok0) > 3:
                            msg = (
                                f"Missing space after 'rem' in '{preview}' — Refractor 1 splits tokens on whitespace, "
                                "so 'rem...' without a space is rejected as 'Unknown object or method!'."
                            )
                        else:
                            msg = (
                                f"Unrecognized statement '{preview}' — expected 'Class.method' or a keyword/'rem ' comment "
                                "(BF1942_r.exe logs 'Unknown object or method!')."
                            )
                        self.diagnostics.append(
                            Diagnostic("UNKNOWN_CON_STATEMENT", "INFO", disp, line_no, msg, abs_str, rfa_str, rfa_mem)
                        )
                continue

            full_cmd = f"{m_stmt.group(1)}.{m_stmt.group(2)}"
            cmd_key = full_cmd.lower()
            args_str = (m_stmt.group(3) or "").strip()
            sig = " ".join(infer_arg_type(tok) for tok in args_str.split()) if args_str else ""

            if cmd_key not in commands:
                commands[cmd_key] = {"command": full_cmd, "count": 0, "signatures": set(), "examples": []}
            entry = commands[cmd_key]
            entry["count"] = int(entry["count"]) + 1
            entry["signatures"].add(sig)
            if len(entry["examples"]) < 3 and stripped not in entry["examples"]:
                entry["examples"].append(stripped)

    serialized_commands = {
        entry["command"]: {
            "count": entry["count"],
            "signatures": sorted(entry["signatures"]),
            "examples": entry["examples"],
        }
        for _, entry in sorted(commands.items(), key=lambda kv: kv[1]["command"].lower())
    }

    return {
        "engine": "Battlefield 1942 (Refractor 1)",
        "total_commands": len(serialized_commands),
        "total_constants": len(constants),
        "constants": sorted(constants),
        "commands": serialized_commands,
    }


# --- CLI Entrypoint ---

def main() -> int:
    parser = argparse.ArgumentParser(
        description="BF1942 (Refractor 1) Static Validator, Layered .rfa VFS Engine, Dependency Tracer & Bundler."
    )
    parser.add_argument("--game-dir", type=Path, default=None, help="BF1942 install root containing Mods/bf1942/Archives/*.rfa.")
    parser.add_argument("--mod", type=str, default=None, help="Active mod folder name under Mods/ (e.g., interstate, XPack1).")
    parser.add_argument("--level-name", type=str, default=None, help="Packed level name to load from --game-dir (e.g., aberdeen, Battleaxe).")
    parser.add_argument("--rfa", type=Path, action="append", default=[], help="Explicit .rfa archive(s) to load as base or level layer.")
    parser.add_argument("--level-rfa", type=Path, action="append", default=[], help="Packed level .rfa archive(s) (e.g., aberdeen.rfa, aberdeen_003.rfa).")
    parser.add_argument("--base", type=Path, action="append", default=[], help="Unpacked base/mod directory containing objects/, standardmesh/, etc.")
    parser.add_argument("--mod-root", type=Path, default=None, help="Unpacked/hybrid BF1942 mod dev root (e.g., GCMod src/ or ApacheThunder BFHeroes/) layered over vanilla .rfa archives.")
    parser.add_argument("--use-local-paths", action="store_true", help="Auto-load 'BF1942-Game-Install' (or fallback 'bf-dev') from gitignored local-paths.json.")
    parser.add_argument("--level", type=Path, default=None, help="Path to unpacked level directory.")
    parser.add_argument("--file", type=Path, action="append", default=[], help="Standalone .con/.inc file(s) to check.")
    parser.add_argument("--rfa-member", action="append", default=[], help="Packed .rfa script member(s) to check, formatted as '<rfa_path>::<member_path>'.")
    parser.add_argument("--readout-dir", type=Path, default=None, help="Path to external BF1942-Extraction-Readout-Scripts directory.")
    parser.add_argument("--rfa-python", type=str, default=None, help="Python interpreter with python-lzo for .rfa subprocesses.")
    parser.add_argument("--cache-dir", type=Path, default=None, help="Directory for per-layer .rfa symbol caches (default: <repo>/.cache).")
    parser.add_argument("--no-cache", action="store_true", help="Disable reading/writing the .rfa symbol cache.")
    parser.add_argument("--no-class-method-check", action="store_false", dest="check_class_methods", default=True, help="Disable unknown-command warnings for non-template BF1942 classes.")

    subparsers = parser.add_subparsers(dest="command", required=True)

    p_check = subparsers.add_parser("check", help="Validate scripts, detect orphans, overrides, BF2 contamination, and broken references.")
    p_check.add_argument("--json", action="store_true", dest="as_json", help="Emit machine-readable JSON output.")
    p_check.add_argument("--include-symbols", action="store_true", help="Include compact VFS symbol & script lookup tables in --json output.")

    p_symbols = subparsers.add_parser("symbols", help="Export compact VFS symbol & script lookup JSON for editor Go-to-Definition and completion.")
    p_symbols.add_argument("--json", action="store_true", dest="as_json", default=True, help="Emit JSON output (always JSON).")

    p_probe = subparsers.add_parser("probe-rfa", help="Test whether the external RFA reader and python-lzo are working.")
    p_probe.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_trace = subparsers.add_parser("trace", help="Print the full dependency tree for a specific ObjectTemplate.")
    p_trace.add_argument("template", help="Template name (case-insensitive), e.g., Ju88A or Willy.")
    p_trace.add_argument("--json", action="store_true", dest="as_json", help="Emit machine-readable JSON output.")

    p_bundle = subparsers.add_parser("bundle", help="Export a self-contained context bundle for a template.")
    p_bundle.add_argument("template", help="Template name (case-insensitive).")
    p_bundle.add_argument("-o", "--output", type=str, default=None, help="Output file path (.con or .txt), or '-' / omit to print to stdout.")

    p_schema = subparsers.add_parser("schema", help="Extract verified BF1942 command dictionary JSON.")
    p_schema.add_argument("-o", "--output", type=Path, default=Path("bf1942_schema.json"), help="Output JSON path.")

    p_rfa_list = subparsers.add_parser("rfa-list", help="List internal entries of a .rfa archive (header-only, zero decompression).")
    p_rfa_list.add_argument("archive", type=Path, help="Path to .rfa file.")
    p_rfa_list.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_rfa_stack = subparsers.add_parser("rfa-stack", help="List merged VFS entries across an ordered .rfa + _00x.rfa archive stack (header-only).")
    p_rfa_stack.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_rfa_read = subparsers.add_parser("rfa-read", help="Extract a single file from a .rfa archive directly to stdout.")
    p_rfa_read.add_argument("archive", type=Path, help="Path to .rfa file.")
    p_rfa_read.add_argument("internal_path", help="Internal relative path inside the .rfa archive.")
    p_rfa_read.add_argument("--base64", action="store_true", dest="as_base64", help="Emit raw binary member as base64.")

    p_rfa_read_batch = subparsers.add_parser("rfa-read-batch", help="Extract multiple text files from a .rfa archive in a single JSON payload.")
    p_rfa_read_batch.add_argument("archive", type=Path, help="Path to .rfa file.")
    p_rfa_read_batch.add_argument("--prefix", type=str, default="", help="Optional case-insensitive path prefix filter (e.g. bf1942/game/).")
    p_rfa_read_batch.add_argument("--ext", type=str, action="append", default=[], help="Optional extension filter(s) (e.g. .con).")

    p_rfa_diff = subparsers.add_parser("rfa-diff", help="Byte-hash an unpacked directory against a base .rfa (+ _00x.rfa) stack for delta patching.")
    p_rfa_diff.add_argument("source_dir", type=Path, help="Unpacked directory on disk.")
    p_rfa_diff.add_argument("--base-rfa", type=Path, action="append", required=True, help="Base .rfa and existing _00x.rfa patch archive(s) (repeatable).")
    p_rfa_diff.add_argument("--prefix", type=str, default="", help="Internal VFS prefix (e.g. bf1942/levels/MyMap or Objects).")
    p_rfa_diff.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_rfa_pack = subparsers.add_parser("rfa-pack", help="Pack an unpacked directory (or delta diff against base .rfa stack) into a LZO .rfa archive.")
    p_rfa_pack.add_argument("source_dir", type=Path, help="Unpacked directory to pack.")
    p_rfa_pack.add_argument("-o", "--output", type=Path, required=True, help="Output .rfa archive path.")
    p_rfa_pack.add_argument("--prefix", type=str, default="", help="Internal VFS prefix (e.g. bf1942/levels/MyMap).")
    p_rfa_pack.add_argument("--base-rfa", type=Path, action="append", default=[], help="Optional base .rfa (+ _00x.rfa) stack to pack ONLY added/modified delta files.")
    p_rfa_pack.add_argument("--uncompressed", action="store_true", help="Write uncompressed .rfa instead of LZO-compressed.")
    p_rfa_pack.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_mod_xml = subparsers.add_parser("mod-compile-xml", help="Compile lexiconAll.xml -> lexiconAll.dat and Menu/*.meme.xml -> binary MemeFile(s) via Readout Scripts.")
    p_mod_xml.add_argument("mod_dir", type=Path, help="Unpacked/hybrid mod root (e.g. repo root or src/).")
    p_mod_xml.add_argument("--mod-name", type=str, default=None, help="Optional mod folder name under Mods/ (auto-detected if omitted).")
    p_mod_xml.add_argument("--all", action="store_true", dest="compile_all", help="Force recompile all XML targets (default: only changed files based on mtime).")
    p_mod_xml.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_mod_pack = subparsers.add_parser("mod-pack", help="Plan or pack an unpacked/hybrid BF1942 mod into a release folder (atomically, without rmtree-ing existing files).")
    p_mod_pack.add_argument("mod_dir", type=Path, help="Unpacked/hybrid mod root (e.g. repo root or src/).")
    p_mod_pack.add_argument("-o", "--output", type=Path, default=None, help="Destination mod directory (e.g. build/MyMod or <GameDir>/Mods/MyMod). Required unless --plan is set.")
    p_mod_pack.add_argument("--mod-name", type=str, default=None, help="Optional mod folder name under Mods/ (auto-detected if omitted).")
    p_mod_pack.add_argument("--plan", action="store_true", help="Dry-run: inspect and report archives, levels, hybrid .rfa files, and XML targets without writing.")
    p_mod_pack.add_argument("--only", type=str, action="append", default=[], help="Pack only specific archive key(s) (e.g. objects, menu, bf1942/game, bf1942/levels/MyMap).")
    p_mod_pack.add_argument("--no-levels", action="store_true", help="Skip packing bf1942/levels/* archives (pack core mod archives only).")
    p_mod_pack.add_argument("--no-manifest", action="store_true", help="Skip copying loose manifest files from Mods/<ModName>/.")
    p_mod_pack.add_argument("--no-hybrid-rfas", action="store_true", help="Skip copying untouched pre-packed .rfa files from Mods/<ModName>/Archives/.")
    p_mod_pack.add_argument("--skip-xml", action="store_true", help="Skip compiling lexiconAll.xml and Menu/*.meme.xml before packing.")
    p_mod_pack.add_argument("--force-xml", action="store_true", help="Force recompile all XMLs before packing (instead of changed-only).")
    p_mod_pack.add_argument("--uncompressed", action="store_true", help="Write uncompressed .rfa archives instead of LZO-compressed.")
    p_mod_pack.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_vfs_res = subparsers.add_parser("vfs-resolve", help="Show which exact .rfa or disk layer wins for a relative path.")
    p_vfs_res.add_argument("rel_path", help="Relative BF1942 path (e.g., Objects/Vehicles/Land/Willy/Objects.con or Init.con).")
    p_vfs_res.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_mods = subparsers.add_parser("list-mods", help="List installed mods under --game-dir/Mods (reads Init.con metadata & addModPath cascade).")
    p_mods.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_audit = subparsers.add_parser("audit-levels", help="Audit all or selected levels in a mod's levels/ folder, --levels-dir, --level, or --level-rfa.")
    p_audit.add_argument("--mode", choices=["deps", "errors", "all"], default="deps", help="Audit mode: 'deps' (fast cross-level scan), 'errors' (errors + cross-deps), or 'all'.")
    p_audit.add_argument("--levels-dir", type=Path, default=None, help="Optional unpacked levels directory containing level subfolders (instead of packed mod levels).")
    p_audit.add_argument("--only-level", type=str, action="append", default=[], help="Audit only the specified level name(s) (repeatable, case-insensitive).")
    p_audit.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_audit_mod = subparsers.add_parser("audit-mod", help="Audit a mod's own Objects/, bf1942/game/, AI/ scripts and Init.con manifest (packed or --mod-root), optionally including all mod levels.")
    p_audit_mod.add_argument("--mode", choices=["errors", "all"], default="all", help="Audit mode: 'errors' (errors only) or 'all' (errors + warnings).")
    p_audit_mod.add_argument("--include-levels", action="store_true", help="Also audit all unpacked/packed levels belonging to this mod in the same pass.")
    p_audit_mod.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    p_usages = subparsers.add_parser("find-usages", help="Find all active usages of a template across the mod and every level (unpacked or packed .rfa).")
    p_usages.add_argument("template", help="ObjectTemplate / GeometryTemplate name to search (case-insensitive exact token).")
    p_usages.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON output.")

    args = parser.parse_args()
    bridge = RfaBridge(readout_dir=args.readout_dir, python_exe=args.rfa_python)

    # Fast standalone .rfa subcommands (don't require full VFS build)
    if args.command == "rfa-list":
        try:
            entries = bridge.list_entries(args.archive)
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}, indent=2))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        if args.as_json:
            print(json.dumps({"archive": str(args.archive.resolve()), "count": len(entries), "entries": entries}, indent=2))
        else:
            for e in entries:
                print(f"{e['size']:>10}  {e['path']}")
        return 0

    if args.command == "rfa-stack":
        stack_rfas: List[Path] = []
        if args.rfa:
            stack_rfas = sort_rfa_paths([p.resolve() for p in args.rfa])
        elif args.level_rfa:
            stack_rfas = sort_rfa_paths([p.resolve() for p in args.level_rfa])
        else:
            gdir = args.game_dir or (load_local_game_install_path() if args.use_local_paths else None)
            if not gdir or not args.level_name:
                msg = "Pass --rfa <file...> or (--game-dir <dir> --level-name <map> [--mod <mod>])."
                if args.as_json:
                    print(json.dumps({"ok": False, "code": "STACK_ARGS_REQUIRED", "error": msg}))
                else:
                    print(f"[STACK_ARGS_REQUIRED] {msg}", file=sys.stderr)
                return 2
            stack_rfas = discover_level_rfas(gdir, args.level_name, args.mod)
        if not stack_rfas:
            msg = f"No .rfa archives found for level '{args.level_name or ''}'."
            if args.as_json:
                print(json.dumps({"ok": False, "code": "LEVEL_RFA_NOT_FOUND", "error": msg}))
            else:
                print(f"[LEVEL_RFA_NOT_FOUND] {msg}", file=sys.stderr)
            return 2
        try:
            merged = merge_rfa_stack_entries(bridge, stack_rfas)
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        merged["ok"] = True
        merged["level_name"] = args.level_name or (parse_rfa_patch_key(stack_rfas[0])[0] if stack_rfas else "")
        merged["mod"] = args.mod or "bf1942"
        if args.as_json:
            print(json.dumps(merged, separators=(",", ":")))
        else:
            names = " -> ".join(a["name"] for a in merged["archives"])
            print(f"Merged stack ({len(merged['archives'])} archive(s): {names}): {merged['total_files']} files ({merged['patched_files']} patched, {merged['overridden_files']} overrides)")
        return 0

    if args.command == "rfa-read":
        try:
            if getattr(args, "as_base64", False):
                b64 = bridge.read_file_b64(args.archive, args.internal_path)
                sys.stdout.write(b64)
            else:
                txt = bridge.read_file(args.archive, args.internal_path)
                sys.stdout.write(txt.replace("\r\n", "\n"))
        except RfaBridgeError as exc:
            print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        return 0

    if args.command == "rfa-read-batch":
        try:
            entries = bridge.list_entries(args.archive)
            pref = str(args.prefix or "").replace("\\", "/").lstrip("/").lower()
            exts = tuple(e.lower() if e.startswith(".") else ("." + e.lower()) for e in (args.ext or []))
            wanted: List[str] = []
            for e in entries:
                ep = str(e.get("path", "")).replace("\\", "/").lstrip("/")
                epl = ep.lower()
                if pref and not epl.startswith(pref):
                    continue
                if exts and not epl.endswith(exts):
                    continue
                wanted.append(ep)
            files_map = bridge.read_files_batch(args.archive, wanted) if wanted else {}
            print(json.dumps({
                "ok": True,
                "archive": str(args.archive.resolve()),
                "count": len(files_map),
                "files": files_map,
            }, separators=(",", ":")))
        except RfaBridgeError as exc:
            print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            return 2
        return 0

    if args.command == "rfa-diff":
        if not args.source_dir.is_dir():
            msg = f"Source directory not found: {args.source_dir}"
            if args.as_json:
                print(json.dumps({"ok": False, "code": "SOURCE_NOT_FOUND", "error": msg}))
            else:
                print(f"[SOURCE_NOT_FOUND] {msg}", file=sys.stderr)
            return 2
        try:
            diff_res = diff_dir_against_rfas(bridge, args.source_dir, args.prefix, args.base_rfa)
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        sorted_base = sort_rfa_paths([p.resolve() for p in args.base_rfa if p.is_file()])
        base_stem = parse_rfa_patch_key(sorted_base[0])[0] if sorted_base else args.source_dir.name
        # Preserve original stem casing from first base .rfa
        if sorted_base:
            first_stem = sorted_base[0].stem
            m_st = re.match(r"^(.*?)(?:_\d{1,4})?$", first_stem)
            if m_st and m_st.group(1):
                base_stem = m_st.group(1)
        sibling_rfas = list(sorted_base[0].parent.glob("*.rfa")) if sorted_base else []
        diff_res["ok"] = True
        diff_res["suggested_patch_name"] = compute_next_patch_name(base_stem, sibling_rfas or sorted_base)
        if args.as_json:
            print(json.dumps(diff_res, separators=(",", ":")))
        else:
            print(
                f"Delta diff vs {len(sorted_base)} archive(s): "
                f"{len(diff_res['added'])} added, {len(diff_res['modified'])} modified, "
                f"{diff_res['unchanged_count']} unchanged, {diff_res['missing_from_disk_count']} missing from disk "
                f"-> suggested: {diff_res['suggested_patch_name']}"
            )
        return 0

    if args.command == "rfa-pack":
        if not args.source_dir.is_dir():
            msg = f"Source directory not found: {args.source_dir}"
            if args.as_json:
                print(json.dumps({"ok": False, "code": "SOURCE_NOT_FOUND", "error": msg}))
            else:
                print(f"[SOURCE_NOT_FOUND] {msg}", file=sys.stderr)
            return 2
        try:
            diff_summary = None
            if args.base_rfa:
                diff_summary = diff_dir_against_rfas(bridge, args.source_dir, args.prefix, args.base_rfa)
                file_pairs = [
                    (item["internal_path"], Path(item["disk_path"]))
                    for item in (diff_summary["added"] + diff_summary["modified"])
                ]
                skipped_junk = diff_summary["skipped_junk"]
            else:
                file_pairs, skipped_junk = collect_packable_files(args.source_dir, args.prefix)

            if not file_pairs:
                msg = "No changed or packable files found to write into .rfa archive."
                if args.as_json:
                    print(json.dumps({
                        "ok": False,
                        "code": "NOTHING_TO_PACK",
                        "error": msg,
                        "diff": diff_summary,
                    }))
                else:
                    print(f"[NOTHING_TO_PACK] {msg}", file=sys.stderr)
                return 2

            pack_res = bridge.pack_files(args.output, file_pairs, compressed=not args.uncompressed)
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        out_payload = {
            "ok": True,
            "dest_path": pack_res["dest_path"],
            "vfs_prefix": args.prefix.replace("\\", "/").strip("/"),
            "file_count": pack_res["file_count"],
            "size": pack_res["size"],
            "compressed": not args.uncompressed,
            "skipped_junk_count": len(skipped_junk),
            "skipped_junk": skipped_junk[:30],
            "files": [p[0] for p in file_pairs],
        }
        if diff_summary is not None:
            out_payload["diff"] = {
                "added": len(diff_summary["added"]),
                "modified": len(diff_summary["modified"]),
                "unchanged": diff_summary["unchanged_count"],
                "missing_from_disk": diff_summary["missing_from_disk_count"],
            }
        if args.as_json:
            print(json.dumps(out_payload, separators=(",", ":")))
        else:
            print(f"Packed {pack_res['file_count']} file(s) ({pack_res['size']} bytes) -> {pack_res['dest_path']}")
        return 0

    if args.command == "mod-compile-xml":
        if not args.mod_dir.is_dir():
            msg = f"Mod directory not found: {args.mod_dir}"
            if args.as_json:
                print(json.dumps({"ok": False, "code": "SOURCE_NOT_FOUND", "error": msg}))
            else:
                print(f"[SOURCE_NOT_FOUND] {msg}", file=sys.stderr)
            return 2
        try:
            res = compile_mod_xmls(
                bridge=bridge,
                mod_root=args.mod_dir,
                mod_name=args.mod_name or args.mod,
                only_changed=not args.compile_all,
            )
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        has_errors = bool(res.get("errors"))
        res["ok"] = not has_errors
        if args.as_json:
            print(json.dumps(res, separators=(",", ":")))
        else:
            print(
                f"XML compile [{res['mod_name']}]: {len(res['compiled'])} compiled, "
                f"{len(res['skipped_up_to_date'])} up-to-date, {len(res['errors'])} error(s)."
            )
            for err in res["errors"]:
                print(f"  ERROR ({err.get('kind')}): {err.get('source')} -> {err.get('error')}", file=sys.stderr)
        return 1 if has_errors else 0

    if args.command == "mod-pack":
        if not args.mod_dir.is_dir():
            msg = f"Mod directory not found: {args.mod_dir}"
            if args.as_json:
                print(json.dumps({"ok": False, "code": "SOURCE_NOT_FOUND", "error": msg}))
            else:
                print(f"[SOURCE_NOT_FOUND] {msg}", file=sys.stderr)
            return 2
        effective_mod = args.mod_name or args.mod
        if args.plan:
            plan = plan_mod_pack(args.mod_dir, mod_name=effective_mod)
            plan["ok"] = True
            if args.as_json:
                print(json.dumps(plan, separators=(",", ":")))
            else:
                print(
                    f"Mod pack plan [{plan['mod_name']}]: {plan['core_archive_count']} core archive(s), "
                    f"{plan['level_archive_count']} level(s), {len(plan['hybrid_rfas'])} hybrid .rfa(s), "
                    f"{plan['manifest_file_count']} manifest file(s), {len(plan['xml_targets'])} XML target(s)."
                )
            return 0
        if not args.output:
            msg = "Pass -o/--output <dest_mod_dir> (or --plan for dry-run inspection)."
            if args.as_json:
                print(json.dumps({"ok": False, "code": "OUTPUT_REQUIRED", "error": msg}))
            else:
                print(f"[OUTPUT_REQUIRED] {msg}", file=sys.stderr)
            return 2
        try:
            res = pack_mod_release(
                bridge=bridge,
                mod_root=args.mod_dir,
                dest_mod_dir=args.output,
                mod_name=effective_mod,
                only_keys=args.only or None,
                include_levels=not args.no_levels,
                copy_manifest=not args.no_manifest,
                copy_hybrid_rfas=not args.no_hybrid_rfas,
                compile_xml=not args.skip_xml,
                only_changed_xml=not args.force_xml,
                compressed=not args.uncompressed,
            )
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        res["ok"] = True
        if args.as_json:
            print(json.dumps(res, separators=(",", ":")))
        else:
            print(
                f"Packed mod '{res['mod_name']}' -> {res['dest_mod_dir']}: "
                f"{res['total_archives']} archive(s) ({res['total_files_packed']} files), "
                f"{len(res['copied_manifest_files'])} manifest file(s), "
                f"{len(res['copied_hybrid_rfas'])} hybrid .rfa(s)."
            )
        return 0

    if args.command == "probe-rfa":
        try:
            res = bridge.probe()
        except RfaBridgeError as exc:
            if args.as_json:
                print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}))
            else:
                print(f"[{exc.code}] {exc.message}", file=sys.stderr)
            return 2
        if args.as_json:
            print(json.dumps({
                "ok": True,
                "ready": bool(res.get("ready")),
                "python": bridge.python_exe,
                "readout_dir": str(bridge.readout_dir) if bridge.readout_dir else "",
            }))
        else:
            print(f"RFA engine ready (python={bridge.python_exe}, readout_dir={bridge.readout_dir})")
        return 0

    if args.command == "list-mods":
        gdir = args.game_dir or (load_local_game_install_path() if args.use_local_paths else None)
        if not gdir:
            if args.as_json:
                print(json.dumps({"ok": False, "code": "GAME_DIR_REQUIRED", "error": "Pass --game-dir <path> or --use-local-paths."}, indent=2))
            else:
                print("[GAME_DIR_REQUIRED] Pass --game-dir <path> or --use-local-paths.", file=sys.stderr)
            return 2
        mods = list_installed_mods(gdir)
        if args.as_json:
            print(json.dumps({"game_dir": str(gdir.resolve()), "count": len(mods), "mods": mods}, indent=2))
        else:
            for m in mods:
                ver = f" v{m['version']}" if m.get("version") else ""
                cascade = " -> ".join(m.get("cascade") or [])
                print(f"{m['folder']:<18}{ver:<16} [{m['archive_count']} rfa, {m['level_rfa_count']} levels]  ({cascade})")
        return 0

    if args.command == "audit-levels":
        gdir = args.game_dir or (load_local_game_install_path() if args.use_local_paths else None)
        if not gdir and not args.levels_dir and not args.level and not args.level_rfa:
            if args.as_json:
                print(json.dumps({"ok": False, "code": "GAME_DIR_REQUIRED", "error": "Pass --game-dir, --levels-dir, --level, --level-rfa, or --use-local-paths."}))
            else:
                print("[GAME_DIR_REQUIRED] Pass --game-dir, --levels-dir, --level, --level-rfa, or --use-local-paths.", file=sys.stderr)
            return 2
        cache_mgr = LayerCacheManager(cache_dir=args.cache_dir, enabled=not args.no_cache)
        try:
            report = run_audit_levels(
                bridge=bridge,
                cache_mgr=cache_mgr,
                mode=args.mode,
                game_dir=gdir,
                mod_name=args.mod,
                levels_dir=args.levels_dir,
                check_class_methods=args.check_class_methods,
                only_levels=args.only_level,
                single_level_dir=args.level,
                single_level_rfas=args.level_rfa,
                mod_root=args.mod_root,
            )
        except (RfaBridgeError, ValueError) as exc:
            code = exc.code if isinstance(exc, RfaBridgeError) else "AUDIT_ERROR"
            msg = exc.message if isinstance(exc, RfaBridgeError) else str(exc)
            if args.as_json:
                print(json.dumps({"ok": False, "code": code, "error": msg}))
            else:
                print(f"[{code}] {msg}", file=sys.stderr)
            return 2
        if args.as_json:
            print(json.dumps(report, separators=(",", ":")))
        else:
            print(
                f"Audited {report['total_levels']} level(s) [mod={report['mod']}, mode={report['mode']}]: "
                f"{report['levels_with_issues']} with findings, {report['levels_with_cross_deps']} with cross-level deps, "
                f"{report['total_errors']} error(s), {report['total_warnings']} warning(s)."
            )
            for item in report["dependency_graph"]:
                deps = ", ".join(
                    f"{d['target']} ({'OK' if d['installed'] else 'MISSING!'} x{d['count']})"
                    for d in item["depends_on"]
                )
                print(f"  {item['level']} -> {deps}")
        return 0

    if args.command == "audit-mod":
        gdir = args.game_dir or (load_local_game_install_path() if args.use_local_paths else None)
        if not gdir and not args.mod_root:
            if args.as_json:
                print(json.dumps({"ok": False, "code": "GAME_DIR_REQUIRED", "error": "Pass --game-dir, --mod-root, or --use-local-paths."}))
            else:
                print("[GAME_DIR_REQUIRED] Pass --game-dir, --mod-root, or --use-local-paths.", file=sys.stderr)
            return 2
        cache_mgr = LayerCacheManager(cache_dir=args.cache_dir, enabled=not args.no_cache)
        try:
            report = run_audit_mod(
                bridge=bridge,
                cache_mgr=cache_mgr,
                mode=args.mode,
                game_dir=gdir,
                mod_name=args.mod,
                mod_root=args.mod_root,
                check_class_methods=args.check_class_methods,
                include_levels=args.include_levels,
            )
        except (RfaBridgeError, ValueError) as exc:
            code = exc.code if isinstance(exc, RfaBridgeError) else "AUDIT_ERROR"
            msg = exc.message if isinstance(exc, RfaBridgeError) else str(exc)
            if args.as_json:
                print(json.dumps({"ok": False, "code": code, "error": msg}))
            else:
                print(f"[{code}] {msg}", file=sys.stderr)
            return 2
        if args.as_json:
            print(json.dumps(report, separators=(",", ":")))
        else:
            lvl_note = f", {report['total_levels']} level(s)" if report.get("audit_kind") == "full-mod" else ""
            print(
                f"Audited mod '{report['mod']}' ({report['scripts_scanned']} script(s){lvl_note}, "
                f"{report['overrides_count']} vanilla override(s)): "
                f"{report['total_errors']} error(s), {report['total_warnings']} warning(s) "
                f"across {report['levels_with_issues']} section(s)."
            )
        return 0

    if args.command == "find-usages":
        gdir = args.game_dir or (load_local_game_install_path() if args.use_local_paths else None)
        if not gdir and not args.mod_root:
            if args.as_json:
                print(json.dumps({"ok": False, "code": "GAME_DIR_REQUIRED", "error": "Pass --game-dir, --mod-root, or --use-local-paths."}))
            else:
                print("[GAME_DIR_REQUIRED] Pass --game-dir, --mod-root, or --use-local-paths.", file=sys.stderr)
            return 2
        try:
            report = run_find_template_usages(
                bridge=bridge,
                template_name=args.template,
                game_dir=gdir,
                mod_name=args.mod,
                mod_root=args.mod_root,
            )
        except (RfaBridgeError, ValueError) as exc:
            code = exc.code if isinstance(exc, RfaBridgeError) else "USAGE_SEARCH_ERROR"
            msg = exc.message if isinstance(exc, RfaBridgeError) else str(exc)
            if args.as_json:
                print(json.dumps({"ok": False, "code": code, "error": msg}))
            else:
                print(f"[{code}] {msg}", file=sys.stderr)
            return 2
        if args.as_json:
            print(json.dumps(report, separators=(",", ":")))
        else:
            print(
                f"Template '{report['template']}' in mod '{report['mod']}': "
                f"{report['total_hits']} hit(s) across mod ({len(report['mod_hits'])}) "
                f"and {report['levels_matched']}/{report['levels_scanned']} level(s)."
            )
            for h in report["mod_hits"]:
                print(f"  [{h['role']:9}] {h['file']}:{h['line']}  {h['snippet']}")
            for lv in report["level_hits"]:
                print(f"  -- Level: {lv['level']} ({lv['count']} hit(s)) --")
                for h in lv["hits"]:
                    print(f"    [{h['role']:9}] {h['file']}:{h['line']}  {h['snippet']}")
        return 0

    # Resolve game_dir / mod_root / base_dirs / rfa_layers / level_rfas
    game_dir: Optional[Path] = args.game_dir
    base_dirs: List[Path] = list(args.base)
    base_dir_layers: List[Tuple[str, Path]] = []
    rfa_layers: List[Tuple[str, List[Path]]] = []
    level_rfas: List[Path] = list(args.level_rfa)
    resolved_mod_root: Optional[Path] = None
    detected_mod_name: Optional[str] = args.mod

    if args.use_local_paths and not game_dir and (not base_dirs or args.mod_root):
        lp_game = load_local_game_install_path()
        if lp_game:
            game_dir = lp_game
        elif not args.mod_root:
            lp_base = load_local_base_path()
            if lp_base:
                base_dirs.append(lp_base)

    if args.mod_root:
        mod_stack = discover_mod_root_layers(args.mod_root, args.mod, fallback_game_dir=game_dir)
        resolved_mod_root = mod_stack["mod_root"]
        detected_mod_name = mod_stack["mod_name"]
        rfa_layers.extend(mod_stack["rfa_layers"])
        base_dir_layers.extend(mod_stack["base_dir_layers"])
        for idx, bdir in enumerate(base_dirs):
            base_dir_layers.append(("BASE" if len(base_dirs) == 1 else f"BASE_{idx + 1}", bdir))
    else:
        if game_dir:
            rfa_layers.extend(discover_game_archive_layers(game_dir, args.mod))
            if args.level_name:
                discovered_lvl = discover_level_rfas(game_dir, args.level_name, args.mod)
                if not discovered_lvl:
                    print(f"[LEVEL_RFA_NOT_FOUND] No .rfa archives found for level '{args.level_name}' under {game_dir}.", file=sys.stderr)
                    return 2
                level_rfas.extend(discovered_lvl)
        for idx, bdir in enumerate(base_dirs):
            base_dir_layers.append(("BASE" if len(base_dirs) == 1 else f"BASE_{idx + 1}", bdir))

    # If a single --level-rfa was given (e.g. Battle_of_the_Bulge_003.rfa), expand its sibling
    # base + _00x.rfa patch stack so patch archives are never validated in isolation without base files!
    if len(level_rfas) == 1 and not args.level_name:
        single_rfa = level_rfas[0].resolve()
        base_stem, _patch_num, _ = parse_rfa_patch_key(single_rfa)
        expanded: List[Path] = []
        if game_dir:
            try:
                single_rfa.relative_to(game_dir.resolve())
                expanded = discover_level_rfas(game_dir, base_stem, detected_mod_name or args.mod)
            except ValueError:
                expanded = []
        if not expanded and single_rfa.parent.is_dir():
            for sib in single_rfa.parent.iterdir():
                if sib.is_file() and sib.suffix.lower() == ".rfa":
                    s_base, _, _ = parse_rfa_patch_key(sib)
                    if s_base == base_stem:
                        expanded.append(sib.resolve())
        if expanded:
            level_rfas = sort_rfa_paths(expanded)

    if args.rfa:
        rfa_layers.append(("RFA", sort_rfa_paths([p.resolve() for p in args.rfa])))

    if not rfa_layers and not base_dir_layers and not level_rfas and not args.level and not args.file and not args.rfa_member:
        parser.error("Provide at least one of --game-dir, --mod-root, --base, --rfa, --level-rfa, --level, --file, --rfa-member, or --use-local-paths.")

    cache_mgr = LayerCacheManager(cache_dir=args.cache_dir, enabled=not args.no_cache)
    try:
        vfs = VFSIndex(
            base_dir_layers=base_dir_layers,
            level_dir=args.level,
            rfa_layers=rfa_layers,
            level_rfas=level_rfas,
            rfa_bridge=bridge,
            cache_mgr=cache_mgr,
            game_dir=game_dir,
            mod_name=detected_mod_name,
        )
    except RfaBridgeError as exc:
        if getattr(args, "as_json", False):
            print(json.dumps({"ok": False, "code": exc.code, "error": exc.message}, indent=2))
        else:
            print(f"[{exc.code}] {exc.message}", file=sys.stderr)
        return 2

    if args.command == "vfs-resolve":
        res = vfs.resolve_path_lookup(args.rel_path)
        if args.as_json:
            print(json.dumps(res, indent=2))
        elif not res["found"]:
            print(f"Not found in VFS: {args.rel_path}")
            return 1
        else:
            w = res["winner"]
            print(f"Winner: {w['display']}")
            if w.get("rfa_path"):
                print(f"  Archive: {w['rfa_path']} :: {w['rfa_member']}")
            elif w.get("abs_path"):
                print(f"  Disk:    {w['abs_path']}")
            if res["shadowed_layers"]:
                print("Shadowed lower layers:")
                for sh in res["shadowed_layers"]:
                    print(f"  - {sh['display']}")
        return 0

    if args.command == "schema":
        schema = extract_schema(vfs)
        args.output.write_text(json.dumps(schema, indent=2), encoding="utf-8")
        print(f"Schema extracted: {schema['total_commands']} commands, {schema['total_constants']} constants -> {args.output}")
        return 0

    ref = ReferenceData()
    analyzer = BF42Analyzer(vfs, ref=ref, check_class_methods=args.check_class_methods)
    standalone_disk_paths = {str(p.resolve()).lower() for p in args.file} if args.file else None
    parsed_rfa_members: List[Tuple[Path, str]] = []
    for spec in (args.rfa_member or []):
        if "::" in spec:
            rp_str, mem_str = spec.split("::", 1)
            if rp_str.strip() and mem_str.strip():
                parsed_rfa_members.append((Path(rp_str.strip()), mem_str.strip()))
    skip_rfa_members = (
        {(str(rp.resolve()).lower(), mem.replace("\\", "/").lstrip("/").lower()) for rp, mem in parsed_rfa_members}
        if parsed_rfa_members
        else None
    )
    if vfs.base_files:
        analyzer.load_base_objects(skip_disk_paths=standalone_disk_paths, skip_rfa_members=skip_rfa_members)
    if vfs.level_files:
        analyzer.load_level()
    if args.file:
        analyzer.load_standalone_files(args.file)
    if parsed_rfa_members:
        analyzer.load_rfa_members(parsed_rfa_members)
    if vfs.level_files or args.file or parsed_rfa_members:
        analyzer.validate_references()
    cache_mgr.flush_file_cache()

    if args.command == "symbols":
        payload = {
            "ok": True,
            "cache": vfs.cache_stats,
            "mod_root": str(resolved_mod_root) if resolved_mod_root else "",
            "detected_mod": detected_mod_name or "",
            "symbols": analyzer.export_symbols_data(),
        }
        print(json.dumps(payload, separators=(",", ":")))
        return 0

    if args.command == "check":
        errors = [d for d in analyzer.diagnostics if d.severity == "ERROR"]
        warns = [d for d in analyzer.diagnostics if d.severity == "WARN"]
        infos = [d for d in analyzer.diagnostics if d.severity == "INFO"]

        if args.as_json:
            payload = {
                "summary": {
                    "object_templates": len(analyzer.object_templates),
                    "geometry_templates": len(analyzer.geometry_templates),
                    "networkable_infos": len(analyzer.networkable_infos),
                    "lod_selectors": len(analyzer.lod_selectors),
                    "executed_level_files": len(analyzer.executed_level_files),
                    "placed_objects": len(analyzer.placed_objects),
                    "errors": len(errors),
                    "warnings": len(warns),
                    "infos": len(infos),
                },
                "cache": vfs.cache_stats,
                "overrides": {
                    (analyzer.object_templates[k].name if k in analyzer.object_templates else k): files
                    for k, files in sorted(analyzer.overrides.items())
                },
                "diagnostics": [d.to_dict() for d in analyzer.diagnostics],
            }
            if args.include_symbols:
                payload["symbols"] = analyzer.export_symbols_data()
                print(json.dumps(payload, separators=(",", ":")))
            else:
                print(json.dumps(payload, indent=2))
            return 1 if errors else 0

        if vfs.cache_stats:
            for cs in vfs.cache_stats:
                tag = "CACHE HIT" if cs["cache_hit"] else "BUILT CACHE"
                print(f"Layer [{cs['layer']}]: {cs['archives']} .rfa(s), {cs['files']} files ({tag})")
        print(
            f"Indexed ObjectTemplates: {len(analyzer.object_templates)} | "
            f"GeometryTemplates: {len(analyzer.geometry_templates)} | "
            f"NetworkableInfos: {len(analyzer.networkable_infos)} | "
            f"LodSelectors: {len(analyzer.lod_selectors)}"
        )
        if vfs.level_files:
            print(f"Executed level scripts: {len(analyzer.executed_level_files)} | Placed objects: {len(analyzer.placed_objects)}")
            if analyzer.overrides:
                print("\n--- Level Overrides over Base/Mod ---")
                for tpl_key, files in sorted(analyzer.overrides.items()):
                    name = analyzer.object_templates[tpl_key].name if tpl_key in analyzer.object_templates else tpl_key
                    print(f"  {name}: {', '.join(files)}")

        if analyzer.diagnostics:
            print("\n--- Diagnostics ---")
            for diag in analyzer.diagnostics:
                print(diag.format())

        info_suffix = f", {len(infos)} info" if infos else ""
        print(f"\nSummary: {len(errors)} error(s), {len(warns)} warning(s){info_suffix}.")
        return 1 if errors else 0

    if args.command == "trace":
        if args.as_json:
            print(json.dumps(analyzer.trace_template_data(args.template), indent=2))
            return 0
        print(analyzer.trace_template(args.template))
        return 0

    if args.command == "bundle":
        try:
            content = analyzer.build_llm_bundle(args.template)
        except KeyError as exc:
            print(str(exc), file=sys.stderr)
            return 1
        if not args.output or str(args.output).strip() == "-":
            sys.stdout.write(content)
            if content and not content.endswith("\n"):
                sys.stdout.write("\n")
        else:
            out_path = Path(args.output)
            out_path.write_text(content, encoding="utf-8")
            print(f"Bundle written to {out_path}")
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
