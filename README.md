# Battlefield 1942 VS Code Toolkit

A clean-room, MIT-licensed VS Code extension and deterministic modding toolkit for **Battlefield 1942 (Refractor 1)**.

Works out of the box with **zero dependencies** (Tier 1), and optionally layers full **`.rfa` Virtual File System (VFS) validation, cross-archive navigation, and multi-level mod auditing** on top (Tier 2/3).

## Supported Formats

| Format | Extensions | Highlights |
| --- | --- | --- |
| Console / Object Scripts | `.con`, `.inc` | 70 official Refractor 1 engine classes, `ObjectTemplate.create` type/name styling, `CRD_*` tuples, `\|` keyframe curves, vectors, `c_*` & engine enums |
| Sound Scripts | `.ssc` | `newPatch`, `beginEffect`/`endEffect`, `#include`, `#templateLevel`, `@ROOT`/`@RTD`/`@Language` |
| Material / Shaders | `.rs` | `subshader`/`shader`/`technique`/`pass`/`stage` — scoped safely so Rust `.rs` files are never hijacked (auto-detects BF1942 shaders from leading lines) |

## Tier 1 — Zero-Dependency Editor Features

Everything below works immediately with no Python or external tools required:

- **Offline Engine & MDT Documentation**: Hover tooltips for 2,198 properties (1,760 verified against `BF1942_r.exe` with typed signatures & return types, plus `set`-prefix equivalence), 81 template types, 254 constants/enums with acronym expansions, inline type-mismatch warnings, and `.ssc`/`.rs` keywords.
- **Strict Per-Type Autocomplete & Signature Help**: Filters `ObjectTemplate.` and `GeometryTemplate.` suggestions to properties legal for the active `create <Type>` (or `active <Name>`), auto-chains value snippets (`CRD` tuples, vectors, enums, booleans), and shows typed parameter hints (`Ctrl+Shift+Space`).
- **Scaffolding Wizard (`BF1942: New...`)**: Multi-step Command Palette wizard (with Back/Forward navigation and file preview) for Vehicles, Static Objects, HandWeapons, Effects, and 3-tier `.ssc` Sound Sets — auto-detecting Level vs Mod context and dynamic `Init.con` hub wiring.
- **Navigation & Structure**: Outline (`Ctrl+Shift+O`) for `.con`/`.ssc`/`.rs`, block folding for `.con` and `.ssc`, same-file Go-to-Definition (`F12` / `Ctrl+Click`), and clickable local file links (`run`, `include`, `loadSoundScript`, `#include`).
- **Inline Color Picker**: Live swatches and editing for both `0–255` (`colorRGBAOverTime`, `setCoronaColor`, `setFlareColor`, `Terrain.shadowAmbient`) and `0.0–1.0` float RGB commands (`.con` & `.rs`).
- **26 Verified Snippets**: New-line-only `.con` blueprints (`bf-veh-*`, `bf-obj-*`, `bf-map-*`, `bf-fx-*`, `bf-wpn-*`, `bf-flow-*`), plus `.ssc` patches/effects and `.rs` subshaders.

## Tier 2/3 — Optional `.rfa` VFS, Live Diagnostics & Mod Auditor

When pointed at your BF1942 install folder and an external copy of `BF1942-Extraction-Readout-Scripts`, the extension unlocks full layered VFS intelligence:

