# AGENTS.md — Battlefield 1942 Toolkit

## Project Overview
Private toolkit for **Battlefield 1942 (Refractor 1)** modding. The project is designed to be **AI-independent** (plain Markdown, JSON schemas, standard LSP/MCP) and runs on consumer hardware without local high-VRAM GPUs.

For full architectural context, phased roadmap, and community repository analysis, read `docs/PROJECT_CONTEXT.md`.
For verified BF1942 scripting fundamentals (file formats, `.con` cursor/tree model, blueprint hierarchies, and common pitfalls), read `docs/knowledge/bf1942-basics.md`.

## Current Active Scope
- **Focus strictly on Phase 3 (Deterministic Tooling & Anti-Poisoning)** on branch `dev/phase3` (`main` holds the stable `v0.3.0` Phase 1+2 extension):
  - Upgrade and harden the deterministic CLI validator, tracer, bundler, and schema engine (`Scripts/tools/bf42_tool.py`) with Refractor 1 completeness, `reference/constants.txt` + `data/mdt-docs.json` grounding, BF2 contamination diagnostics, and unpacked-map + `.rfa` VFS support.
  - Keep the core VS Code extension (`extension.js`) **zero-dependency** (Tier 1 works for everyone without Python), while layering optional `.rfa` support and an optional Python LSP (`pygls`) cleanly on top.
- Do **NOT** jump ahead into Phase 4 LLM context pipelines unless explicitly requested.

## Engine Reference & Guardrails (Refractor 1 vs Battlefield 2)
When authoring or editing BF1942 files yourself, never introduce **Battlefield 2 (Refractor 2)** syntax or assumptions:
- **Do not write BF2 constructs**: `.tweak` files, `ObjectTemplate.activeSafe`, `ETNewCar2` / `newCar2.*`, `GenericFireArm`, native Python scripting (`import bf2`, `host.registerHandler`).
- **Active BF2-poisoning detection (Phase 3):** Deterministic BF2 contamination checks (`ObjectTemplate.activeSafe`, `ETNewCar2`, `newCar2.*`, `GenericFireArm`, `.tweak`, `import bf2`, `host.registerHandler`) belong in `Scripts/tools/bf42_tool.py` and the Phase 3 LSP diagnostics (not brittle TextMate grammar hacks).
- **BF1942 `.con` language invariants**:
  - Stateful global cursor via `ObjectTemplate.create <Type> <Name>` and `ObjectTemplate.active <Name>`.
  - Comments: `rem` (line) and `beginrem` ... `endrem` (block).
  - Control flow & variables: `if` / `elseif` / `else` / `endif`, `var`, `const`, `v_*` variables, `-> v_*` return assignments (e.g., `game.gameMode -> v_mode`, `echo True -> v_is_coop`).
  - Script inclusion: `run <path> [args...]` (binds `v_arg1`, `v_arg2`, ...) and `include <path>`.
  - Method `set` prefix equivalence: many engine commands work with or without `set` (e.g., `geometry` / `setGeometry`).
  - Constants: `c_*` engine enums (ground truth in `reference/constants.txt`) and `CRD_*` distributions.
  - Indexed child operations: `addTemplate`, `setActiveTemplate <idx>`, `removeTemplate <idx>`, plus `NetworkableInfo.createNewInfo`.
  - Never invent `.con` commands; verify against extracted game scripts or `reference/constants.txt`.

## Coding & Documentation Conventions
- Write **all code and code comments exclusively in English**.
- Keep all VS Code extension files clean-room and self-contained (no dependency on third-party grammar repos).
- Keep extension changes lightweight, minimal, and testable via VS Code's `F5` Extension Development Host or local `.vsix` packaging.
- Keep machine-specific paths out of Git: read local reference paths from the gitignored `local-paths.json` when available, and never hardcode or commit local paths into tracked files.