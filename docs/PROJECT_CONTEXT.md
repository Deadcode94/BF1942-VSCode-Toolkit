# Project Context & Design Handoff

## 1. Goals & User Environment
- **Objective**: Build a practical, AI-independent development toolkit for **Battlefield 1942 (Refractor 1)** modding in incremental stages:
  1. Start with a clean VS Code extension for `.con` syntax highlighting.
  2. Grow into workflow aids for developing modding scripts, maps, and full mods.
  3. Make validation and language intelligence deterministic to prevent errors and BF2 syntax poisoning reliably.
  4. Leverage the resulting documentation, schemas, and real game-file context to feed an LLM so it can generate valid code, guide multi-step modding workflows without missing required steps, help users learn how to mod, and assist with scripting.
- **Hardware**: Consumer PC without high VRAM; deterministic tooling (highlighting, snippets, LSP, static checks) runs locally on CPU, while AI assistance stays provider-agnostic.
- **Local Game Data & Reference Corpus**: Unpacked `.rfa` files for `bf1942` and `is82` merged into `objects/`, `textures/`, and `standardmesh/` (matching the flattened runtime VFS when `is82` runs over `bf1942`), plus local offline copies of the **official BF1942 MDT documentation** (`MDTDOC/Confiles/` 1,459 HTML pages, 17 official tutorials, tool references, and the 3 DICE AI PDFs: `BasicAI.pdf`, `StrategyAI1.pdf`, `VehicleAI.pdf`), Eric Haines' `conanalysis` report (`bf1942conreport.txt` covering 1,119 vanilla+expansion commands), and community mod archives (e.g., `ApacheDevDump`). Local machine paths are stored only in gitignored `local-paths.json`; curated external doc links are tracked in `docs/doc-urls.txt`.
- **Primary Testbed**: Custom `is82` racing map **Lofoti Islands** (elevation changes, hairpins, straights, banked turns). Target vehicles include **Stratos** (handling tuning) and a cleaned-up **Kart** (derived from Kartman's kart in `is82`).
- **Secondary Future Domain**: Server-side Lua racing gamemodes (code-injection servers such as uuuz's framework) for runtime conditional logic that `.con` files cannot express.

## 2. Phased Roadmap
1. **Phase 1 — Syntax Highlighting & Editor Basics (DONE)**
   - Private repo with clean-room, VS Code-native syntax grammars and language configs for all three verified BF1942 textual script families:
     - **`.con` / `.inc`** (`syntaxes/bf1942-con.json`, `language-configs/bf1942-con.json`): console scripts (including AI `.con` scripts), comments (`rem`, `beginrem`/`endrem`), control flow, `var`/`const`, `run`/`include`, `v_*`, `->`, `c_*`, `CRD_*` tuples, `|`-chained `*OverTime` curves, vectors, paths, and distinct template `create` type highlighting.
     - **`.ssc`** (`syntaxes/bf1942-ssc.json`, `language-configs/bf1942-ssc.json`): sound scripts (`newPatch`, `beginEffect`/`endEffect`, `#include`/`#templateLevel`, `@ROOT`/`@RTD` paths, enums, `###`/`***`/`/* */` comments).
     - **`.rs`** (`syntaxes/bf1942-rs.json`, `language-configs/bf1942-rs.json`): Refractor shader/material blocks (`subshader`/`shader`/`technique`/`pass`/`stage`, properties, strings, booleans, numbers) scoped via safe BF1942 path patterns (`**/[sS]tandard[mM]esh/**/*.rs`, `*[wW]ater[sS]hader.rs`) so Rust `.rs` files are not hijacked globally.
   - Keep changes minimal and testable via `F5` or local `.vsix`; defer BF2-poisoning detection and heavy features to later phases.
2. **Phase 2 — Modding Workflow Aids (CURRENT — Lightweight Single-File Editor Aids)**
   - **Milestone 2.1 (DONE — expandable):** MDT-verified grouped workflow snippets (`snippets/bf1942.code-snippets`), starting with Core Vehicle & Object blocks (`bf-veh-*`, `bf-obj-*`, `bf-flow-*` plus short aliases), verified against `MDTDOC/Confiles/`, unpacked `.con` files, and `reference/constants.txt`. Optional next packs: Map/Level (`bf-map-*`), Effects/Weapons (`bf-fx-*`, `bf-wpn-*`), Sound (`.ssc`), and Shaders (`.rs`).
   - **Milestone 2.2 (DONE):** Lightweight zero-dependency extension runtime (`extension.js` + `data/mdt-docs.json` built by `Scripts/tools/build_mdt_docs.py`) providing in-editor MDT hover documentation (properties with `set`-prefix equivalence, template types, `c_*` constants, `CRD_*`, named enums with acronym explanations, and `|` Percentage Series), `.con` Document Outline (`Ctrl+Shift+O`), and smart `.rs` shader auto-detection outside `StandardMesh/`.
   - **External RFA Workflow (Decoupled):** Keep RFA packing/unpacking decoupled from the MIT extension core — support optional external tooling configured by the user (such as `Ahrkylien/BF1942-Extraction-Readout-Scripts` for `.rfa` / `lexicon` / `Meme` workflows, or `WinRFA`), without vendoring third-party code or hardcoding specific mods/maps.
3. **Phase 3 — Deterministic Tooling & Anti-Poisoning (LSP + Static Validator)**
   - Make the toolkit deterministic by grounding it in real game files (`bf1942_schema.json` + `reference/constants.txt`), and address BF2 syntax poisoning systematically here rather than ad-hoc.
   - Connect a lightweight Python Language Server (`pygls`) to the `bf1942` language ID for exact command/constant autocomplete, BF2 contamination errors, and `Ctrl+Click` Go-to-Definition across VFS layers.
   - Evolve the level-scoped CLI validator and tracer (`Scripts/tools/bf42_tool.py`):
     - `check`: syntax, unclosed `if`/`beginrem`, BF2 contamination, orphan `.con` files never reached by `run`, silent `[LEVEL]` overrides over `[BASE]`, missing templates/meshes.
     - `trace <Template>`: full recursive `addTemplate` / `setObjectTemplate` / `GeometryTemplate` tree annotated with `[BASE]` vs `[LEVEL]`.
     - `bundle <Template>`: exports all resolved `.con` blocks for a template/vehicle into a single self-contained file.
     - `schema`: builds `bf1942_schema.json`.
   - Planned upgrades to `Scripts/tools/bf42_tool.py`: integrate `constants.txt`, `NetworkableInfo`, `elseif`, `setActiveTemplate`/`removeTemplate`, `-> v_*`, and optional direct `.rfa` reading via `refractor_flat_archive.py`.
4. **Phase 4 — Context-Grounded LLM Modding Assistant**
   - Leverage complete documentation, deterministic schemas, resolved template bundles, real game-file context, and **curated community modding knowledge** — including other community mods, relevant forum posts/tutorials, and veteran modder archives (e.g., ApacheThunder's `.7z` dump) — so the LLM understands both valid syntax and the full range of creative Refractor 1 modding techniques and workarounds.
   - Enable high-value modder assistance: generating valid `.con` scripts, guiding multi-step workflows (maps, vehicles, mods) so users don't miss required wiring/steps, teaching BF1942 modding concepts to newcomers, and automating repetitive scripting tasks.

## 3. External Community Tools & References Reviewed
- **`ahrkylien/BF1942-Extraction-Readout-Scripts` (external optional tool — no LICENSE file in repo; do not vendor):**
  - **Capabilities:** `refractor_flat_archive.py` (`RefractorFlatArchive` / `RefractorFlatArchiveGroup` for LZO `.rfa` reading & writing), `mod_utilities.py` (`extract_mod` / `pack_mod` with `lexiconAll.dat` ↔ XML and Menu Meme ↔ `.meme.xml`), plus `constants.txt` (verified engine `c_*` constants).
  - **Note on `game_log_reader.py`:** Parses XML server match-event logs (`ev_*.xml`), NOT `BF1942_r.exe` debug/assert logs.
  - **Note on `bf42_script.py`:** Built mainly for Blender geometry export; skips most vehicle physics properties and swallows errors silently, though its parsing rules (`isMethod` `set`-prefix equivalence, `v_args` on `run`, `->` assignments) are useful reference.
- **`hdn1942/bf1942-build` (GPL-3.0, NOT adopted):** Noted only as prior art; excluded to keep this toolkit clean-room and free of GPL dependencies.

## 4. Key Architectural Decisions
- **Curated community knowledge, validated deterministically**: Community sources — other mods, selected forum posts/tutorials, and veteran modder archives (such as ApacheThunder's `.7z` dump) — are valuable Phase 4 context for learning advanced Refractor 1 techniques, engine quirks, and creative patterns that raw vanilla files do not explain. Avoid *unfiltered* bulk scraping (`bfmods.com` has broken snippets and BF2 mixing); instead, curate/extract cleanly and verify generated output against working game/mod `.con` files and Phase 3 deterministic tooling.
- **No naive fixed-chunk RAG on `.con` files**: `.con` files are stateful (`create`/`active` cursor), so fixed chunking destroys template ownership. Use resolved single-vehicle/template bundles, curated docs/community notes, `AGENTS.md`, and direct codebase search instead.