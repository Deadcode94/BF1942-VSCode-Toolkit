# Vanilla Battlefield 1942 — Shaders, Textures & Material Definitions

> **Provenance:** **`[RFA]`** + **`[EXE]`** + **`[MDT]`** — Audited across vanilla `shaders.rfa`, `texture*.rfa`, `standardMesh*.rfa` (`4,261` `.rs` subshaders), `treeMesh.rfa`, and official MDT shader docs.
> **Scope:** Deep, archive-verified reference of Battlefield 1942's rendering, texture, and shader pipeline in vanilla `Mods/bf1942/` (v1.61): DirectX 8 Shader Model 1.1 bytecode (`shaders.rfa`), `.dds` texture compression/mipmap/theater rules (`texture.rfa` + `texture_001.rfa`), full `.rs` Refractor Shader command reference and engine quirks (`standardMesh.rfa`, `StandardMesh_001.rfa`, `aiMeshes.rfa`, `Objects.rfa/*/Art/`, `WaterShader.rs`, cross-checked against `reference/bf_cmd_list/geometryTemplate.html` and community RS documentation in `docs-web/`), foliage rendering (`treeMesh.rfa`), and `Settings/Default/Video*.con` graphics presets.
>
> **Companion files:**
> - [01-architecture-and-archives.md](./01-architecture-and-archives.md) — Engine archives and `GeometryTemplate` types
> - [04-levels-and-gamemodes.md](./04-levels-and-gamemodes.md) — Level `Init.con` lighting, fog, `ENVMAP_G_.rcm`, `textureManager.alternativePath`, `LightmapShadowBits.lsb`, and `water.*` settings

---

## 1. Compiled DirectX 8 Shaders (`shaders.rfa`)

Refractor 1 targets **DirectX 8.1 Shader Model `1.1` (`vs.1.1` / `ps.1.1`)**, combining fixed-function D3D8 texture stages with **12 shader files** in `Mods/bf1942/Archives/shaders.rfa` (versions verified directly from binary bytecode headers `0xFFFE0101` / `0xFFFF0101`):

| File | Size | Shader Model | Purpose |
| :--- | :---: | :---: | :--- |
| `shaders/SkinningShader2Bones.vso` | `1,836 B` | `vs.1.1` | 2-bone hardware vertex skinning for soldiers and deformable tank tracks. |
| `shaders/newbf2_SkinningShader2Bones.vs` | `2,861 B` | `vs.1.1` (text) | Uncompiled DX8 assembly source left in the archive by DICE (shows input registers `v0..v10`, `c[0..3]` WVP matrix). |
| `shaders/skinningShadowGen.vso` | `1,388 B` | `vs.1.1` | Hardware-skinned shadow-projection pass. |
| `shaders/FlareShader.vso` | `788 B` | `vs.1.1` | Sun `LensFlare` billboard projection. |
| `shaders/Sprite.vso` / `SpriteFog.vso` / `SpriteLighting.vso` | `988–3,056 B` | `vs.1.1` | Particle sprite billboarding (unlit, fogged, vertex-lit). |
| `shaders/SpriteUVRot.vso` / `SpriteUVRotLighting.vso` | `1,856–3,152 B` | `vs.1.1` | Rotating UV particle sprites (smoke, fire, debris). |
| `shaders/Tree/Sprite.vso` / `Tree/SpriteFog.vso` | `1,916–2,256 B` | `vs.1.1` | Distant `TreeMesh` billboard cards. |
| `shaders/Tree/Billboard.pso` | `360 B` | `ps.1.1` | Distant `TreeMesh` billboard pixel shader. |

---

## 2. Texture Pipeline & DDS Compression Rules (`texture.rfa` + `texture_001.rfa`)

### 2.1 Archive Inventory & Theater Override Folders
- **`texture.rfa`**: `1,605` files (`1,557` `.dds` + `48` `.tga`).
- **`texture_001.rfa`**: `99` patch files (`91` `.dds` + `8` `.tga`; adds `6` `ObjectLightmaps/` + `93` root patch textures).
- **Merged Folder Layout**:
  - `texture/` (root, default Europe theater): `1,587` files
  - `texture/Africa/`: `68` files (desert-camo vehicle/building overrides)
  - `texture/Pacific/`: `25` files (Pacific-theater overrides)
  - `texture/Russia/`: `15` files (Eastern-front overrides)
  - `texture/ObjectLightmaps/`: `6` files
  - *(Canadian theater overrides sit inside `Liberation_of_Caen.rfa` under `Texture/Canadian/` and `bf1942/Levels/Liberation_of_Caen/Texture/`.)*

