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
from typing import Dict, List, Optional, Set
from urllib.parse import unquote


REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "data" / "mdt-docs.json"
DEFAULT_CONSTANTS = REPO_ROOT / "reference" / "constants.txt"
DEFAULT_CMD_LIST_DIR = REPO_ROOT / "reference" / "bf_cmd_list"
LOCAL_PATHS_FILE = REPO_ROOT / "local-paths.json"

RE_HTML_TAG = re.compile(
    r"</?(?:span|td|tr|th|div|br|p|b|strong|em|i|a|table|tbody|thead|body|head|meta|style|script)\b[^>]*>",
    re.IGNORECASE,
)

# Short-name aliases used in .con scripts vs internal C++ class names in BF1942_r.exe
OBJECT_TYPE_ALIASES = {
    "destroytargetobjectivetemplate": "DestroyTargetObjective",
    "andcompositeobjectivetemplate": "ANDCompositeObjective",
    "timerobjectivetemplate": "TimerObjective",
}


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
    s = re.sub(r"(?i)(?:<\s*br\s*/?\s*>\s*){2,}", "\n\n", fragment)
    s = re.sub(r"(?i)<\s*br\s*/?\s*>", "\n", s)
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
    text = re.sub(r"([a-z0-9])\.([A-Z][a-z]{2,}\b)", r"\1. \2", text)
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

    # Fallback for PlanetBattlefield/DICE Dreamweaver template pages (<!-- InstanceBeginEditable name="PROPDESC" -->)
    if not desc:
        dw_desc_m = re.search(
            r'(?is)<!--\s*InstanceBeginEditable\s+name="PROPDESC"\s*-->(.*?)<!--\s*InstanceEndEditable\s*-->',
            raw,
        )
        if dw_desc_m:
            dw_text = html_to_text(dw_desc_m.group(1))
            # Split off trailing Example: / raw script snippet dumps so tooltips stay crisp
            dw_main = re.split(
                r"(?i)(?:\n\s*|\.\s*)(?:Example\s*:|rem\s+\*\*\*|ObjectTemplate\.\s*create\b|GeometryTemplate\.\s*create\b)",
                dw_text,
                maxsplit=1,
            )[0].strip()
            dw_main = re.sub(r"(?i)\s*Example\s*:?\s*$", "", dw_main).strip()
            if dw_main and dw_main[-1] not in ".!?:":
                dw_main += "."
            dw_paras = [p.strip() for p in dw_main.split("\n\n") if p.strip()]
            if dw_paras:
                # If the first short paragraph is a usage syntax line (e.g. "addEmitterSpeed <0 or 1>"), drop it when we have more prose
                if len(dw_paras) > 1 and ("<" in dw_paras[0] or len(dw_paras[0]) < 45) and not dw_paras[0].endswith("."):
                    if usage == f"{cls_name}.{prop_name}":
                        first_clean = re.sub(r"\s+", " ", dw_paras[0]).strip()
                        if first_clean.lower().startswith(prop_name.lower()):
                            usage = f"{cls_name}.{first_clean}"
                    dw_paras = dw_paras[1:]
                desc_cand = trim_description("\n\n".join(dw_paras))
                if desc_cand.strip().rstrip(".").upper() not in ("PROPDESC", "TBD", "N/A", "NONE"):
                    desc = desc_cand

    if not types_str:
        dw_types_m = re.search(
            r'(?is)<!--\s*InstanceBeginEditable\s+name="ValidType"\s*-->(.*?)<!--\s*InstanceEndEditable\s*-->',
            raw,
        )
        if dw_types_m:
            t_cand = re.sub(r"\s+", " ", html_to_text(dw_types_m.group(1))).strip()
            if t_cand.upper() not in ("VALIDTYPE", "NONE", "N/A"):
                types_str = t_cand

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


def strip_html_keep_cpp_generics(fragment: str) -> str:
    """Strip HTML tags while preserving C++ generic angle brackets like BaseVector3<uint>."""
    return html.unescape(RE_HTML_TAG.sub("", fragment)).strip()


