#!/usr/bin/env python3
"""
Build a compact, structured JSON documentation index (data/mdt-docs.json)
from a local BF1942 MDT HTML backup (MDTDOC/Confiles/) and reference/constants.txt.

Reads the local MDT path from gitignored local-paths.json ("bf-dev") unless
--mdt-dir is explicitly provided. Uses only the Python standard library.
"""

from __future__ import annotations

import argparse
import html
import json
import re
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import unquote


REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "data" / "mdt-docs.json"
DEFAULT_CONSTANTS = REPO_ROOT / "reference" / "constants.txt"
LOCAL_PATHS_FILE = REPO_ROOT / "local-paths.json"


def resolve_mdt_dir(cli_dir: Optional[str]) -> Path:
    if cli_dir:
        return Path(cli_dir)
    if LOCAL_PATHS_FILE.is_file():
        cfg = json.loads(LOCAL_PATHS_FILE.read_text(encoding="utf-8"))
        if "mdt-confiles" in cfg:
            return Path(cfg["mdt-confiles"])
        if "bf-dev" in cfg:
            candidate = Path(cfg["bf-dev"]) / "web-docs" / "BF1942_MDT_Backup" / "MDTDOC" / "Confiles"
            if candidate.is_dir():
                return candidate
    raise SystemExit(
        "Could not locate MDTDOC/Confiles. Pass --mdt-dir or set 'bf-dev' in local-paths.json."
    )


def html_to_text(fragment: str) -> str:
    """Convert a small MDT HTML fragment into clean plain/Markdown-friendly text."""
    # Preserve emphasis as Markdown italics and line/paragraph breaks
    s = re.sub(r"(?i)<\s*br\s*/?\s*>", "\n", fragment)
    s = re.sub(r"(?i)</?\s*p\b[^>]*>", "\n\n", s)
    s = re.sub(r"(?i)<\s*li\b[^>]*>", "\n- ", s)
    s = re.sub(r"(?i)<\s*(?:em|i)\b[^>]*>(.*?)</\s*(?:em|i)\s*>", r"*\1*", s, flags=re.S)
    s = re.sub(r"(?i)<\s*(?:strong|b)\b[^>]*>(.*?)</\s*(?:strong|b)\s*>", r"**\1**", s, flags=re.S)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html.unescape(s).replace("\xa0", " ")
    # Normalize spaces per line, join soft wraps inside paragraphs, keep blank lines and bullets
    raw_lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in s.splitlines()]
    paragraphs: List[str] = []
    buf: List[str] = []
    for ln in raw_lines:
        if not ln:
            if buf:
                paragraphs.append(" ".join(buf))
                buf = []
        elif ln.startswith("- "):
            if buf:
                paragraphs.append(" ".join(buf))
                buf = []
            paragraphs.append(ln)
        else:
            buf.append(ln)
    if buf:
        paragraphs.append(" ".join(buf))
    text = "\n\n".join(paragraphs)
    # Clean artifacts around punctuation and Class.Property links
    text = re.sub(r" +([.,;:])", r"\1", text)
    text = re.sub(r"\b([A-Za-z0-9_]+)\.\s+([A-Za-z0-9_]+)\b", r"\1.\2", text)
    return text


def trim_description(text: str, max_chars: int = 750) -> str:
    if len(text) <= max_chars:
        return text
    cut = text[:max_chars]
    # Prefer cutting at paragraph or sentence boundary
    for sep in ("\n\n", ". ", "\n"):
        idx = cut.rfind(sep)
        if idx >= max_chars // 2:
            return cut[: idx + (1 if sep == ". " else 0)].rstrip() + " ..."
    return cut.rstrip() + " ..."


def extract_section(raw_html: str, label_pattern: str, stop_labels: List[str]) -> str:
    """Extract HTML between <B>Label:</B> and the next bold section heading or footer."""
    stop_alt = "|".join(stop_labels)
    pat = re.compile(
        rf"(?is)<(?:b|strong)>\s*{label_pattern}\s*:?\s*</(?:b|strong)>(.*?)"
        rf"(?=<p>\s*<(?:b|strong)>\s*(?:{stop_alt})\b|<hr\b|</body>|\Z)"
    )
    m = pat.search(raw_html)
    return m.group(1) if m else ""