### 2.2 Binary DDS Header Specifications (Verified Across 250 Sampled Textures)
- **Compression Formats (FourCC)**:
  - **`DXT1`** (`52%`): Opaque textures and 1-bit cutout alpha (smallest footprint, 4 bpp).
  - **`DXT5`** (`29%`): Smooth interpolated alpha (decals, smoke, canopies, markings, envmap masks, 8 bpp).
  - **`DXT3`** (`19%`): Explicit 4-bit sharp alpha (8 bpp).
  - **Zero DX10 / BC7 / non-power-of-two textures**: DirectX 8 does not support DX10 headers.
- **Mipmaps**: **100% (`250/250`)** of sampled vanilla `.dds` files include full mipmap chains (preventing severe shimmering and VRAM thrashing).
- **Resolutions**: Strictly power-of-two (`8×8` up to `1024×1024`; predominantly `256×256` [`40%`], `128×128` [`27%`], and `512×512` [`18%`], with only `~5%` at `1024×1024`).

---

## 3. Refractor Shader `.rs` Material Reference

Every `.sm` (`StandardMesh`) geometry pairs with a plain-text **`.rs`** (Refractor Shader) file defining one material block per exported mesh material (`StandardMesh.rfa`: `1,285` `.sm` + `1,297` `.rs`; `StandardMesh_001.rfa`: `229` `.sm` + `221` `.rs`; merged total `1,445` `.sm` + `1,457` `.rs`). Only **three** geometry classes in Refractor 1 read `.rs` files:
1. **`StandardMesh`** (and `AnimatedMesh` skins referencing `.sm`) → `"StandardMesh/Default"` (`100%` of all `4,261` live vanilla subshaders).
2. **`PatchTerrain`** (`<Level>/WaterShader.rs`) → `"PatchTerrain/Water"` *(never assign `"PatchTerrain/Water"` to a `.sm` file — it corrupts nearby object rendering)*.
3. **`SimpleGeom`** *(verified in `geometryTemplate.html`)* → code-generated primitive geometry that reads an `.rs` texture without loading a `.sm` file (does not support alpha).
*(Note: `TreeMesh` `.tm` files embed texture paths directly in the binary and never use `.rs` files.)*

### 3.1 Missing / Broken Subshader Fallback & Legacy `shader { technique ... }` Warning
- **Material Name Binding**: The first string in `subshader "<MatName>" "StandardMesh/Default"` must match the material identifier embedded inside the `.sm` binary. If a `.sm` references a missing or broken subshader, the engine paints those faces with the level's solid fallback color set in `Init.con`:
  ```con
  shaderManager.setDefaultShaderSolidColor 0.2/0.2/0.2
  ```
  (defaults to solid black if omitted, and produces graphical glitches on lightmapped static meshes).
- **Formatting**: Statements end with `;` inside `{ ... }`. Single-line compact blocks are completely valid (e.g., invisible-material trick below).
- **Deprecated Early-Dev `shader / technique / pass / stage` Files (Do Not Copy!)**:
  - `62` `.rs` files inside `aiMeshes.rfa` and `54` stray `.rs` files under `Objects.rfa/*/Art/` (e.g., `Objects/MOVE_FILES/greencammo_m1/Art/greencammo_m1.rs`, `Chi-ha/Art/*.rs`) use an obsolete pre-release syntax (`shader "Material0" { technique { pass { cullMode none; alphaTest greater 0.8; stage { combine color mul texture diffuse; } } } }`).
  - These are **unused development leftovers** (inherited from early Refractor / *Rallisport Challenge* exporters) sitting outside `StandardMesh/` and are **not supported** on active BF1942 `StandardMesh` assets (`0 / 4,261` live mesh subshaders use `shader`/`technique`). Always author active `.rs` materials with `subshader "<Name>" "StandardMesh/Default"`.

### 3.2 Complete `.rs` Command Reference & Vanilla Usage Census