def parse_cmd_signature_html(cell_html: str) -> Optional[Dict[str, object]]:
    """Parse one styled command line from allCMD.html / objectTemplate.html / geometryTemplate.html."""
    plain = re.sub(r"\s+", " ", strip_html_keep_cpp_generics(cell_html)).strip()
    m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?)\.([A-Za-z_][A-Za-z0-9_]*)(.*)$", plain)
    if not m:
        return None
    cls_name = m.group(1)
    fn_name = m.group(2)
    rest = m.group(3).strip()

    req_args = [
        re.sub(r"\s+", " ", strip_html_keep_cpp_generics(x)).strip()
        for x in re.findall(r"<span\s+class=['\"]argument1['\"]>(.*?)</span>", cell_html, flags=re.S)
    ]
    opt_raw = [
        re.sub(r"\s+", " ", strip_html_keep_cpp_generics(x)).strip()
        for x in re.findall(r"<span\s+class=['\"]argument2['\"]>(.*?)</span>", cell_html, flags=re.S)
    ]
    # Rejoin split multi-word optional types like "[unsigned" "int]"
    opt_args: List[str] = []
    i = 0
    while i < len(opt_raw):
        tok = opt_raw[i]
        if tok.startswith("[") and not tok.endswith("]") and i + 1 < len(opt_raw):
            merged = tok
            while i + 1 < len(opt_raw) and not merged.endswith("]"):
                i += 1
                merged += " " + opt_raw[i]
            opt_args.append(merged.strip("[] "))
        else:
            opt_args.append(tok.strip("[] "))
        i += 1
    # Split optional groups that contain multiple distinct args (e.g. "[string int]")
    expanded_opt: List[str] = []
    for item in opt_args:
        if item in ("unsigned int", "unsigned short", "unsigned char"):
            expanded_opt.append(item)
        else:
            parts = item.split()
            if len(parts) > 1 and parts[0] != "unsigned":
                expanded_opt.extend(parts)
            elif item:
                expanded_opt.append(item)

    ret_m = re.search(r"<span\s+class=['\"]return['\"]>(.*?)</span>", cell_html, flags=re.S)
    ret_type = re.sub(r"\s+", " ", strip_html_keep_cpp_generics(ret_m.group(1))).strip() if ret_m else ""

    entry: Dict[str, object] = {
        "class": cls_name,
        "name": fn_name,
        "sig": rest,
    }
    if req_args:
        entry["reqArgs"] = req_args
    if expanded_opt:
        entry["optArgs"] = expanded_opt
    if ret_type:
        entry["ret"] = ret_type
    return entry


