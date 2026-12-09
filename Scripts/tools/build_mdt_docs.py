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


def parse_property_page(cls_name: str, prop_file: Path) -> Optional[Dict[str, object]]:
    raw = prop_file.read_text(encoding="latin-1", errors="replace")
    prop_name = prop_file.stem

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
    type_name = type_file.stem
    if type_name.lower() in ("index", "intro"):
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


def load_constants(const_path: Path) -> Dict[str, Dict[str, str]]:
    out: Dict[str, Dict[str, str]] = {}
    if not const_path.is_file():
        return out
    for line in const_path.read_text(encoding="utf-8").splitlines():
        parts = line.strip().split()
        if len(parts) >= 2:
            out[parts[0].lower()] = {"name": parts[0], "value": parts[1]}
    return out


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
                if hf.stem.lower() in ("index", "intro"):
                    continue
                entry = parse_property_page(cls_name, hf)
                if entry:
                    key = f"{cls_name.lower()}.{hf.stem.lower()}"
                    properties[key] = entry

        type_dir = cls_dir / "Types"
        if type_dir.is_dir():
            for hf in sorted(type_dir.glob("*.htm")):
                entry = parse_type_page(cls_name, hf)
                if entry:
                    types[hf.stem.lower()] = entry

    constants = load_constants(DEFAULT_CONSTANTS)

    payload = {
        "meta": {
            "source": "BF1942 MDT Documentation + reference/constants.txt",
            "propertyCount": len(properties),
            "typeCount": len(types),
            "constantCount": len(constants),
        },
        "properties": properties,
        "types": types,
        "constants": constants,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=None, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(
        f"Wrote {out_path} ({size_kb:.1f} KB): "
        f"{len(properties)} properties, {len(types)} types, {len(constants)} constants."
    )


if __name__ == "__main__":
    main()