| Command | Type | Vanilla Uses | Verified Engine Behavior & Caveats |
| :--- | :--- | :---: | :--- |
| `subshader "<Mat>" "<Class>"` | Header | `4,261` | Defines a material block; class is `"StandardMesh/Default"` (meshes) or `"PatchTerrain/Water"` (terrain water). |
| `lighting` | `true`/`false` | `4,319` | Toggles directional sun shading. When `false`, all faces shade uniformly (used for muzzle flashes/emissives). **Caveats:** Ignored on static meshes that have a baked lightmap UV channel; dynamic objects with `lighting false;` still darken inside `LightmapShadowBits.lsb` terrain shadows. |
| `lightingSpecular` | `true`/`false` | `4,166` | Toggles specular shine (typically vehicles/glass). Generally inactive on lightmapped static meshes. |
| `materialDiffuse` | `R G B` (`0..1`) | `4,168` | Diffuse tint (`1 1 1` standard); mixes/multiplies with the level's global `renderer.diffuseColor` in `Init.con`. Little/no visible effect on lightmapped statics. |
| `materialAmbient` | `R G B` (`0..1`) | `0` *(live)* | Valid Refractor parser token (from *Rallisport Challenge* heritage; seen only in the `62` legacy `aiMeshes.rfa` files), unused in live vanilla `StandardMesh` `.rs` files. |
| `materialSpecular` | `R G B` (`0..1`) | `1,543` | Specular highlight RGB tint; mixes with the level's global `renderer.specularColor` in `Init.con`. |
| `materialSpecularPower` | `float` (`> 0`) | `1,543` | Phong specular exponent (not clamped to `0..1`): `12.5` standard paint/metal (`1,100` uses), `0.5` dull (`147`), `21`–`40` glossy canopy/aluminum, `500` tight highlight (`87`). |
| `texture "<path>"` | `string` | `4,318` | Relative `.dds` path **without extension** (e.g., `"texture/Aichi1_r"`), resolved through `textureManager.alternativePath` for theater skins. Omitting `texture` falls back to 50% gray. **CTD Warning:** Never use `../` relative traversal (crashes to desktop!). To bind an animated `.bik` video texture on a mesh, use a full mod-root path: `"Mods/YourMod/Movies/YourFile.bik"`. |
| `envmap` | `true`/`false` | `549` | Projects the level's 6-face cube reflection map (`ENVMAP_G_.rcm`) when `game.setEnvironmentMapping 1` is on. **Alpha-Mask Rule:** Works on both opaque and transparent surfaces, **but requires variation in the texture's alpha channel** to control reflection intensity. On lightmapped static meshes, `envmap true;` stops working **unless `transparent true;` is also enabled** (so building glass reflects, while opaque lightmapped walls do not). |
| `transparent` | `true`/`false` | `252` | Enables smooth alpha-blended transparency using the full 8-bit alpha channel (`DXT3`/`DXT5`). **CRITICAL `AnimatedMesh` Bug:** Never enable `transparent true;` on an `AnimatedMesh` (soldiers, flags, tracks)—it renders completely invisible! Use `alphaTestRef` instead. |
| `alphaTestRef` | `float` (`0..1`) | `70` | Hard alpha-cutout threshold (`0` = transparent, `255` = opaque; vanilla uses `0.7` [`56`], `0.4` [`6`], `0.5` [`5`], `0.8` [`2`], `0.3` [`1`]). Works safely on `AnimatedMesh`! Values `> 1` or `< 0` behave unpredictably. **Invisible Material Trick:** `alphaTestRef 1;` hides a material 100% regardless of texture. |
| `depthWrite` | `true`/`false` | `77` | Defaults to **`true`**. Keeping `depthWrite true;` on a transparent material hides any other transparent materials viewed behind it. Setting **`depthWrite false;`** fixes transparent-through-transparent layering, **but** introduces a known sorting quirk where `TreeMesh` foliage behind the glass can render *in front of* the transparent surface. |
| `twosided` | `true`/`false` | `300` | Renders backfaces visually without duplicating geometry. **Scope:** Visual only—does **not** make collision meshes or shadow meshes double-sided! *(Note: `AnimatedMesh` objects lack dedicated shadow meshes and instead cast shadows from their **lowest-detail LOD**, e.g., `LOD03`.)* |
| `blendSrc` / `blendDest` | `BlendMode` | `24` / `24` | Custom alpha blend equation when `transparent true;` is enabled. Vanilla uses `blendSrc sourceAlpha;` with **`blendDest one;`** (`20` additive glow/muzzle flashes) or **`blendDest invsourceAlpha;`** (`4` standard decals). Full 11-mode enum below. |
| `textureFade` | `true`/`false` | `71` | Distance fade-in material paired with **`GeometryTemplate.textureFadeMaxDist <m>`** (`65` uses in `Objects.rfa`, e.g., `70m`–`80m`). Invisible up close so players see inside buildings, fading to opaque (`texture/black_o` in `afr_house1_ste_m1.rs`) as you move away toward `textureFadeMaxDist` to plug window/doorway cutouts on distant LODs! |

### 3.3 All 11 Valid `blendSrc` & `blendDest` Blend Modes
Verified from engine enum documentation (exact case-insensitive tokens valid for both `blendSrc` and `blendDest`; note `sourceAlphaSat`, not `SourceAlphaSaturate`, and `zero` is valid while `two` is not):
- `zero` · `one`
- `sourceColor` · `invSourceColor`
- `sourceAlpha` · `invSourceAlpha` · `sourceAlphaSat`
- `destColor` · `invDestColor`
- `destAlpha` · `invDestAlpha`

### 3.4 Five Canonical `.rs` Recipes (Verbatim Vanilla Examples)