def clean_stem(stem: str) -> str:
    """Decode URL-encoded filename artifacts (e.g. 'intensity%20') and strip whitespace."""
    return unquote(stem).strip()


def parse_property_page(cls_name: str, prop_file: Path) -> Optional[Dict[str, object]]:
    raw = prop_file.read_text(encoding="latin-1", errors="replace")
    prop_name = clean_stem(prop_file.stem)
    if not prop_name or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", prop_name):
        return None

    stop_labels = [
        "Usage",
        "Argument values",
        "Description",
        "Related properties",
        "Used in object types",
        "Used in a total of",
        "This property is not a part of",
        "Parent directories",
        "Source",
        "See also",
    ]

    usage_html = extract_section(raw, "Usage", stop_labels)
    args_html = extract_section(raw, r"Argument values?", stop_labels)
    desc_html = extract_section(raw, "Description", stop_labels)
    types_html = extract_section(raw, r"Used in object types[^<]*", stop_labels)

    usage = re.sub(r"\s+", " ", html_to_text(usage_html)).strip()
    usage = usage.replace(" .", ".").replace(". ", ".")
    # Strip stray bold/italic markers from usage line so it renders cleanly in code fences
    usage = re.sub(r"\*+", "", usage).strip()
    if not usage:
        usage = f"{cls_name}.{prop_name}"

    # Parse argument table rows cleanly
    args: List[str] = []
    if args_html:
        rows = re.findall(r"(?is)<tr\b[^>]*>(.*?)</tr>", args_html)
        for row in rows:
            cells = re.findall(r"(?is)<td\b[^>]*>(.*?)</td>", row)
            if len(cells) >= 2:
                k = re.sub(r"\*+", "", html_to_text(cells[0])).strip().rstrip(":")
                v = re.sub(r"\s+", " ", html_to_text(cells[1])).strip()
                if k and v:
                    args.append(f"{k}: {v}")
        if not args:
            fallback = re.sub(r"\s+", " ", html_to_text(args_html)).strip()
            if fallback:
                args.append(fallback)

    desc = trim_description(html_to_text(desc_html)) if desc_html else ""
    # Strip boilerplate trailing sentences
    desc = re.sub(r"(?i)\s*This property is not a part of any defined type of object\.?.*$", "", desc, flags=re.S).strip()
    desc = re.sub(r"(?i)\s*Go to the All Properties list.*$", "", desc, flags=re.S).strip()

    types_str = ""
    if types_html:
        types_str = re.sub(r"\s+", " ", html_to_text(types_html)).strip()
        types_str = re.sub(r"(?i)\s*Used in a total of.*$", "", types_str).strip()
        types_str = re.sub(r"(?i)\s*Go to the All Properties list.*$", "", types_str).strip()

    entry: Dict[str, object] = {
        "class": cls_name,
        "name": prop_name,
        "usage": usage,
    }
    if args:
        entry["args"] = args
    if desc:
        entry["description"] = desc
    if types_str:
        entry["types"] = types_str
    return entry


def parse_type_page(cls_name: str, type_file: Path) -> Optional[Dict[str, object]]:
    raw = type_file.read_text(encoding="latin-1", errors="replace")
    type_name = clean_stem(type_file.stem)
    if type_name.lower() in ("index", "intro") or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", type_name):
        return None

    # Cut before property lists or page navigation footer
    body_m = re.search(r"(?is)<body[^>]*>(.*)", raw)
    body = body_m.group(1) if body_m else raw
    # Strip the title heading line ("Spring Type")
    body = re.sub(r"(?is)^.*?<strong[^>]*>[^<]*Type[^<]*</strong>.*?</(?:p|font)>", "", body, count=1)
    # Stop before properties table/list or footer links
    body = re.split(
        r"(?is)(?:<(?:b|strong)>\s*(?:Properties|Used in|See also|Related)|<h[23]\b|Go to the All Properties|Properties used with)",
        body,
        maxsplit=1,
    )[0]

    desc = html_to_text(body)
    # Strip leading redundant "** Spring Type **" heading
    desc = re.sub(r"^\*\*\s*[^*]+?\bType\s*\*\*\s*", "", desc).strip()
    desc = trim_description(desc, max_chars=700)
    if not desc:
        return None
    return {
        "class": cls_name,
        "name": type_name,
        "description": desc,
    }