def parse_engine_cmd_dumps(cmd_dir: Path) -> Dict[str, object]:
    """Parse allCMD.html, geometryTemplate.html, and objectTemplate.html if present."""
    result: Dict[str, object] = {
        "commands": {},
        "objectTypes": {},
        "geometryTypes": {},
        "loaded": False,
    }
    if not cmd_dir.is_dir():
        return result

    commands: Dict[str, Dict[str, object]] = {}

    # 1. allCMD.html
    all_path = cmd_dir / "allCMD.html"
    if all_path.is_file():
        raw = all_path.read_text(encoding="latin-1", errors="replace")
        body = raw.split("<body>", 1)[1] if "<body>" in raw else raw
        for chunk in body.split("<br>"):
            if "." not in chunk:
                continue
            parsed = parse_cmd_signature_html(chunk)
            if not parsed:
                continue
            key = f"{str(parsed['class']).lower()}.{str(parsed['name']).lower()}"
            commands[key] = parsed
        result["loaded"] = True

    # Helper to parse matrix HTML tables (objectTemplate.html & geometryTemplate.html)
    def parse_matrix(html_path: Path, target_type_map: Dict[str, Dict[str, object]], add_aliases: bool) -> None:
        if not html_path.is_file():
            return
        raw = html_path.read_text(encoding="latin-1", errors="replace")
        type_names = re.findall(r"<th[^>]*>\s*<div><span>([^<]+)</span></div>", raw)
        if not type_names:
            return
        for tname in type_names:
            target_type_map[tname.lower()] = {"name": tname, "props": []}

        rows = re.findall(r"<tr><td>(.*?)</td>(.*?)</tr>", raw, flags=re.S)
        for cell_html, boxes_html in rows:
            parsed = parse_cmd_signature_html(cell_html)
            if not parsed:
                continue
            key = f"{str(parsed['class']).lower()}.{str(parsed['name']).lower()}"
            prop_lower = str(parsed["name"]).lower()
            states = re.findall(r"class=['\"](\w+)['\"]", boxes_html)

            valid_types: List[str] = []
            noop_types: List[str] = []
            for idx, st in enumerate(states):
                if idx >= len(type_names):
                    break
                tname = type_names[idx]
                if st in ("tbox", "ttbox"):
                    valid_types.append(tname)
                    target_type_map[tname.lower()]["props"].append(prop_lower)
                elif st in ("fbox", "ffbox"):
                    noop_types.append(tname)

            # Merge into commands dict (matrix signature takes precedence for ObjectTemplate/GeometryTemplate)
            merged = dict(commands.get(key, {}))
            merged.update(parsed)
            if valid_types:
                merged["validTypes"] = "all" if len(valid_types) == len(type_names) else valid_types
            if noop_types:
                merged["noopTypes"] = noop_types
            commands[key] = merged

        # Deduplicate & sort props per type, and add short .con aliases where applicable
        for tkey, tinfo in list(target_type_map.items()):
            tinfo["props"] = sorted(set(tinfo["props"]))
            if add_aliases and tkey in OBJECT_TYPE_ALIASES:
                alias_name = OBJECT_TYPE_ALIASES[tkey]
                target_type_map[alias_name.lower()] = {
                    "name": alias_name,
                    "props": list(tinfo["props"]),
                }
        result["loaded"] = True

    parse_matrix(cmd_dir / "geometryTemplate.html", result["geometryTypes"], add_aliases=False)
    parse_matrix(cmd_dir / "objectTemplate.html", result["objectTypes"], add_aliases=True)

    # Dynamic sub-object commands registered at runtime after rayTracer.light.create
    # (verified across vanilla BF1942 & community mod LightMapGeneration.con scripts)
    _RAYTRACER_LIGHT_DYNAMIC = [
        ("direction", "[Vec3] -> Vec3", ["Vec3"], "Vec3", "Sets the directional light vector (x/y/z) used by the BF1942 lightmap raytracer."),
        ("intensity", "[float] -> float", ["float"], "float", "Sets the light intensity multiplier for raytraced terrain and object lightmaps."),
        ("shadowIntensity", "[float] -> float", ["float"], "float", "Sets shadow darkness factor (0.0 to 1.0) cast by this raytracer light."),
        ("selfshadowing", "[bool] -> bool", ["bool"], "bool", "Enables (1) or disables (0) object self-shadowing during lightmap generation."),
        ("objectShadows", "[bool] -> bool", ["bool"], "bool", "Enables (1) or disables (0) shadows cast onto static objects during lightmap generation."),
        ("fov", "[float] -> float", ["float"], "float", "Sets the field of view angle for the raytracer light frustum."),
        ("viewDistance", "[float] -> float", ["float"], "float", "Sets the maximum raycast distance (in meters) for shadow generation."),
        ("softness", "[float] -> float", ["float"], "float", "Sets the shadow edge softness / penumbra blur amount (0.0 = sharp)."),
    ]
    for fn, sig, opt_a, ret_t, desc in _RAYTRACER_LIGHT_DYNAMIC:
        k = f"raytracer.light.{fn.lower()}"
        if k not in commands:
            commands[k] = {
                "class": "rayTracer.light",
                "name": fn,
                "sig": sig,
                "optArgs": opt_a,
                "ret": ret_t,
                "description": desc,
            }

    result["commands"] = commands
    return result


