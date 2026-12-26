# Milestone 3.5 — Multi-Workflow Dev Environments, Safe Packing & Debugger Runner (Design Spec)

> **Status:** Approved Design (Pre-Implementation)
> **Scope:** Extends Phase 3 (`v0.4.5`) so the toolkit seamlessly serves **all 4 real-world BF1942 workflows** — standalone mappers, `_00x.rfa` patchers, full/hybrid unpacked mod teams (e.g., *Galactic Conquest* `src/` and ApacheThunder's `BF242`/`BFHeroes`/`GCN`/`PoE` dev trees), and newcomers starting a brand-new mod — without touching the command line or risking accidental data loss.
> **Related:** [PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md) · [Blueprint 01](./knowledge/blueprints/01-mod-setup-overrides-and-debug-loop.md)

---

## 1. Core Architectural Principle: Deterministic 5-Layer VFS Stack

Both Henk/Ahrkylien's Git-based mod repo (`src/objects/`, `src/bf1942/game/`, `src/bf1942/levels/*`, `src/Mods/bf1942/Archives/`) and ApacheThunder's unpacked dev roots (`objects/`, `bf1942/game/`, `bf1942/levels/*`, `mods/BF1942/`) use the same canonical `BF1942_r.exe` unpacked-root layout.

When running in **Mod Dev Workspace** mode (`--mod-root <dir>`), `bf42_tool.py` resolves every template, `.con`/`.inc`/`.ssc`/`.rs` script, mesh, and sound through this strict top-to-bottom stack (highest layer wins on identical VFS path):

```text
Layer 1 (Highest): Active unpacked level       -> <ModDevRoot>/bf1942/levels/<CurrentMap>/   (only when editing inside a level)
Layer 2:           Unpacked mod folders        -> <ModDevRoot>/objects/, bf1942/game/, animations/, standardmesh/, texture/, sound/, menu/, ai/
Layer 3 (Hybrid):  Local packed mod .rfa(s)    -> <ModDevRoot>/Mods/<ModName>/Archives/*.rfa  (if present locally)
Layer 4 (Cascade): Parent mod .rfa(s)          -> <GameDir>/Mods/<ParentMod>/Archives/*.rfa   (from Init.con game.addModPath; never loads stale copy of same mod unless in Patch Mode)
Layer 5 (Lowest):  Vanilla bf1942 .rfa(s)      -> <ModDevRoot>/Mods/bf1942/Archives/*.rfa     (if embedded in dev root, e.g. GCMod src/)
                                                  else <GameDir>/Mods/bf1942/Archives/*.rfa   (fallback to bf1942.gameInstallPath)
```

### `Ctrl+Click` / `F12` / `Shift+F12` Resolution Rules
- Any symbol or script resolved from **Layer 1 or Layer 2** opens the **real editable file on disk** (`file://`).
- Any symbol or script resolved from **Layer 3, 4, or 5** opens a **read-only `bf1942-rfa://` tab** at the exact line inside the winning `.rfa`.
- When a template is `create`d in a lower layer and overridden via `active` in a higher layer, VS Code shows **all** locations (highest-priority override first).

---

## 2. Workspace Mode Auto-Detection + Manual Dev Environment Override

### 2.1 Automatic Detection (Zero Config Default)
1. **Unpacked Mod Root (`mod-root`):** Detected when the workspace root (or its `src/` subfolder) contains `objects/` plus at least one sibling canonical directory (`bf1942/game/`, `bf1942/levels/`, `animations/`, `standardmesh/`, `menu/`, `Mods/`). Works for both Git repos (`src/Mods/<Mod>/init.con`) and classic dev folders without a mod `Init.con` (ApacheThunder layout).
   - Editing inside `objects/` or `bf1942/game/` validates against the full mod+vanilla symbol table (never emits false `MISSING_LEVEL_ENTRY`).
   - Editing inside `bf1942/levels/<Map>/` validates `<Map>` against the live unpacked mod + vanilla stack.
2. **Standalone Unpacked Level (`level`):** Detected when the active file sits inside a folder containing `Init.con` + (`Conquest.con` / `StaticObjects.con` / `Heightmap.raw`) outside a mod root.
3. **Single File / Patch Folder (`file` / `patch`):** Loose `.con` or small override folder without full level structure.

### 2.2 Manual Dev Environment Selector (Status Bar + Command Palette)
Clicking the Status Bar item (which always displays the active mode, e.g. `BF1942: GCMOD (Unpacked Mod)`, `BF1942: interstate · Level: Lofoti`, or `BF1942: bf1942 · Patch: El_Alamein`) opens a Quick Pick saved per workspace in `workspaceState`:
- **Auto-Detect (Default)** — clears manual override.
- **Select Unpacked Mod Folder...** — pins a specific unpacked/hybrid mod dev root (essential when opening a multi-mod parent folder like `ApacheDevDump/`).
- **Select Unpacked Level Folder...** — pins a specific unpacked map folder.
- **Select Patch Target (Base Level / Archive)...** — pairs a small override folder (or full unpacked map) with an installed base `.rfa` for validation and `_00x.rfa` delta packing.
- **Switch Installed Base / Cascade Mod** — selects from installed `Mods/*/Init.con`.

---

## 3. Safe Validate & Pack Workflows (No CLI Required)

Powered by external `BF1942-Extraction-Readout-Scripts` (`RefractorFlatArchive` / `mod_utilities.py`) via `rfa_bridge.py`, with `bf1942_r +makeArchive` documented as zero-Python fallback:

### 3.1 Four Packing Actions (All Pre-Validated via `bf42_tool.py`)
1. **`BF1942: Pack Current Level (.rfa)`**
   - Automatically normalizes internal VFS paths to forward slashes with exact prefix **`bf1942/levels/<LevelName>/`** (verified universal across vanilla `bf1942`, `XPack1`, `interstate`, and `GCMOD` — never `<ModName>/bf1942/levels/`).
   - Skips non-asset build artifacts (`*.lst` temp manifests from `bf1942_r +makeArchive`, `.bak`, `.git/`, `Thumbs.db`, `*.pid`). *(Note: Battlecraft's `<Mod>.lst` object catalog lives in the Battlecraft install directory, never inside a `.rfa`.)*
2. **`BF1942: Pack Delta Patch (_00x.rfa)`**
   - Works on **either** a tiny override folder **or** a full unpacked level/mod folder!
   - When existing `_00x.rfa` patch(es) exist above a base `.rfa`, lets you choose **Update Existing Latest Patch** (excludes that patch from the diff base stack so all cumulative edits stay in one patch during dev iteration) vs. **Create New Next Patch (`_00x+1`)** (diffs against the full stack for shipping a new patch) — also available directly from the Level Diff Panel.
   - Hashes every file on disk against the selected base `.rfa` stack, displays a confirmation preview of **only** modified/added files (skipping all unchanged base files), and packs with the exact base internal prefix (`bf1942/levels/<Map>/...` or `Objects/...`).
3. **`BF1942: Pack Mod (Full Release)`** *(in `mod-root` mode)*
   - Compiles `lexiconAll.xml` → `lexiconAll.dat` and `Menu/*.meme.xml` → binary Meme files, then packs every archive via `mod_utilities.pack_mod` cleanly into the build output directory.
4. **`BF1942: Compile Lexicon & Menu XMLs`** *(fast dev helper in `mod-root` mode)*
   - Delegates to `mod_utilities.pack_lexicon_and_menu_files` for changed XMLs only.

### 3.2 Windows `Program Files` Safety & Two-Tier Backup Policy
- **Default Safe Local Output:** Packs into a writable local build folder (`<Workspace>/build/` or `<Workspace>/RFA/`, matching Henk's layout) with one-click **"Reveal in Explorer"**. Never fails due to Windows UAC / `Program Files` `EACCES`.
- **Optional Direct Deploy (Pre-Flight Writability Probe):** Before touching `<GameDir>/Mods/<Mod>/Archives/`, probe write permission cleanly:
  - If blocked (`EACCES` / `Program Files`): warn cleanly, pack into local `build/` instead, and offer **"Open Output Folder"** + **"Open Target Archives Folder"** buttons.
  - If writable: execute the **Two-Tier Backup Policy** before replacing any existing `.rfa`:
    - **Never place `.bak` files inside `<GameDir>/Mods/.../Archives/`!** Store all backups outside the game folder in `<Workspace>/build/backups/<ModName>/<TargetName>/` (or VS Code `globalStorageUri/backups/`).
    - **Tier 1 (Immutable Pristine Original):** Save `<Name>.rfa.original` the **first time** our tool ever overwrites a target `.rfa` — **never overwritten or auto-pruned**, protecting non-Git users permanently.
    - **Tier 2 (Lean Rolling Snapshots):** Save `<Name>_YYYY-MM-DD_HHMMSS.rfa` on subsequent deploys, defaulting to **`bf1942.maxRollingBackups = 3`** (configurable `0..20`; `0` = keep `.original` only, `1` = `.original` + previous build) so large `150–400 MB` archives don't quietly bloat disk space.
    - **Disk-Space Visibility & Cleanup UX (Native VS Code):**
      - **`BF1942: Manage / Clean Backups...`** — Quick Pick showing total backup disk usage in the title (e.g. `BF1942 Backups — 248 MB`), per-target sizes, one-click **"Clean Rolling Snapshots (Keep `.original`)"**, **"Delete All Backups for Target..."**, **"Restore Backup..."**, and **"Reveal Backups Folder"**.
      - **Status Bar Tooltip:** Shows total backup disk usage on hover (`Backups: 248 MB`) with zero extra bar clutter.
      - **Soft Threshold Notice:** If total backup size exceeds `500 MB` after a pack, show a single non-blocking notification with a **[Manage Backups]** button.

---

## 4. One-Click Debugger Launch, New Mod Wizard & Operation Audit Log

### 4.1 Zero-CLI Debugger Launch (`BF1942_r.exe`)
- **`BF1942: Launch Level in Debugger (BF1942_r.exe)`** — launches `BF1942_r.exe +game <Mod> +level <Map> +restart 1 +hostServer 1` (with an option for headless `+dedicated 1` fast server-side validation), automatically checking the generated `Logs/` directory and surfacing assertion/error lines in the `BF1942 Toolkit` Output Channel.
- **`BF1942: Run Last Map (BF1942_r.exe)`** — one-click `+game <Mod> +restart 1 +hostServer 1`.

### 4.2 Clean `New Mod Skeleton` in Tier 1 `BF1942: New...` Wizard (`scaffold.js`)
- Prompts for any writable destination folder (never auto-writes into `Program Files` or mutates vanilla `Mods/bf1942/`).
- Generates `Mods/<MyMod>/Init.con` (`game.setCustomGameName`, `game.addModPath Mods/<MyMod>/`, `game.addModPath Mods/bf1942/`, optional `game.customGameFlushArchives 0` toggle — default omitted/flush for clean standalone mods, `0` optional for lightweight delta mods), canonical unpacked dev directories (`objects/`, `bf1942/game/`, `bf1942/levels/`, `animations/`, `standardmesh/`, `texture/`, `sound/`, `menu/`), and optional starter map with valid `bf1942/levels/<Map>/Textures/ENVMAP_G_.rcm` paths (avoiding Battlecraft's `[mod]/levels/` bug).
- **Static Validator Enhancement (`bf42_tool.py`):** Warn when `ShaderManager.setTextureParam envmap` uses `<ModName>/levels/...` instead of `bf1942/levels/...`.

### 4.3 Persistent Operation Audit Log (`BF1942: Show Operation Log`)
Every pack, deploy, backup, restore, audit, and debugger launch writes a structured entry to BOTH the live VS Code **`BF1942 Toolkit` Output Channel** AND a persistent log file (`<Workspace>/build/bf42-operations.log` or `globalStorageUri/operations.log`) recording:
- Timestamp, operation name, workspace mode, active mod
- Source folder, output `.rfa` path, and internal VFS prefix
- Pre-pack validation summary (error/warning counts)
- Exact file manifest packed (and for `_00x` patches: modified / added / unchanged-skipped counts)
- Any overwritten target path + exact backup path created (`.original` / timestamped)
- Debugger exit code + captured `Logs/` error lines (when launching `BF1942_r.exe`).

---

## 5. Enhanced Autocomplete, Symbol Browser & Native `.rfa` Inspector

- **Layered Template Autocomplete (`ObjectTemplate.active` / `addTemplate` / `geometry` / etc.):**
  - Return `vscode.CompletionList(items, /* isIncomplete = */ truncated)` so VS Code dynamically re-queries as the user types across **all** `3,551+` mod + vanilla templates instead of caching only the first `maxItems` slice.
  - Strict layer priority via `sortText`: **`0_` Current File (`[THIS FILE]`, including unsaved lines) → `1_` `[LEVEL]` → `2_` `[MOD]` → `3_` `[BF1942]`** (prefix matches before substring matches inside each bucket), with consistent `CompletionItemKind` icons per symbol kind and right-aligned layer badges in `label.description`.
- **Command Palette Symbol Browser (`BF1942: Browse Templates & Symbols...`):**
  - Fuzzy-search all indexed `ObjectTemplate`, `GeometryTemplate`, `NetworkableInfo`, and `LodSelector` symbols by name, type, or layer and jump straight to the definition (disk file or `bf1942-rfa://` tab).
- **Native `.rfa` Archive Inspector (Zero Unpacking Needed):**
  - **Custom Readonly Editor (`contributes.customEditors` for `*.rfa`):** Opening or double-clicking any `.rfa` directly via `File → Open File...` or VS Code Explorer opens an interactive searchable RFA browser instead of VS Code's binary-file error. Clicking any `.con`/`.inc`/`.ssc`/`.rs`/`.rcm`/`.txt`/`.dif` opens it in a full syntax-highlighted, hover-documented, `Ctrl+Click`-enabled `bf1942-rfa://` tab (and level `.rfa`s offer a one-click **"Check & Index Level"** action).
  - **Keyboard Quick Pick (`BF1942: Open File from .rfa Archive...`):** Pick Installed Mod → Archive → Fuzzy-search member → Open `bf1942-rfa://` tab.

---

## 6. Phased Implementation Plan
- **Stage 3.5A (Core VFS, Workspace Modes & Autocomplete/Inspector) — DONE:** `--mod-root` 5-layer hybrid VFS + `envmap`/`.rcm` check in `Scripts/tools/bf42_tool.py`; auto-detection + manual Dev Environment selector, `CompletionList(isIncomplete)` + `[THIS FILE]`→`[LEVEL]`→`[MOD]`→`[BF1942]` sorting, `Browse Symbols...`, and native `*.rfa` Custom Editor Inspector + `Open File from .rfa Archive...` in `src/`; verified against real unpacked mod repos (*Galactic Conquest* `src/` & *ApacheDevDump* `BFHeroes`/`BF242`).
- **Stage 3.5B (Safe Validate & Pack + Backups + Audit Log + Media Preview + Binary Grounding) — DONE (`v0.6.0`–`v0.7.0`):** Readout-Script packing actions (`pack-level`, `pack-patch` with Update Existing vs. Create New `_00x.rfa`, `pack-mod`, `pack-xml`) in `rfa_bridge.py` + `src/rfa_packer.js`, Level Diff panel (`src/level_diff_panel.js`), `Program Files` writability probe, two-tier backup manager (`src/backup_manager.js`) + Manage/Clean/Restore UI, persistent operation audit log (`src/operation_log.js`), pure-JS media preview (`src/asset_decoder.js` + `src/media_preview.js`), and retail/debug binary command parity (`extract_engine_cmds.py`).
- **Stage 3.5C (Mod Explorer, 3D `.sm`/Assembly Viewers, Material Matrix & Unpacked Editors) — DONE (`v0.8.0`–`v0.10.1`):** Dedicated BF1942 Activity Bar sidebar (`src/mod_explorer.js` with Mod Browser + Active Target + grouped merged `.rfa` archive stacks + `Game.rfa` indexing), WebGL 3D `.sm` & assembled `ObjectTemplate` viewers (`src/mesh_preview.js`, `src/entity_assembler_preview.js` with LOD/Shadow/COL `0`/`1` face rendering, X-ray helpers, EntryPoint spheres, and clickable COL material isolation), `Game.rfa` Material & Damage Matrix Explorer (`src/material_matrix.js`), safe unpacked live editors (`.con` transform/entryRadius, `.rs` subshader, `.sm` dual-patched `faces[]` + `bsp.faceNormals[]` collision material painter), `Game.rfa`/`CampaignMapList`/`aiStrategy`/`aiSettings` cross-links, recursive `.ssc` `#include` audio preview in Symbols Browser, and `engine: true`-prioritized BFV/obsolete autocomplete filtering.
- **Stage 3.5D (Binary-Strict Provenance System, Targeted Knowledge Upgrades, `.sm` COL Material Scanner & `.ssc` Playlist — DONE, `v0.10.2`):**
  - **Binary-Strict Command Provenance (`retail_exe`, `debug_exe_only`, `unsupported`):** Stamped all `2,436` properties & `81` types in `data/mdt-docs.json` via `build_mdt_docs.py`, added Hover notices in `src/extension.js` and `bf42_doc.py`, and locked in `tests/test_provenance_audit.py` CI gate (zero unverified snippets, cross-links, or BF2 constructs).
  - **Targeted Knowledge-Base Upgrades (§7.2A & §7.2B — DONE):** Enriched `03-materials-and-damage.md` (`MaterialManager.*` `[EXE]` table, `Game.rfa` layering, material-to-sound pipeline) and `05-ai-and-pathfinding.md` (136 retail-verified `[EXE]` AI commands, El Alamein SAI state-machine grammar, DICE PDF + Coop/pathmap crash rules, `[INVALID]` pitfalls).
  - **Material Matrix Refactor, `.sm` COL Scanner & `.ssc` Audio Playlist:** Refactored Material Matrix into 2 views (Explorer + Matchup Grid) with Used By `.con` + `.sm` COL chips, `UNDEFINED_COL_MATERIAL` validator diagnostics, `⚠ undef` 3D viewer badges, and collapsible `.ssc` Audio Playlist sidebar with dynamic `@Language` variants.
- **Stage 3.5E (One-Click Debugger Runner, `.ssc`/`.rs` Validation, New Mod Skeleton & Quick Fixes — DONE):**
  - **Standalone `.ssc` & `.rs` Validation:** Deterministic `validate_ssc_entry()` and `validate_rs_entry()` in `Scripts/tools/bf42_tool.py` wired into VS Code `$(check)` and Check-on-Save (`src/vfs_integration.js`) for both disk files and packed `.rfa` members (`tests/test_ssc_rs_validation.py`).
  - **New Mod Skeleton Wizard (`src/scaffold.js`):** `BF1942: New Mod Skeleton...` + `BF1942: New...` wizard with `Program Files` / `Mods/bf1942` safety guards, retail-verified `Mods/<MyMod>/Init.con` (optional 3-tier sub-mod cascade), canonical `BF1942_r.exe` dev directories, and optional starter map with valid `bf1942/levels/<Map>/Textures/ENVMAP_G_.rcm`.
  - **Deterministic `Ctrl+.` Quick Fixes (`src/quick_fixes.js`):** Pure-JS `CodeActionProvider` across `.con`/`.inc`, `.rcm`, `.ssc`, and `.rs` files (strictly `retail_exe`-filtered suggestions; skipped on read-only `.rfa` tabs; `tests/test_mod_skeleton_and_quick_fixes.py`).
  - **One-Click `BF1942_r.exe` Debugger Runner & Log Capture (`src/debug_runner.js`):** Launch Level (Full Client + Host or Headless `+dedicated 1`), Run Last Map, Stop Running Process, and Inspect Latest Log — snapshots `Logs/` before/after run, pairs `Console.cpp(1497/1498)` script errors, filters monitor-mode & unrelated-mod `init.con` noise, renders Markdown summary reports, and logs to `operation_log.js` (`tests/test_debug_runner.py`).

---

## 7. Unified Provenance System & Next Knowledge-Base Upgrades

### 7.1 Binary-Strict Command Provenance (Code) + Knowledge Doc Badges
- **For `data/mdt-docs.json` (commands & types):** Strict 3-status binary-grounded model — **`retail_exe`** (`2,234` props / `69` types confirmed in retail `BF1942.exe`), **`debug_exe_only`** (`2` props only in `BF1942_r.exe`), and **`unsupported`** (`200` props / `12` types: BFV-only, obsolete, or typos/removed lines absent from `BF1942.exe` — hidden from autocomplete, Hover warning only, no provenance badge). *(Note: `.rfa` occurrence is NOT used to validate command existence because shipped vanilla `.rfa`s contain 55 DICE typos/dead lines like `canBeRepaiedAsDestroyed` and `ai.setSmoothin`.)*
- **For `docs/knowledge/` (Markdown docs):** Retain `[EXE]`, `[DBG]`, `[RFA]` (for empirical archive data/mechanics such as unit HP or mod architecture), `[MDT]`, and `[INVALID]` badges in doc headers and mixed-source tables.

| Badge (Docs) | Meaning & Evidence Bar |
| :--- | :--- |
| **`[EXE]`** | Directly extracted/disassembled from retail `BF1942.exe` v1.61 (`retail_exe`). Always wins over MDT prose. |
| **`[DBG]`** | Registered only in `BF1942_r.exe` debug executable (`debug_exe_only`). |
| **`[RFA]`** | Empirically observed data/mechanics in shipped vanilla `Mods/bf1942/` `.rfa` archives or verified working community mods (never used alone to claim a `.con` command is valid). |
| **`[MDT]`** | Documented only in official MDT HTML/PDF docs (design intent / commentary; cross-check all commands against `[EXE]`). |
| **`[INVALID]`** | Confirmed BFV-only, BF2, typo, or removed pre-release command (`unsupported`). Documented strictly as a pitfall. |

**Lightweight Adoption Rules for `docs/knowledge/` (Low Friction, High Signal):**
1. **Doc-level header (`> **Provenance:** ...`):** Every new or updated knowledge doc carries one concise provenance line near the top summarizing its evidence sources (avoiding noisy per-sentence tagging).
2. **Inline tags only where sources mix:** Use `[EXE]`, `[DBG]`, `[RFA]`, `[MDT]`, or `[INVALID]` in command tables, edge-case callouts, and pitfall sections whenever a doc mixes retail commands, debug-only commands, MDT notes, or myths.
3. **Never author `.con` commands from memory:** Before adding any command to a doc, snippet, or extension table, verify it via `Scripts/tools/bf42_doc.py` / `extract_engine_cmds.py` (`[EXE]`/`[DBG]`) and grep vanilla/mod `.rfa` scripts (`[RFA]`).
4. **Automated Code Gate (`tests/test_provenance_audit.py`):** Verify in CI/tests that 100% of commands in `snippets/*.code-snippets`, extension cross-link lists (`src/vfs_integration.js`), and non-hidden autocomplete entries exist in `data/mdt-docs.json` with `provenance` in `{retail_exe, debug_exe_only}` (or explicit allowlisted exception).

### 7.2 Authoring Instructions for the Two Planned Knowledge-Base Upgrades

Both topics already have strong empirical docs in `docs/knowledge/vanilla-bf1942/`. **Extend those existing files in place** rather than creating duplicate standalone files:

#### A. Enrich `docs/knowledge/vanilla-bf1942/03-materials-and-damage.md` (`MaterialManager` & Impact FX Pipeline)
- **Ground-Truth Sources to Query First (Deterministic):**
  1. `python Scripts/tools/bf42_doc.py search "" --class MaterialManager` + `extract_engine_cmds.py` output on retail `BF1942.exe` vs `BF1942_r.exe` → obtain the **complete, exact** `MaterialManager.*` method list, argument signatures, and `[EXE]`/`[DBG]` status.
  2. Dump/scan all files inside vanilla `Mods/bf1942/Archives/bf1942/Game.rfa` (`Bf1942/Game/damage_system/*.con`, `materialManagerSettings.con`, `materialManagerDefine.con`) via `bf42_tool.py` / `rfa_bridge.py` → measure exact usage counts of every command (`attGroup`, `defGroup`, `setCell`, `setDamageMod`, `damageLoss`, `setEffectTemplate`, `materialFriction`, `materialElasticity`, `materialResistance`, `angleMod`, `penetrationMod`, etc.).
  3. Cross-check 2–3 real impact chains end-to-end (e.g. `m10.con` → `e_ExplSmall2/Effects.con` → `explsmall2.ssc` → `impact.ssc` → `impact_High.ssc` → `explcls1..6.wav`).
- **What to Add to `03-materials-and-damage.md`:**
  1. Add a `> **Provenance:**` header line.
  2. **New Section — Retail-Verified `MaterialManager.*` Command Reference (`[EXE]`):** Compact table of every real `MaterialManager.*` command, exact syntax, `attGroup`/`defGroup` cursor vs. `setCell` shorthand, usage count in vanilla `Game.rfa`, and a short **`[INVALID]` Myths Callout** explicitly warning against non-existent commands (`MaterialManager.createEffect`, `MaterialManager.setSoundTemplate`).
  3. **New Section — End-to-End Impact FX & Sound Dispatch Chain:** Clear flowchart linking `.sm` `COL 0` face `materialID` (noting the dual `faces[]` + `sm_bsp.faceNormals[]` invariant in `refractor1-engine-internals.md §5`) → `Game.rfa` `damage_system/*.con` (`setEffectTemplate`) → `Objects.rfa` `EffectBundle` (`Effects.con`) → `loadSoundScript` → `.ssc` (`#include`/`#templateLevel`/`newPatch`/`randomPlay`) → `sound.rfa` `.wav`.
  4. **Toolkit Cross-Reference:** Short note pointing modders to `BF1942: Explore: Material & Damage Matrix` and the 3D Viewer's clickable COL Material Inspector / unpacked COL painter.

#### B. Enrich `docs/knowledge/vanilla-bf1942/05-ai-and-pathfinding.md` (Retail `aiStrategy.*` / `aiSettings.*` & AI Command Census)
- **Ground-Truth Sources to Query First (Deterministic):**
  1. Query `data/mdt-docs.json` + retail `BF1942.exe` vs `BF1942_r.exe` (`extract_engine_cmds.py`) for **every** AI class: `ai.*`, `aiStrategy.*`, `aiSettings.*`, `aiPathfinding.*`, `aiTemplate.*`, `aiTemplatePlugIn.*`, `weaponTemplate.*`, `BotManager.*` — capturing exact signatures, argument types, and `[EXE]` vs `[DBG]` classification.
  2. Scan vanilla `Game.rfa/Bf1942/Game/AI*.con`, `ai.rfa`, `Objects.rfa/**/AI/*.con`, and all 21 official level `AI/*.con` (`Strategies.con`, `StrategicAreas.con`, `AI.con`, `AIPathFinding.con`) via `bf42_tool.py` / `rfa_bridge.py` to record real usage counts and argument patterns (`[RFA]`).
  3. Cross-check against the 3 official DICE AI PDFs (`BasicAI.pdf`, `StrategyAI1.pdf`, `VehicleAI.pdf`) strictly for **behavioral intent**, marking any PDF-only command missing from `BF1942.exe` as `[MDT]` or `[INVALID]`.
- **What to Add to `05-ai-and-pathfinding.md`:**
  1. Add a `> **Provenance:**` header line.
  2. **New Section — Retail-Verified AI Command Reference (`[EXE]` / `[DBG]`):** Grouped compact tables for `aiStrategy.*`, `aiSettings.*`, `ai.*`, `aiPathfinding.*`, `aiTemplate.*`, `aiTemplatePlugIn.*`, and `weaponTemplate.*` with exact argument signatures, cross-file link targets (condition names, prerequisite names, strategy names, strategic area names), and vanilla usage counts.
  3. **Strategy State-Machine Grammar & Verified Example:** Exact lifecycle (`createStrategy` → `setConditionStrength` / `setPrerequisite` / `addCondition` / `addAggression` / `setIsValidModifier` → `ai.addSAIStrategy`) illustrated with a real vanilla `Strategies.con` excerpt (`[RFA]`).
  4. **`[INVALID]` / `[DBG]` Pitfalls Callout:** Explicitly list debug-only AI inspection commands vs. non-existent commands (e.g. `aiStrategy.createTimeCondition`, `aiStrategy.setStrategy`, `aiSettings.setUnitWeights`) so neither modders nor LLMs hallucinate them.

---

## 8. Deterministic Audit Lifecycle & UX Polish (`Stage 3.5F+`)

> **Status:** Approved Architecture (Ready for Phased Implementation)
> **Core Principle:** Never rely on fragile per-folder or per-extension staleness guesses (which silently break whenever new validators like `animations/`, `menu/`, or `sound/` are added). Instead, use **one canonical `AuditSnapshot`**, a **file-type-agnostic mod filesystem fingerprint**, and a **whole-file parse cache + full cross-reference pass** inside `bf42_tool.py`.

### 8.1 Architectural Design: Single Snapshot + Fingerprint + Two-Phase Cache

1. **Clean Separation of Two Loops (No Drift Between Views):**
   - **Live Active-File / Active-Level Loop (fast on `Ctrl+S`):** Strictly updates real-time editor squigglies (`diagnosticCollection`) for the file/level currently being edited — never partially mutates or corrupts the mod-wide snapshot.
   - **Canonical Mod `AuditSnapshot` (single source of truth):** Produced deterministically by `bf42_tool.py` and drives **all three** mod-wide UIs atomically — **Audit Report webview**, **Sidebar error badges**, and **Pinned Problems** (`auditDiagnosticCollection`) — so they can never drift out of sync.
2. **Future-Proof Staleness via Mod Filesystem Fingerprint + `FileSystemWatcher`:**
   - Every `AuditSnapshot` is persisted per mod/workspace to VS Code's `globalStorageUri` cache alongside the exact `(path, size, mtime)` fingerprint of the files under the mod root.
   - **While VS Code is open:** A single lightweight OS-backed `FileSystemWatcher` (debounced ~300ms, zero polling CPU) detects any **save, create, delete, rename, `.sm` paint, Git pull, or Battlecraft save** anywhere in the mod root:
     - Auto-refreshes the **Mod Browser / Files** sidebar tree on create/delete/rename (no manual `$(refresh)` needed).
     - Flips the snapshot status to **`Out of date (N files changed)`** (listing changed files on hover) without blocking mid-edit.
   - **On VS Code reopen / mod switch:** A ~15ms fingerprint diff against disk restores the saved snapshot immediately — marked **`Up to date`** if nothing changed, or **`Out of date (N files changed)`** with a 1-click **`Re-validate`** button if files changed while VS Code was closed.
   - **Future-proof by design:** Any new archive/folder validator added later (`animations/`, `menu/`, `sound/`, `texture/`, etc.) automatically participates in the fingerprint and cache with zero changes to staleness logic.
3. **Speed Without Guesswork (Two-Phase Whole-File Parse Cache in `bf42_tool.py`):**
   - **Phase 1 — Whole-File Parse Cache (`(path, size, mtime) -> parsed commands/facts`):** The cache unit is always a **whole file** (never individual lines). Unchanged files skip disk/RFA reads and regex parsing; any file with even 1 byte changed is 100% re-parsed from line 1 to EOF.
   - **Phase 2 — Full Cross-Reference Pass (ALWAYS runs across 100% of the mod in memory):** Merges all freshly parsed + cached file facts and re-evaluates **every** cross-file dependency (templates, materials ↔ `.sm` COL IDs, `.ssc` `#include` chains, stateful `run`/`include` cursor chains, cross-level refs, and any future validators).
   - **Guarantee:** Bit-for-bit identical output to a cold full-mod audit with zero missed cross-file dependencies, while keeping re-validation near-instant on large multi-level mods.

---

### 8.2 Phased Implementation Roadmap (`Step A` → `Step B` → `Step C`)

#### Step A — Canonical Snapshot Persistence, Live Watcher & Staleness UX (`src/vfs_integration.js`, `src/audit_report.js`, `src/mod_explorer.js`)
- Persist `AuditSnapshot` + mod `(path, size, mtime)` fingerprint in `globalStorageUri` so Audit Report, Sidebar badges, and Pinned Problems survive closing & reopening VS Code.
- Stop partial in-place mutations from drifting Problems away from the Audit Report; keep active-file `Ctrl+S` squigglies cleanly separated.
- Add a debounced `FileSystemWatcher` on the active mod root so creating, deleting, or renaming files auto-refreshes **Mod Browser / Files** immediately and tracks changed files deterministically.
- Surface clear **`Up to date`** vs **`Out of date (N files changed)` + `[Re-validate]`** status in both the **Audit Report webview banner** and the **bottom Status Bar** (plus tooltip listing changed filenames).

#### Step B — Whole-File Parse Cache in `bf42_tool.py` (`Scripts/tools/bf42_tool.py`)
- Implement the two-phase whole-file `(path, size, mtime)` parse cache in `bf42_tool.py` (stored in `--cache-dir`), caching parsed commands/definitions/references/local-diags per file while always running the full in-memory cross-reference & stateful `run`/`include`/`#include` pass across the whole mod + all levels.
- Add automated parity tests verifying cached re-validation produces **bit-for-bit identical** diagnostics to a cold scan across edits, creates, deletes, and cross-level/template/material changes.

#### Step C — Sidebar, Audit Report & 3D Studio UX Polish (`src/audit_report.js`, `src/mod_explorer.js`, `src/viewer_3d.js`, `src/extension.js`, `src/vfs_integration.js`)
- **Audit Report:**
  - **`By File`** grouping view toggle alongside `By Area / Level` and `By Issue Type` (with per-file counts & `Filter Problems`).
  - **Context Action Links** on high-signal issue subgroups: `UNDEFINED_COL_MATERIAL` / `UNDEFINED_MATERIAL_GROUP` → **`Material Explorer ↗`**, `MISSING_TEMPLATE` / `UNKNOWN_CHILD_TEMPLATE` → **`Symbols Browser ↗`**, `CROSS_LEVEL_DEPENDENCY` → **`Dependency Matrix ↑`**.
  - **Filtered Markdown Export:** `Open as Markdown` exports the currently active scope/severity/file-type/issue-type filter.
- **Mod Browser & Files Sidebar:**
  - **`Show Only Issues`** toggle (`$(error)`) on the **`Files`** panel title bar (left sidebar) to hide clean files/folders.
  - **Fix green active-folder flicker** on click + highlight the parent top-level folder (`objects`) when `Files` is showing a subfolder inside it.
  - **`.. (Parent Folder)`** step-up entry in `Files` when viewing a nested subfolder (e.g. via `↖ Show Files`).
- **Editor & 3D Studio:**
  - **Live Auto-Refresh of 3D Studio** on `.con` / `.rs` save (preserving camera angle, visibility toggles, and selected part).
  - **Material ID Hover Card** in `.con` files (`setMaterial`, `attGroup`, `defGroup`, `setCell`) showing `Game.rfa` material name/role + clickable `Open in Material Explorer` link.
