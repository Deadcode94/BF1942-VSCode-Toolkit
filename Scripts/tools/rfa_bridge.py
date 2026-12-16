#!/usr/bin/env python3
"""
Clean-room MIT subprocess bridge to an external user-installed copy of
BF1942-Extraction-Readout-Scripts (refractor_flat_archive.py).

Keeps this MIT toolkit strictly decoupled from GPL python-lzo while supporting
fast batched .rfa header listing, single-file extraction, and numeric _00x.rfa
patch layer discovery.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple


RE_RFA_PATCH_STEM = re.compile(r"^(.*?)(?:_(\d{1,4}))?$")

# Inline runner executed ONLY inside the external subprocess using the user's
# configured Python interpreter + external BF1942-Extraction-Readout-Scripts dir.
_SUBPROCESS_WORKER = r"""
import hashlib, json, os, sys
req = json.loads(sys.stdin.read())
sys.path.insert(0, req["readout_dir"])
try:
    from refractor_flat_archive import RefractorFlatArchive, RefractorFlatArchiveEntry
except ModuleNotFoundError as exc:
    print(json.dumps({"ok": False, "code": "RFA_BACKEND_UNAVAILABLE", "error": str(exc)}))
    sys.exit(0)
except Exception as exc:
    print(json.dumps({"ok": False, "code": "RFA_IMPORT_ERROR", "error": str(exc)}))
    sys.exit(0)

