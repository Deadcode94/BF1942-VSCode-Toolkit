#!/usr/bin/env python3
"""Read-only CLI query tool for BF1942 (Refractor 1) MDT & engine docs.

Queries `data/mdt-docs.json` in small, deterministic slices suitable for both
human modders and AI agents without touching `bf42_tool.py` or requiring game
`.rfa` archives / third-party packages.

Examples:
    python Scripts/tools/bf42_doc.py doc setTorque
    python Scripts/tools/bf42_doc.py type ActiveKitPart
    python Scripts/tools/bf42_doc.py type Emitter --filter speed
    python Scripts/tools/bf42_doc.py const c_PI
    python Scripts/tools/bf42_doc.py search float --type FloatingBundle
    python Scripts/tools/bf42_doc.py check FireArms startoneffects
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


REPO_ROOT = Path(__file__).resolve().parents[2]
MDT_DOCS_PATH = REPO_ROOT / "data" / "mdt-docs.json"


def load_mdt_docs() -> Dict[str, Any]:
    if not MDT_DOCS_PATH.is_file():
        sys.stderr.write(f"Error: missing {MDT_DOCS_PATH}\n")
        sys.exit(2)
    with MDT_DOCS_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _canonical_prop_name(key: str, entry: Dict[str, Any]) -> str:
    cls = entry.get("class")
    name = entry.get("name")
    if cls and name:
        return f"{cls}.{name}"
    return key


def _format_prop_entry(key: str, entry: Dict[str, Any]) -> str:
    lines: List[str] = []
    full = _canonical_prop_name(key, entry)
    sig = entry.get("sig")
    engine = entry.get("engine")
    prov = entry.get("provenance")
    header = full
    if sig:
        header += f"  {sig}"
    if prov == "retail_exe":
        header += "  [retail_exe]"
    elif prov == "debug_exe_only":
        header += "  [debug_exe_only]"
    elif prov == "unsupported":
        reason = entry.get("unsupportedReason") or "not_in_exe"
        header += f"  [UNSUPPORTED: {reason}]"
    elif engine is True:
        header += "  [BF1942_r.exe verified]"
    lines.append(header)

    usage = entry.get("usage")
    if usage:
        lines.append(f"  Usage: {usage}")

    valid = entry.get("validTypes")
    if valid == "all":
        lines.append("  Valid on: all template types")
    elif isinstance(valid, list) and valid:
        lines.append(f"  Valid on ({len(valid)}): {', '.join(valid)}")
    elif entry.get("types"):
        lines.append(f"  Observed on: {entry['types']}")

    desc = entry.get("description")
    if desc:
        lines.append(f"  Desc: {desc}")

    args = entry.get("args")
    if isinstance(args, list) and args:
        for arg in args[:3]:
            text = str(arg)
            if len(text) > 160:
                text = text[:157] + "..."
            lines.append(f"  Arg: {text}")
    return "\n".join(lines)


def _lookup_property_matches(
    props: Dict[str, Dict[str, Any]], query: str
) -> List[Tuple[str, Dict[str, Any]]]:
    q = query.strip().lower()
    if not q:
        return []

    # 1. Exact full key match (e.g. "objecttemplate.settorque" or "ai.addbot")
    if q in props:
        return [(q, props[q])]

    # 2. Exact match with set-prefix equivalence on full key
    if "." in q:
        ns, prop = q.split(".", 1)
        alt = f"{ns}.{prop[3:]}" if prop.startswith("set") else f"{ns}.set{prop}"
        if alt in props:
            return [(alt, props[alt])]

    # 3. Exact suffix match on property name (with set-prefix equivalence)
    bare = q.split(".", 1)[1] if "." in q else q
    alt_bare = bare[3:] if bare.startswith("set") else f"set{bare}"
    exact_suffix: List[Tuple[str, Dict[str, Any]]] = []
    for k, v in props.items():
        if "." not in k:
            continue
        p = k.split(".", 1)[1]
        if p == bare or p == alt_bare:
            exact_suffix.append((k, v))
    if exact_suffix:
        return sorted(exact_suffix, key=lambda item: item[0])

    # 4. Fallback: substring match on key
    return sorted(
        ((k, v) for k, v in props.items() if q in k),
        key=lambda item: item[0],
    )


def cmd_doc(args: argparse.Namespace, data: Dict[str, Any]) -> int:
    props = data.get("properties", {})
    matches = _lookup_property_matches(props, args.query)
    if not matches:
        print(f"No property found matching '{args.query}'.")
        return 1

    limited = matches[: args.limit]
    if args.json:
        print(json.dumps({k: v for k, v in limited}, indent=2))
        return 0

    for idx, (k, v) in enumerate(limited):
        if idx > 0:
            print()
        print(_format_prop_entry(k, v))
    if len(matches) > args.limit:
        print(f"\n... ({len(matches) - args.limit} more matches; pass --limit to show more)")
    return 0


def _find_type_matrix_entry(
    data: Dict[str, Any], type_name: str
) -> Optional[Tuple[str, Dict[str, Any]]]:
    target = type_name.strip().lower()
    matrices = data.get("typeMatrices", {})
    for matrix_name, table in matrices.items():
        if target in table:
            return matrix_name, table[target]
    return None


def cmd_type(args: argparse.Namespace, data: Dict[str, Any]) -> int:
    matrices = data.get("typeMatrices", {})
    if args.list or not args.name:
        if args.json:
            summary = {
                m: sorted(v.get("name", k) for k, v in tbl.items())
                for m, tbl in matrices.items()
            }
            print(json.dumps(summary, indent=2))
            return 0
        for m, tbl in matrices.items():
            names = sorted(v.get("name", k) for k, v in tbl.items())
            print(f"{m} ({len(names)} types):")
            print("  " + ", ".join(names))
        return 0

    found = _find_type_matrix_entry(data, args.name)
    if not found:
        # Check `types` dictionary (e.g., AiTemplatePlugIn types)
        tdict = data.get("types", {})
        entry = tdict.get(args.name.strip().lower())
        if entry:
            if args.json:
                print(json.dumps(entry, indent=2))
            else:
                print(f"{entry.get('class', '')}.{entry.get('name', args.name)}")
                if entry.get("description"):
                    print(f"  {entry['description']}")
            return 0
        print(f"Unknown template type '{args.name}'. Run `type --list` to see all types.")
        return 1

    matrix_name, entry = found
    prop_list = list(entry.get("props", []))
    if args.filter:
        f = args.filter.strip().lower()
        prop_list = [p for p in prop_list if f in p.lower()]

    if args.json:
        print(
            json.dumps(
                {
                    "matrix": matrix_name,
                    "name": entry.get("name", args.name),
                    "count": len(prop_list),
                    "props": prop_list,
                },
                indent=2,
            )
        )
        return 0

    type_meta = data.get("types", {}).get(args.name.strip().lower(), {})
    print(f"{matrix_name} :: {entry.get('name', args.name)} ({len(prop_list)} properties)")
    if type_meta.get("description"):
        print(f"  {type_meta['description']}")
    if prop_list:
        print("  " + ", ".join(prop_list))
    return 0


def cmd_const(args: argparse.Namespace, data: Dict[str, Any]) -> int:
    enums = data.get("enums", {})
    constants = data.get("constants", {})
    merged: Dict[str, Dict[str, Any]] = {}
    for k, v in constants.items():
        merged[k] = dict(v)
    for k, v in enums.items():
        entry = merged.get(k, {})
        entry.update(v)
        merged[k] = entry

    q = (args.query or "").strip().lower()
    if args.list or not q:
        matches = sorted(merged.items(), key=lambda item: item[0])
    else:
        matches = sorted(
            (
                (k, v)
                for k, v in merged.items()
                if q in k
                or q in str(v.get("name", "")).lower()
                or q in str(v.get("acronym", "")).lower()
                or q in str(v.get("description", "")).lower()
            ),
            key=lambda item: item[0],
        )

    if not matches:
        print(f"No constants or enums found matching '{args.query}'.")
        return 1

    limited = matches[: args.limit]
    if args.json:
        print(json.dumps({k: v for k, v in limited}, indent=2))
        return 0

    for _, v in limited:
        name = v.get("name", "?")
        val = v.get("value", "")
        acro = v.get("acronym", "")
        desc = v.get("description", "")
        line = f"  {name:34s} = {str(val):6s}"
        if acro:
            line += f"  [{acro}]"
        if desc:
            line += f"  {desc}"
        print(line)
    if len(matches) > args.limit:
        print(f"... ({len(matches) - args.limit} more; pass --limit to show more)")
    return 0


def cmd_search(args: argparse.Namespace, data: Dict[str, Any]) -> int:
    props = data.get("properties", {})
    q = args.query.strip().lower()
    cls_filter = args.cls.strip().lower() if args.cls else None
    type_filter = args.type_name.strip().lower() if args.type_name else None

    allowed_props: Optional[set] = None
    allowed_class: Optional[str] = None
    if type_filter:
        found = _find_type_matrix_entry(data, type_filter)
        if not found:
            print(f"Unknown template type '{args.type_name}'.")
            return 1
        allowed_class = found[0].lower()
        allowed_props = set(p.lower() for p in found[1].get("props", []))

    matches: List[Tuple[str, Dict[str, Any]]] = []
    for k, v in props.items():
        if cls_filter and str(v.get("class", "")).lower() != cls_filter:
            continue
        if allowed_props is not None:
            cls_name = k.split(".", 1)[0] if "." in k else ""
            if cls_name != allowed_class:
                continue
            bare = k.split(".", 1)[1] if "." in k else k
            alt_bare = bare[3:] if bare.startswith("set") else f"set{bare}"
            if bare not in allowed_props and alt_bare not in allowed_props:
                continue
        haystack = " ".join(
            [
                k,
                str(v.get("description", "")),
                str(v.get("usage", "")),
            ]
        ).lower()
        if q in haystack:
            matches.append((k, v))

    matches.sort(key=lambda item: (0 if q in item[0] else 1, item[0]))
    if not matches:
        print(f"No properties matched search '{args.query}'.")
        return 1

    limited = matches[: args.limit]
    if args.json:
        print(json.dumps({k: v for k, v in limited}, indent=2))
        return 0

    for k, v in limited:
        full = _canonical_prop_name(k, v)
        sig = v.get("sig", "")
        desc = (v.get("description") or "").replace("\n", " ")
        if len(desc) > 90:
            desc = desc[:87] + "..."
        print(f"  {full:42s} {sig:26s} {desc}")
    if len(matches) > args.limit:
        print(f"... ({len(matches) - args.limit} more; pass --limit to show more)")
    return 0


def cmd_check(args: argparse.Namespace, data: Dict[str, Any]) -> int:
    found = _find_type_matrix_entry(data, args.type_name)
    if not found:
        print(f"Unknown template type '{args.type_name}'.")
        return 2

    matrix_name, entry = found
    valid_props = set(p.lower() for p in entry.get("props", []))
    raw_prop = args.prop.strip()
    bare = raw_prop.split(".", 1)[1].lower() if "." in raw_prop else raw_prop.lower()
    alt = bare[3:] if bare.startswith("set") else f"set{bare}"

    matched_form: Optional[str] = None
    if bare in valid_props:
        matched_form = bare
    elif alt in valid_props:
        matched_form = alt

    if matched_form:
        result = {
            "valid": True,
            "matrix": matrix_name,
            "type": entry.get("name", args.type_name),
            "property": raw_prop,
            "matchedForm": matched_form,
        }
        if args.json:
            print(json.dumps(result, indent=2))
        else:
            note = f" (via set-prefix equivalent '{matched_form}')" if matched_form != bare else ""
            print(f"VALID: '{raw_prop}' is supported on {entry.get('name', args.type_name)}{note}.")
        return 0

    # Find which types DO support this property
    supporting: List[str] = []
    for tbl in data.get("typeMatrices", {}).values():
        for t_entry in tbl.values():
            tprops = set(p.lower() for p in t_entry.get("props", []))
            if bare in tprops or alt in tprops:
                supporting.append(t_entry.get("name", "?"))

    # Look up MDT note when a property isn't in BF1942_r.exe (e.g. obsolete/deprecated DICE commands)
    mdt_note: Optional[str] = None
    if not supporting:
        props_db = data.get("properties", {})
        prefix = matrix_name.lower()
        for candidate in (f"{prefix}.{bare}", f"{prefix}.{alt}"):
            if candidate in props_db and props_db[candidate].get("description"):
                desc = str(props_db[candidate]["description"]).replace("\n", " ").strip()
                mdt_note = desc[:180] + "..." if len(desc) > 180 else desc
                break

    result = {
        "valid": False,
        "matrix": matrix_name,
        "type": entry.get("name", args.type_name),
        "property": raw_prop,
        "supportedOn": sorted(supporting),
    }
    if mdt_note:
        result["mdtNote"] = mdt_note
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        print(f"INVALID: '{raw_prop}' is NOT supported on {entry.get('name', args.type_name)} in BF1942_r.exe.")
        if supporting:
            print(f"  Supported on ({len(supporting)}): {', '.join(sorted(supporting))}")
        else:
            print("  Not found on any ObjectTemplate or GeometryTemplate type.")
            if mdt_note:
                print(f"  MDT note: {mdt_note}")
    return 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Read-only CLI lookup for BF1942 MDT & BF1942_r.exe docs (data/mdt-docs.json)."
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_doc = sub.add_parser("doc", help="Show signature, valid types, and examples for a property")
    p_doc.add_argument("query", help="Property name (e.g. setTorque, ObjectTemplate.setTorque, Ai.AddBot)")
    p_doc.add_argument("--limit", type=int, default=5, help="Max results to print (default: 5)")
    p_doc.add_argument("--json", action="store_true", help="Emit JSON output")
    p_doc.set_defaults(func=cmd_doc)

    p_type = sub.add_parser("type", help="List BF1942_r.exe-valid properties for a template type")
    p_type.add_argument("name", nargs="?", help="Template type (e.g. ActiveKitPart, Emitter, FireArms)")
    p_type.add_argument("--filter", help="Substring filter on property names")
    p_type.add_argument("--list", action="store_true", help="List all known ObjectTemplate/GeometryTemplate types")
    p_type.add_argument("--json", action="store_true", help="Emit JSON output")
    p_type.set_defaults(func=cmd_type)

    p_const = sub.add_parser("const", help="Search engine constants and enums (c_PI*, c_NI*, c_ET*, etc.)")
    p_const.add_argument("query", nargs="?", help="Constant/enum substring (e.g. c_PI, c_NI, Seat)")
    p_const.add_argument("--list", action="store_true", help="List all constants/enums")
    p_const.add_argument("--limit", type=int, default=30, help="Max results to print (default: 30)")
    p_const.add_argument("--json", action="store_true", help="Emit JSON output")
    p_const.set_defaults(func=cmd_const)

    p_search = sub.add_parser("search", help="Search across all 2,198 MDT property names and descriptions")
    p_search.add_argument("query", help="Search keyword (e.g. gravity, buoyancy, blend)")
    p_search.add_argument("--class", dest="cls", help="Restrict to command class (e.g. ObjectTemplate, Game)")
    p_search.add_argument("--type", dest="type_name", help="Restrict to valid properties of a template type")
    p_search.add_argument("--limit", type=int, default=20, help="Max results to print (default: 20)")
    p_search.add_argument("--json", action="store_true", help="Emit JSON output")
    p_search.set_defaults(func=cmd_search)

    p_check = sub.add_parser("check", help="Check whether a property is valid on a template type in BF1942_r.exe")
    p_check.add_argument("type_name", help="Template type (e.g. FireArms, Emitter)")
    p_check.add_argument("prop", help="Property name (e.g. startoneffects, setTorque)")
    p_check.add_argument("--json", action="store_true", help="Emit JSON output")
    p_check.set_defaults(func=cmd_check)

    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    data = load_mdt_docs()
    return args.func(args, data)


if __name__ == "__main__":
    sys.exit(main())
