#!/usr/bin/env python3
"""
Battlefield 1942 (Refractor 1) Static Validator, Level Dependency Tracer,
Context Bundler, and Command Schema Extractor.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple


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

# Verified BF1942 (Refractor 1) ObjectTemplate types (MDT + vanilla/mod corpus)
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
    "staticobjects.con",
    "precache.con",
    "cullradius.con",
    "ai.con",
    "aipathfinding.con",
    "menu/init.con",
    "terrainlightmap.con",
)

# Standard top-level asset folders under a BF1942 base/mod root
BASE_ASSET_SUBDIRS = (
    "objects",
    "standardmesh",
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
    """Loads ground-truth BF1942 constants and MDT property/type indexes from the toolkit repo."""

    def __init__(self, repo_root: Optional[Path] = None) -> None:
        self.repo_root = repo_root or Path(__file__).resolve().parents[2]
        self.constants: Set[str] = set()
        self.mdt_properties: Set[str] = set()
        self.mdt_classes: Set[str] = set()
        self.object_types: Set[str] = set(VALID_BF1942_OBJECT_TYPES)
        self.obj_type_props: Dict[str, Set[str]] = {}
        self.geom_type_props: Dict[str, Set[str]] = {}
        self.all_matrix_obj_props: Set[str] = set()
        self.all_matrix_geom_props: Set[str] = set()
        self.loaded_constants = False
        self.loaded_mdt = False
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
                    cls = (pdoc.get("class") or key_l.split(".", 1)[0]).lower()
                    self.mdt_classes.add(cls)
                matrices = data.get("typeMatrices", {})
                for tkey, tinfo in matrices.get("objectTemplate", {}).items():
                    pset = {p.lower() for p in tinfo.get("props", [])}
                    self.obj_type_props[tkey.lower()] = pset
                    self.all_matrix_obj_props.update(pset)
                    self.object_types.add(tkey.lower())
                for tkey, tinfo in matrices.get("geometryTemplate", {}).items():
                    pset = {p.lower() for p in tinfo.get("props", [])}
                    self.geom_type_props[tkey.lower()] = pset
                    self.all_matrix_geom_props.update(pset)
                self.loaded_mdt = True
            except (OSError, json.JSONDecodeError):
                pass

    def is_property_valid_for_type(self, kind: str, type_name: Optional[str], method_lower: str) -> Optional[bool]:
        """Check whether an engine-matrix property is supported on the given ObjectTemplate/GeometryTemplate type."""
        if not type_name:
            return None
        matrix = self.obj_type_props if kind == "objectTemplate" else self.geom_type_props
        known_all = self.all_matrix_obj_props if kind == "objectTemplate" else self.all_matrix_geom_props
        allowed = matrix.get(type_name.lower())
        if allowed is None or not known_all:
            return None

        candidates = [method_lower]
        if method_lower.startswith("set") and len(method_lower) > 3:
            candidates.append(method_lower[3:])
        else:
            candidates.append(f"set{method_lower}")

        # Only judge properties present in the BF1942_r.exe type matrix
        if not any(c in known_all for c in candidates):
            return None
        return any(c in allowed for c in candidates)

    def is_known_constant(self, token: str) -> bool:
        if not self.constants:
            return True
        return token.lower() in self.constants

    def is_known_mdt_property(self, cls_lower: str, method_lower: str) -> bool:
        """Checks Class.method against MDT docs with Refractor 1 set-prefix equivalence."""
        if not self.mdt_properties:
            return True
        if f"{cls_lower}.{method_lower}" in self.mdt_properties:
            return True
        if method_lower.startswith("set") and len(method_lower) > 3:
            if f"{cls_lower}.{method_lower[3:]}" in self.mdt_properties:
                return True
        else:
            if f"{cls_lower}.set{method_lower}" in self.mdt_properties:
                return True
        return False


def load_local_base_path(repo_root: Optional[Path] = None) -> Optional[Path]:
    """Reads optional 'bf-dev' path from gitignored local-paths.json if present."""
    root = repo_root or Path(__file__).resolve().parents[2]
    lp = root / "local-paths.json"
    if not lp.is_file():
        return None
    try:
        data = json.loads(lp.read_text(encoding="utf-8"))
        val = data.get("bf-dev")
        if val:
            p = Path(val)
            if p.exists():
                return p
    except (OSError, json.JSONDecodeError):
        pass
    return None


# --- Data Models ---

@dataclass
class Diagnostic:
    code: str
    severity: str  # "ERROR" or "WARN"
    file_path: str
    line_no: int
    message: str
    abs_path: str = ""

    def format(self) -> str:
        return f"{self.file_path}:{self.line_no}: [{self.severity}] ({self.code}) {self.message}"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "severity": self.severity,
            "file": self.file_path,
            "abs_path": self.abs_path,
            "line": self.line_no,
            "message": self.message,
        }


@dataclass
class CodeBlock:
    layer: str
    file_path: str
    start_line: int
    end_line: int
    action: str  # "create" or "active"
    lines: List[str] = field(default_factory=list)


@dataclass
class TemplateRecord:
    name: str
    kind: str  # "ObjectTemplate" | "GeometryTemplate" | "NetworkableInfo" | "LodSelectorTemplate" | "aiTemplate"
    template_type: Optional[str] = None
    defined_layers: List[str] = field(default_factory=list)
    children: List[Tuple[str, str, int, str, str]] = field(default_factory=list)   # (child_lower, disp, line, relation, abs)
    geometries: List[Tuple[str, str, int, str]] = field(default_factory=list)      # (geom_lower, disp, line, abs)
    mesh_files: List[Tuple[str, str, int, str]] = field(default_factory=list)      # (mesh_name, disp, line, abs)
    networkables: List[Tuple[str, str, int, str]] = field(default_factory=list)    # (net_lower, disp, line, abs)
    lod_selectors: List[Tuple[str, str, int, str]] = field(default_factory=list)   # (sel_lower, disp, line, abs)
    sound_scripts: List[Tuple[str, str, int, Path]] = field(default_factory=list)  # (raw_path, disp, line, source_path)
    ai_templates: List[Tuple[str, str, int, str]] = field(default_factory=list)    # (ai_lower, disp, line, abs)
    blocks: List[CodeBlock] = field(default_factory=list)


# --- Virtual File System Index ---

class VFSIndex:
    """Case-insensitive file index for BF1942 base layers and level folder."""

    def __init__(self, base_dirs: List[Path], level_dir: Optional[Path] = None) -> None:
        self.base_dirs = [d.resolve() for d in base_dirs]
        self.level_dir = level_dir.resolve() if level_dir else None

        # Maps normalized relative path (lowercase posix) -> (layer_label, absolute_Path)
        self.base_files: Dict[str, Tuple[str, Path]] = {}
        self.level_files: Dict[str, Path] = {}

        # Mesh lookup by lowercase stem (e.g., "stratos_hull_m1") and relative path under standardmesh/
        self.mesh_stems: Set[str] = set()
        self.mesh_relpaths: Set[str] = set()

        self._index_all()

    def _index_all(self) -> None:
        for idx, bdir in enumerate(self.base_dirs):
            label = "BASE" if len(self.base_dirs) == 1 else f"BASE_{idx + 1}"
            if not bdir.exists():
                continue

            # If bdir contains standard BF1942 asset folders (objects/, standardmesh/, etc.),
            # walk ONLY those roots so unrelated dev dumps/docs/other maps are skipped.
            asset_roots: List[Path] = []
            try:
                for entry in bdir.iterdir():
                    if entry.is_dir() and entry.name.lower() in BASE_ASSET_SUBDIRS:
                        asset_roots.append(entry)
                bf_game = bdir / "bf1942" / "game"
                if bf_game.is_dir():
                    asset_roots.append(bf_game)
            except OSError:
                pass

            walk_targets = asset_roots if asset_roots else [bdir]
            prefix_as_objects = (not asset_roots and bdir.name.lower().startswith("objects"))

            for target in walk_targets:
                for root, _, files in os.walk(target):
                    root_path = Path(root)
                    for fname in files:
                        fpath = root_path / fname
                        rel = fpath.relative_to(bdir).as_posix().lower()
                        if prefix_as_objects and not rel.startswith("objects/"):
                            rel = f"objects/{rel}"
                        self.base_files[rel] = (label, fpath)
                        self._register_if_mesh(rel, fpath)

        if self.level_dir and self.level_dir.exists():
            for root, _, files in os.walk(self.level_dir):
                root_path = Path(root)
                for fname in files:
                    fpath = root_path / fname
                    rel = fpath.relative_to(self.level_dir).as_posix().lower()
                    self.level_files[rel] = fpath
                    self._register_if_mesh(rel, fpath)

    def _register_if_mesh(self, rel_lower: str, fpath: Path) -> None:
        ext = fpath.suffix.lower()
        if ext in (".sm", ".rs", ".tm", ".msh"):
            self.mesh_stems.add(fpath.stem.lower())
            for prefix in ("standardmesh/", "aimeshes/"):
                if rel_lower.startswith(prefix):
                    sub = rel_lower[len(prefix):]
                    self.mesh_relpaths.add(sub)
                    self.mesh_relpaths.add(sub.rsplit(".", 1)[0])

    def has_mesh(self, mesh_ref: str) -> bool:
        cleaned = mesh_ref.strip().strip('"').replace("\\", "/").lstrip("/").lower()
        if not cleaned:
            return True
        if cleaned in self.mesh_stems or cleaned in self.mesh_relpaths:
            return True
        basename = cleaned.rsplit("/", 1)[-1]
        if basename in self.mesh_stems:
            return True
        if "." in basename and basename.rsplit(".", 1)[0] in self.mesh_stems:
            return True
        return False

    def resolve_relative_file(
        self,
        current_file: Path,
        raw_target: str,
        in_level: bool,
        allow_con_suffix: bool = True,
    ) -> Optional[Tuple[str, Path]]:
        """Resolves a 'run', 'include', or 'loadSoundScript' path case-insensitively."""
        target = raw_target.strip().replace("\\", "/")
        if not target:
            return None

        # Strip optional arguments after unquoted path (e.g., "run Init/Sky host")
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

        # 1. Try relative to current file's directory
        current_parent = current_file.parent
        for cand in candidates_suffix:
            if in_level and self.level_dir:
                try:
                    rel_parent = current_parent.relative_to(self.level_dir)
                    joined = os.path.normpath((rel_parent / cand).as_posix()).replace("\\", "/").lower()
                    if joined in self.level_files:
                        return ("LEVEL", self.level_files[joined])
                except ValueError:
                    pass

            direct = current_parent / cand
            try:
                if direct.is_file():
                    layer = "LEVEL" if (self.level_dir and self._is_under(direct, self.level_dir)) else "BASE"
                    return (layer, direct.resolve())
            except OSError:
                pass

        # 2. Try relative to level root
        if in_level and self.level_dir:
            for cand in candidates_suffix:
                norm = os.path.normpath(cand).replace("\\", "/").lstrip("./").lower()
                if norm in self.level_files:
                    return ("LEVEL", self.level_files[norm])
                parts = norm.split("/")
                if len(parts) > 3 and parts[1] == "levels":
                    stripped = "/".join(parts[3:])
                    if stripped in self.level_files:
                        return ("LEVEL", self.level_files[stripped])

        # 3. Try relative to base roots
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

        return None

    def resolve_run_target(self, current_file: Path, raw_target: str, in_level: bool) -> Optional[Tuple[str, Path]]:
        return self.resolve_relative_file(current_file, raw_target, in_level=in_level, allow_con_suffix=True)

    @staticmethod
    def _is_under(path: Path, parent: Path) -> bool:
        try:
            path.resolve().relative_to(parent.resolve())
            return True
        except ValueError:
            return False


# --- Analyzer Engine ---

class BF42Analyzer:
    """Parses BF1942 .con/.inc files, validates syntax/references, and builds dependency graphs."""

    def __init__(
        self,
        vfs: VFSIndex,
        ref: Optional[ReferenceData] = None,
        strict_mdt: bool = False,
    ) -> None:
        self.vfs = vfs
        self.ref = ref or ReferenceData()
        self.strict_mdt = strict_mdt

        self.object_templates: Dict[str, TemplateRecord] = {}
        self.geometry_templates: Dict[str, TemplateRecord] = {}
        self.networkable_infos: Dict[str, TemplateRecord] = {}
        self.lod_selectors: Dict[str, TemplateRecord] = {}
        self.ai_templates: Dict[str, TemplateRecord] = {}

        self.placed_objects: List[Tuple[str, str, int, str]] = []  # (tpl_lower, disp, line, abs)
        self.diagnostics: List[Diagnostic] = []
        self.executed_level_files: Set[Path] = set()
        self.checked_standalone_files: List[Path] = []
        self.overrides: Dict[str, List[str]] = defaultdict(list)

    def load_base_objects(self) -> None:
        """Scans all .con/.inc files under objects/ (and ai/) in base layers."""
        con_files = [
            (layer, path)
            for rel, (layer, path) in sorted(self.vfs.base_files.items())
            if (rel.startswith("objects/") or rel.startswith("ai/") or rel.startswith("bf1942/game/"))
            and path.suffix.lower() in (".con", ".inc")
        ]
        for layer, path in con_files:
            self._parse_file(path, layer=layer, follow_runs=False, record_syntax_warnings=False)

    def load_standalone_files(self, files: List[Path]) -> None:
        """Parses and validates one or more standalone .con/.inc files."""
        visited: Set[Path] = set()
        for fpath in files:
            resolved = fpath.resolve()
            self.checked_standalone_files.append(resolved)
            self._execute_recursive(resolved, layer="FILE", visited=visited, record_warnings=True)

    def load_level(self) -> None:
        """Executes level entry scripts and follows all 'run'/'include' chains."""
        if not self.vfs.level_dir:
            return

        visited_runs: Set[Path] = set()
        entry_paths: List[Path] = []

        for entry_name in LEVEL_ENTRY_FILES:
            if entry_name in self.vfs.level_files:
                entry_paths.append(self.vfs.level_files[entry_name])

        # Also include any gamemode .con files inside GameTypes/
        for rel, fpath in sorted(self.vfs.level_files.items()):
            if rel.startswith("gametypes/") and rel.endswith(".con"):
                entry_paths.append(fpath)

        if not entry_paths:
            self.diagnostics.append(
                Diagnostic(
                    "MISSING_LEVEL_ENTRY",
                    "ERROR",
                    str(self.vfs.level_dir),
                    1,
                    "No Init.con or gamemode entry file found in level directory.",
                    str(self.vfs.level_dir),
                )
            )
            return

        for entry in entry_paths:
            self._execute_recursive(entry, layer="LEVEL", visited=visited_runs, record_warnings=True)

        # Detect orphan / unwired .con/.inc files inside the level directory
        for rel, fpath in sorted(self.vfs.level_files.items()):
            if fpath.suffix.lower() in (".con", ".inc") and fpath.resolve() not in self.executed_level_files:
                # AI/ subfolders inside custom objects are auto-loaded by bot engine, not via run
                if "/ai/" in rel or rel.startswith("ai/"):
                    continue
                is_obj_dir = rel.startswith("objects/")
                code = "UNWIRED_LEVEL_OBJECT" if is_obj_dir else "ORPHAN_FILE"
                msg = (
                    "Unwired level object script: never reached by any 'run' chain from Init.con -> Objects/objects.con (or objects/run.con)."
                    if is_obj_dir
                    else "Orphan file: never reached by any 'run' or 'include' from level entry points."
                )
                self.diagnostics.append(
                    Diagnostic(code, "WARN", self._display_path(fpath), 1, msg, str(fpath.resolve()))
                )

    def _execute_recursive(
        self,
        fpath: Path,
        layer: str,
        visited: Set[Path],
        record_warnings: bool,
    ) -> None:
        resolved = fpath.resolve()
        if resolved in visited:
            return
        visited.add(resolved)
        if layer == "LEVEL":
            self.executed_level_files.add(resolved)

        run_targets = self._parse_file(
            resolved,
            layer=layer,
            follow_runs=True,
            record_syntax_warnings=record_warnings and layer in ("LEVEL", "FILE"),
        )
        for target_layer, target_path in run_targets:
            next_layer = layer if (layer == "FILE" and target_layer == "BASE" and target_path.parent == resolved.parent) else target_layer
            self._execute_recursive(
                target_path,
                layer=next_layer,
                visited=visited,
                record_warnings=(next_layer in ("LEVEL", "FILE")),
            )

    def _parse_file(
        self,
        fpath: Path,
        layer: str,
        follow_runs: bool,
        record_syntax_warnings: bool,
    ) -> List[Tuple[str, Path]]:
        disp = self._display_path(fpath)
        abs_str = str(fpath.resolve())
        in_block_comment = False
        block_comment_start = 0
        if_stack: List[int] = []

        current_obj: Optional[TemplateRecord] = None
        current_geom: Optional[TemplateRecord] = None
        current_net: Optional[TemplateRecord] = None
        current_lod: Optional[TemplateRecord] = None
        current_ai: Optional[TemplateRecord] = None
        active_block: Optional[CodeBlock] = None
        discovered_runs: List[Tuple[str, Path]] = []

        try:
            raw_lines = fpath.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError as exc:
            self.diagnostics.append(Diagnostic("FILE_READ_ERROR", "ERROR", disp, 1, f"Could not read file: {exc}", abs_str))
            return discovered_runs

        for line_no, raw_line in enumerate(raw_lines, start=1):
            stripped = raw_line.strip()

            # Block comments handling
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
                        Diagnostic("SYNTAX_UNEXPECTED_ENDREM", "ERROR", disp, line_no, "Unexpected 'endrem' without matching 'beginrem'.", abs_str)
                    )
                continue

            if RE_LINE_COMMENT.match(stripped):
                continue

            # Check BF2 contamination in checked files
            if record_syntax_warnings:
                for pattern, msg in BF2_CONTAMINATION_RULES:
                    if pattern.search(stripped):
                        self.diagnostics.append(Diagnostic("BF2_CONTAMINATION", "ERROR", disp, line_no, msg, abs_str))

                # Validate c_* constants against reference/constants.txt + mdt-docs.json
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
                            )
                        )

            # Conditional blocks tracking (if / elseif / else / endif)
            if RE_IF.match(stripped):
                if_stack.append(line_no)
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ELSEIF.match(stripped):
                if not if_stack and record_syntax_warnings:
                    self.diagnostics.append(
                        Diagnostic("SYNTAX_UNEXPECTED_ELSEIF", "ERROR", disp, line_no, "Unexpected 'elseif' without matching 'if'.", abs_str)
                    )
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ELSE.match(stripped):
                if not if_stack and record_syntax_warnings:
                    self.diagnostics.append(
                        Diagnostic("SYNTAX_UNEXPECTED_ELSE", "ERROR", disp, line_no, "Unexpected 'else' without matching 'if'.", abs_str)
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
                        Diagnostic("SYNTAX_UNEXPECTED_ENDIF", "ERROR", disp, line_no, "Unexpected 'endif' without matching 'if'.", abs_str)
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

            # File inclusions ('run' / 'include')
            m_run = RE_RUN.match(stripped)
            if m_run:
                raw_target = m_run.group(1)
                if follow_runs:
                    resolved_target = self.vfs.resolve_run_target(fpath, raw_target, in_level=(layer == "LEVEL"))
                    if resolved_target is None:
                        if record_syntax_warnings:
                            self.diagnostics.append(
                                Diagnostic("UNRESOLVED_RUN", "ERROR", disp, line_no, f"Unresolved 'run'/'include' target: '{raw_target}'.", abs_str)
                            )
                    else:
                        discovered_runs.append(resolved_target)
                continue

            # Strip trailing '-> v_*' return assignment before parsing Class.method args
            stmt_text = RE_RETURN_BIND.sub("", stripped)

            m_stmt = RE_STATEMENT.match(stmt_text)
            if not m_stmt:
                continue

            cls_orig = m_stmt.group(1)
            method_orig = m_stmt.group(2)
            cls_name = cls_orig.lower()
            method_name = method_orig.lower()
            args_str = (m_stmt.group(3) or "").strip()
            args = args_str.split()

            if record_syntax_warnings and self.strict_mdt and self.ref.loaded_mdt:
                if cls_name in self.ref.mdt_classes and not self.ref.is_known_mdt_property(cls_name, method_name):
                    self.diagnostics.append(
                        Diagnostic(
                            "UNKNOWN_MDT_PROPERTY",
                            "WARN",
                            disp,
                            line_no,
                            f"Property '{cls_orig}.{method_orig}' is not listed in MDT documentation.",
                            abs_str,
                        )
                    )

            if cls_name == "objecttemplate":
                if method_name == "create" and len(args) >= 2:
                    t_type, t_name = args[0], args[1]
                    t_type_l = t_type.lower()
                    if record_syntax_warnings:
                        if t_type_l in BFV_ONLY_OBJECT_TYPES:
                            self.diagnostics.append(
                                Diagnostic(
                                    "BFV_ONLY_TYPE",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"ObjectTemplate type '{t_type}' is Battlefield Vietnam-only and not supported in BF1942.",
                                    abs_str,
                                )
                            )
                        elif t_type_l != "genericfirearm" and t_type_l not in self.ref.object_types:
                            self.diagnostics.append(
                                Diagnostic(
                                    "UNKNOWN_TEMPLATE_TYPE",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Unknown ObjectTemplate type '{t_type}'.",
                                    abs_str,
                                )
                            )

                    t_key = t_name.lower()
                    rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", t_type, layer, disp)
                    current_obj = rec
                    current_geom = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if method_name == "active" and len(args) >= 1:
                    t_name = args[0]
                    t_key = t_name.lower()
                    rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", None, layer, disp)
                    current_obj = rec
                    current_geom = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "active", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if current_obj is not None:
                    if active_block:
                        active_block.lines.append(raw_line)
                        active_block.end_line = line_no

                    if record_syntax_warnings and current_obj.template_type:
                        ok = self.ref.is_property_valid_for_type("objectTemplate", current_obj.template_type, method_name)
                        if ok is False:
                            self.diagnostics.append(
                                Diagnostic(
                                    "PROPERTY_TYPE_MISMATCH",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Property 'ObjectTemplate.{method_orig}' is not supported on '{current_obj.template_type}' in BF1942_r.exe (likely a silent no-op).",
                                    abs_str,
                                )
                            )

                    if method_name == "addtemplate" and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "addTemplate", abs_str))
                    elif method_name == "removetemplate" and len(args) >= 1:
                        # Remove indexed addTemplate slot if valid integer index
                        if RE_INT.match(args[0]):
                            idx = int(args[0])
                            add_indices = [i for i, ch in enumerate(current_obj.children) if ch[3] == "addTemplate"]
                            if 0 <= idx < len(add_indices):
                                current_obj.children.pop(add_indices[idx])
                    elif method_name == "setobjecttemplate" and len(args) >= 2:
                        current_obj.children.append((args[1].lower(), disp, line_no, f"setObjectTemplate(team {args[0]})", abs_str))
                    elif method_name == "template" and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "template(Emitter)", abs_str))
                    elif method_name == "projectiletemplate" and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "projectileTemplate", abs_str))
                    elif method_name == "addarmoreffect" and len(args) >= 2:
                        current_obj.children.append((args[1].lower(), disp, line_no, f"addArmorEffect({args[0]})", abs_str))
                    elif method_name in ("geometry", "setgeometry") and len(args) >= 1:
                        current_obj.geometries.append((args[0].lower(), disp, line_no, abs_str))
                    elif method_name == "setteamgeometry" and len(args) >= 2:
                        current_obj.geometries.append((args[1].lower(), disp, line_no, abs_str))
                    elif method_name in ("networkableinfo", "setnetworkableinfo") and len(args) >= 1:
                        current_obj.networkables.append((args[0].lower(), disp, line_no, abs_str))
                    elif method_name == "lodselector" and len(args) >= 1:
                        current_obj.lod_selectors.append((args[0].lower(), disp, line_no, abs_str))
                    elif method_name == "loadsoundscript" and len(args) >= 1:
                        current_obj.sound_scripts.append((args_str, disp, line_no, fpath))
                    elif method_name == "aitemplate" and len(args) >= 1:
                        current_obj.ai_templates.append((args[0].lower(), disp, line_no, abs_str))

            elif cls_name == "geometrytemplate":
                if method_name == "create" and len(args) >= 2:
                    g_type, g_name = args[0], args[1]
                    g_key = g_name.lower()
                    rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", g_type, layer, disp)
                    current_geom = rec
                    current_obj = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if method_name == "active" and len(args) >= 1:
                    g_name = args[0]
                    g_key = g_name.lower()
                    rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", None, layer, disp)
                    current_geom = rec
                    current_obj = current_net = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "active", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if current_geom is not None:
                    if active_block:
                        active_block.lines.append(raw_line)
                        active_block.end_line = line_no

                    if record_syntax_warnings and current_geom.template_type:
                        ok = self.ref.is_property_valid_for_type("geometryTemplate", current_geom.template_type, method_name)
                        if ok is False:
                            self.diagnostics.append(
                                Diagnostic(
                                    "PROPERTY_TYPE_MISMATCH",
                                    "WARN",
                                    disp,
                                    line_no,
                                    f"Property 'GeometryTemplate.{method_orig}' is not supported on '{current_geom.template_type}' in BF1942_r.exe (likely a silent no-op).",
                                    abs_str,
                                )
                            )

                    if method_name == "file" and len(args) >= 1:
                        current_geom.mesh_files.append((args[0], disp, line_no, abs_str))

            elif cls_name == "networkableinfo":
                if method_name == "createnewinfo" and len(args) >= 1:
                    n_name = args[0]
                    n_key = n_name.lower()
                    rec = self._get_or_create_template(self.networkable_infos, n_key, n_name, "NetworkableInfo", "NetworkableInfo", layer, disp)
                    current_net = rec
                    current_obj = current_geom = current_lod = current_ai = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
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
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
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
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
                    rec.blocks.append(active_block)
                    continue
                if current_ai is not None and active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no

            elif cls_name == "object" and method_name == "create" and len(args) >= 1:
                if layer in ("LEVEL", "FILE"):
                    self.placed_objects.append((args[0].lower(), disp, line_no, abs_str))
                active_block = None

        # Post-file structural checks
        if record_syntax_warnings:
            if in_block_comment:
                self.diagnostics.append(
                    Diagnostic("SYNTAX_UNCLOSED_REM", "ERROR", disp, block_comment_start, "Unclosed 'beginrem' block comment.", abs_str)
                )
            for open_if_line in if_stack:
                self.diagnostics.append(
                    Diagnostic("SYNTAX_UNCLOSED_IF", "ERROR", disp, open_if_line, "Unclosed 'if' statement (missing 'endif').", abs_str)
                )

        return discovered_runs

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
        if t_type and not rec.template_type:
            rec.template_type = t_type

        if layer == "LEVEL" and any(l not in ("LEVEL", "FILE") for l in rec.defined_layers):
            if disp_file not in self.overrides[key]:
                self.overrides[key].append(disp_file)

        if layer not in rec.defined_layers:
            rec.defined_layers.append(layer)
        return rec

    def validate_references(self, target_layers: Tuple[str, ...] = ("LEVEL", "FILE")) -> None:
        """Validates all references originating from LEVEL or standalone FILE layers."""
        has_base = bool(self.vfs.base_files)
        missing_ref_sev = "ERROR" if has_base else "WARN"

        # 1. Check all Object.create placements
        for tpl_key, disp, line_no, abs_str in self.placed_objects:
            if tpl_key not in self.object_templates:
                self.diagnostics.append(
                    Diagnostic(
                        "MISSING_TEMPLATE",
                        missing_ref_sev,
                        disp,
                        line_no,
                        f"Placed object references unknown ObjectTemplate '{tpl_key}'.",
                        abs_str,
                    )
                )

        # 2. Check ObjectTemplates touched by target layers
        for rec in self.object_templates.values():
            if not any(ly in rec.defined_layers for ly in target_layers):
                continue

            for child_key, disp, line_no, rel, abs_str in rec.children:
                if child_key not in self.object_templates:
                    self.diagnostics.append(
                        Diagnostic(
                            "MISSING_TEMPLATE",
                            missing_ref_sev,
                            disp,
                            line_no,
                            f"Missing template '{child_key}' referenced via {rel} in '{rec.name}'.",
                            abs_str,
                        )
                    )

            for geom_key, disp, line_no, abs_str in rec.geometries:
                if geom_key not in self.geometry_templates:
                    self.diagnostics.append(
                        Diagnostic(
                            "MISSING_GEOMETRY",
                            "WARN",
                            disp,
                            line_no,
                            f"GeometryTemplate '{geom_key}' not found in indexed .con files (used by '{rec.name}').",
                            abs_str,
                        )
                    )

            for net_key, disp, line_no, abs_str in rec.networkables:
                if net_key not in self.networkable_infos:
                    self.diagnostics.append(
                        Diagnostic(
                            "MISSING_NETWORKABLE",
                            "WARN",
                            disp,
                            line_no,
                            f"NetworkableInfo '{net_key}' not found via NetworkableInfo.createNewInfo (used by '{rec.name}').",
                            abs_str,
                        )
                    )

            for lod_key, disp, line_no, abs_str in rec.lod_selectors:
                if lod_key not in self.lod_selectors:
                    self.diagnostics.append(
                        Diagnostic(
                            "MISSING_LOD_SELECTOR",
                            "WARN",
                            disp,
                            line_no,
                            f"LodSelectorTemplate '{lod_key}' not found (used by '{rec.name}').",
                            abs_str,
                        )
                    )

            for raw_ssc, disp, line_no, src_path in rec.sound_scripts:
                in_level = "LEVEL" in rec.defined_layers
                resolved = self.vfs.resolve_relative_file(src_path, raw_ssc, in_level=in_level, allow_con_suffix=False)
                if resolved is None:
                    self.diagnostics.append(
                        Diagnostic(
                            "MISSING_SOUND_SCRIPT",
                            "WARN",
                            disp,
                            line_no,
                            f"Sound script '{raw_ssc}' not found on disk (used by '{rec.name}').",
                            str(src_path),
                        )
                    )

        # 3. Check GeometryTemplate mesh files touched by target layers
        if self.vfs.mesh_stems:
            for rec in self.geometry_templates.values():
                if not any(ly in rec.defined_layers for ly in target_layers):
                    continue
                if (rec.template_type or "").lower() == "patchterrain":
                    continue
                for mesh_ref, disp, line_no, abs_str in rec.mesh_files:
                    if not self.vfs.has_mesh(mesh_ref):
                        self.diagnostics.append(
                            Diagnostic(
                                "MISSING_MESH",
                                "WARN",
                                disp,
                                line_no,
                                f"Mesh file '{mesh_ref}' not found in standardmesh/ (used by GeometryTemplate '{rec.name}').",
                                abs_str,
                            )
                        )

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

            node["sources"] = [
                {"layer": blk.layer, "file": blk.file_path, "line": blk.start_line, "action": blk.action}
                for blk in rec.blocks
            ]
            node["geometries"] = []
            for geom_key, _, _, _ in rec.geometries:
                if geom_key in self.geometry_templates:
                    grec = self.geometry_templates[geom_key]
                    node["geometries"].append({
                        "name": grec.name,
                        "layers": list(grec.defined_layers),
                        "meshes": [
                            {"file": mref, "ok": self.vfs.has_mesh(mref)}
                            for mref, _, _, _ in grec.mesh_files
                        ],
                    })
                else:
                    node["geometries"].append({"name": geom_key, "missing": True})

            node["networkables"] = [
                {"name": n_key, "missing": n_key not in self.networkable_infos}
                for n_key, _, _, _ in rec.networkables
            ]
            node["lod_selectors"] = [
                {"name": l_key, "missing": l_key not in self.lod_selectors}
                for l_key, _, _, _ in rec.lod_selectors
            ]
            node["sound_scripts"] = [
                {
                    "path": raw_ssc,
                    "ok": self.vfs.resolve_relative_file(
                        src_p, raw_ssc, in_level=("LEVEL" in rec.defined_layers), allow_con_suffix=False
                    ) is not None,
                }
                for raw_ssc, _, _, src_p in rec.sound_scripts
            ]
            node["children"] = [
                build_node(c_key, c_rel)
                for c_key, _, _, c_rel, _ in rec.children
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
            for g_key, _, _, _ in rec.geometries:
                geom_keys.add(g_key)
            for n_key, _, _, _ in rec.networkables:
                net_keys.add(n_key)
            for l_key, _, _, _ in rec.lod_selectors:
                lod_keys.add(l_key)
            for c_key, _, _, _, _ in rec.children:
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
                out.extend(blk.lines)
                out.append("")

        for g_key in sorted(geom_keys):
            if g_key in self.geometry_templates:
                grec = self.geometry_templates[g_key]
                out.append(f"rem --- GeometryTemplate: {grec.name} ({grec.template_type or 'Unknown'}) ---")
                for blk in grec.blocks:
                    out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                    out.extend(blk.lines)
                    out.append("")

        for l_key in sorted(lod_keys):
            if l_key in self.lod_selectors:
                lrec = self.lod_selectors[l_key]
                out.append(f"rem --- LodSelectorTemplate: {lrec.name} ({lrec.template_type or 'Unknown'}) ---")
                for blk in lrec.blocks:
                    out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                    out.extend(blk.lines)
                    out.append("")

        for n_key in sorted(net_keys):
            if n_key in self.networkable_infos:
                nrec = self.networkable_infos[n_key]
                out.append(f"rem --- NetworkableInfo: {nrec.name} ---")
                for blk in nrec.blocks:
                    out.append(f"rem Source: [{blk.layer}] {blk.file_path} (lines {blk.start_line}-{blk.end_line})")
                    out.extend(blk.lines)
                    out.append("")

        return "\n".join(out)

    def _display_path(self, fpath: Path) -> str:
        resolved = fpath.resolve()
        if self.vfs.level_dir:
            try:
                return f"[LEVEL]/{resolved.relative_to(self.vfs.level_dir).as_posix()}"
            except ValueError:
                pass
        for bdir in self.vfs.base_dirs:
            try:
                return f"[BASE]/{resolved.relative_to(bdir).as_posix()}"
            except ValueError:
                pass
        return str(resolved)


# --- Schema Extractor (for LSP & Grounding) ---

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
    """Scans all .con/.inc files to produce a verified command & constants dictionary."""
    commands: Dict[str, Dict[str, Any]] = {}
    constants: Set[str] = set()

    all_paths: List[Path] = [
        p for _, p in vfs.base_files.values() if p.suffix.lower() in (".con", ".inc")
    ] + [
        p for p in vfs.level_files.values() if p.suffix.lower() in (".con", ".inc")
    ]

    for fpath in all_paths:
        in_block_comment = False
        try:
            lines = fpath.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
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
                continue

            full_cmd = f"{m_stmt.group(1)}.{m_stmt.group(2)}"
            cmd_key = full_cmd.lower()
            args_str = (m_stmt.group(3) or "").strip()
            sig = " ".join(infer_arg_type(tok) for tok in args_str.split()) if args_str else ""

            if cmd_key not in commands:
                commands[cmd_key] = {
                    "command": full_cmd,
                    "count": 0,
                    "signatures": set(),
                    "examples": [],
                }
            entry = commands[cmd_key]
            entry["count"] = int(entry["count"]) + 1
            entry["signatures"].add(sig)
            if len(entry["examples"]) < 3 and stripped not in entry["examples"]:
                entry["examples"].append(stripped)

    serialized_commands = {}
    for _, entry in sorted(commands.items(), key=lambda kv: kv[1]["command"].lower()):
        serialized_commands[entry["command"]] = {
            "count": entry["count"],
            "signatures": sorted(entry["signatures"]),
            "examples": entry["examples"],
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
        description="BF1942 (Refractor 1) Static Validator, Level Dependency Tracer, Context Bundler & Schema Extractor."
    )
    parser.add_argument(
        "--base",
        type=Path,
        action="append",
        default=[],
        help="Path to unpacked base/mod root containing objects/, standardmesh/, etc. Can be repeated.",
    )
    parser.add_argument(
        "--use-local-paths",
        action="store_true",
        help="Automatically load 'bf-dev' from gitignored local-paths.json as a base layer if --base is omitted.",
    )
    parser.add_argument(
        "--level",
        type=Path,
        default=None,
        help="Path to unpacked level directory (e.g., Battle_of_Britain).",
    )
    parser.add_argument(
        "--file",
        type=Path,
        action="append",
        default=[],
        help="Standalone .con/.inc file(s) to check (can be repeated).",
    )
    parser.add_argument(
        "--strict-mdt",
        action="store_true",
        help="Warn on Class.property commands not found in data/mdt-docs.json.",
    )

    subparsers = parser.add_subparsers(dest="command", required=True)

    p_check = subparsers.add_parser("check", help="Validate scripts, detect orphans, overrides, BF2 contamination, and broken references.")
    p_check.add_argument("--json", action="store_true", dest="as_json", help="Emit machine-readable JSON output.")

    p_trace = subparsers.add_parser("trace", help="Print the full dependency tree for a specific ObjectTemplate.")
    p_trace.add_argument("template", help="Template name (case-insensitive), e.g., Ju88A or Stratos.")
    p_trace.add_argument("--json", action="store_true", dest="as_json", help="Emit machine-readable JSON output.")

    p_bundle = subparsers.add_parser("bundle", help="Export a self-contained context bundle for a template.")
    p_bundle.add_argument("template", help="Template name (case-insensitive).")
    p_bundle.add_argument("-o", "--output", type=Path, required=True, help="Output file path (.con or .txt).")

    p_schema = subparsers.add_parser("schema", help="Extract verified BF1942 command dictionary JSON.")
    p_schema.add_argument("-o", "--output", type=Path, default=Path("bf1942_schema.json"), help="Output JSON path.")

    args = parser.parse_args()

    base_dirs: List[Path] = list(args.base)
    if not base_dirs and args.use_local_paths:
        lp_base = load_local_base_path()
        if lp_base:
            base_dirs.append(lp_base)

    if not base_dirs and not args.level and not args.file:
        parser.error("Provide at least one of --base, --level, --file, or --use-local-paths.")

    vfs = VFSIndex(base_dirs=base_dirs, level_dir=args.level)

    if args.command == "schema":
        schema = extract_schema(vfs)
        args.output.write_text(json.dumps(schema, indent=2), encoding="utf-8")
        print(f"Schema extracted: {schema['total_commands']} commands, {schema['total_constants']} constants -> {args.output}")
        return 0

    ref = ReferenceData()
    analyzer = BF42Analyzer(vfs, ref=ref, strict_mdt=args.strict_mdt)
    if base_dirs:
        analyzer.load_base_objects()
    if args.level:
        analyzer.load_level()
    if args.file:
        analyzer.load_standalone_files(args.file)
    if args.level or args.file:
        analyzer.validate_references()

    if args.command == "check":
        errors = [d for d in analyzer.diagnostics if d.severity == "ERROR"]
        warns = [d for d in analyzer.diagnostics if d.severity == "WARN"]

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
                },
                "overrides": {
                    (analyzer.object_templates[k].name if k in analyzer.object_templates else k): files
                    for k, files in sorted(analyzer.overrides.items())
                },
                "diagnostics": [d.to_dict() for d in analyzer.diagnostics],
            }
            print(json.dumps(payload, indent=2))
            return 1 if errors else 0

        print(
            f"Indexed ObjectTemplates: {len(analyzer.object_templates)} | "
            f"GeometryTemplates: {len(analyzer.geometry_templates)} | "
            f"NetworkableInfos: {len(analyzer.networkable_infos)} | "
            f"LodSelectors: {len(analyzer.lod_selectors)}"
        )
        if args.level:
            print(f"Executed level scripts: {len(analyzer.executed_level_files)} | Placed objects: {len(analyzer.placed_objects)}")
            if analyzer.overrides:
                print("\n--- Level Overrides over Base ---")
                for tpl_key, files in sorted(analyzer.overrides.items()):
                    name = analyzer.object_templates[tpl_key].name if tpl_key in analyzer.object_templates else tpl_key
                    print(f"  {name}: {', '.join(files)}")

        if analyzer.diagnostics:
            print("\n--- Diagnostics ---")
            for diag in analyzer.diagnostics:
                print(diag.format())

        print(f"\nSummary: {len(errors)} error(s), {len(warns)} warning(s).")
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
        args.output.write_text(content, encoding="utf-8")
        print(f"Bundle written to {args.output}")
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
