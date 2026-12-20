# Battlefield 1942 VS Code Toolkit

A clean-room, MIT-licensed VS Code extension and deterministic modding toolkit for **Battlefield 1942 (Refractor 1)**.

Works out of the box with **zero dependencies** (Tier 1), and optionally layers full **`.rfa` Virtual File System (VFS) browsing, inline texture/audio previews, LZO `.rfa` packing & delta patching, live diagnostics, and mod-wide auditing** on top (Tier 2/3).

## Supported Formats

| Format | Extensions | Highlights |
| --- | --- | --- |
| Console / Object Scripts | `.con`, `.inc` | 70 official Refractor 1 engine classes, `ObjectTemplate.create` type/name styling, `CRD_*` tuples, `\|` keyframe curves, vectors, `c_*` & engine enums |
| Sound Scripts | `.ssc` | `newPatch`, `beginEffect`/`endEffect`, `#include`, `#templateLevel`, `@ROOT`/`@RTD`/`@Language`, `load` `.wav` playback & links |
| Material / Shaders | `.rs` | `subshader`/`shader`/`technique`/`pass`/`stage` — safely auto-detects BF1942 shaders without hijacking Rust `.rs` files; `texture "..."` hover thumbnails & `.bik` video textures |
| CubeMaps | `.rcm` | Same-level and cross-level cubemap face hover thumbnails, full preview, and VFS validation |
| Textures & Audio (Preview) | `.dds`, `.tga`, `.bmp`, `.wav`, `.bik` | Pure-JS `.dds` (`DXT1`/`DXT3`/`DXT5`/uncompressed), `.tga`, `.bmp` hover thumbnails & full viewer; native `.wav` waveform player; loose `.bik` music/movie/video-texture resolution |

## Tier 1 — Zero-Dependency Editor Features

Everything below works immediately with no Python or external tools required:

- **Offline Engine & MDT Documentation**: Hover tooltips for **2,436 commands across 74 classes** (constructor-verified against both retail `BF1942.exe` and `BF1942_r.exe` with typed signatures, return types, and one-way `set`/`get`-prefix rules), 81 template types, 254 constants/enums with acronym expansions, inline type-mismatch warnings, dev/debug command callouts, and `.ssc`/`.rs` keywords.
- **Fresh-Line Class & Strict Per-Type Autocomplete + Signature Help**: Pressing `Ctrl+Space` on an empty line suggests canonical BF1942 base classes (auto-chaining `<Class>.` suggestions on accept, hiding dead internal-editor classes, and styling live dev/debug classes with an `Event` ⚡ icon and `dev/debug` badge) alongside `bf-*` snippets. Inside `ObjectTemplate.` and `GeometryTemplate.`, suggestions strictly filter to properties legal for the active `create <Type>` (or `active <Name>`), auto-chain value snippets (`CRD` tuples, vectors, enums, booleans), and show typed parameter hints (`Ctrl+Shift+Space`).
- **Scaffolding Wizard (`BF1942: New...`)**: Multi-step Command Palette wizard (with Back/Forward navigation and file preview) for Vehicles, Static Objects, HandWeapons, Effects, and 3-tier `.ssc` Sound Sets — auto-detecting Level vs Mod context and dynamic `Init.con` hub wiring.
- **Navigation & Structure**: Outline (`Ctrl+Shift+O`) for `.con`/`.ssc`/`.rs`, block folding for `.con` and `.ssc`, same-file Go-to-Definition (`F12` / `Ctrl+Click`), and clickable local file links (`run`, `include`, `loadSoundScript`, `#include`).
- **Inline Color Picker**: Live swatches and editing for both `0–255` (`colorRGBAOverTime`, `setCoronaColor`, `setFlareColor`, `Terrain.shadowAmbient`) and `0.0–1.0` float RGB commands (`.con` & `.rs`).
- **26 Verified Snippets**: New-line-only `.con` blueprints (`bf-veh-*`, `bf-obj-*`, `bf-map-*`, `bf-fx-*`, `bf-wpn-*`, `bf-flow-*`), plus `.ssc` patches/effects and `.rs` subshaders.

## Tier 2/3 — Optional `.rfa` VFS, Media Preview, Packing & Auditing

When pointed at your BF1942 install folder and an external copy of `BF1942-Extraction-Readout-Scripts`, the extension unlocks full layered VFS tooling:

