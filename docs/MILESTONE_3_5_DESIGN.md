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
- **Stage 3.5D (Command Provenance & Confidence System + New Mod Skeleton + Debugger Runner) — NEXT:**
  - **Command Provenance & Confidence Tiers:** Tag every entry in `data/mdt-docs.json` with explicit provenance (`retail_exe`, `debug_exe_only`, `vanilla_script`, `mdt_unverified`, `bfv_or_obsolete`), show subtle provenance badges on Hover, and add an automated CI/unit provenance audit test (`tests/`) guaranteeing every snippet, autocomplete entry, and cross-link command is binary-verified.
  - **New Mod Skeleton + One-Click Debugger Runner:** `New Mod Skeleton` wizard in `src/scaffold.js` + one-click `BF1942_r.exe` launch / headless `+dedicated 1` log capture commands (`src/debug_runner.js`).
