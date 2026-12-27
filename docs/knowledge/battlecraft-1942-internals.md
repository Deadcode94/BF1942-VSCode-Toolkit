# Battlecraft 1942 (`bc42.exe`) Internals, Formats & Verified Bugs

> **Provenance:** **`[EXE]`** — Disassembled directly from `bc42.exe` (Battlecraft 1942 v2.1) in Ghidra.
> **Purpose:** Reference for Battlecraft 1942's mod/map configuration files (`.cfg`, `.lst`), map-generation output, RFA lock check, and **binary-verified bugs** that corrupt or misconfigure custom-mod files.

---

## 1. Verified Battlecraft 1942 Bugs (With Exact `bc42.exe` Addresses)

### 1.1 Broken Envmap Cubemap Paths for Custom Mods (`FUN_0040b0a0`)
- **Where:** `FUN_0040b0a0`, format strings at `0x00472314..0x00472418` (`PositiveX = %s\levels\%s\Textures\env_%s_04.dds`, etc.).
- **Bug:** When generating `Textures/ENVMAP_G_.rcm`, Battlecraft copies the active **mod name** (`&DAT_00526cc8 + DAT_0052adcc * 0x41`, e.g. `GCMod`) into the first `%s` instead of `bf1942`.
- **Why it breaks:** BF1942's VFS always mounts level archives under `bf1942/levels/<MapName>/...` (and Battlecraft's own `Init.con` generator at `FUN_0041b0c0` / `0x00476e04` writes `ShaderManager.setTextureParam envmap bf1942\levels\<Map>\Textures\ENVMAP_G_.rcm`). As a result, all 6 cubemap faces inside `ENVMAP_G_.rcm` fail to resolve on custom mods, breaking metallic/glass reflections.
- **Fix:** Replace `<ModName>\levels\` with `bf1942\levels\` inside `ENVMAP_G_.rcm` (flagged automatically by `BAD_RCM_FACE_PREFIX` with a `Ctrl+.` Quick Fix in this toolkit).

### 1.2 Missing `+game <Mod>` on Shadow Merge & Object Lightmap Passes (`0x004742f0` vs `0x004744e4` / `0x004747a8`)
- **Where:** External `bf1942.exe` launch command templates:
  - `0x004742f0`: `"%sbf1942.exe" +game %s +workingFolder "%sShadowWork\" +traceTerrainShadows "bf1942\levels\%s\"` *(passes `+game %s`)*
  - `0x004744e4`: `"%sbf1942.exe" +workingFolder "%sShadowWork\" +mergeTerrainShadows "bf1942\levels\%s\ 1.5 0.6"` *(**missing `+game %s`!**)*
  - `0x004747a8`: `"%sbf1942.exe" +workingFolder "%sShadowWork\" +traceObjectShadows "bf1942\levels\%s\"` *(**missing `+game %s`!**)*
- **Why it breaks:** Because `+mergeTerrainShadows` and `+traceObjectShadows` launch `bf1942.exe` without `+game <ModName>`, the game boots into vanilla `bf1942` and cannot load custom mod objects, textures, or level paths during object shadow baking.
- **Workaround:** Run the `+traceObjectShadows` and `+mergeTerrainShadows` commands manually from a shell with `+game <ModName>` added (or use dedicated lightmapping tools).

### 1.3 Hardcoded Obsolete / Vanilla Defaults in Generated Maps (`FUN_0041b0c0`)
When creating a new map, `FUN_0041b0c0` writes several stale or vanilla-only lines:
- `ObjectTemplate.setBackFlareCount 0` (`0x00476274`) in `Init/SkyAndSun.con` — a removed pre-release command that logs `Unknown object or method!` in `BF1942_r.exe` (flagged as `OBSOLETE_ENGINE_PROPERTY` `INFO`).
- `textureManager.alternativePath %s` (`0x00476cbc`) — emitted unconditionally even when `DAT_005216ac` is blank or points to an empty folder.
- `game.setLevelCheck 2242588848` (`0x004769b4`) — hardcoded vanilla checksum.
- Vanilla `Flag` (`BlueFlag`/`RedFlag`) templates plus hardcoded German/US `game.setTeamSkin` and `game.setKit` lines (`0x004769d4..0x00476b20`) even when targeting a total-conversion mod.

### 1.4 `OpenMODArchive` Hard Cap of 8 Aborts Remaining `.cfg` Parsing (`FUN_0040dc60`)
- **Where:** `FUN_0040dc60` (line `if (7 < DAT_0052132c) goto LAB_0040ec0f;`).
- **Bug:** If a `<Mod>.cfg` file declares more than **8** `OpenMODArchive=` lines, Battlecraft jumps straight to `LAB_0040ec0f` (EOF cleanup), **silently skipping every setting after the 8th archive** (`ObjectsList`, teams, skies, water settings, etc.).