# Verified BF1942 acronym prefixes (grounded in MDT property names & reference/constants.txt)
ACRONYM_PREFIXES = [
    ("CRD_", "Continuous Random Distribution", "CRD_TYPE/val1/val2/symmetry (4th arg: 1 = 50% random sign flip, 0 = none)"),
    ("c_PGF", "Physics Grip Flag", "ObjectTemplate.Grip — controls wheel traction and rotation behavior"),
    ("c_ET", "Engine Type", "ObjectTemplate.setEngineType — determines how an Engine generates thrust"),
    ("c_PI", "Player Input", "Maps player keyboard/mouse controls to vehicle, turret, camera, or weapon actions"),
    ("c_GI", "Game Input", "Global game/UI input binding constant"),
    ("c_CG", "Collision Group", "ObjectTemplate.addToCollisionGroup — collision layer filter"),
    ("c_Seat", "Seat Flag", "ObjectTemplate.seatFlags — controls soldier visibility and exposure in a seat"),
    ("c_Asm", "Animation State Machine", "AnimationStateMachine flag constant"),
    ("c_Sst", "Soldier State", "Soldier animation/movement state constant"),
    ("c_BfSoldier", "Battlefield Soldier Posture", "Soldier stance constant (standing/crouching/lying)"),
    ("c_DT", "Debug Type", "Engine debug logging severity level"),
    ("c_NI", "Networkable Info", "Network ghosting/replication constant"),
    ("c_CM", "Control Map", "Control map input timing constant"),
    ("c_EM_", "Editor Mode", "Terrain editor mode constant"),
    ("VC", "Vehicle Category", "ObjectTemplate.setVehicleCategory — selects Land, Air, or Sea player control mappings"),
    ("VT", "Vehicle Type", "ObjectTemplate.setVehicleType — vehicle classification used by game/HUD/AI"),
    ("TT", "ToolTip Type", "ObjectTemplate.setToolTipType — selects the help tooltip shown to the player"),
    ("AB", "Ammo Bar", "ObjectTemplate.setPrimaryAmmoBar / setSecondaryAmmoBar — HUD ammo, heat, and reload bar style"),
    ("CHT", "CrossHair Type", "ObjectTemplate.setCrossHairType — HUD crosshair style (defined in menu files)"),
    ("BM", "Blend Mode", "ObjectTemplate.srcBlendMode / destBlendMode — Direct3D alpha blending mode for particles"),
    ("PM", "Prediction Mode", "NetworkableInfo.setPredictionMode — multiplayer movement interpolation mode"),
    ("GPM_", "Game Play Mode", "Game mode identifier (e.g., GPM_CQ = Conquest, GPM_COOP = Co-op, GPM_CTF = Capture the Flag, GPM_TDM = Team Deathmatch)"),
    ("GM", "Game Mode", "Session mode identifier (e.g., GMSingle = Singleplayer)"),
]


def load_constants(const_path: Path) -> Dict[str, Dict[str, object]]:
    out: Dict[str, Dict[str, object]] = {}
    if not const_path.is_file():
        return out
    for line in const_path.read_text(encoding="utf-8").splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            out[parts[0].lower()] = {"name": parts[0], "value": parts[1]}
    return out