- **Active Mod Selector & Status Bar**: Instantly lists all installed mods from `Mods/*/Init.con` (respecting `game.addModPath` cascades), remembers your mod per level folder (auto-pruned, stored only in VS Code `globalState`), and shows the active mod + error/warning badge in the Status Bar (`BF1942: Select Active Mod`).
- **Live Problems Panel Diagnostics**: Auto-validates the active unpacked level on save (or on demand via `BF1942: Check Level / Active Script`) against real layered `.rfa` archives (`bf1942` → mod `_00x.rfa` cascade → unpacked level). Catches missing templates/geometries/meshes/`NetworkableInfo`/`LodSelector`/sound scripts, `PROPERTY_TYPE_MISMATCH`, `UNKNOWN_CONSTANT`, `BF2_CONTAMINATION`, `CROSS_LEVEL_DEPENDENCY`, `UNWIRED_LEVEL_OBJECT`, unclosed `if`/`beginrem`, and understands `setRandomGeometries` numbered variants.
- **Read-Only `.rfa` Navigation (`bf1942-rfa://`)**: `Ctrl+Click` Go-to-Definition and `Shift+F12` Find All References jump straight across your unpacked level, mod `.rfa`s, and base `bf1942` `.rfa`s (opening read-only archive tabs with full syntax highlighting, hover docs, and clickable `run`/`loadSoundScript` links).
- **External `active <Name>` Intelligence**: Autocomplete, hover locations, and strict per-type property filtering inside `ObjectTemplate.active <Name>` overrides even when the original `create` lives inside a `.rfa`.
- **Multi-Level Mod Auditor (`BF1942: Audit Mod Levels...`)**: Scans every packed level in a mod's `Archives/bf1942/levels/` (or an unpacked levels folder) for cross-level dependencies and errors, opening a Markdown report with a dependency matrix and clickable `bf1942-rfa://` / `file:///` links.

## Requirements & Dependencies

### Tier 1 — Core Editor (Default)
- **VS Code `^1.85.0`**
- **No external dependencies** — syntax highlighting, offline MDT/`BF1942_r.exe` docs, strict per-type autocomplete, snippets, inline color picker, scaffolding wizard, and local relative links all work immediately.

### Tier 2/3 — Optional `.rfa` VFS, Live Diagnostics & Mod Auditor
Only required if you want live Problems validation against game `.rfa` archives, read-only `bf1942-rfa://` navigation, external `active <Name>` intelligence, or `BF1942: Audit Mod Levels...`:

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
   - Run `Ctrl+Shift+P` → **`BF1942: Configure Paths & RFA Engine...`** (or set `bf1942.gameInstallPath`, `bf1942.readoutScriptsPath`, and `bf1942.pythonPath` — e.g. `<miniforge3>\envs\lzo_env\python.exe` — in VS Code Settings).
   - Use **Test RFA Engine & Paths** in the setup menu to verify `python-lzo`, Readout Scripts, and detected mods.
   - Per-layer `.rfa` caches are stored automatically in VS Code's persistent `globalStorage` folder (never inside your map folders) and can be reset anytime via **`BF1942: Clear VFS Cache`**.

## Build & Install (Local `.vsix`)

1. Package the extension:
   ```powershell
   npm run package
   ```
   *(Or press `Ctrl+Shift+B` inside VS Code.)*
2. Open the Command Palette (`Ctrl+Shift+P`) → **Extensions: Install from VSIX...** → select the generated `builds/bf1942-toolkit-*.vsix`.
3. Run **Developer: Reload Window** to activate the updated build.

## Project Layout

- `extension.js`, `scaffold.js`, `vfs_integration.js`, `package.json` — Core zero-dependency VS Code extension, scaffolding wizard, and optional VFS/diagnostics integration.
- `syntaxes/`, `language-configs/`, `snippets/` — Clean-room grammars, folding/comment rules, and snippets.
- `data/mdt-docs.json`, `reference/constants.txt` — Offline MDT + `BF1942_r.exe` documentation, type matrices, and verified engine constants.
- `Scripts/tools/` — Bundled deterministic Python CLI (`bf42_tool.py`, `rfa_bridge.py`) and doc builder (`build_mdt_docs.py`).
- `docs/` — Architecture roadmap (`docs/PROJECT_CONTEXT.md`), verified scripting fundamentals (`docs/knowledge/bf1942-basics.md`), and deep vanilla game reference (`docs/knowledge/vanilla-bf1942/`).
- `examples/` — Sample `.con`, `.ssc`, and `.rs` files for quick syntax/editor testing.

## License

MIT — see `LICENSE`.
