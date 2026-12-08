
#!/usr/bin/env python3
"""
Battlefield 1942 (Refractor 1) Static Validator, Level Dependency Tracer,
LLM Context Bundler, and Command Schema Extractor.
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
from typing import Dict, List, Optional, Set, Tuple


# --- Regex Patterns ---

RE_LINE_COMMENT = re.compile(r"^rem(?:\s|$)", re.IGNORECASE)
RE_BEGIN_REM = re.compile(r"^beginrem(?:\s|$)", re.IGNORECASE)
RE_END_REM = re.compile(r"^endrem(?:\s|$)", re.IGNORECASE)
RE_IF = re.compile(r"^if(?:\s|$)", re.IGNORECASE)
RE_ELSE = re.compile(r"^else(?:\s|$)", re.IGNORECASE)
RE_ENDIF = re.compile(r"^endif(?:\s|$)", re.IGNORECASE)
RE_RUN = re.compile(r"^(?:run|include)\s+(.+)$", re.IGNORECASE)
RE_STATEMENT = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$")
RE_CONST_C = re.compile(r"\bc_[A-Za-z0-9_]+\b")
RE_VEC3 = re.compile(r"^-?\d+(?:\.\d+)?/-?\d+(?:\.\d+)?/-?\d+(?:\.\d+)?$")
RE_INT = re.compile(r"^-?\d+$")
RE_FLOAT = re.compile(r"^-?\d+\.\d+(?:[eE][+-]?\d+)?$")

# Patterns indicating Battlefield 2 (Refractor 2) contamination
BF2_CONTAMINATION_RULES: List[Tuple[re.Pattern, str]] = [
    (re.compile(r"\bObjectTemplate\.activeSafe\b", re.IGNORECASE), "BF2 syntax 'activeSafe' does not exist in BF1942; use 'ObjectTemplate.active'."),
    (re.compile(r"\bETNewCar2\b|\bnewCar2\.", re.IGNORECASE), "BF2 physics engine 'ETNewCar2/newCar2' does not exist in BF1942; use 'c_ETCar'."),
    (re.compile(r"\bGenericFireArm\b", re.IGNORECASE), "BF2 template type 'GenericFireArm' does not exist in BF1942; use 'FireArms'."),
    (re.compile(r"\.tweak\b", re.IGNORECASE), "BF2 '.tweak' files are not used in BF1942."),
    (re.compile(r"\bimport\s+bf2\b|\bhost\.registerHandler\b", re.IGNORECASE), "BF2 Python scripting is not natively supported in BF1942 .con files."),
]

LEVEL_ENTRY_FILES = (
    "init.con",
    "conquest.con",
    "ctf.con",
    "tdm.con",
    "coop.con",
    "singleplayer.con",
)


# --- Data Models ---

@dataclass
class Diagnostic:
    severity: str  # "ERROR" or "WARN"
    file_path: str
    line_no: int
    message: str

    def format(self) -> str:
        return f"{self.file_path}:{self.line_no}: [{self.severity}] {self.message}"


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
    kind: str  # "ObjectTemplate" or "GeometryTemplate"
    template_type: Optional[str] = None
    defined_layers: List[str] = field(default_factory=list)
    children: List[Tuple[str, str, int, str]] = field(default_factory=list)  # (child_lower, file, line, relation)
    geometries: List[Tuple[str, str, int]] = field(default_factory=list)     # (geom_lower, file, line)
    mesh_files: List[Tuple[str, str, int]] = field(default_factory=list)     # (mesh_name, file, line)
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
            for root, _, files in os.walk(bdir):
                root_path = Path(root)
                for fname in files:
                    fpath = root_path / fname
                    rel = fpath.relative_to(bdir).as_posix().lower()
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
            if rel_lower.startswith("standardmesh/"):
                sub = rel_lower[len("standardmesh/"):]
                self.mesh_relpaths.add(sub)
                self.mesh_relpaths.add(sub.rsplit(".", 1)[0])

    def has_mesh(self, mesh_ref: str) -> bool:
        cleaned = mesh_ref.strip().strip('"').replace("\\", "/").lower()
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

    def resolve_run_target(self, current_file: Path, raw_target: str, in_level: bool) -> Optional[Tuple[str, Path]]:
        """Resolves a 'run' or 'include' target path case-insensitively."""
        target = raw_target.strip().replace("\\", "/")
        if not target:
            return None

        # Strip optional arguments after unquoted path (e.g., "run Init/Sky host")
        if target.startswith('"'):
            end_quote = target.find('"', 1)
            target = target[1:end_quote] if end_quote != -1 else target.strip('"')
        else:
            target = target.split()[0]

        candidates_suffix = [target.lower()]
        if not target.lower().endswith((".con", ".inc", ".ai", ".ssc")):
            candidates_suffix.append(target.lower() + ".con")

        # 1. Try relative to current file's directory
        current_parent = current_file.parent
        for cand in candidates_suffix:
            # Handle relative path resolution safely
            if in_level and self.level_dir:
                try:
                    rel_parent = current_parent.relative_to(self.level_dir)
                    joined = os.path.normpath((rel_parent / cand).as_posix()).replace("\\", "/").lower()
                    if joined in self.level_files:
                        return ("LEVEL", self.level_files[joined])
                except ValueError:
                    pass

            # Also check direct filesystem resolution relative to current file
            direct = (current_parent / cand)
            if direct.is_file():
                layer = "LEVEL" if (self.level_dir and self._is_under(direct, self.level_dir)) else "BASE"
                return (layer, direct.resolve())

        # 2. Try relative to level root
        if in_level and self.level_dir:
            for cand in candidates_suffix:
                norm = os.path.normpath(cand).replace("\\", "/").lstrip("./").lower()
                if norm in self.level_files:
                    return ("LEVEL", self.level_files[norm])
                # Handle paths written as "bf1942/levels/<mapname>/..."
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
            # Handle "../../objects/..." style paths from inside a level folder
            if "objects/" in norm:
                idx = norm.find("objects/")
                sub = norm[idx:]
                if sub in self.base_files:
                    return self.base_files[sub]

        return None

    @staticmethod
    def _is_under(path: Path, parent: Path) -> bool:
        try:
            path.resolve().relative_to(parent.resolve())
            return True
        except ValueError:
            return False


# --- Analyzer Engine ---

class BF42Analyzer:
    """Parses BF1942 .con/.inc files, validates syntax, and builds dependency graphs."""

    def __init__(self, vfs: VFSIndex) -> None:
        self.vfs = vfs
        self.object_templates: Dict[str, TemplateRecord] = {}
        self.geometry_templates: Dict[str, TemplateRecord] = {}
        self.placed_objects: List[Tuple[str, str, int]] = []  # (template_lower, file, line)
        self.diagnostics: List[Diagnostic] = []
        self.executed_level_files: Set[Path] = set()
        self.overrides: Dict[str, List[str]] = defaultdict(list)  # template_lower -> level files modifying it

    def load_base_objects(self) -> None:
        """Scans all .con/.inc files under objects/ in base layers."""
        con_files = [
            (layer, path)
            for rel, (layer, path) in sorted(self.vfs.base_files.items())
            if rel.startswith("objects/") and path.suffix.lower() in (".con", ".inc")
        ]
        for layer, path in con_files:
            self._parse_file(path, layer=layer, follow_runs=False, record_syntax_warnings=False)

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
                Diagnostic("ERROR", str(self.vfs.level_dir), 1, "No Init.con or gamemode entry file found in level directory.")
            )
            return

        for entry in entry_paths:
            self._execute_recursive(entry, layer="LEVEL", visited=visited_runs)

        # Detect orphan .con files inside the level directory
        for rel, fpath in sorted(self.vfs.level_files.items()):
            if fpath.suffix.lower() in (".con", ".inc") and fpath.resolve() not in self.executed_level_files:
                self.diagnostics.append(
                    Diagnostic("WARN", self._display_path(fpath), 1, "Orphan file: never reached by any 'run' or 'include' from level entry points.")
                )

    def _execute_recursive(self, fpath: Path, layer: str, visited: Set[Path]) -> None:
        resolved = fpath.resolve()
        if resolved in visited:
            return
        visited.add(resolved)
        if layer == "LEVEL":
            self.executed_level_files.add(resolved)

        run_targets = self._parse_file(resolved, layer=layer, follow_runs=True, record_syntax_warnings=(layer == "LEVEL"))
        for target_layer, target_path in run_targets:
            self._execute_recursive(target_path, layer=target_layer, visited=visited)

    def _parse_file(
        self,
        fpath: Path,
        layer: str,
        follow_runs: bool,
        record_syntax_warnings: bool,
    ) -> List[Tuple[str, Path]]:
        disp = self._display_path(fpath)
        in_block_comment = False
        block_comment_start = 0
        if_stack: List[int] = []

        current_obj: Optional[TemplateRecord] = None
        current_geom: Optional[TemplateRecord] = None
        active_block: Optional[CodeBlock] = None
        discovered_runs: List[Tuple[str, Path]] = []

        try:
            raw_lines = fpath.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError as exc:
            self.diagnostics.append(Diagnostic("ERROR", disp, 1, f"Could not read file: {exc}"))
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
                    self.diagnostics.append(Diagnostic("ERROR", disp, line_no, "Unexpected 'endrem' without matching 'beginrem'."))
                continue

            if RE_LINE_COMMENT.match(stripped):
                continue

            # Check BF2 contamination in level files
            if record_syntax_warnings:
                for pattern, msg in BF2_CONTAMINATION_RULES:
                    if pattern.search(stripped):
                        self.diagnostics.append(Diagnostic("ERROR", disp, line_no, msg))

            # Conditional blocks tracking
            if RE_IF.match(stripped):
                if_stack.append(line_no)
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ELSE.match(stripped):
                if not if_stack and record_syntax_warnings:
                    self.diagnostics.append(Diagnostic("ERROR", disp, line_no, "Unexpected 'else' without matching 'if'."))
                if active_block:
                    active_block.lines.append(raw_line)
                    active_block.end_line = line_no
                continue

            if RE_ENDIF.match(stripped):
                if if_stack:
                    if_stack.pop()
                elif record_syntax_warnings:
                    self.diagnostics.append(Diagnostic("ERROR", disp, line_no, "Unexpected 'endif' without matching 'if'."))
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
                                Diagnostic("ERROR", disp, line_no, f"Unresolved 'run' target: '{raw_target}'.")
                            )
                    else:
                        discovered_runs.append(resolved_target)
                continue

            # Standard Class.method statement
            m_stmt = RE_STATEMENT.match(stripped)
            if not m_stmt:
                continue

            cls_name = m_stmt.group(1).lower()
            method_name = m_stmt.group(2).lower()
            args_str = (m_stmt.group(3) or "").strip()
            args = args_str.split()

            if cls_name == "objecttemplate":
                if method_name == "create" and len(args) >= 2:
                    t_type, t_name = args[0], args[1]
                    t_key = t_name.lower()
                    rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", t_type, layer, disp)
                    current_obj = rec
                    current_geom = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if method_name == "active" and len(args) >= 1:
                    t_name = args[0]
                    t_key = t_name.lower()
                    rec = self._get_or_create_template(self.object_templates, t_key, t_name, "ObjectTemplate", None, layer, disp)
                    current_obj = rec
                    current_geom = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "active", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if current_obj is not None:
                    if active_block:
                        active_block.lines.append(raw_line)
                        active_block.end_line = line_no

                    if method_name == "addtemplate" and len(args) >= 1:
                        current_obj.children.append((args[0].lower(), disp, line_no, "addTemplate"))
                    elif method_name == "setobjecttemplate" and len(args) >= 2:
                        current_obj.children.append((args[1].lower(), disp, line_no, f"setObjectTemplate(team {args[0]})"))
                    elif method_name == "setgeometry" and len(args) >= 1:
                        current_obj.geometries.append((args[0].lower(), disp, line_no))

            elif cls_name == "geometrytemplate":
                if method_name == "create" and len(args) >= 2:
                    g_type, g_name = args[0], args[1]
                    g_key = g_name.lower()
                    rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", g_type, layer, disp)
                    current_geom = rec
                    current_obj = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "create", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if method_name == "active" and len(args) >= 1:
                    g_name = args[0]
                    g_key = g_name.lower()
                    rec = self._get_or_create_template(self.geometry_templates, g_key, g_name, "GeometryTemplate", None, layer, disp)
                    current_geom = rec
                    current_obj = None
                    active_block = CodeBlock(layer, disp, line_no, line_no, "active", [raw_line])
                    rec.blocks.append(active_block)
                    continue

                if current_geom is not None:
                    if active_block:
                        active_block.lines.append(raw_line)
                        active_block.end_line = line_no

                    if method_name == "file" and len(args) >= 1:
                        current_geom.mesh_files.append((args[0], disp, line_no))

            elif cls_name == "object" and method_name == "create" and len(args) >= 1:
                if layer == "LEVEL":
                    self.placed_objects.append((args[0].lower(), disp, line_no))
                active_block = None

        # Post-file structural checks
        if record_syntax_warnings:
            if in_block_comment:
                self.diagnostics.append(Diagnostic("ERROR", disp, block_comment_start, "Unclosed 'beginrem' block comment."))
            for open_if_line in if_stack:
                self.diagnostics.append(Diagnostic("ERROR", disp, open_if_line, "Unclosed 'if' statement (missing 'endif')."))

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

        if layer == "LEVEL" and any(l != "LEVEL" for l in rec.defined_layers):
            if disp_file not in self.overrides[key]:
                self.overrides[key].append(disp_file)

        if layer not in rec.defined_layers:
            rec.defined_layers.append(layer)
        return rec

    def validate_level_references(self) -> None:
        """Validates all references originating from LEVEL files or placed objects."""
        # 1. Check all Object.create placements in the level
        for tpl_key, disp, line_no in self.placed_objects:
            if tpl_key not in self.object_templates:
                self.diagnostics.append(
                    Diagnostic("ERROR", disp, line_no, f"Placed object references unknown ObjectTemplate '{tpl_key}'.")
                )

        # 2. Check templates touched by LEVEL
        for rec in self.object_templates.values():
            if "LEVEL" not in rec.defined_layers:
                continue
            for child_key, disp, line_no, rel in rec.children:
                if child_key not in self.object_templates:
                    self.diagnostics.append(
                        Diagnostic("ERROR", disp, line_no, f"Missing child template '{child_key}' referenced via {rel} in '{rec.name}'.")
                    )
            for geom_key, disp, line_no in rec.geometries:
                if geom_key not in self.geometry_templates:
                    self.diagnostics.append(
                        Diagnostic("WARN", disp, line_no, f"GeometryTemplate '{geom_key}' not found in indexed .con files (used by '{rec.name}').")
                    )

        # 3. Check GeometryTemplate mesh files touched by LEVEL
        for rec in self.geometry_templates.values():
            if "LEVEL" not in rec.defined_layers:
                continue
            for mesh_ref, disp, line_no in rec.mesh_files:
                if not self.vfs.has_mesh(mesh_ref):
                    self.diagnostics.append(
                        Diagnostic("WARN", disp, line_no, f"Mesh file '{mesh_ref}' not found in standardmesh/ (used by GeometryTemplate '{rec.name}').")
                    )

    def trace_template(self, root_name: str) -> str:
        """Builds a human-readable dependency tree for a single ObjectTemplate."""
        key = root_name.lower()
        if key not in self.object_templates:
            matches = [r.name for k, r in self.object_templates.items() if key in k][:10]
            hint = f" Did you mean: {', '.join(matches)}" if matches else ""
            return f"Template '{root_name}' not found.{hint}"

        lines: List[str] = []
        visited: Set[str] = set()

        def walk(t_key: str, indent: str, relation: str) -> None:
            if t_key not in self.object_templates:
                lines.append(f"{indent}{relation} -> [MISSING] {t_key}")
                return

            rec = self.object_templates[t_key]
            layers_tag = "+".join(rec.defined_layers)
            t_type = rec.template_type or "UnknownType"
            cycle_marker = " (already shown)" if t_key in visited else ""
            lines.append(f"{indent}{relation} [{layers_tag}] {rec.name} ({t_type}){cycle_marker}")

            if t_key in visited:
                return
            visited.add(t_key)

            sub_indent = indent + "    "
            # Show unique source files touching this template
            files_seen: List[str] = []
            for blk in rec.blocks:
                tag = f"[{blk.layer}] {blk.file_path}:{blk.start_line} ({blk.action})"
                if tag not in files_seen:
                    files_seen.append(tag)
            for ftag in files_seen:
                lines.append(f"{sub_indent}@ {ftag}")

            # Show geometries
            for geom_key, _, _ in rec.geometries:
                if geom_key in self.geometry_templates:
                    grec = self.geometry_templates[geom_key]
                    glayers = "+".join(grec.defined_layers)
                    meshes = []
                    for mref, _, _ in grec.mesh_files:
                        status = "OK" if self.vfs.has_mesh(mref) else "MISSING MESH"
                        meshes.append(f"{mref} ({status})")
                    mesh_info = f" -> {', '.join(meshes)}" if meshes else ""
                    lines.append(f"{sub_indent}* Geometry [{glayers}] {grec.name}{mesh_info}")
                else:
                    lines.append(f"{sub_indent}* Geometry [MISSING] {geom_key}")

            # Recurse into children
            for child_key, _, _, child_rel in rec.children:
                walk(child_key, sub_indent, f"|- {child_rel}:")

        walk(key, "", "ROOT:")
        return "\n".join(lines)

    def build_llm_bundle(self, root_name: str) -> str:
        """Collects all .con blocks for a template and its recursive dependencies into one file."""
        key = root_name.lower()
        if key not in self.object_templates:
            raise KeyError(f"Template '{root_name}' not found.")

        obj_order: List[str] = []
        geom_keys: Set[str] = set()
        queue: deque[str] = deque([key])
        seen: Set[str] = set()

        while queue:
            cur = queue.popleft()
            if cur in seen or cur not in self.object_templates:
                continue
            seen.add(cur)
            obj_order.append(cur)
            rec = self.object_templates[cur]
            for g_key, _, _ in rec.geometries:
                geom_keys.add(g_key)
            for c_key, _, _, _ in rec.children:
                if c_key not in seen:
                    queue.append(c_key)

        out: List[str] = [
            f"rem ============================================================================",
            f"rem BF1942 (Refractor 1) Resolved Context Bundle for: {self.object_templates[key].name}",
            f"rem Total ObjectTemplates: {len(obj_order)} | GeometryTemplates: {len(geom_keys)}",
            f"rem STRICT TARGET: Battlefield 1942 (.con). Do NOT use BF2 syntax or Python.",
            f"rem ============================================================================",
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


# --- Schema Extractor (for LSP & LLM Grounding) ---

def infer_arg_type(token: str) -> str:
    if RE_VEC3.match(token):
        return "<vec3>"
    if RE_INT.match(token):
        return "<int>"
    if RE_FLOAT.match(token):
        return "<float>"
    if token.startswith("c_"):
        return "<const>"
    if token.startswith("CRD_"):
        return "<crd>"
    return "<string>"


def extract_schema(vfs: VFSIndex) -> Dict[str, object]:
    """Scans all .con/.inc files to produce a verified command & constants dictionary."""
    commands: Dict[str, Dict[str, object]] = {}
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

            m_stmt = RE_STATEMENT.match(stripped)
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

    # Convert sets to sorted lists for JSON serialization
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
        description="BF1942 Static Validator, Level Dependency Tracer, LLM Bundler & Schema Extractor."
    )
    parser.add_argument(
        "--base",
        type=Path,
        action="append",
        required=True,
        help="Path to unpacked base root containing objects/, standardmesh/, textures/. Can be repeated.",
    )
    parser.add_argument(
        "--level",
        type=Path,
        default=None,
        help="Path to unpacked level directory (e.g., Lofoti_Islands).",
    )

    subparsers = parser.add_subparsers(dest="command", required=True)

    subparsers.add_parser("check", help="Validate level scripts, detect orphans, overrides, and broken references.")

    p_trace = subparsers.add_parser("trace", help="Print the full dependency tree for a specific ObjectTemplate.")
    p_trace.add_argument("template", help="Template name (case-insensitive), e.g., Stratos or Kart.")

    p_bundle = subparsers.add_parser("bundle", help="Export a self-contained LLM context bundle for a template.")
    p_bundle.add_argument("template", help="Template name (case-insensitive).")
    p_bundle.add_argument("-o", "--output", type=Path, required=True, help="Output file path (.con or .txt).")

    p_schema = subparsers.add_parser("schema", help="Extract verified BF1942 command dictionary JSON.")
    p_schema.add_argument("-o", "--output", type=Path, default=Path("bf1942_schema.json"), help="Output JSON path.")

    args = parser.parse_args()
    vfs = VFSIndex(base_dirs=args.base, level_dir=args.level)

    if args.command == "schema":
        schema = extract_schema(vfs)
        args.output.write_text(json.dumps(schema, indent=2), encoding="utf-8")
        print(f"Schema extracted: {schema['total_commands']} commands, {schema['total_constants']} constants -> {args.output}")
        return 0

    analyzer = BF42Analyzer(vfs)
    analyzer.load_base_objects()
    if args.level:
        analyzer.load_level()
        analyzer.validate_level_references()

    if args.command == "check":
        errors = [d for d in analyzer.diagnostics if d.severity == "ERROR"]
        warns = [d for d in analyzer.diagnostics if d.severity == "WARN"]

        print(f"Indexed ObjectTemplates: {len(analyzer.object_templates)} | GeometryTemplates: {len(analyzer.geometry_templates)}")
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