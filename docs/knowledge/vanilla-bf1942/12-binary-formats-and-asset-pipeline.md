# Vanilla Battlefield 1942 — Binary Formats & Asset Pipeline Reference

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Byte-verified binary format contracts from vanilla `Mods/bf1942/` archives and retail `BF1942.exe` / `BF1942_r.exe` loaders.
> **Scope & Provenance:** Archive-verified binary format specifications and modding pipeline contracts across vanilla `Mods/bf1942/` and analyzed community mods (`ohanami`, `DEV_GHIBLIMOD`, `GCMOD`, `interstateEpic`, `Pirates`, `soccer`). Intended as the canonical **"what lives in binary assets vs. what lives in `.con`"** reference so neither humans nor AI agents attempt to solve binary-mesh/skeleton tasks purely with `.con` commands.
>
> **Related references:** [Architecture & Archives](./01-architecture-and-archives.md) · [Materials & Damage](./03-materials-and-damage.md) · [Animations](./06-animations.md) · [Sound & Music](./07-sound-and-music.md) · [Shaders & `.rs`](./08-shaders-and-materials.md) · [UI, Fonts & Localization](./09-ui-fonts-and-localization.md) · [Engine Limits & Debugging](./11-engine-limits-and-debugging.md) · [Master Index](../INDEX.md)

---

## 1. The Golden Rule: `.con` Scripts vs. Binary Assets

Many advanced Refractor 1 mechanics **cannot be implemented in `.con` alone** because the engine reads critical gameplay data directly from binary geometry or skeleton files:

| Feature / Data | Where It Actually Lives | Can `.con` Override It? |
|---|---|---|
| **Per-face armor / button / keyhole material IDs** | Embedded inside `.sm` collision meshes (`Col[0]`/`Col[1]` face `matId`) | **No** — `ObjectTemplate.material` is only the root/fallback material; projectile armor hits resolve against `.sm` collision face IDs (`kierukabe.sm` mat `56`, `vending_machine.sm` mats `333–335`, `vocaloid_niku_keyboad.sm` mats `16–28`) |
| **Visual material & live `.bik` video textures** | Companion text `.rs` file (`StandardMesh/<name>.rs`) | **No** — `.con` selects the `GeometryTemplate` name, while `.rs` binds subshader names inside `.sm` to `.dds`/`.bik` textures and blend modes |
| **Inverted-hull cartoon black outlines** | Duplicated inflated reversed-winding submesh inside `.sm` + unlit single-sided `.rs` | **No** — requires negative signed-volume reversed triangle winding in the `.sm` mesh (`ohanami` `ginbaniku_on_bisyamon.sm`) |
| **Custom `KitPart` attach points / state-swap bones** | `.ske` bone table (`Animations/UsSoldier.ske` `BipA1..BipE2`) + `.baf` tracks | **No** — `ObjectTemplate.setBoneName` can only bind to bone names compiled into the `.ske` binary |
| **Terrain elevation & surface materials** | `Heightmap.raw` (`uint16`) & `Materialmap.raw` (`uint8`) | Only global scale (`GeometryTemplate.yScale`, `worldSize`, `waterLevel`) lives in `Init/Terrain.con` |
| **Co-op / SP bot navigation mesh** | `Pathfinding/*.raw` binary search maps (`Infantry`, `Tank`, `Car`) | `.con` defines `StrategicAreas` and weights, not the walkability grids |

---

## 2. Archive Packaging & Patch Layering (`.rfa`)

### 2.1 Binary Format & Compression
- **Classic RFA v1.0** (used by vanilla `Objects.rfa`, `StandardMesh.rfa`, etc.): Starts with `u32 fileListOffset` + `u32 isCompressed` (`0` = uncompressed, `1` = LZO1X-1 block-compressed, readable via `python-lzo`), followed by file payloads and a trailing directory table of relative paths, offsets, and compressed/uncompressed sizes.
- **Refractor FlatArchive v1.1**: Prepends a 28-byte ASCII signature (`"Refractor2 FlatArchive 1.1  "`) before the same directory structure.

### 2.2 Archive Override & Patch Resolution Order
1. **Mod Cascade (`init.con`):** Earlier `game.addModPath` entries shadow later ones (e.g., `Mods/interstateEpic/` → `Mods/interstate/` → `Mods/bf1942/`). Setting `game.customGameFlushArchives 0` preserves vanilla archives when a lightweight mod omits base `.rfa`s.
2. **Numbered Patch Layers (`_001`, `_002`, `_003`):** Higher-numbered suffixes override base archives of the same name (`StandardMesh_001.rfa` overrides `standardMesh.rfa`; `sound_001.rfa` overrides `sound.rfa`; `texture_001.rfa` overrides `texture.rfa`; level patches `Map_003.rfa` override `Map.rfa`).
3. **Unpacked Loose Files vs. `.rfa`:** Loose files inside `Mods/<mod>/...` are read alongside archives, and **Linux dedicated servers (`bf1942_lnxded`) enforce strict case-sensitive path matching** — always keep internal `.rfa` paths and `run` targets consistently cased.

---

## 3. StandardMesh (`.sm`) & Refractor Shader (`.rs`)

### 3.1 Verified StandardMesh v10 Binary Layout
Audited across vanilla `willy_hull_m1.sm`, `ohanami/ginbaniku_on_bisyamon.sm`, and `DEV_GHIBLIMOD/kierukabe.sm`:

