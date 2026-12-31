# Battlefield 1942 VS Code Toolkit

Clean-room, MIT-licensed VS Code extension and deterministic modding toolkit for **Battlefield 1942 (Refractor 1)**.

- **100% Self-Contained (Zero External Dependencies):** No Python, no `python-lzo` / Conda, and no external repositories or npm packages required — `.rfa` v1.0/v1.1 + LZO1X-1 reading/packing, `lexiconAll.dat` + `MemeFile 2.0` XML compilation, 5-layer VFS indexing, and deterministic script/mod validation all run natively inside VS Code's built-in Node.js runtime (`worker_threads`).
- **Full Modding Studio & `.rfa` VFS:** Layered `.rfa` + `_00x.rfa` VFS browsing, Mod Browser sidebar, Unified 3D Vehicle/Entity Assembly Studio, 2D Level Tactical Map & `.raw` Terrain Viewer, Material & Damage Matrix, SHA-256 delta patching, `BF1942_r.exe` debug runner, and full mod/level auditing.

---

## Supported File Formats

| Format | Extensions | Support |
| --- | --- | --- |
| Scripts | `.con`, `.inc` | Highlighting, outline, folding, retail-verified hover/completions, signature help, color picker, live VFS validation |
| Sound Scripts | `.ssc` | Highlighting, outline, folding, `#include` / `@ROOT` / `@RTD` / `@Language` links, multi-sound audio preview, full syntax/trigger validation |
| Shaders | `.rs` | Safe BF1942 auto-detection (never hijacks Rust `.rs`), outline, color picker, live material editing, texture thumbnails, full shader validation |
| 3D Meshes | `.sm` | Pure-JS binary parser, WebGL 3D Studio (LODs, COL0/1/2, textures, `.rs` & COL face editing with BSP write-back) |
| CubeMaps & Media | `.rcm`, `.dds`, `.tga`, `.bmp`, `.wav`, `.bik` | Pure-JS `.dds` (`DXT1`/`DXT3`/`DXT5`/uncompressed), `.tga`, `.bmp` hover thumbnails & viewer; `.wav` player; loose `.bik` resolution |

---

## Core Features

### Editor Intelligence (Tier 1 — Zero Dependencies)
- **Retail-Verified Offline Docs:** Hover & signature help for **2,436 commands across 74 classes** (verified against retail `BF1942.exe` + `BF1942_r.exe` with provenance badges, one-way `set`/`get` rules, and type matrices), 81 template types, 254 constants/enums, and `.ssc`/`.rs` keywords.
- **Strict Per-Type Autocomplete:** Fresh-line class completion + `bf-*` snippets; `ObjectTemplate.` / `GeometryTemplate.` strictly filter to properties valid for the active `create <Type>` or `active <Name>` (unsupported/BFV-only commands hidden).
- **Deterministic `Ctrl+.` Quick Fixes:** Safe one-click fixes for syntax, `.ssc`, `.rs`, BF2 contamination, typo corrections (retail-only candidates), Vec3 shorthand, and path prefixes.
- **Scaffolding Wizards:** `BF1942: New...` (Vehicles, Static Objects, HandWeapons, Effects, 3-tier `.ssc` Sound Sets) and `BF1942: New Mod Skeleton...`.
- **Navigation, Snippets & Colors:** Outline (`Ctrl+Shift+O`), folding, `F12`/`Ctrl+Click` links, inline RGB/RGBA color pickers (`.con` & `.rs`), and 26 verified snippets.

### Modding Studio & VFS Tooling (Tier 2/3)
- **Mod Browser Activity Bar:** 3-pane sidebar (**Mod Browser**, **Files**, **File Outline**) with merged `_00x.rfa` VFS stacks, unpacked `bf1942/game` + levels, rolled-up error/warning badges, and active mod/level switching.
- **Unified 3D Studio (`.sm` & Full Entity Assembly):**
  - Inspect standalone `.sm` meshes or assemble complete `PlayerControlObject` hierarchies (with `↑ Assemble <PCO>` jump from any `.sm`).
  - Unified collapsible hierarchy tree with subtree Dim/Solo, clickable 3D parts & helpers, directional gizmos (EntryPoint spheres, Camera frustums, Seat/Weapon/Engine arrows), and **double-click Camera POV**.
  - Live drag-scrubbers for Position/Rotation/EntryRadius (`.con` write-back), live `.rs` material editing with Reset, and **COL opaque/transparent/wireframe** modes with **face select/deselect, paint, bulk remap, and `.sm` + BSP write-back**.