### 1.5 Fixed 10,000-Byte `.cfg` Rewrite Buffer (`FUN_0040d9f0`)
- **Where:** `FUN_0040d9f0` (`_malloc(10000)` + `fgets` loop).
- **Bug:** When Battlecraft updates `GamePath=`, `ModsPath=`, or `ObjectsList=` inside `<Mod>.cfg`, it reads the file into a fixed 10,000-byte heap buffer before rewriting it. Any `<Mod>.cfg` larger than 10 KB is silently truncated.

---

## 2. Battlecraft `<Mod>.cfg` File Discovery & Schema (`FUN_0040d8f0`, `FUN_0040dc60`)

- **Discovery (`FUN_0040d8f0`):** Enumerates `*.cfg` in Battlecraft's directory and explicitly skips `42.cfg` (`0x0047256c`) when building the mod selector list.
- **Syntax:** Line-oriented `Key=Value` (lines starting with `/` are treated as comments; keys are matched case-insensitively via `_stricmp`).
- **Verified Keys (`FUN_0040dc60`):**
  - **Paths & Archives:** `GamePath`, `ModsPath`, `ObjectsPath`, `StandardMeshPath`, `TreeMeshPath`, `TexturePath`, `ObjectsList`, `OpenMODArchive` *(max 8)*, `AlternativePath`, `Message`.
  - **Level & Terrain:** `LevelName`, `MaterialSize`, `WorldSize`, `HeightScale`, `TexOffsetX`, `TexOffsetY`, `WaterLevel`, `Theatre` *(max 8)*.
  - **Lighting & Fog:** `VertexFogEnable`, `FogColor` *(3 floats)*, `GlobalAmbientColor`, `AmbientColor`, `DiffuseColor`, `SpecularColor` *(3 floats each)*, `ShadowColor`.
  - **Teams & Skies:** `Team` *(3 tokens, max 32 teams)*, `TeamBase`, `TeamKit` *(max 8 kits per team)*, `Sky`, `SkyMesh`, `SkyDefaults` *(2 ints + 3 floats)*.
  - **Water Defaults:** `WaterSpecularEnable`, `WaterTexLayer1`, `WaterTexLayer2`, `WaterNormalMap`, `WaterScrollDirectionNormalmap`, `WaterScrollDirection1`, `WaterScrollDirection2`, `WaterSpecularColor`, `WaterScrollLayer1`, `WaterScrollLayer2`, `WaterScrollNormalmap`, `WaterSpecularStreakFactor`, `WaterTileLayer1`, `WaterTileLayer2`, `WaterTileNormalMap`, `WaterLightDirection`, `WaterColor` / `WaterShallowColor`, `WaterDeepColor`, `WaterAlphaDepth`, `WaterShallowAlpha`.

---

## 3. Object Catalog `.lst` Format (`FUN_00431700`, `0x00477030`)

- Battlecraft maps placed `StaticObjects.con` object names to preview meshes using `<Mod>.lst` (referenced by `ObjectsList=` in `<Mod>.cfg`).
- Each entry binds a template name to either a `StandardMesh` (`type = 0`, loader `FUN_0041fb10`) or `TreeMesh` (`type = 1`, loader `FUN_00420790`):
  ```ini
  MyBuilding_M1=StandardMesh(MyBuilding_M1)
  PineTree_M1=TreeMesh(PineTree_M1)
  ```
- Missing entries trigger `"Object %s not found in %s.lst"` (`0x00477030`); missing mesh assets trigger `"Could not load mesh defined as %s..."` (`0x0047708c`).

---

## 4. Battlecraft RFA "Creator Lock" Header Check (`FUN_00407130`)

- When opening an `.rfa` archive, `FUN_00407130` reads the first `0x9C` (156) bytes, subtracts bytes `[0x08..0x96]` (`0x8F` bytes) from the 32-bit integer at offset `+0x98`, and checks whether the result equals **`0x48128321`** or **`0x81671213`** (`-0x7E98EDED`).
- If the checksum does not match either magic value, Battlecraft refuses to open the archive with:
  > *"The RFA file "%s" can't be read. The owner/creator of this archive has requested that you do not edit this file without thier explicit permission."* (`0x00471d18`)
- **Engine difference:** `BF1942.exe` itself ignores Battlecraft's header checksum and reads standard `.rfa` archives regardless of this flag.