def extract_mdt_enum_descriptions(mdt_dir: Path) -> Dict[str, Dict[str, str]]:
    """Extract explicit 'TOKEN - description' lines from MDT HTML pages (CRD.htm, Grip.htm, etc.)."""
    token_re = re.compile(
        r"(?m)^(?:\*+|\s*-\s*)?\s*((?:c_|CRD_|VC|VT|TT|AB|CHT|BM|PM|GPM_)[A-Za-z0-9_]+)\*?\s*(?:-|–|:)\s*(.+)$"
    )
    found: Dict[str, Dict[str, str]] = {}
    for hf in sorted(mdt_dir.rglob("*.htm")):
        raw = hf.read_text(encoding="latin-1", errors="replace")
        # Collapse soft source wraps, then split cleanly on HTML block/line tags (<p>, <li>, <br>)
        s = re.sub(r"\r?\n", " ", raw)
        s = re.sub(r"(?i)</?\s*(?:p|li|ul|ol|tr|td|div)\b[^>]*>|<\s*br\s*/?\s*>", "\n", s)
        s = re.sub(r"<[^>]+>", " ", s)
        s = html.unescape(s).replace("\xa0", " ")
        # Also split when MDT puts multiple "c_Foo - ... c_Bar - ..." items in one <p>
        s = re.sub(r"\s+(?=(?:c_|CRD_|AB|VC|VT|TT|CHT|BM|PM)[A-Za-z0-9_]+\s*(?:-|–)\s)", "\n", s)
        for line in s.splitlines():
            clean = re.sub(r"[ \t]+", " ", line).strip()
            m = token_re.match(clean)
            if not m:
                continue
            tok = m.group(1).strip()
            desc = m.group(2).strip().lstrip("- ").strip()
            if len(desc) < 8:
                continue
            key = tok.lower()
            # Prefer longer/more specific descriptions
            if key not in found or len(desc) > len(found[key]["description"]):
                found[key] = {
                    "name": tok,
                    "source": hf.stem,
                    "description": trim_description(desc, max_chars=360),
                }
    return found


def build_enums(
    mdt_dir: Path,
    properties: Dict[str, Dict[str, object]],
    constants: Dict[str, Dict[str, object]],
) -> Dict[str, Dict[str, object]]:
    """Build unified enum/constant/acronym docs from MDT pages + constants.txt."""
    inline_descs = extract_mdt_enum_descriptions(mdt_dir)
    enums: Dict[str, Dict[str, object]] = {}

    def lookup_acronym(tok: str):
        for prefix, expansion, summary in ACRONYM_PREFIXES:
            if tok.startswith(prefix) or tok.lower().startswith(prefix.lower()):
                return expansion, summary
        return None, None

    # 1. Seed with all c_* constants from reference/constants.txt
    for key, cinfo in constants.items():
        name = str(cinfo["name"])
        exp, summary = lookup_acronym(name)
        entry: Dict[str, object] = {"name": name, "value": cinfo["value"]}
        if exp:
            entry["acronym"] = exp
        if key in inline_descs:
            entry["description"] = inline_descs[key]["description"]
        elif summary:
            entry["description"] = summary
        enums[key] = entry

    # 2. Add all explicit MDT-described tokens (CRD_*, AB*, c_*, etc.)
    for key, info in inline_descs.items():
        name = info["name"]
        exp, summary = lookup_acronym(name)
        entry = enums.get(key, {"name": name})
        if exp and "acronym" not in entry:
            entry["acronym"] = exp
        entry["description"] = info["description"]
        if name.startswith("CRD_"):
            entry["format"] = "CRD_TYPE/val1/val2/symmetry (4th arg: 1 = 50% random sign flip, 0 = none)"
        enums[key] = entry

    # 3. Index named enum values from key MDT property Argument value lists (VC*, VT*, TT*, AB*, CHT*, BM*, PM*)
    enum_props = [
        ("objecttemplate.setvehiclecategory", "VC"),
        ("objecttemplate.setvehicletype", "VT"),
        ("objecttemplate.settooltiptype", "TT"),
        ("objecttemplate.setprimaryammobar", "AB"),
        ("objecttemplate.setcrosshairtype", "CHT"),
        ("objecttemplate.destblendmode", "BM"),
        ("objecttemplate.srcblendmode", "BM"),
        ("networkableinfo.setpredictionmode", "PM"),
    ]
    for prop_key, prefix in enum_props:
        pdoc = properties.get(prop_key)
        if not pdoc or not pdoc.get("args"):
            continue
        arg_text = " ".join(str(a) for a in pdoc["args"])
        for tok in re.findall(rf"\b{prefix}[A-Za-z0-9_]+\b", arg_text):
            k = tok.lower()
            if k in enums:
                continue
            exp, summary = lookup_acronym(tok)
            entry = {"name": tok, "property": f"{pdoc['class']}.{pdoc['name']}"}
            if exp:
                entry["acronym"] = exp
            if summary:
                entry["description"] = summary
            enums[k] = entry

    # 4. Add common game mode constants (GPM_* / GM*)
    gamemodes = {
        "gpm_cq": ("GPM_CQ", "Game Play Mode — Conquest"),
        "gpm_coop": ("GPM_COOP", "Game Play Mode — Co-op"),
        "gpm_ctf": ("GPM_CTF", "Game Play Mode — Capture the Flag"),
        "gpm_tdm": ("GPM_TDM", "Game Play Mode — Team Deathmatch"),
        "gpm_obj": ("GPM_OBJ", "Game Play Mode — Objective Mode"),
        "gmsingle": ("GMSingle", "Game Mode — Singleplayer"),
    }
    for k, (name, desc) in gamemodes.items():
        if k not in enums:
            enums[k] = {"name": name, "acronym": "Game Play Mode" if name.startswith("GPM_") else "Game Mode", "description": desc}

    return enums