- **Material & Damage Matrix (`Game.rfa`):** 2-view **Material Explorer** + **Matchup Matrix** (`Damage Dealt (HP)` / `Damage Multiplier (×)`), collapsible Used By (`.con` templates, `.sm` COL meshes, `EffectBundle` impact FX/sounds), and `SoldierSound` footsteps.
- **Symbols Browser, Template Tracer & Bundle Exporter:** Hierarchical mod/level symbol browser, Entity Inspector, `Trace Template Tree`, and `Export Resolved Template Bundle (.con)`.
- **RFA Inspector, Diff & LZO Packing:** Browse/diff `.rfa` + `_00x.rfa` stacks, open packed files read-only (`bf1942-rfa://`), inspect unpacked-vs-RFA diffs, pack levels/mods (including XML compilation), and build minimal SHA-256 `_00x.rfa` delta patches with two-tier backups.
- **`BF1942_r.exe` Debug Runner:** One-click client/dedicated launch on the active mod/level with live structured engine log capture.
- **Mod & Level Auditor:** Full-mod and multi-level interactive audit reports with `Error`/`Warn`/`Info` filters, cross-level dependency matrix, and clickable `file:///` + `bf1942-rfa://` links.

---

## Diagnostics & Error Detection

All checks run deterministically in a background Node.js `worker_threads` worker (`src/validator/`, CLI: `Scripts/tools/bf42_tool.js`) on save, on demand, or during mod-wide audits. Codes marked **⚡** include `Ctrl+.` Quick Fixes.

### `.con` Syntax, Engine & Anti-Poisoning
| Code | Sev | Detects |
| --- | --- | --- |
| `BF2_CONTAMINATION` ⚡ | `ERROR` | Battlefield 2 constructs (`activeSafe`, `.tweak`, `ETNewCar2`, `GenericFireArm`, `import bf2`, `host.registerHandler`) |
| `BFV_ONLY_TYPE` | `ERROR` | Battlefield Vietnam-only `ObjectTemplate.create` types invalid in BF1942 |
| `SYNTAX_UNCLOSED_IF` ⚡ / `SYNTAX_UNEXPECTED_ELSE` ⚡ / `SYNTAX_UNEXPECTED_ELSEIF` ⚡ / `SYNTAX_UNEXPECTED_ENDIF` ⚡ | `WARN`/`INFO` | Unbalanced `if` / `elseif` / `else` / `endif` control blocks (`UNEXPECTED_ENDIF` is `INFO`; unclosed `if` cleans up at EOF) |
| `SYNTAX_UNCLOSED_REM` ⚡ / `SYNTAX_UNEXPECTED_ENDREM` ⚡ | `WARN`/`INFO` | Unclosed or unmatched `beginrem` / `endrem` block comments (`UNEXPECTED_ENDREM` is `INFO`; unclosed `beginrem` cleans up at EOF) |
| `UNRESOLVED_RUN` | `ERROR` | `run` or `include` target missing from the active VFS cascade |
| `FILE_READ_ERROR` / `UNREADABLE_FILE` | `ERROR` | Corrupted or unreadable `.con`/`.rfa` file |
| `UNKNOWN_ENGINE_PROPERTY` ⚡ / `OBSOLETE_ENGINE_PROPERTY` / `BFV_ONLY_PROPERTY` | `WARN`/`INFO` | Unknown template property, invalid one-way `set`-prefix, Battlefield Vietnam-only property (`WARN`), or removed pre-release flare command (`INFO`) |
| `UNKNOWN_CON_STATEMENT` | `INFO` | Stray non-comment dotless statement ignored as a no-op by the engine |
| `UNKNOWN_CLASS_METHOD` ⚡ | `WARN` | Unknown command on any non-template class (opt out via `--no-class-method-check`) |
| `UNKNOWN_TEMPLATE_TYPE` ⚡ | `WARN` | Unrecognized `ObjectTemplate` / `GeometryTemplate` type |
| `PROPERTY_TYPE_MISMATCH` | `WARN` | Property legal on another class, but not on the active `create <Type>` |
| `UNKNOWN_CONSTANT` | `WARN` | Unknown `c_*` engine constant not in `reference/constants.txt` |
| `DUPLICATE_TEMPLATE_CREATE` ⚡ / `LEVEL_TEMPLATE_OVERRIDE` | `ERROR`/`WARN`/`INFO` | Duplicate `create` for the same template name (`ERROR` on type conflict, `WARN` in same layer, `INFO` for intentional `Init.con` level pre-emption) |
| `VEC3_SCALAR_SHORTHAND` ⚡ | `INFO` | Single scalar passed to a Vec3 property (suggests explicit `x/y/z`) |

