#!/usr/bin/env python3
"""
Clean-room MIT subprocess bridge to an external user-installed copy of
BF1942-Extraction-Readout-Scripts (refractor_flat_archive.py).

Keeps this MIT toolkit strictly decoupled from GPL python-lzo while supporting
fast batched .rfa header listing, single-file extraction, and numeric _00x.rfa
patch layer discovery.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple


RE_RFA_PATCH_STEM = re.compile(r"^(.*?)(?:_(\d{1,4}))?$")

# Inline runner executed ONLY inside the external subprocess using the user's
# configured Python interpreter + external BF1942-Extraction-Readout-Scripts dir.
_SUBPROCESS_WORKER = r"""
import base64, hashlib, importlib, json, os, struct, sys, types

_orig_stdout = sys.stdout
sys.stdout = sys.stderr

def _emit(obj):
    _orig_stdout.write(json.dumps(obj) + "\n")
    _orig_stdout.flush()

def _load_readout_pkg_module(readout_dir, mod_name):
    pkg_name = "_bf42_readout_pkg"
    if pkg_name not in sys.modules:
        pkg = types.ModuleType(pkg_name)
        pkg.__path__ = [readout_dir]
        pkg.__package__ = pkg_name
        sys.modules[pkg_name] = pkg
    return importlib.import_module(f"{pkg_name}.{mod_name}")

req = json.loads(sys.stdin.read())
readout_dir = req["readout_dir"]
sys.path.insert(0, readout_dir)
op = req["op"]

