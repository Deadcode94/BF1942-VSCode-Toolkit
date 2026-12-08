# AGENTS.md — Battlefield 1942 Toolkit

## Project Overview
Private toolkit for **Battlefield 1942 (Refractor 1)** modding. The project is designed to be **AI-independent** (plain Markdown, JSON schemas, standard LSP/MCP) and runs on consumer hardware without local high-VRAM GPUs.

For full architectural context, phased roadmap, and community repository analysis, read `docs/PROJECT_CONTEXT.md`.

## Current Active Scope
- **Focus strictly on Phase 1 (`.con` Syntax Highlighting & Editor Basics)**: Keep changes small, clean, and incremental — TextMate syntax highlighting (`syntaxes/bf1942.tmLanguage.json`), lightweight `language-configuration.json`, and basic `F5` Extension Development Host setup.
- Do **NOT** jump ahead into Phase 2–4 features (broad workflow/map/mod tooling, deterministic LSP/CLI validation, active BF2-poisoning detection, build automation, or LLM context pipelines) unless explicitly requested.

## Engine Reference & Guardrails (Refractor 1 vs Battlefield 2)
When authoring or editing BF1942 files yourself, never introduce **Battlefield 2 (Refractor 2)** syntax or assumptions:
- **Do not write BF2 constructs**: `.tweak` files, `ObjectTemplate.activeSafe`, `ETNewCar2` / `newCar2.*`, `GenericFireArm`, native Python scripting (`import bf2`, `host.registerHandler`).
- **Defer active BF2-poisoning detection**: Do not add BF2-contamination linting or error-highlighting machinery in Phase 1; limiting BF2 syntax poisoning is planned for Phase 3 via deterministic tooling.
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
- Preserve MIT license attribution to `hdn1942/bf1942-vscode-extension` for the base TextMate grammar and language configuration.
- Keep extension changes lightweight, minimal, and testable via VS Code's `F5` Extension Development Host.
- Keep machine-specific paths out of Git: read local reference paths from the gitignored `local-paths.json` when available, and never hardcode or commit local paths into tracked files.