# Project Context & Design Handoff

## 1. Goals & User Environment
- **Objective**: Build a modern, AI-independent development environment for **Battlefield 1942** scripting (`.con`, `.inc`, `.ai`, `.ssc`) and modding workflows, reducing silent VFS override bugs and LLM Battlefield 2 hallucinations.
- **Hardware**: Consumer PC without high VRAM; deterministic tooling (highlighting, snippets, LSP, static checks) runs locally on CPU, while AI assistance stays provider-agnostic.
- **Local Game Data**: Unpacked `.rfa` files for `bf1942` and `is82` merged into `objects/`, `textures/`, and `standardmesh/` (matching the flattened runtime VFS when `is82` runs over `bf1942`).
- **Primary Testbed**: Custom `is82` racing map **Lofoti Islands** (elevation changes, hairpins, straights, banked turns). Target vehicles include **Stratos** (handling tuning) and a cleaned-up **Kart** (derived from Kartman's kart in `is82`).
- **Secondary Future Domain**: Server-side Lua racing gamemodes (code-injection servers such as uuuz's framework) for runtime conditional logic that `.con` files cannot express.

## 2. Phased Roadmap
1. **Phase 1 — VS Code Extension Foundation (CURRENT)**
   - Private repo (not a GitHub fork, since forks of public repos cannot be private).
   - Declarative extension (`bf1942-toolkit`) with enhanced TextMate grammar (`.con`, `.inc`, `.ai`, `.ssc`, `const`, `elseif`, `include`, `c_*`, `CRD_*`) and workflow snippets (`bf-host`, `bf-active`, `bf-engine`, `bf-spring`, `bf-wing`).
   - Add further workflow snippets as needed (vehicle cloning/override in map, `ObjectSpawner`, `RotationalBundle`, `Init.con` boilerplate).
2. **Phase 2 — Deterministic Autocomplete & Diagnostics (Python LSP)**
   - Connect a lightweight Python Language Server (`pygls`) to the `bf1942` language ID.
   - Feed it with `bf1942_schema.json` (extracted from real game `.con` files) + `reference/constants.txt`.
   - Provide exact command/constant autocomplete, BF2 contamination errors, and `Ctrl+Click` Go-to-Definition across VFS layers.
3. **Phase 3 — Level Dependency Tracer & Static Validator (`tools/bf42_tool.py`)**
   - CLI "compiler-style" static checker at the **level** scope (`Init.con` + gamemode entry points) with single-template zoom:
     - `check`: syntax, unclosed `if`/`beginrem`, BF2 contamination, orphan `.con` files never reached by `run`, silent `[LEVEL]` overrides over `[BASE]`, missing templates/meshes.
     - `trace <Template>`: full recursive `addTemplate` / `setObjectTemplate` / `GeometryTemplate` tree annotated with `[BASE]` vs `[LEVEL]`.
     - `bundle <Template>`: exports all resolved `.con` blocks for a vehicle into a single self-contained file for clean LLM context.
     - `schema`: builds `bf1942_schema.json`.
   - Planned upgrades to `tools/bf42_tool.py`: integrate `constants.txt`, `NetworkableInfo`, `elseif`, `setActiveTemplate`/`removeTemplate`, `-> v_*`, and optional direct `.rfa` reading via `refractor_flat_archive.py`.
4. **Phase 4 — Fast Build/Test Loop & Handling/Lua R&D**
   - Adopt `hdn1942/bf1942-build` configured as a dev sub-mod with `mod.base: is82` so `inv launch --level Lofoti_Islands --gpm GPM_CQ` packs only modified RFAs without touching the original `is82` install.
   - Fast error testing pipeline: (1) instant CLI static check, (2) headless dedicated server smoke test (`bf1942_w32ded.exe`), (3) patched `BF1942_r.exe` (`BF1942_patcher` / `bf42++_r`) + log filtering.
   - Vehicle handling R&D: explore understeer vs drift balance via `c_ETCar` engine params, `Spring` grip types (`c_PGFEngineGrip`, `c_PGFRollGrip`), suspension `setStrength`/`setDamping`, `mass`/`drag`/`inertiaModifier`, `RotationalBundle` steering, and invisible `Wing` templates for speed-dependent downforce and yaw stability.

## 3. Analysis of Community Repositories Reviewed
- **`hdn1942/bf1942-vscode-extension` (MIT)**: Best TextMate grammar base (`syntaxes/bf1942.tmLanguage.json`). Handles indentation, `var`, `v_*`, `->`, `if`/`else`/`endif`, `run`, negative/scientific floats. Chosen over `angelocarazzai/vscode-bf1942` (older, breaks on indentation, missing keywords/negative floats).
- **`hdn1942/bf1942-build` + `hdn1942/bf1942-modding-scripts` (GPL-3.0)**: Mature Python `invoke` build/sync/pack/install/launch pipeline with incremental RFA packing, automatic `init.con` inheritance via `mod.base`, and `maplist.con` updating.
- **`ahrkylien/BF1942-Extraction-Readout-Scripts`**:
  - **Reuse**: `constants.txt` (verified engine `c_*` constants) and `refractor_flat_archive.py` (`RefractorFlatArchiveGroup` for layered LZO `.rfa` reading).
  - **Note on `game_log_reader.py`**: Parses XML server match-event logs (`ev_*.xml`), NOT `BF1942_r.exe` debug/assert logs.
  - **Note on `bf42_script.py`**: Built mainly for Blender geometry export; skips most vehicle physics properties and swallows errors silently, though its parsing rules (`isMethod` `set`-prefix equivalence, `v_args` on `run`, `->` assignments) are useful reference.

## 4. Key Architectural Decisions
- **No blind forum crawling** (`bfmods.com`): high noise-to-signal ratio (broken snippets, BF2 mixing); prefer real working game/mod `.con` files (`is82`, vanilla) as ground truth.
- **No naive fixed-chunk RAG on `.con` files**: `.con` files are stateful (`create`/`active` cursor), so fixed chunking destroys template ownership. Use resolved single-vehicle bundles, `AGENTS.md`, and direct codebase search instead.