def merge_engine_commands_into_properties(
    properties: Dict[str, Dict[str, object]],
    engine_data: Dict[str, object],
) -> None:
    """Merge engine-binary command signatures and type compatibility into MDT properties."""
    engine_cmds: Dict[str, Dict[str, object]] = engine_data.get("commands", {})  # type: ignore[assignment]
    for key, ecmd in engine_cmds.items():
        cls_name = str(ecmd["class"])
        fn_name = str(ecmd["name"])
        cls_l = cls_name.lower()
        fn_l = fn_name.lower()

        existing = properties.get(key)
        # Also locate set-prefix alias in MDT to borrow human description if exact key is absent
        alias_doc = None
        if not existing:
            if fn_l.startswith("set") and len(fn_l) > 3:
                alias_doc = properties.get(f"{cls_l}.{fn_l[3:]}")
            else:
                alias_doc = properties.get(f"{cls_l}.set{fn_l}")

        if existing:
            entry = existing
        else:
            # Build readable usage line from engine signature
            arg_parts = list(ecmd.get("reqArgs", [])) + [f"[{a}]" for a in ecmd.get("optArgs", [])]  # type: ignore[arg-type]
            usage = f"{cls_name}.{fn_name}" + ((" " + " ".join(arg_parts)) if arg_parts else "")
            entry = {
                "class": cls_name,
                "name": fn_name,
                "usage": usage,
            }
            if ecmd.get("description"):
                entry["description"] = ecmd["description"]
            elif alias_doc:
                if alias_doc.get("description"):
                    entry["description"] = alias_doc["description"]
                if alias_doc.get("args"):
                    entry["args"] = alias_doc["args"]
            properties[key] = entry

        entry["sig"] = ecmd["sig"]
        entry["engine"] = True
        if ecmd.get("reqArgs"):
            entry["reqArgs"] = ecmd["reqArgs"]
        if ecmd.get("optArgs"):
            entry["optArgs"] = ecmd["optArgs"]
        if ecmd.get("ret"):
            entry["ret"] = ecmd["ret"]
        if "validTypes" in ecmd:
            entry["validTypes"] = ecmd["validTypes"]
        if "noopTypes" in ecmd:
            entry["noopTypes"] = ecmd["noopTypes"]

        # Propagate validTypes/sig onto MDT set-prefix alias too so both forms know valid types
        if alias_doc is None:
            alt_key = f"{cls_l}.{fn_l[3:]}" if (fn_l.startswith("set") and len(fn_l) > 3) else f"{cls_l}.set{fn_l}"
            alt_entry = properties.get(alt_key)
            if alt_entry and "validTypes" in ecmd and "validTypes" not in alt_entry:
                alt_entry["validTypes"] = ecmd["validTypes"]
            if alt_entry and "sig" not in alt_entry:
                alt_entry["sig"] = ecmd["sig"]


def merge_extracted_binary_commands(
    properties: Dict[str, Dict[str, object]],
    cmd_dir: Path,
) -> int:
    """Strictly additive merge of commands extracted directly from BF1942_r.exe.

    Never overwrites or modifies any existing entry from MDT HTML, allCMD.html,
    or the ObjectTemplate/GeometryTemplate matrices. Only inserts commands that
    are completely absent from `properties`, tagging them with `source: "bf1942_r"`.
    """
    extracted_path = cmd_dir / "bf1942_r_extracted.json"
    if not extracted_path.is_file():
        return 0
    raw = json.loads(extracted_path.read_text(encoding="utf-8"))
    extracted_cmds: Dict[str, Dict[str, object]] = raw.get("commands", {})
    added = 0
    for key, ecmd in extracted_cmds.items():
        if key in properties:
            continue
        cls_name = str(ecmd["class"])
        fn_name = str(ecmd["name"])
        req_args = list(ecmd.get("reqArgs", []))  # type: ignore[arg-type]
        opt_args = list(ecmd.get("optArgs", []))  # type: ignore[arg-type]
        arg_parts = req_args + [f"[{a}]" for a in opt_args]
        usage = f"{cls_name}.{fn_name}" + ((" " + " ".join(arg_parts)) if arg_parts else "")
        entry: Dict[str, object] = {
            "class": cls_name,
            "name": fn_name,
            "usage": usage,
            "sig": ecmd["sig"],
            "engine": True,
            "source": "bf1942_r",
        }
        if req_args:
            entry["reqArgs"] = req_args
        if opt_args:
            entry["optArgs"] = opt_args
        if ecmd.get("ret"):
            entry["ret"] = ecmd["ret"]
        if ecmd.get("inRetail") is False:
            entry["debugOnly"] = True
        properties[key] = entry
        added += 1
    return added