### References, Assets, Level & Mod Integrity
| Code | Sev | Detects |
| --- | --- | --- |
| `MISSING_LEVEL_ENTRY` | `ERROR` | Level missing `Init.con` / gamemode entry scripts |
| `MISSING_PARENT_MOD` | `ERROR` | Parent mod listed in `Init.con` (`game.addModPath`) not installed |
| `MISSING_TEMPLATE` | `ERROR`/`WARN` | Referenced `ObjectTemplate`, `addTemplate`, `setKit`, `setEffectTemplate`, or AI strategy/plugin not found in VFS |
| `MISSING_GEOMETRY` / `MISSING_MESH` | `WARN` | Missing `GeometryTemplate` or `.sm`/`.tm` mesh asset |
| `MISSING_NETWORKABLE` / `MISSING_LOD_SELECTOR` | `WARN` | Missing `NetworkableInfo` or `LodSelectorTemplate` |
| `MISSING_SOUND_SCRIPT` | `WARN` | Missing `.ssc` referenced by `loadSoundScript` or `EnvironmentSound.load` |
| `MISSING_MENU_TEXTURE` ⚡ / `BINK_MUSIC_PATH_BLOCKED` | `WARN` | Missing menu/load picture texture, or `.bik` placed under blocked `music/` path |
| `MISSING_ENVMAP_RCM` / `MISSING_RCM_FACE` / `BAD_ENVMAP_PREFIX` ⚡ / `BAD_RCM_FACE_PREFIX` ⚡ | `WARN` | Missing cubemap `.rcm`, missing face textures, or bad `bf1942/levels/` prefix |
| `CROSS_LEVEL_DEPENDENCY` | `WARN`/`INFO` | Level referencing another level's `.rfa` assets (`INFO` for vanilla textures, `WARN` for custom) |
| `POLLUTING_LEVEL_ARCHIVE` | `WARN` | Level `.rfa` containing entries outside `bf1942/levels/<ThisLevel>/` |
| `UNWIRED_LEVEL_OBJECT` / `ORPHAN_FILE` | `WARN`/`INFO` | Level script never reached by any `run`/`include` from level entry points |
| `EMPTY_ALTERNATIVE_PATH` | `INFO` | Level-specific `textureManager.alternativePath` folder with 0 textures |

### Materials (`Game.rfa`) & `.sm` Collision
| Code | Sev | Detects |
| --- | --- | --- |
| `UNDEFINED_MATERIAL_GROUP` | `WARN` | `MaterialManager.attGroup` / `defGroup` / `setCell` referencing an ID not defined in `Game.rfa` (deals 0 damage / never matches) |
| `UNDEFINED_COL_MATERIAL` | `WARN`/`INFO` | `.sm` COL triangle using a material ID not defined in `Game.rfa` (solid but takes 0 damage, no FX/sound) |