**1. Reflective Aircraft Skin (`1p_Aichi_Val_m1.rs` — opaque `envmap` masked by alpha):**
```text
subshader "1p_Aichi_Val_m1_Material0" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular true;
    materialDiffuse 1 1 1;
    materialSpecular 0.6 0.6 0.6;
    materialSpecularPower 21;
    envmap true;
    texture "texture/Aichi1_r";
}
```

**2. Alpha-Cutout Markings Overlay (`B17_Fus_M1.rs`):**
```text
subshader "B17_Fus_M1_Material1" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular true;
    materialDiffuse 1 1 1;
    materialSpecular 0.0627451 0.0627451 0.0627451;
    materialSpecularPower 12.5;
    transparent true;
    depthWrite false;
    alphaTestRef 0.7;
    texture "texture/B17Markings_L";
}
```

**3. Standard Alpha-Blended Decal (`Decal_metal_m1.rs`):**
```text
subshader "Decal_metal_m1_Material0" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular false;
    materialDiffuse 1 1 1;
    blendSrc sourceAlpha;
    blendDest invsourceAlpha;
    transparent true;
    depthWrite false;
    alphaTestRef 0.5;
    texture "texture/Decal_metal_I";
}
```

**4. Unlit Additive Muzzle Flash / Glow (`e_MuzzGun_m1.rs`):**
```text
subshader "e_MuzzGun_m1_Material0" "StandardMesh/Default"
{
    lighting false;
    lightingSpecular false;
    materialDiffuse 1 1 1;
    transparent true;
    blendSrc sourceAlpha;
    blendDest one;
    twosided true;
    depthWrite false;
    texture "texture/e_MuzzGun_o";
}
```

**5. Building Interior Window-Blocker Fade (`afr_house1_ste_m1.rs`, paired with `GeometryTemplate.textureFadeMaxDist 70`):**
```text
subshader "afr_house1_ste_m1_Material3" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular false;
    materialDiffuse 1 1 1;
    textureFade true;
    texture "texture/black_o";
}
```

**6. Compact One-Line Invisible Material Hide Trick:**
```text
subshader "ExampleMesh_m1_Material0" "StandardMesh/Default" { alphaTestRef 1; }
```

---

## 4. Foliage (`treeMesh.rfa`) & Graphics Presets (`Settings/Default/Video*.con`)

- **`treeMesh.rfa` (`209` files = `111` `.tm` + `98` `.dds`, zero `.rs`)**:
  - Binary `TreeMesh` models (`Afri_bush*_M1.tm`, `EU_Spruce*_M1.tm`, `Jungle_tree*_M1.tm`) store texture references internally and transition at distance to billboards rendered by `shaders/Tree/Sprite*.vso` + `Billboard.pso`, lit by `TreeRenderer.billboardlightscale` in `Init.con`.
- **Official Graphics Quality Presets (`Settings/Default/VideoLow/Medium/High.con`)**:

| Setting | `VideoLow.con` | `VideoMedium.con` | `VideoHigh.con` | Effect |
| :--- | :---: | :---: | :---: | :--- |
| `game.setGameDisplayMode` | `800 600 16 0` | `800 600 32 0` | `800 600 32 0` | Color depth (`16`-bit vs `32`-bit) |
| `game.setDetailTexture` | `1` | `3` | `4` | Mipmap bias / texture detail tier |
| `game.setShadows` | `0` | `0` | `1` | Dynamic vehicle/soldier shadows (`skinningShadowGen.vso`) |
| `game.setEnvironmentMapping` | `0` | `0` | `1` | Toggles `.rs` `envmap true;` cube-map reflections |
| `game.setLightmaps` | `0` | `1` | `1` | Toggles `ObjectLightmaps/*.tga` & `LightmapShadowBits.lsb` |
| `game.setEffectsQuality` / `GraphicsQuality` | `1` / `1` | `2` / `2` | `3` / `3` | Particle density & geometry LOD scale |
| `game.setMenuViewdistance` | `75` | `100` | `100` | Percentage of level `Game.setViewDistance` |

---

## 5. Practical Modding Checklist

1. **DDS export**: Always use `DXT1`, `DXT3`, or `DXT5` with power-of-two dimensions and mipmaps (no DX10/BC7).
2. **Never use `transparent true;` on `AnimatedMesh`**: Use `alphaTestRef` instead or the model disappears.
3. **Never use `../` in `texture "..."`**: Causes an immediate CTD; use `texture/...` or full `Mods/<Mod>/Movies/<File>.bik` paths.
4. **Watch lightmapped statics**: `envmap true;` requires `transparent true;` on lightmapped buildings; `lighting false;` and `materialDiffuse` are largely overridden by baked lightmaps.
5. **Pair `textureFade true;` with `GeometryTemplate.textureFadeMaxDist`**: Without `textureFadeMaxDist` in `Geometries.con`, the distance fade threshold is undefined.