def main() -> None:
    parser = argparse.ArgumentParser(description="Build data/mdt-docs.json from BF1942 MDT HTML backup.")
    parser.add_argument("--mdt-dir", help="Path to MDTDOC/Confiles directory")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="Output JSON path")
    args = parser.parse_args()

    mdt_dir = resolve_mdt_dir(args.mdt_dir)
    properties: Dict[str, Dict[str, object]] = {}
    types: Dict[str, Dict[str, object]] = {}

    for cls_dir in sorted(mdt_dir.iterdir()):
        if not cls_dir.is_dir():
            continue
        cls_name = cls_dir.name
        prop_dir = cls_dir / "Properties"
        if prop_dir.is_dir():
            for hf in sorted(prop_dir.glob("*.htm")):
                stem = clean_stem(hf.stem)
                if stem.lower() in ("index", "intro"):
                    continue
                entry = parse_property_page(cls_name, hf)
                if entry:
                    key = f"{cls_name.lower()}.{stem.lower()}"
                    existing = properties.get(key)
                    # Keep the richer entry if duplicate files existed (e.g. intensity%20.htm vs Intensity.htm)
                    if not existing or len(json.dumps(entry)) > len(json.dumps(existing)):
                        properties[key] = entry

        type_dir = cls_dir / "Types"
        if type_dir.is_dir():
            for hf in sorted(type_dir.glob("*.htm")):
                stem = clean_stem(hf.stem)
                entry = parse_type_page(cls_name, hf)
                if entry:
                    types[stem.lower()] = entry

    constants = load_constants(DEFAULT_CONSTANTS)
    enums = build_enums(mdt_dir, properties, constants)

    payload = {
        "meta": {
            "source": "BF1942 MDT Documentation + reference/constants.txt",
            "propertyCount": len(properties),
            "typeCount": len(types),
            "constantCount": len(constants),
            "enumCount": len(enums),
        },
        "properties": properties,
        "types": types,
        "constants": constants,
        "enums": enums,
        "prefixes": [
            {"prefix": p, "acronym": exp, "summary": summary}
            for p, exp, summary in ACRONYM_PREFIXES
        ],
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=None, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(
        f"Wrote {out_path} ({size_kb:.1f} KB): "
        f"{len(properties)} properties, {len(types)} types, {len(enums)} enums/constants."
    )


if __name__ == "__main__":
    main()