### `.ssc` Sound Scripts
| Code | Sev | Detects |
| --- | --- | --- |
| `SSC_COMMAND_BEFORE_PATCH` | `ERROR` | Sound command before `newPatch` (NULL `soundTemplate` dereference → retail CTD) |
| `SSC_MISSING_INCLUDE` | `ERROR`/`WARN` | Unresolved `#include` in `.ssc` (`WARN` under `#templateLevel LOW`) |
| `SSC_UNCLOSED_EFFECT` ⚡ / `SSC_UNEXPECTED_END_EFFECT` ⚡ | `WARN`/`INFO` | Unbalanced `beginEffect` / `endEffect` blocks (`UNCLOSED` asserts & discards; `UNEXPECTED_END` is `INFO`) |
| `SSC_INVALID_TRIGGER` ⚡ / `SSC_INVALID_EFFECT_DEST` ⚡ / `SSC_INVALID_ENVELOPE` ⚡ / `SSC_INVALID_STOP` | `WARN` | Invalid trigger, effect destination, envelope, or stop mode (no retail CTD) |
| `SSC_MISSING_WAV` / `WAV_SAMPLE_RATE_MISMATCH` | `WARN`/`INFO` | Missing `.wav` target referenced by `load`, or `.wav` PCM sample rate mismatched with `11khz`/`22khz`/`44khz` folder (`INFO`) |
| `SSC_INVALID_RANDOM_PITCH` ⚡ | `WARN` | Invalid `randomStartPitch` range |

### `.rs` Shaders
| Code | Sev | Detects |
| --- | --- | --- |
| `RS_TEXTURE_PARENT_TRAVERSAL` ⚡ | `ERROR`/`WARN` | `..` in `texture "..."` (`ERROR`: with extension + empty-collapsing dir → live-verified `FileManager` CTD; `WARN`: without extension → `TextureManager` `find_last_of('.')` truncation to `defaultTexture`) |
| `RS_UNBALANCED_BRACES` ⚡ | `ERROR` | Mismatched `{` / `}` braces in shader blocks (aborts remainder of `.rs` file via caught exception) |
| `RS_INVALID_BLEND_MODE` ⚡ | `WARN` | Invalid `blendSrc` / `blendDest` enum value (corrupts alpha blending without crashing) |
| `RS_UNKNOWN_SHADER_CLASS` ⚡ / `RS_UNKNOWN_PROPERTY` | `WARN` | Unknown shader class or property name |
| `RS_INVALID_BOOL` ⚡ / `RS_INVALID_COLOR` ⚡ / `RS_INVALID_NUMBER` / `RS_ALPHATEST_OUT_OF_RANGE` ⚡ | `WARN` | Malformed boolean, RGB/RGBA color, numeric value, or out-of-range `alphaTestRef` |
| `RS_WATER_SHADER_ON_MESH` ⚡ / `RS_DUPLICATE_SUBSHADER` / `RS_MISSING_TEXTURE` | `WARN` | Water shader on mesh, duplicate subshader name, or missing texture asset |
| `RS_LEGACY_SHADER_SYNTAX` | `INFO` | Legacy shader syntax notice |

---

## Requirements & Setup

- **VS Code `^1.85.0`** — **zero external dependencies required** (no Python, no `python-lzo`, no Conda, and no external repositories).
- **Optional — Battlefield 1942 install directory** (`Mods/bf1942/Archives/*.rfa`) or an unpacked mod workspace:
  1. Run `Ctrl+Shift+P` → **`BF1942: Settings: Configure Paths & RFA Engine...`** (or click **Settings** in the BF1942 sidebar Quick Actions bar).
  2. Browse to your `Battlefield 1942` folder and click **Test Built-in Engine**.

---

## Development, Testing & Packaging

```powershell
npm test           # Pure-Node JS/JSON lint + full native node --test suite (zero Python required)
npm run lint       # Fast syntax check across all JS and JSON files
npm run test:smoke # Extension activation & package.json manifest parity smoke test
npm run package    # Build local builds/bf1942-toolkit-*.vsix
```

Standalone pure-Node CLIs (zero external packages):

