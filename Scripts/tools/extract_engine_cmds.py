#!/usr/bin/env python3
"""
Extract the complete Refractor 1 console command table directly from BF1942_r.exe
into reference/bf_cmd_list/bf1942_r_extracted.json.

How it works (verified against BF1942_r.exe):
  1. Scans the CRT static initializer table (0x00A9BF00..0x00AD1000) for calls to
     ConsoleObjectNameSetter (0x00630F79), which records the active console class name
     into DAT_00C56608.
  2. For every subsequent call in the same initializer block (following MSVC E9 thunks),
     checks whether the callee is a MethodDescriptor constructor referencing DAT_00C56608.
  3. Decodes the constructor's field stores (+0x0C method name, +0x14 minArgs,
     +0x18 maxArgs, +0x4C returnType, +0x50+4*i argTypes) to recover exact signatures.
  4. Optionally cross-checks each command name against retail BF1942.exe so debug-only
     commands can be distinguished from retail-supported commands.

Reads the game directory from gitignored local-paths.json ("BF1942-Game-Install")
unless --exe is explicitly passed. Uses only the Python standard library.
"""

from __future__ import annotations

import argparse
import json
import re
import struct
from pathlib import Path
from typing import Dict, List, Optional, Tuple


REPO_ROOT = Path(__file__).resolve().parents[2]
LOCAL_PATHS_FILE = REPO_ROOT / "local-paths.json"
DEFAULT_OUT = REPO_ROOT / "reference" / "bf_cmd_list" / "bf1942_r_extracted.json"

# Verified virtual addresses in BF1942_r.exe (v1.61b debug/modding executable)
SET_CLASS_VA = 0x00630F79
CLASS_NAME_DAT_VA = 0x00C56608
CRT_INIT_START_VA = 0x00A9BF00
CRT_INIT_END_VA = 0x00AD1000


