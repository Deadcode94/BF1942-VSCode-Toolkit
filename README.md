# Battlefield 1942 VS Code Toolkit

A clean-room, zero-dependency VS Code extension and modding toolkit for **Battlefield 1942 (Refractor 1)**.

## Supported Formats

| Format | Extensions | Highlights |
| --- | --- | --- |
| Console / Object Scripts | `.con`, `.inc` | 70 official Refractor 1 engine classes, `ObjectTemplate.create` type/name styling, `CRD_*` tuples, `\|` keyframe curves, vectors, `c_*` & engine enums |
| Sound Scripts | `.ssc` | `newPatch`, `beginEffect`/`endEffect`, `#include`, `#templateLevel`, `@ROOT`/`@RTD`/`@Language` |
| Material / Shaders | `.rs` | `subshader`/`shader`/`technique`/`pass`/`stage` — scoped safely so Rust `.rs` files are never hijacked (auto-detects BF1942 shaders from leading lines) |

## Editor Features (Zero-Dependency)

- **Offline MDT Documentation**: Hover tooltips for 1,135 properties (with `set`-prefix equivalence), 72 template types, 254 constants/enums with acronym expansions, plus `.ssc` and `.rs` keywords.
- **Context-Aware Autocomplete & Signature Help**: `Class.` suggestions ranked by active `ObjectTemplate.create <Type>`, auto-chained value snippets (`CRD` tuples, vectors, enums, booleans), and floating parameter hints (`Ctrl+Shift+Space`).
- **Navigation & Structure**: Outline (`Ctrl+Shift+O`) for `.con`/`.ssc`/`.rs`, block folding for `.con` and `.ssc`, same-file Go-to-Definition (`F12` / `Ctrl+Click`), and clickable local file links (`run`, `include`, `loadSoundScript`, `#include`).
- **Inline Color Picker**: Live swatches and editing for both `0–255` (`colorRGBAOverTime`, `setCoronaColor`, `setFlareColor`, `Terrain.shadowAmbient`) and `0.0–1.0` float RGB commands (`.con` & `.rs`).
- **26 MDT-Verified Snippets**: Starter blueprints for vehicles (`bf-veh-*`), objects (`bf-obj-*`), maps (`bf-map-*`), effects (`bf-fx-*`), weapons (`bf-wpn-*`), control flow (`bf-flow-*`), `.ssc` patches/effects, and `.rs` subshaders.

## Build & Install (Local `.vsix`)

1. Package the extension:
   ```powershell
   npm run package
   ```
   *(Or press `Ctrl+Shift+B` inside VS Code.)*
2. Open the Command Palette (`Ctrl+Shift+P`) → **Extensions: Install from VSIX...** → select the generated `bf1942-toolkit-*.vsix`.
3. Run **Developer: Reload Window** to activate the updated build.

## Project Layout

- `extension.js`, `package.json` — Core zero-dependency VS Code extension.
- `syntaxes/`, `language-configs/`, `snippets/` — Clean-room grammars, folding/comment rules, and snippets.
- `data/mdt-docs.json` — Compact offline MDT documentation index.
- `Scripts/tools/` — Optional Python CLI tooling (`bf42_tool.py` validator/tracer/bundler, `build_mdt_docs.py` doc indexer).
- `docs/` — Architecture roadmap (`docs/PROJECT_CONTEXT.md`) and scripting reference (`docs/knowledge/bf1942-basics.md`).
- `examples/` — Sample `.con`, `.ssc`, and `.rs` files for quick syntax/editor testing.

## License

MIT — see `LICENSE`.