```powershell
node Scripts/tools/bf42_doc.js doc setTorque
node Scripts/tools/bf42_tool.js --game-dir "C:/Games/EA Games/Battlefield 1942" audit-mod --mode all --json
```

Install the `.vsix` via `Ctrl+Shift+P` → **Extensions: Install from VSIX...**, then run **Developer: Reload Window**.

---

## Project Layout

- `package.json`, `src/` — VS Code extension (`extension.js`, `vfs_integration.js`, `rfa_archive.js`, `bf42_xml_compiler.js`, `validator/*.js`, `mod_explorer.js`, `sidebar_toolbar.js`, `viewer_3d.js`, `mesh_preview.js`, `entity_assembler_preview.js`, `level_map_viewer.js`, `material_matrix.js`, `symbols_browser.js`, `usages_panel.js`, `rfa_inspector.js`, `rfa_packer.js`, `media_preview.js`, `asset_decoder.js`, `sm_parser.js`, `scaffold.js`, `quick_fixes.js`, `debug_runner.js`, `config_panel.js`, `audit_report.js`, `audit_snapshot.js`, `level_diff_panel.js`, `backup_manager.js`, `operation_log.js`).
- `syntaxes/`, `language-configs/`, `snippets/` — Clean-room TextMate grammars, folding/comment configs, and snippets.
- `data/mdt-docs.json`, `data/ssc-docs.json`, `reference/constants.txt` — Offline MDT + retail `BF1942.exe`/`BF1942_r.exe` command docs (`2,436` commands), type matrices, `.ssc` schema, and engine constants.
- `Scripts/tools/` — Standalone pure-Node CLIs (`bf42_tool.js`, `bf42_doc.js`) plus offline build/reference utilities.
- `tests/` — Zero-dependency pure-Node test runner (`tests/run_all.js`) and native `node:test` suites (`tests/js/*.test.js`).
- `docs/` — Roadmap (`docs/PROJECT_CONTEXT.md`) and provenance-tagged BF1942 knowledge base (`docs/knowledge/`).

## Credits & Acknowledgments

All runtime code in this repository is clean-room MIT with zero external dependencies, made possible by the format documentation, reference datasets, and community knowledge created by the Battlefield 1942 modding community:

- **[Ahrkylien — `BF1942-Extraction-Readout-Scripts`](https://github.com/Ahrkylien/BF1942-Extraction-Readout-Scripts)** — Format reference and parity verification for Refractor Flat Archives (`.rfa`), `lexiconAll.dat` ↔ XML, `MemeFile 2.0` (`.meme.xml`), and the engine `c_*` constants list (`reference/constants.txt`).
- **[Ahrkylien — `BF1942-Blender-add-on`](https://github.com/Ahrkylien/BF1942-Blender-add-on)** — Format reference for Battlefield 1942 `StandardMesh` (`.sm`) / `.rs` shaders, collision meshes, and `.raw` terrain heightmaps.
- **DICE / EA — Official BF1942 Mod Development Toolkit (MDT) Documentation** — Offline command descriptions, parameter docs, tutorials, and AI PDFs (`BasicAI`, `StrategyAI1`, `VehicleAI`), cross-checked against retail `BF1942.exe` and `BF1942_r.exe`.
- **Eric Haines (`realtimerendering.com`)** — Mirroring the official MDT documentation and publishing the `conanalysis` (`bf1942conreport.txt`) empirical script report.
- **BF1942 Modding Community & Archives** — Tutorials, format notes, and Server-Side Modding (SSM) documentation from **bfmods.com**, **is82.com**, **battlefieldsingleplayer.com**, **cajunwolf.com**, **Classic Battlefield Modding Wiki**, and the creators of the community mods studied in `docs/knowledge/` (including **Galactic Conquest**, **Interstate '82 / Epic**, **Pirates**, **ApacheThunder**'s mods, **Krenzo**'s *Empires*, **SOCCER MOD**, **GRIT**, **Ohanami**, **Throw**, **RCC**, and **GhibliMod**).

## License

MIT — see `LICENSE`.