- **Organized Command Palette, Editor Toolbar & Quick Actions**: Commands are grouped cleanly under `BF1942: Explore:`, `BF1942: Pack:`, and `BF1942: Settings:`, paired with a one-click `$(check)` Check Level/Script button in the top-right editor toolbar and Quick Actions directly in the BF1942 Status Bar menu.
- **Configuration & Storage Dashboard**: Single-page webview (`BF1942: Settings: Configure Paths & RFA Engine...`, also in the Status Bar menu) with live status indicators, top-of-page **Test RFA Engine**, and Git-aware backup/log storage settings.
- **Active Mod & Dev Environment Switcher**: Lists installed mods from `Mods/*/Init.con` (respecting `game.addModPath` cascades), supports pinning unpacked mod or level dev folders, remembers mod selection per level in VS Code `globalState`, and displays live error/warning counts in the Status Bar.
- **RFA Inspector & Merged Level VFS Inspector**: Click any `.rfa` in Explorer (or open a level's full merged base + `_00x.rfa` patch stack) to search/filter entries, diff patched overrides side-by-side, open scripts read-only (`bf1942-rfa://`), or preview textures/audio. Open `.rfa` tabs, webview panels, filter state, and scroll positions survive tab switches and `Reload Window`.
- **Inline Hover Thumbnails & Media Preview Panel**: Zero-dependency pure-JS `.dds`/`.tga`/`.bmp` decoder and `.wav` waveform parser (with lazy `mtime` + file-size cache validation). Hovering a texture shows an inline thumbnail + dimensions/format; `Ctrl+Click` (or clicking a row in RFA Inspector) opens a side-by-side **BF1942 Media Preview** with zoom, background (`Checker`/`Dark`/`Light`), channel (`RGBA`/`RGB`/`Alpha`) toggles, and instant `.wav` playback with loop & seek.
- **Consistent `Ctrl+Click` Across `.con`, `.ssc`, `.rs`, and `.rcm`**:
  - Opens text scripts directly in editor tabs (including companion `.rs` shaders on `GeometryTemplate.file` with both `.sm` + `.rs` shown on hover).
  - Previews `.dds`/`.tga`/`.bmp` textures (`.tga` ↔ `.dds` equivalence included) and plays `.wav` audio (`@ROOT`/`@RTD`/`@LANG`).
  - Jumps into pre-filtered VFS folders (`textureManager.alternativePath`, `texBaseName`, `billboardPath`, `addModPath`, `sound.addRuntimeDirectory`, `fileManager.*`).
  - Resolves loose `.bik` music, intro movies, and `TextureHandlerBink` video textures (with `music/` path-guard warnings).
- **LZO `.rfa` Packing, Level Diff & SHA-256 Delta Patching**: Inspect diffs between an unpacked level and its installed `.rfa` stack (`BF1942: Check Level Diff vs Installed .rfa`), pack full levels or mods (including `LexiconAll.xml` / Menu XML compilation), or generate minimal `_00x.rfa` delta patches with optional backups and operation logs.
- **Engine-Grounded Live Diagnostics & Mod/Level Auditor**: Auto-validates on save or on demand against full merged base + `_00x.rfa` patch stacks with 3 clear severity tiers (`ERROR` / `WARN` / `INFO`). Detects missing templates/geometries/meshes/icons/sounds, one-way `set`-prefix & unknown template properties (`UNKNOWN_ENGINE_PROPERTY`), unknown commands across all non-template classes (`UNKNOWN_CLASS_METHOD`, enabled by default; opt out via `--no-class-method-check`), `PROPERTY_TYPE_MISMATCH`, `UNKNOWN_CONSTANT`, `BF2_CONTAMINATION`, `BFV_ONLY_TYPE`, `CROSS_LEVEL_DEPENDENCY`, `POLLUTING_LEVEL_RFA`, `EMPTY_ALTERNATIVE_PATH`, `BINK_MUSIC_PATH_BLOCKED`, `ORPHAN_FILE`, `VEC3_SCALAR_SHORTHAND`, and `DUPLICATE_TEMPLATE_CREATE`. Run **`BF1942: Audit Mod Levels...`** or full-mod audits for an interactive report panel with `Error`/`Warn`/`Info` filter chips, a collapsible Cross-Level Dependency Matrix, persistent tab scroll positions, and clickable `bf1942-rfa://` / `file:///` links.

## Requirements & Dependencies

### Tier 1 — Core Editor (Default)
- **VS Code `^1.85.0`**
- **No external dependencies** — syntax highlighting, offline MDT/`BF1942_r.exe` docs, strict per-type autocomplete, snippets, inline color picker, scaffolding wizard, local relative links, and loose `.dds`/`.tga`/`.bmp`/`.wav` previews all work immediately.

### Tier 2/3 — Optional `.rfa` VFS, Live Diagnostics, Packing & Auditing
Only required if you want live Problems validation against game `.rfa` archives, `.rfa` browsing/packing/diffing, read-only `bf1942-rfa://` navigation, or mod auditing:

1. **Battlefield 1942 install folder** containing `Mods/bf1942/Archives/*.rfa` (plus any mods under `Mods/<ModName>/`).
2. **External `BF1942-Extraction-Readout-Scripts` repository** cloned locally:
   ```powershell
   git clone https://github.com/ahrkylien/BF1942-Extraction-Readout-Scripts
   ```
   *(Kept strictly external via subprocess so this toolkit remains clean-room MIT while the `.rfa` LZO reader remains separate.)*
3. **Python 3.10–3.12 with `python-lzo`** *(verified on **Python 3.11** + `python-lzo 1.15`)*:
   - **Windows (recommended via Miniforge / Conda):** `pip install python-lzo` usually fails on Windows because PyPI does not ship Windows wheels and requires native `liblzo2` C headers (and Python 3.13/3.14 may lack prebuilt `conda-forge` wheels). Create a dedicated Python 3.11 environment instead:
     ```powershell
     conda create -n lzo_env python=3.11 -c conda-forge
     conda activate lzo_env
     conda install -c conda-forge python-lzo
     python -c "import lzo; print(lzo.LZO_VERSION_STRING)"
     ```
   - **Linux / macOS:** Install the system LZO dev headers (`liblzo2-dev` / `brew install lzo`) and `pip install python-lzo`, or use the same `conda-forge` environment above.
4. **Configure paths in VS Code:**
   - Run `Ctrl+Shift+P` → **`BF1942: Configure Paths & RFA Engine...`** (or click the BF1942 Status Bar item) to open the Configuration & Storage dashboard.
   - Click **Test RFA Engine** at the top of the dashboard to verify `python-lzo`, Readout Scripts, and detected mods.
   - Per-layer `.rfa` symbol caches are stored automatically in VS Code's persistent `globalStorage` folder (never inside your map folders) and can be reset anytime via **`BF1942: Clear VFS Layer Cache`**.

## Build & Install (Local `.vsix`)

1. Package the extension:
   ```powershell
   npm run package
   ```
   *(Or press `Ctrl+Shift+B` inside VS Code.)*
2. Open the Command Palette (`Ctrl+Shift+P`) → **Extensions: Install from VSIX...** → select the generated `builds/bf1942-toolkit-*.vsix`.
3. Run **Developer: Reload Window** to activate the updated build.

## Project Layout

- `package.json`, `src/` — Clean-room VS Code extension (`extension.js`, `scaffold.js`, `vfs_integration.js`, `rfa_inspector.js`, `rfa_packer.js`, `media_preview.js`, `asset_decoder.js`, `config_panel.js`, `audit_report.js`, `level_diff_panel.js`, `backup_manager.js`).
- `syntaxes/`, `language-configs/`, `snippets/` — Clean-room grammars, folding/comment rules, and snippets.
- `data/mdt-docs.json`, `reference/constants.txt` — Offline MDT + retail `BF1942.exe` / `BF1942_r.exe` command documentation (`2,436` commands), type matrices, and verified engine constants.
- `Scripts/tools/` — Bundled deterministic Python CLI (`bf42_tool.py`, `rfa_bridge.py`, `bf42_doc.py`), binary command extractor (`extract_engine_cmds.py`), and doc builder (`build_mdt_docs.py`).
- `tests/` — Automated Python unit & integration tests (`test_bf42_doc.py`, `test_stage_3_5a.py`, `test_stage_3_5b.py`).
- `docs/` — Architecture roadmap (`docs/PROJECT_CONTEXT.md`), verified scripting fundamentals & class tables (`docs/knowledge/bf1942-basics.md`), binary engine internals (`docs/knowledge/refractor1-engine-internals.md`), and deep vanilla/mod game references (`docs/knowledge/`).
- `examples/` — Sample `.con`, `.ssc`, and `.rs` files for quick syntax/editor testing.

## License

MIT — see `LICENSE`.