op = req["op"]
try:
    if op == "probe":
        print(json.dumps({"ok": True, "data": {"ready": True}}))
    elif op == "list_multi":
        out = {}
        for p in req["rfa_paths"]:
            rfa = RefractorFlatArchive(p, read=True)
            entries = []
            for fe in rfa.file_list:
                norm = fe.path.replace("\\", "/").lstrip("/").lower()
                size = fe.file_info.uncompressed_size if fe.file_info else 0
                entries.append({"path": fe.path, "norm": norm, "size": size})
            out[p] = entries
        print(json.dumps({"ok": True, "data": out}))
    elif op == "read_one":
        rfa = RefractorFlatArchive(req["rfa_path"], read=True)
        target = rfa.get_correct_file_path(req["internal_path"])
        if target is None:
            print(json.dumps({"ok": False, "code": "RFA_ENTRY_NOT_FOUND", "error": f"Entry not found: {req['internal_path']}"}))
        else:
            txt = rfa.extract_file(target, as_string=True)
            if txt is False:
                print(json.dumps({"ok": False, "code": "RFA_READ_ERROR", "error": f"Failed to extract: {target}"}))
            else:
                print(json.dumps({"ok": True, "data": txt}))
    elif op == "read_batch":
        rfa = RefractorFlatArchive(req["rfa_path"], read=True)
        by_norm = {}
        for fe in rfa.file_list:
            by_norm[fe.path.replace("\\", "/").lstrip("/").lower()] = fe
        out = {}
        for wanted in req["internal_paths"]:
            norm = wanted.replace("\\", "/").lstrip("/").lower()
            fe = by_norm.get(norm)
            if fe is None:
                continue
            txt = rfa.extract_block(fe.file_info, destination_path=None, as_bytes=False)
            if txt is not False:
                out[norm] = txt
        print(json.dumps({"ok": True, "data": out}))
    elif op == "read_multi_batch":
        out = {}
        for rfa_path, wanted_list in req["jobs"].items():
            try:
                rfa = RefractorFlatArchive(rfa_path, read=True)
            except Exception:
                out[rfa_path] = {}
                continue
            by_norm = {}
            for fe in rfa.file_list:
                by_norm[fe.path.replace("\\", "/").lstrip("/").lower()] = fe
            rfa_out = {}
            for wanted in wanted_list:
                norm = wanted.replace("\\", "/").lstrip("/").lower()
                fe = by_norm.get(norm)
                if fe is None:
                    continue
                try:
                    txt = rfa.extract_block(fe.file_info, destination_path=None, as_bytes=False)
                except Exception:
                    txt = False
                if txt is not False:
                    rfa_out[norm] = txt
            out[rfa_path] = rfa_out
        print(json.dumps({"ok": True, "data": out}))
    elif op == "hash_multi":
        out = {}
        for rfa_path, wanted_list in req["jobs"].items():
            try:
                rfa = RefractorFlatArchive(rfa_path, read=True)
            except Exception:
                out[rfa_path] = {}
                continue
            by_norm = {}
            for fe in rfa.file_list:
                by_norm[fe.path.replace("\\", "/").lstrip("/").lower()] = fe
            rfa_out = {}
            for wanted in wanted_list:
                norm = wanted.replace("\\", "/").lstrip("/").lower()
                fe = by_norm.get(norm)
                if fe is None:
                    continue
                try:
                    raw = rfa.extract_block(fe.file_info, destination_path=None, as_bytes=True)
                except Exception:
                    raw = False
                if raw is not False:
                    rfa_out[norm] = hashlib.sha256(raw).hexdigest()
            out[rfa_path] = rfa_out
        print(json.dumps({"ok": True, "data": out}))
    elif op == "pack_files":
        dest_path = req["dest_path"]
        compressed = bool(req.get("compressed", True))
        pairs = req["files"]
        parent = os.path.dirname(dest_path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp_path = dest_path + ".bf42tmp"
        rfa = RefractorFlatArchive(dest_path, read=False)
        for internal_path, disk_path in pairs:
            clean_int = internal_path.replace("\\", "/").lstrip("/")
            rfa.file_list.append(
                RefractorFlatArchiveEntry(clean_int, is_external=True, external_filepath=disk_path)
            )
        rfa.write(dest_path=tmp_path, compressed=compressed)
        os.replace(tmp_path, dest_path)
        size = os.path.getsize(dest_path) if os.path.isfile(dest_path) else 0
        print(json.dumps({"ok": True, "data": {"dest_path": dest_path, "file_count": len(pairs), "size": size}}))
    else:
        print(json.dumps({"ok": False, "code": "UNKNOWN_OP", "error": f"Unknown op: {op}"}))
except Exception as exc:
    print(json.dumps({"ok": False, "code": "RFA_RUNTIME_ERROR", "error": str(exc)}))
"""


class RfaBridgeError(RuntimeError):
    """Raised when the external .rfa reader is unavailable or fails cleanly."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def parse_rfa_patch_key(rfa_path: Path) -> Tuple[str, int, str]:
    """
    Returns sort key (base_stem_lower, patch_order, full_name_lower) so base archives
    sort before numeric patches: Objects.rfa (-1) < Objects_000.rfa (0) < Objects_001.rfa (1) < Objects_010.rfa (10).
    """
    stem = rfa_path.stem
    m = RE_RFA_PATCH_STEM.match(stem)
    if m and m.group(2) is not None and m.group(1):
        return (m.group(1).lower(), int(m.group(2)), rfa_path.name.lower())
    return (stem.lower(), -1, rfa_path.name.lower())


def sort_rfa_paths(paths: List[Path]) -> List[Path]:
    """Sort .rfa paths in Refractor 1 VFS load order (base archive first, then ascending _NNN patches)."""
    return sorted(paths, key=parse_rfa_patch_key)


def _find_subdir_ci(parent: Path, name: str) -> Optional[Path]:
    if not parent.is_dir():
        return None
    wanted = name.lower()
    try:
        for entry in parent.iterdir():
            if entry.is_dir() and entry.name.lower() == wanted:
                return entry
    except OSError:
        return None
    return None


def _find_file_ci(parent: Path, name: str) -> Optional[Path]:
    if not parent.is_dir():
        return None
    wanted = name.lower()
    try:
        for entry in parent.iterdir():
            if entry.is_file() and entry.name.lower() == wanted:
                return entry
    except OSError:
        return None
    return None


RE_MOD_PROP = re.compile(
    r"^game\.(?:set)?(customgamename|customgameversion|customgameinfo|addmodpath)\s+(.+)$",
    re.IGNORECASE,
)


def parse_mod_init(mod_dir: Path) -> Dict[str, Any]:
    """Parse Mods/<ModName>/Init.con metadata and game.addModPath cascade."""
    name = mod_dir.name
    version = ""
    info = ""
    raw_mod_paths: List[str] = []

    init_file = _find_file_ci(mod_dir, "Init.con")
    if init_file is not None:
        try:
            for raw_line in init_file.read_text(encoding="utf-8", errors="replace").splitlines():
                line = raw_line.strip()
                if not line or line.lower().startswith("rem"):
                    continue
                m = RE_MOD_PROP.match(line)
                if not m:
                    continue
                prop = m.group(1).lower()
                val = m.group(2).strip().strip('"').strip()
                if prop == "customgamename" and val:
                    name = val
                elif prop == "customgameversion":
                    version = val
                elif prop == "customgameinfo":
                    info = val
                elif prop == "addmodpath" and val:
                    norm = val.replace("\\", "/").strip("/")
                    parts = [p for p in norm.split("/") if p]
                    if len(parts) >= 2 and parts[0].lower() == "mods":
                        raw_mod_paths.append(parts[1])
                    elif parts:
                        raw_mod_paths.append(parts[-1])
        except OSError:
            pass

    arch = _find_subdir_ci(mod_dir, "Archives")
    archive_count = 0
    level_rfa_count = 0
    if arch is not None:
        try:
            archive_count = sum(1 for p in arch.iterdir() if p.is_file() and p.suffix.lower() == ".rfa")
        except OSError:
            pass
        bf_sub = _find_subdir_ci(arch, "bf1942")
        lvl_dir = _find_subdir_ci(bf_sub, "levels") if bf_sub else None
        if lvl_dir is not None:
            try:
                level_rfa_count = sum(1 for p in lvl_dir.iterdir() if p.is_file() and p.suffix.lower() == ".rfa")
            except OSError:
                pass

    return {
        "folder": mod_dir.name,
        "name": name,
        "version": version,
        "info": info,
        "mod_paths": raw_mod_paths,
        "archive_count": archive_count,
        "level_rfa_count": level_rfa_count,
    }


def resolve_mod_cascade(game_dir: Path, mod_name: Optional[str] = None) -> List[str]:
    """
    Resolve bottom-to-top Refractor 1 mod load order using Mods/<Mod>/Init.con game.addModPath.
    Lowest priority first (usually 'bf1942'), highest priority last (the active mod).
    """
    if not mod_name or mod_name.lower() == "bf1942":
        return ["bf1942"]

    mods_dir = _find_subdir_ci(game_dir, "Mods")
    mdir = _find_subdir_ci(mods_dir, mod_name) if mods_dir else None
    if mdir is None:
        return ["bf1942", mod_name]

    meta = parse_mod_init(mdir)
    raw_paths = meta.get("mod_paths") or []
    if not raw_paths:
        return ["bf1942", mdir.name]

    # Init.con lists highest-priority mod first (e.g. Mods/SubMod/, Mods/ParentMod/, Mods/bf1942/).
    # Reverse to get bottom-to-top VFS load order while deduplicating case-insensitively.
    ordered: List[str] = []
    seen: set[str] = set()
    for mp in reversed(raw_paths):
        key = mp.lower()
        if key not in seen:
            seen.add(key)
            actual = _find_subdir_ci(mods_dir, mp) if mods_dir else None
            ordered.append(actual.name if actual else mp)

    if mdir.name.lower() not in seen:
        ordered.append(mdir.name)
    return ordered


def list_installed_mods(game_dir: Path) -> List[Dict[str, Any]]:
    """List all installed BF1942 mods under <game_dir>/Mods with Init.con metadata and cascade order."""
    mods_dir = _find_subdir_ci(game_dir, "Mods")
    if mods_dir is None:
        return []

    mods: List[Dict[str, Any]] = []
    try:
        entries = list(mods_dir.iterdir())
    except OSError:
        return []

    for entry in entries:
        if not entry.is_dir():
            continue
        if _find_subdir_ci(entry, "Archives") is None and _find_file_ci(entry, "Init.con") is None:
            continue
        meta = parse_mod_init(entry)
        meta["cascade"] = resolve_mod_cascade(game_dir, entry.name)
        mods.append(meta)

    mods.sort(key=lambda m: (0 if m["folder"].lower() == "bf1942" else 1, m["folder"].lower()))
    return mods


def discover_game_archive_layers(
    game_dir: Path,
    mod_name: Optional[str] = None,
) -> List[Tuple[str, List[Path]]]:
    """
    Discover ordered Refractor 1 base/mod .rfa archive layers from a BF1942 install directory,
    following Mods/<ModName>/Init.con game.addModPath cascades (e.g. bf1942 -> ParentMod -> SubMod).
    Returns list of (layer_label, sorted_rfa_paths).
    """
    mods_dir = _find_subdir_ci(game_dir, "Mods")
    if mods_dir is None:
        return []

    layers: List[Tuple[str, List[Path]]] = []
    for mname in resolve_mod_cascade(game_dir, mod_name):
        mdir = _find_subdir_ci(mods_dir, mname)
        if mdir is None:
            continue
        archives_dir = _find_subdir_ci(mdir, "Archives")
        if archives_dir is None:
            continue
        rfas = [
            p.resolve()
            for p in archives_dir.iterdir()
            if p.is_file() and p.suffix.lower() == ".rfa"
        ]
        if rfas:
            label = "BF1942" if mdir.name.lower() == "bf1942" else f"MOD:{mdir.name}"
            layers.append((label, sort_rfa_paths(rfas)))

    return layers


UNPACKED_MOD_SIBLING_DIRS = (
    "bf1942",
    "animations",
    "standardmesh",
    "texture",
    "sound",
    "menu",
    "mods",
    "ai",
    "treemesh",
)


def resolve_unpacked_mod_root(candidate: Path) -> Optional[Path]:
    """
    Resolve an unpacked/hybrid BF1942 mod dev root from either the directory itself
    (e.g. ApacheThunder's BFHeroes/ or Henk's src/) or a parent repo folder containing src/.
    Requires an 'objects' folder plus at least one sibling canonical game root folder.
    """
    if not candidate or not candidate.is_dir():
        return None

    def _is_mod_root(d: Path) -> bool:
        if _find_subdir_ci(d, "objects") is None:
            return False
        return any(_find_subdir_ci(d, sib) is not None for sib in UNPACKED_MOD_SIBLING_DIRS)

    resolved = candidate.resolve()
    if _is_mod_root(resolved):
        return resolved

    src_sub = _find_subdir_ci(resolved, "src")
    if src_sub is not None and _is_mod_root(src_sub):
        return src_sub.resolve()

    return None


def _collect_dir_rfas(archives_dir: Optional[Path]) -> List[Path]:
    if archives_dir is None or not archives_dir.is_dir():
        return []
    try:
        rfas = [
            p.resolve()
            for p in archives_dir.iterdir()
            if p.is_file() and p.suffix.lower() == ".rfa"
        ]
    except OSError:
        return []
    return sort_rfa_paths(rfas)


def discover_mod_root_layers(
    mod_root: Path,
    mod_name: Optional[str] = None,
    fallback_game_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Build the deterministic 5-layer hybrid VFS stack for an unpacked/hybrid BF1942 mod dev root:
      Layer 5 (Lowest): Vanilla bf1942 .rfa(s) (embedded <root>/Mods/bf1942/Archives/ or fallback_game_dir)
      Layer 4 (Cascade): Parent mod .rfa(s) from Mods/<Mod>/Init.con game.addModPath (excludes bf1942 & self)
      Layer 3 (Hybrid): Local packed mod .rfa(s) inside <root>/Mods/<Mod>/Archives/ (if present)
      Layer 2 (Unpacked): Loose folders inside <root> (objects/, bf1942/game/, animations/, standardmesh/, ...)
    (Layer 1 is the active unpacked/packed level passed via --level / --level-rfa.)
    """
    resolved_root = resolve_unpacked_mod_root(mod_root) or mod_root.resolve()
    local_mods_dir = _find_subdir_ci(resolved_root, "Mods")
    fallback_mods_dir = _find_subdir_ci(fallback_game_dir, "Mods") if fallback_game_dir else None

    # 1. Determine active mod name (explicit --mod > non-bf1942 folder in <root>/Mods/ > root folder name)
    detected_mod = (mod_name or "").strip()
    local_mod_dir: Optional[Path] = None
    if detected_mod and local_mods_dir is not None:
        local_mod_dir = _find_subdir_ci(local_mods_dir, detected_mod)
    if not detected_mod and local_mods_dir is not None:
        try:
            for d in sorted(local_mods_dir.iterdir(), key=lambda p: p.name.lower()):
                if d.is_dir() and d.name.lower() != "bf1942":
                    detected_mod = d.name
                    local_mod_dir = d
                    break
        except OSError:
            pass
    if not detected_mod:
        detected_mod = resolved_root.parent.name if resolved_root.name.lower() == "src" else resolved_root.name

    rfa_layers: List[Tuple[str, List[Path]]] = []

    # Layer 5: Vanilla bf1942 .rfa(s) — prefer embedded <root>/Mods/bf1942/Archives, else fallback_game_dir
    bf_local = _find_subdir_ci(local_mods_dir, "bf1942") if local_mods_dir else None
    bf_rfas = _collect_dir_rfas(_find_subdir_ci(bf_local, "Archives") if bf_local else None)
    if not bf_rfas and fallback_mods_dir is not None:
        bf_fb = _find_subdir_ci(fallback_mods_dir, "bf1942")
        bf_rfas = _collect_dir_rfas(_find_subdir_ci(bf_fb, "Archives") if bf_fb else None)
    if bf_rfas:
        rfa_layers.append(("BF1942", bf_rfas))

    # Layer 4: Parent cascade mods declared in <root>/Mods/<Mod>/Init.con (excluding bf1942 & self)
    if local_mod_dir is not None:
        meta = parse_mod_init(local_mod_dir)
        raw_paths = meta.get("mod_paths") or []
        seen_parents: Set[str] = {"bf1942", detected_mod.lower()}
        for parent in reversed(raw_paths):
            pl = parent.lower()
            if pl in seen_parents:
                continue
            seen_parents.add(pl)
            pdir = (_find_subdir_ci(local_mods_dir, parent) if local_mods_dir else None) or (
                _find_subdir_ci(fallback_mods_dir, parent) if fallback_mods_dir else None
            )
            p_rfas = _collect_dir_rfas(_find_subdir_ci(pdir, "Archives") if pdir else None)
            if p_rfas:
                rfa_layers.append((f"MOD:{pdir.name}", p_rfas))

    # Layer 3 (Hybrid): Local packed .rfa(s) inside <root>/Mods/<Mod>/Archives/
    if local_mod_dir is not None:
        hybrid_rfas = _collect_dir_rfas(_find_subdir_ci(local_mod_dir, "Archives"))
        if hybrid_rfas:
            rfa_layers.append((f"MOD_HYBRID:{detected_mod}", hybrid_rfas))

    # Layer 2: Unpacked mod folders inside resolved_root
    base_dir_layers: List[Tuple[str, Path]] = [(f"MOD:{detected_mod}", resolved_root)]

    return {
        "mod_root": resolved_root,
        "mod_name": detected_mod,
        "rfa_layers": rfa_layers,
        "base_dir_layers": base_dir_layers,
    }


def discover_mod_levels(
    game_dir: Path,
    mod_name: Optional[str] = None,
) -> Tuple[List[Tuple[str, List[Path]]], Set[str]]:
    """
    Discover all packed levels belonging to the target mod (combining base + _00x.rfa patches
    and any lower-cascade patches for those same levels), plus the set of ALL level names
    installed across the entire mod cascade (used to check whether a foreign level dependency exists).
    """
    mods_dir = _find_subdir_ci(game_dir, "Mods")
    if mods_dir is None:
        return ([], set())

    cascade = resolve_mod_cascade(game_dir, mod_name)
    target_mod = cascade[-1] if cascade else "bf1942"

    by_mod_level: Dict[str, Dict[str, List[Path]]] = {}
    all_installed: Set[str] = set()
    display_names: Dict[str, str] = {}

    for mname in cascade:
        mdir = _find_subdir_ci(mods_dir, mname)
        if mdir is None:
            continue
        arch = _find_subdir_ci(mdir, "Archives")
        bf_sub = _find_subdir_ci(arch, "bf1942") if arch else None
        lvl_dir = _find_subdir_ci(bf_sub, "levels") if bf_sub else None
        if lvl_dir is None:
            continue
        mod_map: Dict[str, List[Path]] = {}
        for p in lvl_dir.iterdir():
            if not (p.is_file() and p.suffix.lower() == ".rfa"):
                continue
            base_stem, _, _ = parse_rfa_patch_key(p)
            all_installed.add(base_stem)
            if base_stem not in display_names:
                # Preserve clean original casing from base stem
                m = RE_RFA_PATCH_STEM.match(p.stem)
                display_names[base_stem] = m.group(1) if (m and m.group(2) is not None and m.group(1)) else p.stem
            mod_map.setdefault(base_stem, []).append(p.resolve())
        by_mod_level[mname.lower()] = mod_map

    target_stems = sorted(by_mod_level.get(target_mod.lower(), {}).keys())
    grouped: List[Tuple[str, List[Path]]] = []
    for stem in target_stems:
        combined: List[Path] = []
        for mname in cascade:
            paths = by_mod_level.get(mname.lower(), {}).get(stem)
            if paths:
                combined.extend(sort_rfa_paths(paths))
        if combined:
            grouped.append((display_names.get(stem, stem), combined))

    return (grouped, all_installed)


def discover_level_rfas(
    game_dir: Path,
    level_name: str,
    mod_name: Optional[str] = None,
) -> List[Path]:
    """
    Discover base + numbered patch .rfa files for a level (e.g. aberdeen.rfa, aberdeen_003.rfa)
    across the active mod cascade (e.g. bf1942 -> mod), sorted in VFS override order.
    """
    mods_dir = _find_subdir_ci(game_dir, "Mods")
    if mods_dir is None:
        return []

    wanted = level_name.lower()
    mod_names = resolve_mod_cascade(game_dir, mod_name)

    found: List[Path] = []
    for mname in mod_names:
        mdir = _find_subdir_ci(mods_dir, mname)
        if mdir is None:
            continue
        arch = _find_subdir_ci(mdir, "Archives")
        bf_sub = _find_subdir_ci(arch, "bf1942") if arch else None
        lvl_dir = _find_subdir_ci(bf_sub, "levels") if bf_sub else None
        if lvl_dir is None:
            continue
        matched: List[Path] = []
        for p in lvl_dir.iterdir():
            if not (p.is_file() and p.suffix.lower() == ".rfa"):
                continue
            base_stem, _, _ = parse_rfa_patch_key(p)
            if base_stem == wanted:
                matched.append(p.resolve())
        found.extend(sort_rfa_paths(matched))

    return found


def load_local_paths_config(repo_root: Optional[Path] = None) -> Dict[str, str]:
    """Read optional gitignored local-paths.json from repo root."""
    root = repo_root or Path(__file__).resolve().parents[2]
    lp = root / "local-paths.json"
    if not lp.is_file():
        return {}
    try:
        data = json.loads(lp.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def normalize_rfa_member(path_str: str) -> str:
    """Normalize an internal .rfa path to lowercase posix without leading slash."""
    return path_str.replace("\\", "/").lstrip("/").lower()


class RfaBridge:
    """Isolated subprocess client for reading BF1942 .rfa archives via external Readout Scripts."""

    def __init__(
        self,
        readout_dir: Optional[Path] = None,
        python_exe: Optional[str] = None,
        repo_root: Optional[Path] = None,
    ) -> None:
        cfg = load_local_paths_config(repo_root)
        if readout_dir is None and cfg.get("BF1942-Extraction-Readout-Scripts"):
            readout_dir = Path(cfg["BF1942-Extraction-Readout-Scripts"])
        if python_exe is None:
            python_exe = cfg.get("rfa-python") or sys.executable

        self.readout_dir = readout_dir.resolve() if readout_dir else None
        self.python_exe = str(python_exe)

    def _ensure_ready(self) -> Path:
        if not self.readout_dir or not (self.readout_dir / "refractor_flat_archive.py").is_file():
            raise RfaBridgeError(
                "RFA_BACKEND_UNAVAILABLE",
                "External BF1942-Extraction-Readout-Scripts not found. Pass --readout-dir <path> "
                "or set 'BF1942-Extraction-Readout-Scripts' in local-paths.json.",
            )
        return self.readout_dir

    def _invoke(self, payload: Dict[str, Any]) -> Any:
        rdir = self._ensure_ready()
        req = dict(payload)
        req["readout_dir"] = str(rdir)
        try:
            proc = subprocess.run(
                [self.python_exe, "-c", _SUBPROCESS_WORKER],
                input=json.dumps(req),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
        except OSError as exc:
            raise RfaBridgeError(
                "RFA_BACKEND_UNAVAILABLE",
                f"Could not launch Python interpreter '{self.python_exe}': {exc}",
            ) from exc

        if proc.returncode != 0 and not proc.stdout.strip():
            stderr = (proc.stderr or "").strip()
            raise RfaBridgeError(
                "RFA_BACKEND_UNAVAILABLE",
                f"RFA subprocess exited with code {proc.returncode}: {stderr or 'unknown error'}",
            )

        try:
            resp = json.loads(proc.stdout)
        except json.JSONDecodeError as exc:
            raise RfaBridgeError(
                "RFA_RUNTIME_ERROR",
                f"Invalid JSON from RFA subprocess: {(proc.stderr or proc.stdout)[:300]}",
            ) from exc

        if not resp.get("ok"):
            code = str(resp.get("code") or "RFA_RUNTIME_ERROR")
            err = str(resp.get("error") or "Unknown RFA error")
            if code == "RFA_BACKEND_UNAVAILABLE" and "lzo" in err.lower():
                err = (
                    f"{err}. Install python-lzo in the selected Python env (e.g. conda install -c conda-forge python-lzo) "
                    f"or pass --rfa-python <path-to-lzo-python>."
                )
            raise RfaBridgeError(code, err)

        return resp.get("data")

    def probe(self) -> Dict[str, Any]:
        """Verify that readout_dir + refractor_flat_archive + python-lzo load cleanly."""
        return dict(self._invoke({"op": "probe"}))

    def list_entries(self, rfa_path: Path) -> List[Dict[str, Any]]:
        resolved = str(rfa_path.resolve())
        res = self._invoke({"op": "list_multi", "rfa_paths": [resolved]})
        return list(res.get(resolved, []))

    def list_entries_multi(self, rfa_paths: List[Path]) -> Dict[str, List[Dict[str, Any]]]:
        if not rfa_paths:
            return {}
        resolved_list = [str(p.resolve()) for p in rfa_paths]
        return dict(self._invoke({"op": "list_multi", "rfa_paths": resolved_list}))

    def read_file(self, rfa_path: Path, internal_path: str) -> str:
        return str(
            self._invoke({
                "op": "read_one",
                "rfa_path": str(rfa_path.resolve()),
                "internal_path": internal_path,
            })
        )

    def read_files_batch(self, rfa_path: Path, internal_paths: List[str]) -> Dict[str, str]:
        if not internal_paths:
            return {}
        return dict(
            self._invoke({
                "op": "read_batch",
                "rfa_path": str(rfa_path.resolve()),
                "internal_paths": internal_paths,
            })
        )

    def read_files_multi_batch(self, jobs: Dict[Path, List[str]]) -> Dict[str, Dict[str, str]]:
        if not jobs:
            return {}
        serialized = {str(p.resolve()): list(paths) for p, paths in jobs.items() if paths}
        if not serialized:
            return {}
        return dict(self._invoke({"op": "read_multi_batch", "jobs": serialized}))

    def hash_files_multi(self, jobs: Dict[Path, List[str]]) -> Dict[str, Dict[str, str]]:
        if not jobs:
            return {}
        serialized = {str(p.resolve()): list(paths) for p, paths in jobs.items() if paths}
        if not serialized:
            return {}
        return dict(self._invoke({"op": "hash_multi", "jobs": serialized}))

    def pack_files(
        self,
        dest_rfa: Path,
        file_pairs: List[Tuple[str, Path]],
        compressed: bool = True,
    ) -> Dict[str, Any]:
        """Atomically pack [(internal_vfs_path, disk_path), ...] into dest_rfa via Readout Scripts."""
        serialized = [[internal_p.replace("\\", "/").lstrip("/"), str(disk_p.resolve())] for internal_p, disk_p in file_pairs]
        return dict(
            self._invoke({
                "op": "pack_files",
                "dest_path": str(dest_rfa.resolve()),
                "compressed": compressed,
                "files": serialized,
            })
        )


JUNK_DIR_NAMES = {".git", ".vscode", "__pycache__", ".cache", "node_modules"}
JUNK_FILE_NAMES = {"thumbs.db", ".ds_store", "desktop.ini"}
JUNK_EXTENSIONS = {".bak", ".tmp", ".lst", ".pid", ".bf42tmp", ".original"}


def is_junk_pack_path(rel_posix: str) -> bool:
    """Return True for build/VCS/OS junk files that must never be packed into a BF1942 .rfa."""
    parts = [p for p in rel_posix.replace("\\", "/").split("/") if p]
    if not parts:
        return True
    for part in parts[:-1]:
        if part.lower() in JUNK_DIR_NAMES:
            return True
    fname = parts[-1].lower()
    if fname in JUNK_FILE_NAMES:
        return True
    for ext in JUNK_EXTENSIONS:
        if fname.endswith(ext):
            return True
    return False


def collect_packable_files(
    source_dir: Path,
    vfs_prefix: str = "",
) -> Tuple[List[Tuple[str, Path]], List[str]]:
    """
    Collect all non-junk files under source_dir and map each to a canonical forward-slash
    internal .rfa path under vfs_prefix (e.g. 'bf1942/levels/MyMap').
    Returns ([(internal_path, disk_path), ...], skipped_junk_rel_paths).
    """
    src = source_dir.resolve()
    clean_prefix = vfs_prefix.replace("\\", "/").strip("/")
    prefix_lower = (clean_prefix.lower() + "/") if clean_prefix else ""

    packed: List[Tuple[str, Path]] = []
    skipped: List[str] = []

    for root, dirs, files in os.walk(src):
        # Prune junk directories in-place for speed
        dirs[:] = sorted(d for d in dirs if d.lower() not in JUNK_DIR_NAMES)
        root_path = Path(root)
        for fname in sorted(files):
            fpath = root_path / fname
            rel_posix = fpath.relative_to(src).as_posix()
            if is_junk_pack_path(rel_posix):
                skipped.append(rel_posix)
                continue
            if clean_prefix and not rel_posix.lower().startswith(prefix_lower):
                internal_path = f"{clean_prefix}/{rel_posix}"
            else:
                internal_path = rel_posix
            packed.append((internal_path, fpath))

    packed.sort(key=lambda pair: pair[0].lower())
    return packed, skipped


def compute_next_patch_name(base_stem: str, existing_rfa_paths: List[Path]) -> str:
    """
    Given a base archive stem (e.g. 'El_Alamein' or 'Objects') and existing .rfa files
    in the target directory, return the next unused numeric patch filename (e.g. 'El_Alamein_001.rfa').
    """
    want = base_stem.lower()
    max_num = 0
    for p in existing_rfa_paths:
        stem_key, patch_num, _ = parse_rfa_patch_key(p)
        if stem_key == want and patch_num >= 0:
            if patch_num > max_num:
                max_num = patch_num
    return f"{base_stem}_{max_num + 1:03d}.rfa"


def _sha256_disk_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def diff_dir_against_rfas(
    bridge: RfaBridge,
    source_dir: Path,
    vfs_prefix: str,
    base_rfas: List[Path],
) -> Dict[str, Any]:
    """
    Compare all packable files in source_dir against the effective VFS contents of base_rfas
    (sorted base -> _000 -> _001 -> ...). Only decompresses/hashes base members that also exist
    on disk so delta diffing stays fast even on 200 MB archives.
    """
    sorted_base = sort_rfa_paths([p.resolve() for p in base_rfas if p.is_file()])
    disk_pairs, skipped_junk = collect_packable_files(source_dir, vfs_prefix)

    # 1. Header-only listing of base stack to find the winning .rfa for every base member
    listings = bridge.list_entries_multi(sorted_base) if sorted_base else {}
    base_winner: Dict[str, Tuple[Path, str, int]] = {}  # norm -> (rfa_path, orig_member, size)
    for rfa_p in sorted_base:
        for item in listings.get(str(rfa_p), []):
            base_winner[item["norm"]] = (rfa_p, item["path"], int(item.get("size") or 0))

    # 2. Partition disk files into definitely-added vs candidates needing byte-hash comparison
    added: List[Dict[str, Any]] = []
    candidates: List[Tuple[str, str, Path, Path, str]] = []  # (internal_path, norm, disk_path, base_rfa, base_member)
    disk_norms: Set[str] = set()

    for internal_p, disk_p in disk_pairs:
        norm = internal_p.lower()
        disk_norms.add(norm)
        if norm not in base_winner:
            added.append({
                "internal_path": internal_p,
                "disk_path": str(disk_p),
                "size": disk_p.stat().st_size,
            })
        else:
            b_rfa, b_orig, _ = base_winner[norm]
            candidates.append((internal_p, norm, disk_p, b_rfa, b_orig))

    # 3. Batch-hash only the winning base members that overlap with disk files
    hash_jobs: Dict[Path, List[str]] = {}
    for _, norm, _, b_rfa, _ in candidates:
        hash_jobs.setdefault(b_rfa, []).append(norm)
    base_hashes = bridge.hash_files_multi(hash_jobs) if hash_jobs else {}

    modified: List[Dict[str, Any]] = []
    unchanged_count = 0
    for internal_p, norm, disk_p, b_rfa, _ in candidates:
        base_sha = base_hashes.get(str(b_rfa), {}).get(norm)
        disk_sha = _sha256_disk_file(disk_p)
        if base_sha is None or disk_sha != base_sha:
            modified.append({
                "internal_path": internal_p,
                "disk_path": str(disk_p),
                "size": disk_p.stat().st_size,
                "base_rfa": b_rfa.name,
            })
        else:
            unchanged_count += 1

    # 4. Detect base files missing on disk (note: _00x.rfa patches cannot delete base files)
    missing_from_disk = sorted(
        orig for norm, (_, orig, _) in base_winner.items() if norm not in disk_norms
    )

    return {
        "source_dir": str(source_dir.resolve()),
        "vfs_prefix": vfs_prefix.replace("\\", "/").strip("/"),
        "base_rfas": [str(p) for p in sorted_base],
        "added": added,
        "modified": modified,
        "unchanged_count": unchanged_count,
        "skipped_junk": skipped_junk,
        "missing_from_disk_count": len(missing_from_disk),
        "missing_from_disk_sample": missing_from_disk[:25],
        "total_disk_files": len(disk_pairs),
        "total_base_files": len(base_winner),
    }