RE_MDT_BFV = re.compile(r"exclusively in \*?Battlefield Vietnam\*?|\*\[Vietnam\]\*", re.IGNORECASE)
RE_MDT_OBS = re.compile(r"^\s*\*\*(?:OBSOLETE|DEPRECATED)!\*\*", re.IGNORECASE)

# Sub-parser / dynamically-registered retail classes whose methods live outside the CRT MethodDescriptor table
DYNAMIC_RETAIL_CLASSES: Set[str] = {"soldiersound", "ai", "shadow"}


def _load_retail_cstrings(game_dir: Optional[Path]) -> Set[str]:
    if not game_dir:
        return set()
    retail_exe = game_dir / "BF1942.exe"
    if not retail_exe.is_file():
        return set()
    raw = retail_exe.read_bytes()
    return {m.group().decode("ascii").lower() for m in re.finditer(rb"[\x21-\x7e]{3,80}", raw)}


def annotate_provenance(
    properties: Dict[str, Dict[str, object]],
    types: Dict[str, Dict[str, object]],
    engine_data: Dict[str, object],
    cmd_dir: Path,
) -> Dict[str, int]:
    """Stamp strict binary-grounded status (`retail_exe`, `debug_exe_only`, `unsupported`) on all entries."""
    cfg: Dict[str, str] = {}
    if LOCAL_PATHS_FILE.is_file():
        try:
            cfg = json.loads(LOCAL_PATHS_FILE.read_text(encoding="utf-8"))
        except Exception:
            cfg = {}
    game_dir = Path(cfg["BF1942-Game-Install"]) if cfg.get("BF1942-Game-Install") else None

    extracted_path = cmd_dir / "bf1942_r_extracted.json"
    retail_ctor: Set[str] = set()
    debug_ctor: Set[str] = set()
    if extracted_path.is_file():
        raw_ext = json.loads(extracted_path.read_text(encoding="utf-8")).get("commands", {})
        for k, v in raw_ext.items():
            if isinstance(v, dict):
                if v.get("inRetail"):
                    retail_ctor.add(k.lower())
                else:
                    debug_ctor.add(k.lower())

    retail_cstrs = _load_retail_cstrings(game_dir)

    # Known engine keys from both binary extraction and BF1942_r.exe command dumps
    all_engine_keys: Set[str] = set(retail_ctor)
    for k, pdoc in properties.items():
        if pdoc.get("engine") is True:
            all_engine_keys.add(k.lower())

    def has_retail_str(kl: str) -> bool:
        if not retail_cstrs:
            return True  # Without local retail binary, trust engine=True entries from dumps
        meth = kl.split(".")[-1]
        if meth in retail_cstrs:
            return True
        if meth.startswith("set") and meth[3:] in retail_cstrs:
            return True
        if meth.startswith("get") and meth[3:] in retail_cstrs:
            return True
        return False

    def is_set_get_alias_of_retail(kl: str) -> bool:
        cls_p, _, meth = kl.partition(".")
        if meth.startswith("set") and len(meth) > 3:
            bare = f"{cls_p}.{meth[3:]}"
            return bare in retail_ctor or (bare in all_engine_keys and has_retail_str(bare))
        if meth.startswith("get") and len(meth) > 3:
            bare = f"{cls_p}.{meth[3:]}"
            return bare in retail_ctor or (bare in all_engine_keys and has_retail_str(bare))
        return False

    counts: Dict[str, int] = {
        "retail_exe": 0,
        "debug_exe_only": 0,
        "unsupported": 0,
    }

    for key, pdoc in properties.items():
        kl = key.lower()
        cls_p, _, meth = kl.partition(".")
        desc = str(pdoc.get("description") or "")
        is_bfv = bool(RE_MDT_BFV.search(desc)) or cls_p == "musicmanager"
        is_obs = bool(RE_MDT_OBS.search(desc))
        pdoc.pop("vanillaSample", None)
        pdoc.pop("unsupportedReason", None)

        if kl in retail_ctor or is_set_get_alias_of_retail(kl):
            prov = "retail_exe"
            pdoc["engine"] = True
            pdoc.pop("debugOnly", None)
        elif pdoc.get("engine") is True or kl in debug_ctor:
            pdoc["engine"] = True
            if has_retail_str(kl):
                prov = "retail_exe"
                pdoc.pop("debugOnly", None)
            else:
                prov = "debug_exe_only"
                pdoc["debugOnly"] = True
        elif cls_p in DYNAMIC_RETAIL_CLASSES and not is_bfv and not is_obs and retail_cstrs and (
            meth in retail_cstrs or (meth.startswith("set") and meth[3:] in retail_cstrs)
        ):
            prov = "retail_exe"
            pdoc["engine"] = True
            pdoc.pop("debugOnly", None)
        else:
            prov = "unsupported"
            if is_bfv:
                pdoc["unsupportedReason"] = "bfv"
            elif is_obs:
                pdoc["unsupportedReason"] = "obsolete"
            else:
                pdoc["unsupportedReason"] = "not_in_exe"

        pdoc["provenance"] = prov
        counts[prov] = counts.get(prov, 0) + 1

    obj_types = set((engine_data.get("objectTypes") or {}).keys())  # type: ignore[union-attr]
    geom_types = set((engine_data.get("geometryTypes") or {}).keys())  # type: ignore[union-attr]
    for tkey, tdoc in types.items():
        desc = str(tdoc.get("description") or "")
        is_bfv = bool(RE_MDT_BFV.search(desc))
        is_obs = bool(RE_MDT_OBS.search(desc))
        tdoc.pop("vanillaSample", None)
        tdoc.pop("unsupportedReason", None)
        if tkey in obj_types or tkey in geom_types:
            tdoc["provenance"] = "retail_exe"
        elif is_bfv or is_obs:
            tdoc["provenance"] = "unsupported"
            tdoc["unsupportedReason"] = "bfv" if is_bfv else "obsolete"
        elif retail_cstrs and tkey in retail_cstrs:
            tdoc["provenance"] = "retail_exe"
        else:
            tdoc["provenance"] = "unsupported"
            tdoc["unsupportedReason"] = "not_in_exe"

    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description="Build data/mdt-docs.json from BF1942 MDT HTML backup + engine dumps.")
    parser.add_argument("--mdt-dir", help="Path to MDTDOC/Confiles directory")
    parser.add_argument("--cmd-list-dir", default=str(DEFAULT_CMD_LIST_DIR), help="Path to reference/bf_cmd_list directory")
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
            # Process canonical (non-%20) Eric Haines pages before older %20 Dreamweaver duplicates
            for hf in sorted(prop_dir.glob("*.htm"), key=lambda p: ("%20" in p.name, p.name.lower())):
                stem = clean_stem(hf.stem)
                if stem.lower() in ("index", "intro"):
                    continue
                entry = parse_property_page(cls_name, hf)
                if entry:
                    key = f"{cls_name.lower()}.{stem.lower()}"
                    is_dw_dupe = "%20" in hf.name
                    existing = properties.get(key)
                    if not existing:
                        properties[key] = entry
                    elif is_dw_dupe:
                        # Only fill missing fields from %20 Dreamweaver duplicates; never overwrite Haines prose
                        for field in ("args", "description", "types"):
                            if entry.get(field) and not existing.get(field):
                                existing[field] = entry[field]
                    else:
                        if entry.get("args") and (not existing.get("args") or len(str(entry["args"])) > len(str(existing["args"]))):
                            existing["args"] = entry["args"]
                        if entry.get("description") and len(str(entry["description"])) > len(str(existing.get("description", ""))):
                            existing["description"] = entry["description"]
                        if entry.get("types") and len(str(entry["types"])) > len(str(existing.get("types", ""))):
                            existing["types"] = entry["types"]
                        if entry.get("usage") and len(str(entry["usage"])) > len(str(existing.get("usage", ""))):
                            existing["usage"] = entry["usage"]

        type_dir = cls_dir / "Types"
        if type_dir.is_dir():
            for hf in sorted(type_dir.glob("*.htm")):
                stem = clean_stem(hf.stem)
                entry = parse_type_page(cls_name, hf)
                if entry:
                    types[stem.lower()] = entry

    constants = load_constants(DEFAULT_CONSTANTS)
    enums = build_enums(mdt_dir, properties, constants)
    engine_data = parse_engine_cmd_dumps(Path(args.cmd_list_dir))
    if engine_data["loaded"]:
        merge_engine_commands_into_properties(properties, engine_data)
        # Ensure all 43 ObjectTemplate + 7 GeometryTemplate engine types exist in types dict
        for tkey, tinfo in engine_data["objectTypes"].items():  # type: ignore[union-attr]
            if tkey not in types:
                types[tkey] = {
                    "class": "ObjectTemplate",
                    "name": tinfo["name"],
                    "description": f"BF1942 ObjectTemplate type ({len(tinfo['props'])} engine-verified properties).",
                }
        for tkey, tinfo in engine_data["geometryTypes"].items():  # type: ignore[union-attr]
            if tkey not in types:
                types[tkey] = {
                    "class": "GeometryTemplate",
                    "name": tinfo["name"],
                    "description": f"BF1942 GeometryTemplate type ({len(tinfo['props'])} engine-verified properties).",
                }

    _ENGINE_VERIFIED_DESCRIPTIONS = {
        "texturemanager.alternativepath": (
            "Appends an alternative texture search directory (e.g. `Texture/Africa` or "
            "`bf1942/levels/<Map>/Texture`) checked before the default `Texture/` folder. "
            "Verified in `BF1942_r.exe`: functionally identical to `setAlternativePath` and "
            "`addAlternativePath` (all three `push_back` onto the same list without overwriting). "
            "Only active while the level's `Init.con` is executing; silently ignored once locked afterward."
        ),
        "texturemanager.setalternativepath": (
            "Appends an alternative texture search directory checked before the default `Texture/` folder. "
            "Verified in `BF1942_r.exe`: despite the `set` name, this does not clear previous paths — "
            "it appends (`push_back`) identically to `alternativePath` and `addAlternativePath`. "
            "Only active while the level's `Init.con` is executing; silently ignored once locked afterward."
        ),
        "texturemanager.addalternativepath": (
            "Appends an alternative texture search directory checked before the default `Texture/` folder. "
            "Verified in `BF1942_r.exe`: tail-calls the exact same `push_back` implementation as "
            "`alternativePath` and `setAlternativePath`. "
            "Only active while the level's `Init.con` is executing; silently ignored once locked afterward."
        ),
    }
    for k, desc in _ENGINE_VERIFIED_DESCRIPTIONS.items():
        if k in properties and not properties[k].get("description"):
            properties[k]["description"] = desc

    binary_added = merge_extracted_binary_commands(properties, Path(args.cmd_list_dir))
    prov_counts = annotate_provenance(properties, types, engine_data, Path(args.cmd_list_dir))

    payload = {
        "meta": {
            "source": "BF1942 MDT Documentation + BF1942.exe/BF1942_r.exe Binary Dumps + reference/constants.txt",
            "propertyCount": len(properties),
            "engineCommandCount": sum(1 for p in properties.values() if p.get("engine") is True),
            "binaryExtractedAddedCount": binary_added,
            "provenanceCounts": prov_counts,
            "typeCount": len(types),
            "objectTypeMatrixCount": len(engine_data["objectTypes"]),  # type: ignore[arg-type]
            "geometryTypeMatrixCount": len(engine_data["geometryTypes"]),  # type: ignore[arg-type]
            "constantCount": len(constants),
            "enumCount": len(enums),
        },
        "properties": properties,
        "types": types,
        "typeMatrices": {
            "objectTemplate": engine_data["objectTypes"],
            "geometryTemplate": engine_data["geometryTypes"],
        },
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
        f"{len(properties)} properties ({len(engine_data['commands']) + binary_added} engine-verified, "
        f"+{binary_added} additive from BF1942_r.exe), "
        f"{len(types)} types, {len(enums)} enums/constants."
    )


if __name__ == "__main__":
    main()