```text
[Header]
  u32   version            = 10
  u32   unknown            = 0
  f32[6] boundingBox       = (minX, minY, minZ, maxX, maxY, maxZ)
  u8    flags              = 0
  u32   numCollisionMeshes = 0, 1, or 2 (Col[0] physics/soldier, Col[1] projectile/armor)

[Collision Blocks x numCollisionMeshes]  (embedded BEFORE visual LODs!)
  u32   blockByteSize
  u32   meshId / hash
  u32   colVersion         = 5
  u32   numVerts           -> numVerts * 16 bytes (x, y, z, pad/w)
  u32   numFaces           -> numFaces * 8 bytes (<4H: v0, v1, v2, matId)
  ...   spatial acceleration tree / trailing data

[Visual Submeshes]
  u32   numMaterials
  For each submesh:
    u32   nameLen + ASCII subshaderName  (must match a `subshader "<name>"` in `<mesh>.rs`!)
    ...   header (primType, vfmt, vstride=32, numVerts, numIndices)
    ...   vertex buffer (numVerts * vstride) + uint16 index buffer (numIndices * 2)
```

### 3.2 Practical `.sm` + `.rs` Authoring Rules
- **Companion `.rs` filename:** Every `foo.sm` pairs with `foo.rs` in the same directory; every subshader name embedded in `.sm` must match a `subshader "<name>" "StandardMesh/Default"` block in `.rs` (missing subshaders fall back to untextured/broken shading; see [08-shaders-and-materials.md](./08-shaders-and-materials.md)).
- **Collision vs. Visual Separation:** Visual geometry and collision geometry are independent — `kierukabe.sm` and `kierukabe_open.sm` share identical visual vertex payloads (`5,380` bytes) while only swapping `.rs` lighting/texture and dropping `hasCollisionPhysics 1` on the wreck `SimpleObject`.
- **Live `.bik` Video Textures:** Pointing `texture "Mods/<mod>/Movies/<clip>.bik";` inside an `.rs` subshader renders live looping Bink video directly on 3D meshes, cockpit HUDs, holograms, and billboards (verified in `GCMOD`, `interstateEpic`, `ohanami`, `soccer`).

---

## 4. Terrain, Pathfinding, Animations, Audio & UI Binaries

| Extension | Verified Spec / Header | Key Authoring Constraints |
|---|---|---|
| **`Heightmap.raw`** | Raw unsigned **`uint16` little-endian** grid (no header). Example `El_Alamein`: `524,288 B` = `512 × 512 × 2 B` | Power-of-two square (`256²`, `512²`, `1024²`); vertical height = `value / 65535 * 256 * yScale` (set via `GeometryTemplate.yScale` in `Init/Terrain.con`) |
| **`Materialmap.raw`** | Raw unsigned **`uint8`** grid (no header). Example `El_Alamein`: `262,144 B` = `512 × 512 × 1 B` | Pixel values `0`–`15` map directly to `MaterialManager` terrain surface IDs (traction, dust/footstep FX, damage); size must match `GeometryTemplate.materialSize` |
| **`Pathfinding/*.raw`** | `Car.raw` / `Infantery.raw` / `Tank.raw` (`16,392 B` = 8 B header + `128²`) + `Level0/1/2Map.raw` + `*Info.raw` | Host-only AI search grids; note historical engine spelling **`Infantery.raw`** |
| **`.dds` Textures** | DirectDraw Surface (`DXT1` opaque/1-bit alpha, `DXT3`/`DXT5` smooth alpha; power-of-two dimensions) | Enable mipmaps for world/vehicle textures; disable mipmaps (`TextureManager.mipmaps 0`) for skyboxes/UI; see [08-shaders-and-materials.md](./08-shaders-and-materials.md) |
| **`.ske` Skeletons** | `u32 version (1)`, `u32 numBones` (`59` in vanilla `UsSoldier.ske`), length-prefixed ASCII bone names + hierarchy | Can be extended with extra bones (`BipA1..BipE2` in `DEV_GHIBLIMOD`) for per-kit animated character swaps |
| **`.skn` & `.baf`** | `.skn` skinned vertex weights; `.baf` animation clip (`u32 version = 3`) bound via `AnimationStateMachine` | Bone names in `.baf` must match target `.ske`; see [06-animations.md](./06-animations.md) |
| **`.tm` TreeMesh** | Compiled foliage mesh (`u32 version = 3`, `treeMesh.rfa`) | Supports wind sway & alpha leaf cards; can be custom-authored (e.g., `ohanami` `sakur_M1.tm`, `Pirates` `209` tropical trees) |
| **`.wav` & `.bik`** | Uncompressed PCM RIFF `.wav` (`11/22/44 kHz` mono for 3D positional emitters; stereo for 2D/UI); Bink `.bik` for music, intro movies, and 3D `.rs` video textures | 3D positional `.ssc` sounds **must be mono**; see [07-sound-and-music.md](./07-sound-and-music.md) |
| **`lexiconAll.dat` & `menu.rfa`** | Binary UTF-16LE key/value string table (`lexiconAll.dat`); compiled `dice::meme::*` UI scene graphs (`menu.rfa`) | Never hand-edit binary `lexiconAll.dat` without a dedicated tool; see [09-ui-fonts-and-localization.md](./09-ui-fonts-and-localization.md) |
| **`ENVMAP_G_.rcm`** | Reflection cube-map descriptor (`397 B` in `El_Alamein/Textures/`) | Bound in level `Init.con` via `ShaderManager.setTextureParam envmap ...` for `.rs` `envmap true;` reflections |