if op == "compile_xml":
    try:
        lex_mod = _load_readout_pkg_module(readout_dir, "lexicon")
        meme_mod = _load_readout_pkg_module(readout_dir, "meme_file")
    except Exception as exc:
        _emit({"ok": False, "code": "RFA_IMPORT_ERROR", "error": f"Failed to load lexicon/meme_file modules: {exc}"})
        sys.exit(0)
    compiled = []
    errors = []
    for job in req.get("jobs", []):
        kind = job.get("kind", "")
        src = job["source"]
        out_path = job["output"]
        tmp_path = out_path + ".bf42tmp"
        try:
            parent = os.path.dirname(out_path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            if kind == "lexicon":
                lex = lex_mod.LexiconFile(tmp_path)
                lex.load_from_xml(src)
                lex.write()
            elif kind == "menu":
                mf = meme_mod.MemeFile(tmp_path)
                mf.load_from_xml(src)
                mf.write()
            else:
                raise ValueError(f"Unsupported XML compile kind: {kind}")
            os.replace(tmp_path, out_path)
            size = os.path.getsize(out_path) if os.path.isfile(out_path) else 0
            compiled.append({"kind": kind, "source": src, "output": out_path, "size": size})
        except Exception as exc:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass
            errors.append({"kind": kind, "source": src, "output": out_path, "error": str(exc)})
    _emit({"ok": True, "data": {"compiled": compiled, "errors": errors}})
    sys.exit(0)

try:
    from refractor_flat_archive import RefractorFlatArchive, RefractorFlatArchiveEntry
except ModuleNotFoundError as exc:
    _emit({"ok": False, "code": "RFA_BACKEND_UNAVAILABLE", "error": str(exc)})
    sys.exit(0)
except Exception as exc:
    _emit({"ok": False, "code": "RFA_IMPORT_ERROR", "error": str(exc)})
    sys.exit(0)

try:
    if op == "probe":
        _emit({"ok": True, "data": {"ready": True}})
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
        _emit({"ok": True, "data": out})
    elif op == "read_one_b64":
        rfa = RefractorFlatArchive(req["rfa_path"], read=True)
        wanted_norm = req["internal_path"].replace("\\", "/").lstrip("/").lower()
        hit = None
        for fe in rfa.file_list:
            if fe.path.replace("\\", "/").lstrip("/").lower() == wanted_norm:
                hit = fe
                break
        if hit is None:
            _emit({"ok": False, "code": "RFA_ENTRY_NOT_FOUND", "error": f"Entry not found: {req['internal_path']}"})
        else:
            raw = rfa.extract_block(hit.file_info, destination_path=None, as_bytes=True)
            if raw is False or raw is None:
                _emit({"ok": False, "code": "RFA_READ_ERROR", "error": f"Failed to extract bytes: {hit.path}"})
            else:
                if isinstance(raw, str):
                    raw = raw.encode("latin-1")
                _emit({"ok": True, "data": base64.b64encode(raw).decode("ascii")})
    elif op == "read_one":
        rfa = RefractorFlatArchive(req["rfa_path"], read=True)
        target = rfa.get_correct_file_path(req["internal_path"])
        if target is None:
            _emit({"ok": False, "code": "RFA_ENTRY_NOT_FOUND", "error": f"Entry not found: {req['internal_path']}"})
        else:
            txt = rfa.extract_file(target, as_string=True)
            if txt is False:
                _emit({"ok": False, "code": "RFA_READ_ERROR", "error": f"Failed to extract: {target}"})
            else:
                _emit({"ok": True, "data": txt})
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
        _emit({"ok": True, "data": out})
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
        _emit({"ok": True, "data": out})
    elif op == "scan_wav_sample_rates":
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
                if not isinstance(raw, (bytes, bytearray)) or len(raw) < 28 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
                    continue
                off = 12
                nlen = len(raw)
                while off + 8 <= nlen:
                    cid = raw[off:off + 4]
                    csz = struct.unpack_from("<I", raw, off + 4)[0]
                    if cid == b"fmt " and off + 16 <= nlen:
                        rfa_out[norm] = int(struct.unpack_from("<I", raw, off + 12)[0])
                        break
                    off += 8 + csz + (csz & 1)
            out[rfa_path] = rfa_out
        _emit({"ok": True, "data": out})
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
        _emit({"ok": True, "data": out})
    elif op == "scan_wav_sample_rates":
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
                if not isinstance(raw, (bytes, bytearray)) or len(raw) < 28 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
                    continue
                off = 12
                nlen = len(raw)
                while off + 8 <= nlen:
                    cid = raw[off:off + 4]
                    csz = struct.unpack_from("<I", raw, off + 4)[0]
                    if cid == b"fmt " and off + 16 <= nlen:
                        rfa_out[norm] = int(struct.unpack_from("<I", raw, off + 12)[0])
                        break
                    off += 8 + csz + (csz & 1)
            out[rfa_path] = rfa_out
        _emit({"ok": True, "data": out})
    elif op == "scan_sm_col_mats":
        MAGIC = b"\xfa\xc2\x97\xeb\x05\x00\x00\x00"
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
                if not isinstance(raw, (bytes, bytearray)) or not raw:
                    continue
                pos = 0
                cols = []
                nlen = len(raw)
                while True:
                    idx = raw.find(MAGIC, pos)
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
                if cols:
                    rfa_out[norm] = cols
            out[rfa_path] = rfa_out
        _emit({"ok": True, "data": out})
    elif op == "scan_wav_sample_rates":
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
                if not isinstance(raw, (bytes, bytearray)) or len(raw) < 28 or raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
                    continue
                off = 12
                nlen = len(raw)
                while off + 8 <= nlen:
                    cid = raw[off:off + 4]
                    csz = struct.unpack_from("<I", raw, off + 4)[0]
                    if cid == b"fmt " and off + 16 <= nlen:
                        rfa_out[norm] = int(struct.unpack_from("<I", raw, off + 12)[0])
                        break
                    off += 8 + csz + (csz & 1)
            out[rfa_path] = rfa_out
        _emit({"ok": True, "data": out})
    elif op == "pack_files":
        dest_path = req["dest_path"]
        compressed = bool(req.get("compressed", True))
        pairs = req["files"]
        parent = os.path.dirname(dest_path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp_path = dest_path + ".bf42tmp"
        try:
            rfa = RefractorFlatArchive(dest_path, read=False)
            for internal_path, disk_path in pairs:
                clean_int = internal_path.replace("\\", "/").lstrip("/")
                rfa.file_list.append(
                    RefractorFlatArchiveEntry(clean_int, is_external=True, external_filepath=disk_path)
                )
            rfa.write(dest_path=tmp_path, compressed=compressed)
            os.replace(tmp_path, dest_path)
        except Exception:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass
            raise
        size = os.path.getsize(dest_path) if os.path.isfile(dest_path) else 0
        _emit({"ok": True, "data": {"dest_path": dest_path, "file_count": len(pairs), "size": size}})
    elif op == "pack_multi":
        results = []
        for item in req.get("archives", []):
            dest_path = item["dest_path"]
            compressed = bool(item.get("compressed", True))
            pairs = item["files"]
            parent = os.path.dirname(dest_path)
            if parent:
                os.makedirs(parent, exist_ok=True)
            tmp_path = dest_path + ".bf42tmp"
            try:
                rfa = RefractorFlatArchive(dest_path, read=False)
                for internal_path, disk_path in pairs:
                    clean_int = internal_path.replace("\\", "/").lstrip("/")
                    rfa.file_list.append(
                        RefractorFlatArchiveEntry(clean_int, is_external=True, external_filepath=disk_path)
                    )
                rfa.write(dest_path=tmp_path, compressed=compressed)
                os.replace(tmp_path, dest_path)
            except Exception:
                try:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                except OSError:
                    pass
                raise
            size = os.path.getsize(dest_path) if os.path.isfile(dest_path) else 0
            results.append({
                "key": item.get("key", ""),
                "dest_path": dest_path,
                "file_count": len(pairs),
                "size": size,
            })
        _emit({"ok": True, "data": {"archives": results}})
    else:
        _emit({"ok": False, "code": "UNKNOWN_OP", "error": f"Unknown op: {op}"})
except Exception as exc:
    _emit({"ok": False, "code": "RFA_RUNTIME_ERROR", "error": str(exc)})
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
        rfas = _collect_dir_rfas(archives_dir)
        if rfas:
            label = "BF1942" if mdir.name.lower() == "bf1942" else f"MOD:{mdir.name}"
            layers.append((label, rfas))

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
    """Collect global mod .rfa archives from Archives/*.rfa AND Archives/bf1942/*.rfa (e.g. Game.rfa), excluding levels/."""
    if archives_dir is None or not archives_dir.is_dir():
        return []
    rfas: List[Path] = []
    try:
        for p in archives_dir.iterdir():
            if p.is_file() and p.suffix.lower() == ".rfa":
                rfas.append(p.resolve())
        bf_sub = _find_subdir_ci(archives_dir, "bf1942")
        if bf_sub is not None and bf_sub.is_dir():
            for p in bf_sub.iterdir():
                if p.is_file() and p.suffix.lower() == ".rfa":
                    rfas.append(p.resolve())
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
    """
    RFA & binary asset client backed by the toolkit's built-in pure-JS LZO1X-1 + RFA engine
    (src/rfa_archive.js + src/bf42_xml_compiler.js) — requires zero python-lzo, zero Conda,
    and zero external Readout Scripts.

    Pass `use_legacy_readout=True` only in differential oracle tests comparing against
    external BF1942-Extraction-Readout-Scripts + python-lzo.
    """

    def __init__(
        self,
        readout_dir: Optional[Path] = None,
        python_exe: Optional[str] = None,
        repo_root: Optional[Path] = None,
        node_exe: Optional[str] = None,
        use_legacy_readout: bool = False,
    ) -> None:
        self.repo_root = (repo_root or Path(__file__).resolve().parents[2]).resolve()
        self.js_worker = self.repo_root / "src" / "rfa_archive.js"
        self.node_exe = (
            node_exe
            or os.environ.get("BF1942_NODE_EXE")
            or shutil.which("node")
            or "node"
        )
        self.use_legacy_readout = bool(use_legacy_readout)

        cfg = load_local_paths_config(self.repo_root)
        if readout_dir is None and cfg.get("BF1942-Extraction-Readout-Scripts"):
            readout_dir = Path(cfg["BF1942-Extraction-Readout-Scripts"])
        if python_exe is None:
            python_exe = cfg.get("rfa-python") or sys.executable

        self.readout_dir = readout_dir.resolve() if readout_dir else None
        self.python_exe = str(python_exe)

    def _ensure_legacy_ready(self) -> Path:
        if not self.readout_dir or not (self.readout_dir / "refractor_flat_archive.py").is_file():
            raise RfaBridgeError(
                "RFA_BACKEND_UNAVAILABLE",
                "External BF1942-Extraction-Readout-Scripts not found. Pass --readout-dir <path> "
                "or set 'BF1942-Extraction-Readout-Scripts' in local-paths.json.",
            )
        return self.readout_dir

    def _invoke(self, payload: Dict[str, Any]) -> Any:
        if self.use_legacy_readout:
            rdir = self._ensure_legacy_ready()
            req = dict(payload)
            req["readout_dir"] = str(rdir)
            cmd = [self.python_exe, "-c", _SUBPROCESS_WORKER]
            run_env = None
            launcher_label = f"Python interpreter '{self.python_exe}'"
        else:
            if not self.js_worker.is_file():
                raise RfaBridgeError(
                    "RFA_BACKEND_UNAVAILABLE",
                    f"Built-in pure-JS RFA engine not found at '{self.js_worker}'.",
                )
            req = dict(payload)
            cmd = [str(self.node_exe), str(self.js_worker)]
            run_env = dict(os.environ)
            run_env["ELECTRON_RUN_AS_NODE"] = "1"
            launcher_label = f"Node.js runtime '{self.node_exe}'"

        try:
            proc = subprocess.run(
                cmd,
                input=json.dumps(req),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                env=run_env,
            )
        except OSError as exc:
            raise RfaBridgeError(
                "RFA_BACKEND_UNAVAILABLE",
                f"Could not launch {launcher_label}: {exc}",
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

    def read_file_b64(self, rfa_path: Path, internal_path: str) -> str:
        return str(
            self._invoke({
                "op": "read_one_b64",
                "rfa_path": str(rfa_path.resolve()),
                "internal_path": internal_path,
            })
        )

    def read_file_bytes(self, rfa_path: Path, internal_path: str) -> bytes:
        return base64.b64decode(self.read_file_b64(rfa_path, internal_path))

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

    def scan_sm_col_mats_multi(self, jobs: Dict[Path, List[str]]) -> Dict[str, Dict[str, List[List[int]]]]:
        """Scan winning .sm members across one or more .rfa archives and return {rfa: {norm_rel: [[col0_mats], ...]}}."""
        if not jobs:
            return {}
        serialized = {str(p.resolve()): list(paths) for p, paths in jobs.items() if paths}
        if not serialized:
            return {}
        return dict(self._invoke({"op": "scan_sm_col_mats", "jobs": serialized}))

    def scan_wav_sample_rates_multi(self, jobs: Dict[Path, List[str]]) -> Dict[str, Dict[str, int]]:
        """Scan winning .wav members across one or more .rfa archives and return {rfa: {norm_rel: sample_rate_hz}}."""
        if not jobs:
            return {}
        serialized = {str(p.resolve()): list(paths) for p, paths in jobs.items() if paths}
        if not serialized:
            return {}
        return dict(self._invoke({"op": "scan_wav_sample_rates", "jobs": serialized}))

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

    def pack_multi_files(self, archives: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Atomically pack multiple .rfa archives in a single Readout Scripts subprocess."""
        if not archives:
            return {"archives": []}
        payload_items = []
        for item in archives:
            pairs = [
                [internal_p.replace("\\", "/").lstrip("/"), str(Path(disk_p).resolve())]
                for internal_p, disk_p in item["files"]
            ]
            payload_items.append({
                "key": item.get("key", ""),
                "dest_path": str(Path(item["dest_path"]).resolve()),
                "compressed": bool(item.get("compressed", True)),
                "files": pairs,
            })
        return dict(self._invoke({"op": "pack_multi", "archives": payload_items}))

    def compile_xml_files(self, jobs: List[Dict[str, str]]) -> Dict[str, Any]:
        """Compile lexiconAll.xml -> lexiconAll.dat and *.meme.xml -> binary MemeFile via Readout Scripts."""
        if not jobs:
            return {"compiled": [], "errors": []}
        return dict(self._invoke({"op": "compile_xml", "jobs": jobs}))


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
    for internal_p, norm, disk_p, b_rfa, b_orig in candidates:
        base_sha = base_hashes.get(str(b_rfa), {}).get(norm)
        disk_sha = _sha256_disk_file(disk_p)
        if base_sha is None or disk_sha != base_sha:
            modified.append({
                "internal_path": internal_p,
                "disk_path": str(disk_p),
                "size": disk_p.stat().st_size,
                "base_rfa": b_rfa.name,
                "base_rfa_path": str(b_rfa),
                "base_member": b_orig,
                "base_size": base_winner[norm][2],
            })
        else:
            unchanged_count += 1

    # 4. Detect base files missing on disk (note: _00x.rfa patches cannot delete base files)
    missing_entries = sorted(
        (orig, b_rfa, b_size)
        for norm, (b_rfa, orig, b_size) in base_winner.items()
        if norm not in disk_norms
    )
    missing_from_disk = [orig for orig, _, _ in missing_entries]
    missing_from_disk_items = [
        {
            "internal_path": orig,
            "base_rfa": b_rfa.name,
            "base_rfa_path": str(b_rfa),
            "base_member": orig,
            "base_size": b_size,
        }
        for orig, b_rfa, b_size in missing_entries[:200]
    ]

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
        "missing_from_disk_items": missing_from_disk_items,
        "total_disk_files": len(disk_pairs),
        "total_base_files": len(base_winner),
    }


CANONICAL_MOD_ARCHIVE_DIRS = (
    "ai",
    "animations",
    "font",
    "menu",
    "movies",
    "music",
    "objects",
    "shaders",
    "sound",
    "standardmesh",
    "texture",
    "treemesh",
    "water",
)

CANONICAL_MOD_ARCHIVE_DIR_SET = set(CANONICAL_MOD_ARCHIVE_DIRS)


def _detect_mod_name_for_root(src_root: Path, explicit_mod_name: Optional[str] = None) -> Tuple[str, Optional[Path]]:
    """Resolve the target mod name and optional <src_root>/Mods/<ModName> manifest directory."""
    local_mods_dir = _find_subdir_ci(src_root, "Mods")
    detected = (explicit_mod_name or "").strip()
    local_mod_dir: Optional[Path] = None

    if detected and local_mods_dir is not None:
        local_mod_dir = _find_subdir_ci(local_mods_dir, detected)
    if not detected and local_mods_dir is not None:
        try:
            for d in sorted(local_mods_dir.iterdir(), key=lambda p: p.name.lower()):
                if d.is_dir() and d.name.lower() != "bf1942":
                    detected = d.name
                    local_mod_dir = d
                    break
        except OSError:
            pass
    if not detected:
        detected = src_root.parent.name if src_root.name.lower() == "src" else src_root.name
    return detected, local_mod_dir


def discover_mod_xml_targets(
    mod_root: Path,
    mod_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Discover compilable XML assets in an unpacked mod root:
      - <src_root>/Menu/*.meme.xml -> <src_root>/Menu/<name>
      - <src_root>/Mods/<mod_name>/lexiconAll.xml (or <src_root>/lexiconAll.xml) -> lexiconAll.dat
    """
    src_root = resolve_unpacked_mod_root(mod_root) or mod_root.resolve()
    detected_mod, local_mod_dir = _detect_mod_name_for_root(src_root, mod_name)

    targets: List[Dict[str, Any]] = []

    # 1. Menu/*.meme.xml (case-insensitive Menu folder)
    menu_dir = _find_subdir_ci(src_root, "Menu")
    if menu_dir is not None:
        try:
            xml_files = sorted(
                (p for p in menu_dir.iterdir() if p.is_file() and p.name.lower().endswith(".meme.xml")),
                key=lambda p: p.name.lower(),
            )
        except OSError:
            xml_files = []
        for xml_p in xml_files:
            # Strip both '.xml' and '.meme'
            out_name = xml_p.name[:-len(".meme.xml")]
            if not out_name:
                continue
            out_p = xml_p.with_name(out_name)
            up_to_date = out_p.is_file() and xml_p.stat().st_mtime <= out_p.stat().st_mtime
            targets.append({
                "kind": "menu",
                "name": xml_p.name,
                "source": str(xml_p.resolve()),
                "output": str(out_p.resolve()),
                "up_to_date": up_to_date,
            })

    # 2. Mods/<mod_name>/lexiconAll.xml (fallback: <src_root>/lexiconAll.xml)
    lex_xml: Optional[Path] = None
    if local_mod_dir is not None:
        lex_xml = _find_file_ci(local_mod_dir, "lexiconAll.xml")
    if lex_xml is None:
        lex_xml = _find_file_ci(src_root, "lexiconAll.xml")
    if lex_xml is not None:
        out_p = lex_xml.with_suffix(".dat")
        up_to_date = out_p.is_file() and lex_xml.stat().st_mtime <= out_p.stat().st_mtime
        targets.append({
            "kind": "lexicon",
            "name": lex_xml.name,
            "source": str(lex_xml.resolve()),
            "output": str(out_p.resolve()),
            "up_to_date": up_to_date,
        })

    return {
        "mod_root": str(src_root),
        "mod_name": detected_mod,
        "targets": targets,
        "total_targets": len(targets),
        "stale_count": sum(1 for t in targets if not t["up_to_date"]),
    }


def compile_mod_xmls(
    bridge: RfaBridge,
    mod_root: Path,
    mod_name: Optional[str] = None,
    only_changed: bool = True,
) -> Dict[str, Any]:
    """
    Compile lexiconAll.xml -> lexiconAll.dat and Menu/*.meme.xml -> binary MemeFile(s)
    using the external BF1942-Extraction-Readout-Scripts subprocess (no python-lzo required).
    """
    disc = discover_mod_xml_targets(mod_root, mod_name=mod_name)
    to_compile: List[Dict[str, str]] = []
    skipped: List[Dict[str, Any]] = []

    for t in disc["targets"]:
        if only_changed and t["up_to_date"]:
            skipped.append({
                "kind": t["kind"],
                "name": t["name"],
                "source": t["source"],
                "output": t["output"],
            })
        else:
            to_compile.append({
                "kind": t["kind"],
                "source": t["source"],
                "output": t["output"],
            })

    res = bridge.compile_xml_files(to_compile) if to_compile else {"compiled": [], "errors": []}
    return {
        "mod_root": disc["mod_root"],
        "mod_name": disc["mod_name"],
        "only_changed": only_changed,
        "total_targets": disc["total_targets"],
        "compiled": res.get("compiled", []),
        "skipped_up_to_date": skipped,
        "errors": res.get("errors", []),
    }


def _collect_manifest_files(local_mod_dir: Path) -> Tuple[List[Tuple[str, Path]], List[Tuple[str, Path]]]:
    """
    Split files under <src_root>/Mods/<ModName>/ into:
      - loose_manifest: [(rel_posix, disk_path), ...] excluding Archives/, logs/, lexiconAll.xml, and junk
      - hybrid_rfas: [(rel_under_archives_posix, disk_path), ...] for pre-packed .rfa files in Archives/
    """
    loose_manifest: List[Tuple[str, Path]] = []
    hybrid_rfas: List[Tuple[str, Path]] = []
    base = local_mod_dir.resolve()

    for root, dirs, files in os.walk(base):
        root_p = Path(root)
        rel_root = root_p.relative_to(base)
        top_part = rel_root.parts[0].lower() if rel_root.parts else ""

        # Prune junk dirs and logs/
        if not rel_root.parts:
            dirs[:] = sorted(
                d for d in dirs
                if d.lower() not in JUNK_DIR_NAMES and d.lower() != "logs"
            )
        else:
            dirs[:] = sorted(d for d in dirs if d.lower() not in JUNK_DIR_NAMES)

        for fname in sorted(files):
            fpath = root_p / fname
            rel_posix = fpath.relative_to(base).as_posix()
            if is_junk_pack_path(rel_posix):
                continue
            if top_part == "archives":
                if fname.lower().endswith(".rfa"):
                    rel_arch = Path(rel_posix).relative_to(rel_root.parts[0]).as_posix()
                    hybrid_rfas.append((rel_arch, fpath))
                continue
            if not rel_root.parts and fname.lower() == "lexiconall.xml":
                continue
            loose_manifest.append((rel_posix, fpath))

    loose_manifest.sort(key=lambda pair: pair[0].lower())
    hybrid_rfas.sort(key=lambda pair: pair[0].lower())
    return loose_manifest, hybrid_rfas


def plan_mod_pack(
    mod_root: Path,
    mod_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Inspect an unpacked/hybrid BF1942 mod dev root and build a deterministic packing plan:
      - Canonical top-level archives (objects, menu, standardmesh, texture, sound, animations, ...)
      - bf1942/game -> Archives/bf1942/game.rfa
      - bf1942/levels/<Level> -> Archives/bf1942/levels/<Level>.rfa
      - Loose manifest files & pre-packed hybrid .rfa files under Mods/<ModName>/
      - Compilable XML assets (lexiconAll.xml, Menu/*.meme.xml)
    """
    src_root = resolve_unpacked_mod_root(mod_root) or mod_root.resolve()
    detected_mod, local_mod_dir = _detect_mod_name_for_root(src_root, mod_name)

    archives: List[Dict[str, Any]] = []

    # 1. Canonical top-level archive directories (safe whitelist — never packs .git/backup/build/docs)
    try:
        top_dirs = sorted(
            (d for d in src_root.iterdir() if d.is_dir() and d.name.lower() in CANONICAL_MOD_ARCHIVE_DIR_SET),
            key=lambda p: p.name.lower(),
        )
    except OSError:
        top_dirs = []

    for d in top_dirs:
        exclude_meme_xml = d.name.lower() == "menu"
        pairs, skipped = collect_packable_files(d, vfs_prefix=d.name)
        if exclude_meme_xml:
            pairs = [(ip, dp) for ip, dp in pairs if not ip.lower().endswith(".meme.xml")]
        if not pairs and not exclude_meme_xml:
            continue
        archives.append({
            "key": d.name.lower(),
            "label": d.name,
            "kind": "core",
            "source_dir": str(d.resolve()),
            "rel_archive": f"{d.name}.rfa",
            "vfs_prefix": d.name,
            "exclude_meme_xml": exclude_meme_xml,
            "file_count": len(pairs),
            "skipped_junk_count": len(skipped),
        })

    # 2. bf1942/game -> Archives/bf1942/game.rfa
    bf_dir = _find_subdir_ci(src_root, "bf1942")
    if bf_dir is not None:
        game_dir = _find_subdir_ci(bf_dir, "game")
        if game_dir is not None:
            pairs, skipped = collect_packable_files(game_dir, vfs_prefix="bf1942/game")
            if pairs:
                archives.append({
                    "key": "bf1942/game",
                    "label": "bf1942/game",
                    "kind": "core",
                    "source_dir": str(game_dir.resolve()),
                    "rel_archive": "bf1942/game.rfa",
                    "vfs_prefix": "bf1942/game",
                    "exclude_meme_xml": False,
                    "file_count": len(pairs),
                    "skipped_junk_count": len(skipped),
                })

        # 3. bf1942/levels/<Level> -> Archives/bf1942/levels/<Level>.rfa
        levels_dir = _find_subdir_ci(bf_dir, "levels")
        if levels_dir is not None:
            try:
                level_dirs = sorted(
                    (d for d in levels_dir.iterdir() if d.is_dir() and d.name.lower() not in JUNK_DIR_NAMES),
                    key=lambda p: p.name.lower(),
                )
            except OSError:
                level_dirs = []
            for ld in level_dirs:
                vfs_prefix = f"bf1942/levels/{ld.name}"
                pairs, skipped = collect_packable_files(ld, vfs_prefix=vfs_prefix)
                if not pairs:
                    continue
                archives.append({
                    "key": vfs_prefix.lower(),
                    "label": ld.name,
                    "kind": "level",
                    "source_dir": str(ld.resolve()),
                    "rel_archive": f"bf1942/levels/{ld.name}.rfa",
                    "vfs_prefix": vfs_prefix,
                    "exclude_meme_xml": False,
                    "file_count": len(pairs),
                    "skipped_junk_count": len(skipped),
                })

    # 4. Loose manifest files & hybrid pre-packed RFAs under Mods/<ModName>/
    manifest_files: List[Tuple[str, Path]] = []
    hybrid_rfas: List[Tuple[str, Path]] = []
    if local_mod_dir is not None:
        manifest_files, hybrid_rfas = _collect_manifest_files(local_mod_dir)

    xml_info = discover_mod_xml_targets(src_root, mod_name=detected_mod)

    return {
        "mod_root": str(src_root),
        "mod_name": detected_mod,
        "archives": archives,
        "core_archive_count": sum(1 for a in archives if a["kind"] == "core"),
        "level_archive_count": sum(1 for a in archives if a["kind"] == "level"),
        "manifest_dir": str(local_mod_dir.resolve()) if local_mod_dir is not None else "",
        "manifest_file_count": len(manifest_files),
        "hybrid_rfas": [
            {"rel_archive": rel_a, "source": str(p.resolve()), "size": p.stat().st_size}
            for rel_a, p in hybrid_rfas
        ],
        "xml_targets": xml_info["targets"],
        "xml_stale_count": xml_info["stale_count"],
    }


def _matches_only_filter(arch: Dict[str, Any], wanted: Set[str]) -> bool:
    candidates = {
        arch["key"].lower(),
        arch["label"].lower(),
        arch["rel_archive"].lower(),
        Path(arch["rel_archive"]).stem.lower(),
    }
    return bool(candidates & wanted)


def pack_mod_release(
    bridge: RfaBridge,
    mod_root: Path,
    dest_mod_dir: Path,
    mod_name: Optional[str] = None,
    only_keys: Optional[List[str]] = None,
    include_levels: bool = True,
    copy_manifest: bool = True,
    copy_hybrid_rfas: bool = True,
    compile_xml: bool = True,
    only_changed_xml: bool = True,
    compressed: bool = True,
) -> Dict[str, Any]:
    """
    Safely pack an unpacked or hybrid BF1942 mod into dest_mod_dir (without rmtree-ing existing files):
      1. Optionally compiles lexiconAll.xml and Menu/*.meme.xml first.
      2. Atomically packs selected core & level .rfa archives into <dest_mod_dir>/Archives/.
      3. Copies loose manifest files from Mods/<ModName>/ (excluding logs/, Archives/, lexiconAll.xml, junk).
      4. Preserves untouched hybrid .rfa files from Mods/<ModName>/Archives/ that were not freshly packed.
    """
    src_root = resolve_unpacked_mod_root(mod_root) or mod_root.resolve()
    detected_mod, local_mod_dir = _detect_mod_name_for_root(src_root, mod_name)
    out_mod = dest_mod_dir.resolve()

    # 1. Optional XML compilation before scanning Menu/ and Mods/<ModName>/
    xml_report: Optional[Dict[str, Any]] = None
    if compile_xml:
        xml_report = compile_mod_xmls(
            bridge,
            src_root,
            mod_name=detected_mod,
            only_changed=only_changed_xml,
        )
        if xml_report.get("errors"):
            first = xml_report["errors"][0]
            raise RfaBridgeError(
                "XML_COMPILE_ERROR",
                f"Failed to compile {first.get('kind')} XML '{first.get('source')}': {first.get('error')}",
            )

    # 2. Re-plan after XML compilation so freshly built Menu binaries & lexiconAll.dat are picked up
    plan = plan_mod_pack(src_root, mod_name=detected_mod)
    wanted_set = {k.strip().replace("\\", "/").lower() for k in (only_keys or []) if k.strip()}

    selected_archives: List[Dict[str, Any]] = []
    for arch in plan["archives"]:
        if wanted_set:
            if not _matches_only_filter(arch, wanted_set):
                continue
        else:
            if not include_levels and arch["kind"] == "level":
                continue
        selected_archives.append(arch)

    # 3. Collect file pairs for each selected archive and pack in a single batched subprocess
    pack_jobs: List[Dict[str, Any]] = []
    packed_rel_archives_lower: Set[str] = set()
    skipped_empty: List[str] = []

    for arch in selected_archives:
        pairs, _ = collect_packable_files(Path(arch["source_dir"]), vfs_prefix=arch["vfs_prefix"])
        if arch.get("exclude_meme_xml"):
            pairs = [(ip, dp) for ip, dp in pairs if not ip.lower().endswith(".meme.xml")]
        if not pairs:
            skipped_empty.append(arch["key"])
            continue
        dest_rfa = out_mod / "Archives" / Path(arch["rel_archive"])
        pack_jobs.append({
            "key": arch["key"],
            "dest_path": dest_rfa,
            "compressed": compressed,
            "files": pairs,
        })
        packed_rel_archives_lower.add(arch["rel_archive"].replace("\\", "/").lower())

    packed_results = bridge.pack_multi_files(pack_jobs).get("archives", []) if pack_jobs else []

    # 4. Copy loose manifest files & untouched hybrid RFAs from Mods/<ModName>/
    copied_manifest: List[str] = []
    copied_hybrid: List[Dict[str, Any]] = []

    if local_mod_dir is not None and (copy_manifest or copy_hybrid_rfas):
        loose_manifest, hybrid_rfas = _collect_manifest_files(local_mod_dir)
        if copy_manifest:
            for rel_posix, src_p in loose_manifest:
                dst_p = out_mod / Path(rel_posix)
                dst_p.parent.mkdir(parents=True, exist_ok=True)
                tmp_p = Path(str(dst_p) + ".bf42tmp")
                shutil.copy2(src_p, tmp_p)
                os.replace(tmp_p, dst_p)
                copied_manifest.append(rel_posix)

        if copy_hybrid_rfas:
            for rel_arch, src_p in hybrid_rfas:
                if rel_arch.replace("\\", "/").lower() in packed_rel_archives_lower:
                    continue
                dst_p = out_mod / "Archives" / Path(rel_arch)
                # Avoid copying a file onto itself if dest_mod_dir == local_mod_dir
                try:
                    if dst_p.resolve() == src_p.resolve():
                        continue
                except OSError:
                    pass
                dst_p.parent.mkdir(parents=True, exist_ok=True)
                tmp_p = Path(str(dst_p) + ".bf42tmp")
                shutil.copy2(src_p, tmp_p)
                os.replace(tmp_p, dst_p)
                copied_hybrid.append({
                    "rel_archive": rel_arch,
                    "dest_path": str(dst_p.resolve()),
                    "size": dst_p.stat().st_size,
                })

    total_files_packed = sum(int(r.get("file_count", 0)) for r in packed_results)
    total_bytes = sum(int(r.get("size", 0)) for r in packed_results) + sum(
        int(h.get("size", 0)) for h in copied_hybrid
    )

    return {
        "mod_root": str(src_root),
        "mod_name": detected_mod,
        "dest_mod_dir": str(out_mod),
        "compressed": compressed,
        "xml_compile": xml_report,
        "packed_archives": packed_results,
        "skipped_empty_archives": skipped_empty,
        "copied_manifest_files": copied_manifest,
        "copied_hybrid_rfas": copied_hybrid,
        "total_archives": len(packed_results),
        "total_files_packed": total_files_packed,
        "total_bytes": total_bytes,
    }


def _extract_mod_name_from_rfa_path(rfa_path: Path) -> str:
    parts = rfa_path.parts
    for i, part in enumerate(parts):
        if part.lower() == "mods" and i + 1 < len(parts):
            return parts[i + 1]
    return ""


def merge_rfa_stack_entries(
    bridge: RfaBridge,
    rfa_paths: List[Path],
) -> Dict[str, Any]:
    """
    Merge an ordered stack of .rfa archives (lowest priority first -> highest priority last,
    e.g. Map.rfa -> Map_000.rfa -> Map_001.rfa -> Mod/Map.rfa) in ONE header-only subprocess call.
    Tracks the winning archive and any shadowed lower archive for every unique VFS member.
    """
    resolved = [p.resolve() for p in rfa_paths if p.is_file()]
    if not resolved:
        return {
            "archives": [],
            "total_files": 0,
            "patched_files": 0,
            "overridden_files": 0,
            "entries": [],
        }

    listings = bridge.list_entries_multi(resolved)
    archives_meta: List[Dict[str, Any]] = []
    merged: Dict[str, Dict[str, Any]] = {}

    for idx, rfa_p in enumerate(resolved):
        rfa_str = str(rfa_p)
        mod_label = _extract_mod_name_from_rfa_path(rfa_p)
        items = listings.get(rfa_str, [])
        archives_meta.append({
            "index": idx,
            "name": rfa_p.name,
            "path": rfa_str,
            "mod": mod_label,
            "file_count": len(items),
        })
        for item in items:
            norm = item["norm"]
            orig_path = item["path"]
            size = int(item.get("size") or 0)
            prev = merged.get(norm)
            if prev is None:
                merged[norm] = {
                    "path": orig_path,
                    "norm": norm,
                    "size": size,
                    "winner_rfa": rfa_p.name,
                    "winner_rfa_path": rfa_str,
                    "winner_mod": mod_label,
                    "winner_layer_idx": idx,
                    "is_patched": idx > 0,
                    "overrides": False,
                    "layer_count": 1,
                    "base_rfa": "",
                    "base_rfa_path": "",
                    "base_member": "",
                    "base_size": 0,
                }
            else:
                merged[norm] = {
                    "path": orig_path,
                    "norm": norm,
                    "size": size,
                    "winner_rfa": rfa_p.name,
                    "winner_rfa_path": rfa_str,
                    "winner_mod": mod_label,
                    "winner_layer_idx": idx,
                    "is_patched": True,
                    "overrides": True,
                    "layer_count": prev["layer_count"] + 1,
                    "base_rfa": prev["winner_rfa"],
                    "base_rfa_path": prev["winner_rfa_path"],
                    "base_member": prev["path"],
                    "base_size": prev["size"],
                }

    entries = sorted(merged.values(), key=lambda e: e["norm"])
    patched_files = sum(1 for e in entries if e["is_patched"])
    overridden_files = sum(1 for e in entries if e["overrides"])

    return {
        "archives": archives_meta,
        "total_files": len(entries),
        "patched_files": patched_files,
        "overridden_files": overridden_files,
        "entries": entries,
    }