class PEBinary:
    """Minimal read-only x86 PE image helper for VA -> file offset lookups."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.data = path.read_bytes()
        pe_off = struct.unpack_from("<I", self.data, 0x3C)[0]
        if self.data[pe_off : pe_off + 4] != b"PE\x00\x00":
            raise ValueError(f"{path} is not a valid PE executable.")
        num_sec = struct.unpack_from("<H", self.data, pe_off + 6)[0]
        opt_size = struct.unpack_from("<H", self.data, pe_off + 20)[0]
        self.image_base = struct.unpack_from("<I", self.data, pe_off + 24 + 28)[0]
        sec_off = pe_off + 24 + opt_size

        self.sections: List[Tuple[str, int, int, int, int]] = []
        for i in range(num_sec):
            o = sec_off + i * 40
            name = self.data[o : o + 8].rstrip(b"\x00").decode("ascii", "ignore")
            vsize, vaddr, rsize, rptr = struct.unpack_from("<IIII", self.data, o + 8)
            self.sections.append((name, self.image_base + vaddr, vsize, rptr, rsize))

    def va_to_off(self, va: int) -> Optional[int]:
        for _, sva, vsz, rptr, rsz in self.sections:
            if sva <= va < sva + max(vsz, rsz):
                off = rptr + (va - sva)
                if off < len(self.data):
                    return off
        return None

    def read_cstr(self, va: int) -> Optional[str]:
        off = self.va_to_off(va)
        if off is None:
            return None
        end = self.data.find(b"\x00", off, off + 256)
        if end == -1 or end == off:
            return None
        raw = self.data[off:end]
        if all(32 <= b < 127 for b in raw):
            return raw.decode("ascii")
        return None

    def follow_thunk(self, va: int) -> int:
        for _ in range(3):
            off = self.va_to_off(va)
            if off is None:
                return va
            if self.data[off] == 0xE9 and off + 5 <= len(self.data):
                rel = struct.unpack_from("<i", self.data, off + 1)[0]
                va = (va + 5 + rel) & 0xFFFFFFFF
            else:
                break
        return va


def normalize_type_name(raw_type: str) -> str:
    """Normalize C++ type strings to match allCMD.html conventions."""
    t = raw_type.strip()
    if t == "std::string":
        return "string"
    return t


def parse_method_ctor(pe: PEBinary, va: int) -> Optional[Dict[str, object]]:
    """Decode a Refractor 1 MethodDescriptor constructor at `va`."""
    va = pe.follow_thunk(va)
    off = pe.va_to_off(va)
    if off is None:
        return None
    chunk = pe.data[off : off + 512]
    if struct.pack("<I", CLASS_NAME_DAT_VA) not in chunk:
        return None

    # Lightweight linear x86 evaluator tracking GP registers (0=eax..7=edi)
    # and writes into `this` (esi/ecx/edi + disp).
    regs: Dict[int, int] = {}
    mem: Dict[int, int] = {}
    i = 0
    n = len(chunk)
    while i < n:
        b = chunk[i]
        # ret / ret imm16
        if b in (0xC3, 0xC2):
            break
        # leave (C9)
        if b == 0xC9:
            i += 1
            continue
        # push reg (50..57) / pop reg (58..5F)
        if 0x50 <= b <= 0x5F:
            i += 1
            continue
        # inc reg (40..47) / dec reg (48..4F)
        if 0x40 <= b <= 0x47:
            r = b - 0x40
            if r in regs:
                regs[r] = (regs[r] + 1) & 0xFFFFFFFF
            i += 1
            continue
        if 0x48 <= b <= 0x4F:
            r = b - 0x48
            if r in regs:
                regs[r] = (regs[r] - 1) & 0xFFFFFFFF
            i += 1
            continue
        # mov reg, imm32 (B8..BF)
        if 0xB8 <= b <= 0xBF and i + 5 <= n:
            regs[b - 0xB8] = struct.unpack_from("<I", chunk, i + 1)[0]
            i += 5
            continue
        # mov eax, [moffs32] (A1)
        if b == 0xA1 and i + 5 <= n:
            regs.pop(0, None)
            i += 5
            continue
        # xor r32, r/m32 (33)
        if b == 0x33 and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, reg, rm = modrm >> 6, (modrm >> 3) & 7, modrm & 7
            if mod == 3:
                if reg == rm:
                    regs[reg] = 0
                else:
                    regs.pop(reg, None)
                i += 2
                continue
        # lea r32, [r/m] (8D)
        if b == 0x8D and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, reg, rm = modrm >> 6, (modrm >> 3) & 7, modrm & 7
            if mod == 1 and rm != 4 and i + 3 <= n:
                regs.pop(reg, None)
                i += 3
                continue
            if mod == 2 and rm != 4 and i + 6 <= n:
                regs.pop(reg, None)
                i += 6
                continue
            if mod == 0 and rm == 5 and i + 6 <= n:
                regs.pop(reg, None)
                i += 6
                continue
        # mov r32, r/m32 (8B)
        if b == 0x8B and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, reg, rm = modrm >> 6, (modrm >> 3) & 7, modrm & 7
            if mod == 3:
                if rm in regs:
                    regs[reg] = regs[rm]
                else:
                    regs.pop(reg, None)
                i += 2
                continue
            if mod == 0 and rm == 5 and i + 6 <= n:
                regs.pop(reg, None)
                i += 6
                continue
            if mod == 1 and rm != 4 and i + 3 <= n:
                regs.pop(reg, None)
                i += 3
                continue
            if mod == 2 and rm != 4 and i + 6 <= n:
                regs.pop(reg, None)
                i += 6
                continue
        # mov r/m32, r32 (89)
        if b == 0x89 and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, reg, rm = modrm >> 6, (modrm >> 3) & 7, modrm & 7
            if mod == 1 and rm != 4 and i + 3 <= n:
                disp = struct.unpack_from("<b", chunk, i + 2)[0]
                if rm in (6, 1, 7) and reg in regs and disp >= 0:
                    mem[disp] = regs[reg]
                i += 3
                continue
            if mod == 2 and rm != 4 and i + 6 <= n:
                disp = struct.unpack_from("<i", chunk, i + 2)[0]
                if rm in (6, 1, 7) and reg in regs and disp >= 0:
                    mem[disp] = regs[reg]
                i += 6
                continue
            if mod == 3:
                if reg in regs:
                    regs[rm] = regs[reg]
                else:
                    regs.pop(rm, None)
                i += 2
                continue
            if mod == 0 and rm not in (4, 5):
                if rm in (6, 1, 7) and reg in regs:
                    mem[0] = regs[reg]
                i += 2
                continue
        # mov r/m32, imm32 (C7)
        if b == 0xC7 and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, rm = modrm >> 6, modrm & 7
            if mod == 1 and rm != 4 and i + 7 <= n:
                disp = struct.unpack_from("<b", chunk, i + 2)[0]
                imm = struct.unpack_from("<I", chunk, i + 3)[0]
                if rm in (6, 1, 7) and disp >= 0:
                    mem[disp] = imm
                i += 7
                continue
            if mod == 2 and rm != 4 and i + 10 <= n:
                disp = struct.unpack_from("<i", chunk, i + 2)[0]
                imm = struct.unpack_from("<I", chunk, i + 6)[0]
                if rm in (6, 1, 7) and disp >= 0:
                    mem[disp] = imm
                i += 10
                continue
            if mod == 0 and rm not in (4, 5) and i + 6 <= n:
                i += 6
                continue
        # call rel32 (E8)
        if b == 0xE8 and i + 5 <= n:
            regs.pop(0, None)
            regs.pop(1, None)
            regs.pop(2, None)
            i += 5
            continue
        # call [mem32] (FF 15) / push [mem32] (FF 35)
        if b == 0xFF and i + 6 <= n and chunk[i + 1] in (0x15, 0x35):
            if chunk[i + 1] == 0x15:
                regs.pop(0, None)
                regs.pop(1, None)
                regs.pop(2, None)
            i += 6
            continue
        # push imm8 (6A) / push imm32 (68)
        if b == 0x6A and i + 2 <= n:
            i += 2
            continue
        if b == 0x68 and i + 5 <= n:
            i += 5
            continue
        # alu r/m32, imm8 (83) — note `and [esi+14h], 0` sets minArgs = 0
        if b == 0x83 and i + 3 <= n:
            modrm = chunk[i + 1]
            mod, reg_op, rm = modrm >> 6, (modrm >> 3) & 7, modrm & 7
            if mod == 3:
                i += 3
                continue
            if mod == 1 and rm != 4 and i + 4 <= n:
                disp = struct.unpack_from("<b", chunk, i + 2)[0]
                imm8 = chunk[i + 3]
                if reg_op == 4 and imm8 == 0 and rm in (6, 1, 7) and disp >= 0:
                    mem[disp] = 0
                i += 4
                continue
        # mov byte [reg+disp], reg/imm (88 / 80 / C6)
        if b == 0x88 and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, rm = modrm >> 6, modrm & 7
            if mod == 2 and rm != 4 and i + 6 <= n:
                i += 6
                continue
            if mod == 1 and rm != 4 and i + 3 <= n:
                i += 3
                continue
        if b in (0x80, 0xC6) and i + 2 <= n:
            modrm = chunk[i + 1]
            mod, rm = modrm >> 6, modrm & 7
            if mod == 2 and rm != 4 and i + 7 <= n:
                i += 7
                continue
            if mod == 1 and rm != 4 and i + 4 <= n:
                i += 4
                continue
        i += 1

    mname = pe.read_cstr(mem[0x0C]) if 0x0C in mem else None
    if not mname:
        return None
    ret_type = normalize_type_name(pe.read_cstr(mem[0x4C]) or "void") if 0x4C in mem else "void"
    min_args = mem.get(0x14, 0)
    max_args = mem.get(0x18, min_args)
    if min_args > 16:
        min_args = 0
    if max_args > 16:
        max_args = min_args

    arg_types: List[str] = []
    for k in range(max_args):
        disp = 0x50 + 4 * k
        raw_t = pe.read_cstr(mem[disp]) if disp in mem else None
        if raw_t:
            arg_types.append(normalize_type_name(raw_t))

    req_args = arg_types[:min_args]
    opt_args = arg_types[min_args:max_args]
    sig_parts = list(req_args) + [f"[{t}]" for t in opt_args]
    sig = (" ".join(sig_parts) + " -> " + ret_type) if sig_parts else f"-> {ret_type}"

    return {
        "rawMethod": mname,
        "sig": sig,
        "reqArgs": req_args,
        "optArgs": opt_args,
        "ret": ret_type,
        "minArgs": min_args,
        "maxArgs": max_args,
    }


def extract_commands(exe_path: Path, retail_path: Optional[Path]) -> Dict[str, object]:
    pe = PEBinary(exe_path)
    retail_bytes = retail_path.read_bytes() if (retail_path and retail_path.is_file()) else None

    start_off = pe.va_to_off(CRT_INIT_START_VA)
    end_off = pe.va_to_off(CRT_INIT_END_VA)
    if start_off is None or end_off is None:
        raise ValueError(f"Could not locate CRT initializer range in {exe_path}.")

    current_class: Optional[str] = None
    classes_seen = set()
    commands: Dict[str, Dict[str, object]] = {}

    off = start_off
    while off < end_off - 5:
        if pe.data[off] == 0xE8:
            cur_va = CRT_INIT_START_VA + (off - start_off)
            rel = struct.unpack_from("<i", pe.data, off + 1)[0]
            resolved = pe.follow_thunk((cur_va + 5 + rel) & 0xFFFFFFFF)
            if resolved == SET_CLASS_VA:
                for back in range(5, 25):
                    if pe.data[off - back] == 0x68:
                        cand = struct.unpack_from("<I", pe.data, off - back + 1)[0]
                        s = pe.read_cstr(cand)
                        if s and re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", s):
                            current_class = s
                            classes_seen.add(s)
                            break
                off += 5
                continue
            if current_class and 0x00401000 <= resolved < 0x00A9B000:
                parsed = parse_method_ctor(pe, resolved)
                if parsed:
                    raw_method = str(parsed["rawMethod"])
                    if "." in raw_method:
                        sub_prefix, leaf_name = raw_method.rsplit(".", 1)
                        cls_full = f"{current_class}.{sub_prefix}"
                        fn_name = leaf_name
                    else:
                        cls_full = current_class
                        fn_name = raw_method

                    key = f"{cls_full.lower()}.{fn_name.lower()}"
                    entry: Dict[str, object] = {
                        "class": cls_full,
                        "name": fn_name,
                        "sig": parsed["sig"],
                    }
                    if parsed["reqArgs"]:
                        entry["reqArgs"] = parsed["reqArgs"]
                    if parsed["optArgs"]:
                        entry["optArgs"] = parsed["optArgs"]
                    if parsed["ret"]:
                        entry["ret"] = parsed["ret"]
                    if retail_bytes is not None:
                        needle = b"\x00" + raw_method.encode("ascii") + b"\x00"
                        entry["inRetail"] = needle in retail_bytes

                    # If overloaded/duplicate method name in the same class, keep the richer signature
                    prev = commands.get(key)
                    if prev is None or (
                        len(entry.get("reqArgs", [])) + len(entry.get("optArgs", []))
                        > len(prev.get("reqArgs", [])) + len(prev.get("optArgs", []))
                    ):
                        commands[key] = entry
                    off += 5
                    continue
        off += 1

    sorted_commands = dict(sorted(commands.items()))
    retail_count = sum(1 for v in sorted_commands.values() if v.get("inRetail") is True)
    debug_only_count = sum(1 for v in sorted_commands.values() if v.get("inRetail") is False)
    return {
        "meta": {
            "sourceBinary": exe_path.name,
            "retailChecked": retail_bytes is not None,
            "classCount": len(classes_seen),
            "commandCount": len(sorted_commands),
            "inRetailCount": retail_count,
            "debugOnlyCount": debug_only_count,
        },
        "commands": sorted_commands,
    }


def resolve_exes(cli_exe: Optional[str], cli_retail: Optional[str]) -> Tuple[Path, Optional[Path]]:
    exe_path = Path(cli_exe) if cli_exe else None
    retail_path = Path(cli_retail) if cli_retail else None

    if (exe_path is None or retail_path is None) and LOCAL_PATHS_FILE.is_file():
        cfg = json.loads(LOCAL_PATHS_FILE.read_text(encoding="utf-8"))
        game_dir_str = cfg.get("BF1942-Game-Install")
        if game_dir_str:
            game_dir = Path(game_dir_str)
            if exe_path is None:
                cand = game_dir / "BF1942_r.exe"
                if cand.is_file():
                    exe_path = cand
            if retail_path is None:
                cand_r = game_dir / "BF1942.exe"
                if cand_r.is_file():
                    retail_path = cand_r

    if exe_path is None or not exe_path.is_file():
        raise SystemExit(
            "Could not locate BF1942_r.exe. Pass --exe or set 'BF1942-Game-Install' in local-paths.json."
        )
    return exe_path, retail_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract Refractor 1 console commands from BF1942_r.exe.")
    parser.add_argument("--exe", help="Path to BF1942_r.exe")
    parser.add_argument("--retail-exe", help="Optional path to retail BF1942.exe for retail verification")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="Output JSON path")
    args = parser.parse_args()

    exe_path, retail_path = resolve_exes(args.exe, args.retail_exe)
    payload = extract_commands(exe_path, retail_path)

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    meta = payload["meta"]
    print(
        f"Wrote {out_path}: {meta['commandCount']} commands across {meta['classCount']} classes "
        f"(retail-verified: {meta['inRetailCount']}, debug-only: {meta['debugOnlyCount']})."
    )


if __name__ == "__main__":
    main()
