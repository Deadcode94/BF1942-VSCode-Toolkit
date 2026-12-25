# Vanilla Battlefield 1942 — Official Levels & Game Modes

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Audited across all 21 official vanilla level `.rfa` archives (`Mods/bf1942/Archives/bf1942/levels/`) and retail `BF1942.exe` gamemode commands.
> **Scope:** Complete, verified analysis of all **21 official DICE vanilla maps** in `Mods/bf1942/Archives/bf1942/levels/` (v1.61 patched state, resolving `base` → `_000` → `_003` archive layers). Community/custom maps sitting in the same folder are excluded.
>
> **Companion files:**
> - [01-architecture-and-archives.md](./01-architecture-and-archives.md) — Engine boot, `.rfa` layering, and `Objects.rfa` census
> - [02-objects-and-archetypes.md](./02-objects-and-archetypes.md) — Vehicle, weapon, kit, and physics blueprints
> - [03-materials-and-damage.md](./03-materials-and-damage.md) — `MaterialManager` armor/damage formulas and full matrix

---

## 1. Master Inventory of All 21 Official Vanilla Maps

Battlefield 1942 v1.61 ships with **16 launch campaign maps** (patched via 3-layer stacks: `<Map>.rfa` + `<Map>_000.rfa` + `<Map>_003.rfa`) and **5 post-launch/patch maps** (`Aberdeen`, `Coral_Sea`, `Battle_of_Britain`, `Invasion_of_the_Philippines`, `Liberation_of_Caen`).

- **Team 1** is always **Axis** (Germany / Japan); **Team 2** is always **Allies** (US / USMC / Britain / USSR / Canada).
- **WorldSize** is the heightmap vertex extent in `Init/Terrain.con` (`1024`, `2048`, or `4096`), with `scale` multiplying vertical height (typically `0.6`, except `Omaha_Beach` `0.35`, `Kharkov`/`Stalingrad` `0.7`, and `Battle_of_the_Bulge` `1.0`).
- **Tickets (`T1/T2`)** and **Ticket Loss/Min (`L1/L2`)** come from the winning `Conquest.con` (or `ObjectiveMode.con` for `Battle_of_Britain`).

| Map | Layers | WorldSize (Scale) | Water Y | ViewDist | Team 1 (Axis) vs Team 2 (Allies) | Tickets (Loss/m) | CPs | Map Type (`assaultTeam`) | Para | Custom Objects | Modes |
| :--- | :--- | :---: | :---: | :---: | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| **Aberdeen** | `base, _003` | `1024` (`0.6`) | `0` | `500` | `GermanDesert` vs `British` | `100/100` (`7/7`) | `7` | `ASSAULT` (`-`) | No | None | `CQ` |
| **Battle_of_Britain** | `base` | `2048` (`0.6`) | `55` | `550` | `German` vs `British` | `100/100` (`4/1000` CQ; `0/0` Obj) | `2` | `ASSAULT` (`2`) | No | **14** (`Ju88A`, `RadarTower`, `Factory`, `Radar_AA`, `Willy`, ...) | `CQ, Coop, Obj, SP` |
| **Battle_of_the_Bulge** | `base, _000, _003` | `2048` (`1.0`) | `50` | `200` | `German` vs `US` | `80/100` (`15/30`) | `6` | `ASSAULT` (`-`) | No | None | `CQ, CTF, Coop, SP` |
| **Battleaxe** | `base, _000, _003` | `2048` (`0.6`) | `0` | `400` | `GermanDesert` vs `British` | `100/100` (`5/5`) | `8` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Berlin** | `base, _000, _003` | `2048` (`0.6`) | `35` | `100` | `German` vs `Russian` | `80/100` (`30/5`) | `4` | `ASSAULT` (`2`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Bocage** | `base, _000, _003` | `2048` (`0.6`) | `10` | `400` | `German` vs `US` | `100/100` (`5/5`) | `5` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Coral_Sea** | `base, _003` | `2048` (`0.6`) | `38` | `500` | `Japanese` vs `USMarine` | `100/100` (`1000/1000`) | `0` | `HEADON` (`1`) | Commented | **2** (`Hornet`, `Hiryu`) | `CQ` |
| **El_Alamein** | `base, _000, _003` | `2048` (`0.6`) | `16` | `500` | `GermanDesert` vs `British` | `100/100` (`5/5`) | `5` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Gazala** | `base, _000, _003` | `2048` (`0.6`) | `0` | `500` | `GermanDesert` vs `British` | `100/100` (`5/5`) | `6` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Guadalcanal** | `base, _000, _003` | `4096` (`0.6`) | `65` | `500` | `Japanese` vs `USMarine` | `100/100` (`5/5`) | `6` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Invasion_of_the_Philippines** | `base` | `2048` (`0.6`) | `45` | `500` | `Japanese` vs `USMarine` | `110/90` (`8/35`) | `6` | `ASSAULT` (`2`) | No | None | `CQ` |
| **Iwo_Jima** | `base, _000, _003` | `2048` (`0.6`) | `50` | `400` | `Japanese` vs `USMarine` | `100/100` (`30/5`) | `5` | `ASSAULT` (`2`) | No | None | `CQ, CTF, Coop, SP` |
| **Kharkov** | `base, _000, _003` | `1024` (`0.7`) | `90` | `400` | `German` vs `Russian` | `100/100` (`5/5`) | `5` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Kursk** | `base, _000, _003` | `1024` (`0.6`) | `72` | `400` | `German` vs `Russian` | `100/100` (`5/5`) | `4` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Liberation_of_Caen** | `base` | `2048` (`0.6`) | `30` | `225` | `German` vs `Canadian` | `90/110` (`5/10`) | `6` | `ASSAULT` (`-`) | **Yes** (PCO) | **6** (`ParaTrooperSpawnObject`, `CDNRaft`, `PAK40`, `Pegasus_Bridge_M1`, ...) | `CQ` |
| **Market_Garden** | `base, _000, _003` | `2048` (`0.6`) | `24` | `400` | `German` vs `US` | `90/110` (`5/5`) | `9` | `HEADON` (`-`) | **Yes** (`SpawnPoint`) | None | `CQ, CTF, Coop, SP` |
| **Midway** | `base, _000, _003` | `4096` (`0.6`) | `20` | `500` | `Japanese` vs `USMarine` | `100/100` (`5/5`) | `4` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Omaha_Beach** | `base, _000, _003` | `2048` (`0.35`) | `17` | `300` | `German` vs `US` | `80/120` (`30/5`) | `3` | `ASSAULT` (`2`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Stalingrad** | `base, _000, _003` | `1024` (`0.7`) | `24` | `90` | `German` vs `Russian` | `100/100` (`5/5`) | `5` | `HEADON` (`-`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Tobruk** | `base, _000, _003` | `4096` (`0.6`) | `25` | `300` | `GermanDesert` vs `British` | `100/80` (`5/30`) | `7` | `ASSAULT` (`1`) | No | None | `CQ, CTF, TDM, Coop, SP` |
| **Wake** | `base, _000, _003` | `2048` (`0.6`) | `95` | `500` | `Japanese` vs `USMarine` | `100/100` (`5/30`) | `5` | `ASSAULT` (`1`) | No | None | `CQ, CTF, Coop, SP` |

> **Notable Vanilla Details:**
> - **Only 3 vanilla maps bundle custom level-local `Objects/`**: `Battle_of_Britain`, `Coral_Sea`, and `Liberation_of_Caen`. All other 18 maps use stock `Objects.rfa` exclusively.
> - **Shortest draw distances**: `Stalingrad` (`90m`) and `Berlin` (`100m`) rely on dense urban fog to keep frame rates playable amid heavy static geometry; `Battle_of_Britain` has the longest (`550m`) for high-altitude air combat.
> - **Playable Combat Area (`game.setActiveCombatArea x z width height`)**: Used on 9 maps to crop a sub-region out of a larger heightmap (`Berlin` uses a tiny `512×512` corner at `1536, 1536` of its `2048` terrain; `Stalingrad` uses `416×416` at `320, 52`; `Liberation_of_Caen` uses `1229×1229` at `360, 460`; `Omaha_Beach` uses `1024×1024` at `512, 512`).
> - **`game.setLevelCheck <crc32>`**: Present in every official `Init.con` (and some mode scripts) for multiplayer content integrity checking.

---

## 2. Anatomy of a Vanilla Level Archive

Every official level follows a strict directory layout inside `bf1942/levels/<MapName>/`:

```text
bf1942/levels/<MapName>/
├── Init.con                       # Master entry point: rendering, fog, teams/kits, flags, water, combat area, custom objects
├── Init/
│   ├── SkyAndSun.con              # Sky dome mesh, directional sun light, lens flare, optional weather emitters
│   └── Terrain.con                # patchTerrain heightmap, materialMap, detail textures, waterLevel
├── Menu/
│   └── Init.con                   # Localization keys (briefing/debriefing), load screen TGA, mapType, mapId
├── Sounds/
│   └── Environment.con            # Ambient wind/ocean/battle sound emitters + sound attenuation settings
├── StaticObjects.con              # Placed world geometry (buildings, trees, bunkers, runways, bridges)
├── Watershader.rs                 # Legacy water shader reference (paired with water.* params in Init.con)
├── cullRadius.con                 # Optional per-template ObjectTemplate.cullRadiusScale overrides
├── PreCache.con                   # Optional pre-load list (templates/geometries) to prevent runtime hitching
├── Objects/                       # Optional level-local objects (run via `run objects/objects` from Init.con)
├── AI.con + AIPathFinding.con + Pathfinding/   # Bot strategic areas, navmeshes, and AI settings (covered in 05)
├── Conquest.con + Conquest/       # Mode entry point + ControlPoint/ObjectSpawn/SoldierSpawn/SpawnPointManager files
├── Ctf.con      + Ctf/            # Capture the Flag mode scripts (if supported)
├── TDM.con      + TDM/            # Team Deathmatch mode scripts (if supported)
├── Coop.con                       # Co-op mode entry point (bots + multiplayer)
├── SinglePlayerAllied.con         # Campaign mode (Allied side) + SinglePlayer/ overrides
├── SinglePlayerAxis.con           # Campaign mode (Axis side)
└── ObjectiveMode.con + ObjectiveMode/  # Objective mode scripts (Battle_of_Britain only in vanilla)
```

### 2.1 `Init.con` — Rendering, Teams, Kits, Water & Overrides
A standard level `Init.con` (exemplified by `El_Alamein` and `Battle_of_Britain`) executes these subsystems in order:
1. **Lighting, Fog & Reflections**:
   - `ShaderManager.setTextureParam envmap bf1942\levels\<Map>\Textures\ENVMAP_G_.rcm` (cube environment map for water/metal reflections).
   - `renderer.vertexFogEnable 1`, `renderer.fogColorVec r/g/b`, `renderer.fogstart`, `renderer.fogend`.
   - `renderer.globalAmbientColor`, `renderer.ambientColor`, `renderer.diffuseColor`, `renderer.specularColor`, `renderer.animatedMeshAmbientColor`, `renderer.animatedMeshDiffuseFactor`.
   - `shadow.shadowColor` (scalar or `r/g/b`), `TreeRenderer.billboardlightscale`.
2. **Theater Texture Override (`textureManager.alternativePath`)**:
   - Allows the same shared `Objects.rfa` vehicle and building meshes to automatically skin themselves for the theater!
   - Vanilla paths: `Texture/Africa`, `Texture/Europe`, `Texture/Russia`, `Texture/Pacific`, `Texture/Canadian` (on `Liberation_of_Caen`).
   - Maps with custom textures stack a second `textureManager.alternativePath bf1942/Levels/<Map>/Texture` right below the theater path (see `Battle_of_Britain` and `Liberation_of_Caen`).
3. **Flags (CTF & CP setup)**:
   - Declares `ObjectTemplate.create Flag BlueFlag` (`team 1`) and `RedFlag` (`team 2`) with `FlagBodyInfo`, `radius 5`, `TimeToReSpawn 10`, and faction flag child (`AnimatedGeFlag`, `AnimatedUkFlag`, `AnimatedUsFlag`, `AnimatedRuFlag`, `AnimatedJpFlag`).
4. **Teams & 5-Slot Kit Assignment**:
   - `game.setTeamSkin 1 <SoldierTemplate>` / `game.setTeamSkin 2 <SoldierTemplate>`
   - `game.setKit <team> <slot 0..4> <KitTemplate>`:
     - Slot `0`: Scout, `1`: Assault, `2`: Anti-Tank, `3`: Medic, `4`: Engineer.
5. **Sub-script Chain & Water**:
   - Calls `run Init/SkyAndSun`, `run Init/Terrain`, `run Sounds/Environment`.
   - Configures pixel-shader water directly via `water.specularEnable`, `water.texLayer1/2`, `water.normalMap`, `water.scrollDirection*`, `water.scrollLayer*`, `water.tile*`, `water.color`, `water.deepColor`, `water.waterColorDepth`, `water.waterAlphaDepth`, `water.waterShallowAlpha`, `water.envmapcolor`.
   - Sets camera preview positions via `game.setBeforeSpawnCameraPosition 1 x/y/z` and `2 x/y/z`.
   - If the map defines custom level-local templates, invokes `run objects/objects` before `game.setLevelCheck`.

### 2.2 `Init/SkyAndSun.con` & `Init/Terrain.con`
- **`SkyAndSun.con`**:
  - Creates a `StandardMesh` sky dome (`GeometryTemplate.create StandardMesh SkyDome`) positioned in the world, configures directional sunlight (`LightManager.sunDirection`, `LightManager.sunColor`), and attaches a `LensFlare` template (`addFlare` rings/glare sprites) for sun glare.
- **`Terrain.con`**:
  - Uses `GeometryTemplate.create patchTerrain terrainGeometry` with:
    - `worldSize` (`1024`/`2048`/`4096`), `scale` (vertical height multiplier), `waterLevel` (elevation plane of the ocean/river), `heightmap` (`.raw` 16-bit elevation grid), `materialMap` (`.raw` byte grid mapping every terrain tile to `MaterialManager` terrain material IDs `0`–`15`, `70`, `96`–`98` from [03-materials-and-damage.md](./03-materials-and-damage.md)), `materialSize`, `detailTexture`, and `texBaseName` (baked terrain lightmap/color tiles).

### 2.3 `Menu/Init.con` — Localization & Map Metadata
- `Game.setLocalized 1` tells the UI to resolve all strings via `lexiconAll.dat` keys (`BRIEFING_ALLIED_CAMPAIGN_*`, `DEBRIEFING_AXIS_MAJOR_VICTORY_*`, `MULTIPLAYER_BRIEFING_*`).
- `game.setMultiplayerBriefingMapType` takes `MULTIPLAYER_MAP_TYPE_HEADON_MAP` or `MULTIPLAYER_MAP_TYPE_ASSAULT_MAP`.
- `game.setLoadPicture Load/<Theme>.tga` selects the loading backdrop (`Load/Desert.tga`, etc.) and `game.setMapId "BF1942"` binds the map to the vanilla mod context.

### 2.4 `cullRadius.con` & `PreCache.con`
- **`cullRadius.con`** (present on 16 of 21 maps): Re-activates existing global `ObjectTemplate`s via `ObjectTemplate.active <Name>` and raises `ObjectTemplate.cullRadiusScale 5` (e.g., on `Aberdeen` for `AxisAirplaneAmmo`, `eu_lumbermill_m1`, `EU_Spruce2_M1`..`4_M1`) so critical landmarks, trees, and ammo pads do not pop out prematurely across wide open sightlines.
- **`PreCache.con`** (present on 19 of 21 maps): Lists templates/geometries to preload during map load. Notice in patched `_003` `Conquest/ObjectSpawns.con` (e.g., `El_Alamein_003.rfa`), DICE explicitly commented out `if v_arg1 == host` with the note:
  ```con
  rem removed for precache: if v_arg1 == host
  ```
  so clients also parse `ObjectSpawns.con` during load to know which vehicle templates to precache!

### 2.5 Non-`.con` Binary Level Assets & Official Patch Layers (`_000` vs `_003`)
Across all 21 official maps, every level archive pairs `.con` scripts with a standard set of baked binary assets (illustrated from `El_Alamein`, `WorldSize 2048`):
- **Terrain Grids (`.raw`)**:
  - `heightmap.raw` (`512 KB` = `512×512` 16-bit elevation samples → 4m vertex spacing on a `2048m` map).
  - `materialmap.raw` (`256 KB` = `512×512` 8-bit terrain material IDs indexing directly into `MaterialManager` terrain IDs).
- **Baked Lighting & Shadows**:
  - `Textures/LightmapShadowBits.lsb` (1 per map; `224 KB`–`892 KB` pre-baked shadow bitmask used to darken dynamic vehicles/soldiers passing through static shadows).
  - `ObjectLightmaps/<mesh>_<X>-<Y>-<Z>.tga` + `ObjectLightmaps/Palette.pal` (per-instance static building lightmaps keyed by world coordinates).
  - `Textures/TerrainPalette.pal`, `Textures/detail.dds`, `Textures/tx00x00.dds`..`txNNxNN.dds` (terrain color/lightmap tiles), `Textures/env_*_01..06.dds` + `ENVMAP_G_.rcm` (cube reflection map).
- **Menu & Precache Binaries**:
  - `Menu/briefing.dds` (`256 KB` tactical map), `Menu/thumbnail.dds` (`16 KB` map selector preview), `textureprecache.dat`, `loadcounter.dat`.
- **AI Pathfinding Grids**:
  - `Pathfinding/*.raw` (`car.raw`, `car4level0/1/2map.raw`, `carinfo.raw`, `infantery.raw` [DICE's Swedish spelling], `boat*`, `tank*` — detailed in [05-ai-and-pathfinding.md](./05-ai-and-pathfinding.md)).
- **What Official Patch Stacks Actually Modified**:
  - **`<Map>_000.rfa`** (all 16 launch maps): Contains **exclusively 1 file** — `Menu/briefing.dds` (updated tactical briefing maps).
  - **`<Map>_003.rfa`** (all 16 launch maps + `Aberdeen` + `Coral_Sea`): Cumulative gameplay/balance/AI patch overriding `Init.con`, `Conquest.con`, `GameTypes/Conquest.con`, `Conquest/ObjectSpawns.con` (removing `if v_arg1 == host` for client precaching + vehicle balance), `Conquest/ControlPoints.con`, `Menu/Init.con`, `Coop.con`, `SinglePlayer/*`, and `AI*.con`.

### 2.6 Sky Domes & Climate / Weather
Vanilla BF1942 has **no dynamic precipitation particle emitters** (no falling snow or rain emitters in `SkyAndSun.con` or `StaticObjects.con`). Climate and weather are created purely by combining:
1. **Sky Dome Mesh (`Init/SkyAndSun.con`)**: `GeometryTemplate.file Sky_<Theme>_m1` — 16 unique vanilla domes (e.g., `Sky_Bulge_m1`, `Sky_Stalingrad_m1`, `Sky_Elala_m1`, `Sky_Wake_m1`, `Sky_Omaha_m1`). Several maps reuse another map's dome (`Aberdeen` → `Sky_elala_m1`; `Battle_of_Britain` & `Coral_Sea` → `Sky_Bocage_m1`; `Invasion_of_the_Philippines` → `Sky_Wake_m1`; `Liberation_of_Caen` → `Sky_Market_m1`; and `Battleaxe`/`Gazala` actually swap `Sky_Gazala_m1` and `Sky_Battleaxe_m1`!).
2. **Fog & Lighting (`Init.con`)**: `renderer.fogColorVec`, `fogstart`/`fogend`, ambient/diffuse tint, and `Texture/<Theater>` ground/vehicle skins.
3. **Ambient Soundscapes (`Sounds/Environment.con`)**: `EnvironmentSound.load Environment.ssc` plus optional localized water/river emitters (`run River.con`, `lake.ssc`).

---

## 3. Game Modes & Server/Client Architecture (`v_arg1 == host`)

When BF1942 loads a level in a given game mode, the engine executes `<Level>/GameTypes/<Mode>.con` (with `<Level>/<Mode>.con` retained as a mirrored root entry point from earlier builds), passing `v_arg1` (`host` on the server/listen-host, non-`host` on remote clients). Note that `Game.rfa` does **not** hold per-mode map scripts—each level ships its own `GameTypes/<Mode>.con` alongside its `<Mode>/` subdirectory.

### 3.1 `Conquest` (`Conquest.con` + `Conquest/`)
The core BF1942 mode, present on all 21 official maps. Execution pipeline:
1. **Ticket Rules**:
   - `Game.setNumberOfTickets 1 <N>` / `2 <N>` (base ticket pool; scaled by server ticket-ratio %).
   - `Game.setTicketLostPerMin 1 <rate>` / `2 <rate>` — controls bleed rate when a team loses majority control. Notice asymmetric Assault maps use dramatic differences (e.g., `Berlin`: Axis `30`/min vs Allies `5`/min; `Omaha_Beach`: Axis `30`/min vs Allies `5`/min; `Wake`: Axis `5`/min vs Allies `30`/min; `Coral_Sea`: `1000`/min for instant round end once a carrier sinks).
2. **`SpawnpointManagerSettings.con`**:
   - Registers numbered spawn groups (`spawnPointManager.group <id>`, `groupTeam 0|1|2`, `groupIcon`). Group `0` = neutral/uncaptured until its linked `ControlPoint` is taken.
   - Mobile vehicle spawns (ships/carriers/APCs on `Midway`, `Guadalcanal`, `Omaha_Beach`, `Wake`, `Iwo_Jima`) do **not** declare their spawn groups in the level's `SpawnpointManagerSettings.con`; they use the global IDs `64`–`83` registered at startup by `Game.rfa/bf1942/Game/GlobalSpawnGroups.con` (see [01-architecture-and-archives.md](./01-architecture-and-archives.md)).
3. **`ControlPointTemplates.con` & `ControlPoints.con`** (complete census of all `ControlPoint` properties used across the 21 maps):
   - Creates `NetworkableInfo ControlPointInfo` (`PMNone`, `c_NIGhostAlways`) so flag states always replicate regardless of distance.
   - Each `ControlPoint` template defines:
     - `spawnGroupId <N>` — links to `SpawnpointManager` group `N` (soldier spawns flip with the flag).
     - `secondSpawnGroupId <N>` — rare dual-group binding used on `Battle_of_Britain` (`Axis_East_Airfield` binds both group `1` and group `2` to a single ControlPoint).
     - `objectSpawnerId <N>` — links to placed `ObjectSpawner`s carrying `Object.setOSId <N>` (vehicles flip with the flag!).
     - **`areaValue <N>`** — the ticket-bleed weight of this flag!
       - **Ticket Bleed Rule**: A team bleeds tickets when the opponent holds `areaValue` strictly exceeding the bleed threshold (typically sum ≥ `100` — e.g., on `El_Alamein`, the 2 main bases have `areaValue 0` and the 3 contested outposts have `50 + 50 + 50`, so holding 2 of 3 = `100` starts bleed; on `Iwo_Jima`, 4 capturable CPs have `25` each = `100` total; on `Aberdeen`, 7 CPs × `25` = `175`, so holding 4+ = `100` bleeds the enemy; on `Liberation_of_Caen`, 5 capturable CPs × `20` = `100` while Axis main = `0`).
     - **Capture Lock & One-Way Flags**:
       - `unableToChangeTeam 1` (`99` uses across vanilla maps) — locks uncapturable main bases permanently to their starting team.
       - `onlyTakeableByTeam <1|2>` (`5` uses) — creates one-way beachhead/assault flags: once captured by the specified team, the defender cannot recapture them (`Omaha_Beach` & `Iwo_Jima`: `onlyTakeableByTeam 2` for US beachheads; `Wake` SinglePlayer: `onlyTakeableByTeam 1` for Japanese invasion).
     - `radius` (capture radius in meters, typically `12`–`50`), `timeToGetControl` / `timeToLoseControl` (seconds, typically `10`, or `9999` on locked bases), `loseControlWhenEnemyClose 1`, `disableIfEnemyInsideRadius`, `disableWhenLosingControl`.
     - `setTeamGeometry 1 <AxisFlagMesh>` / `setTeamGeometry 2 <AlliedFlagMesh>` + child `AnimatedFlag` at `0/8.2/0`.
   - `ControlPoints.con` wraps all `Object.create <CPTemplate>` placements inside **`if v_arg1 == host ... endIf`** because ControlPoints are server-authoritative networked entities replicated to clients.
4. **`SoldierSpawnTemplates.con` & `SoldierSpawns.con`**:
   - Declares `ObjectTemplate.create SpawnPoint <Name>` with `setSpawnId`, `setGroup <groupId>`, plus optional `setSpawnRotation`, `setSpawnPositionOffset`, `setSpawnPreventionDelay` *(note: vanilla `Bocage` contains 4 DICE typos spelled `setSpawnPrevetionDelay 0`)*, `setEnterOnSpawn`, `setAIEnterOnSpawn`, and **`setSpawnAsParaTroper 1`** (spawns the soldier airborne with an active parachute — used directly on `Market_Garden`'s `ParashutSpawnPoint_*` in `group 10`, and inside the custom PCO on `Liberation_of_Caen`).
5. **`ObjectSpawnTemplates.con` & `ObjectSpawns.con`**:
   - Declares `ObjectTemplate.create ObjectSpawner <Name>` with:
     - `setObjectTemplate 1 <AxisVehicle>` and `setObjectTemplate 2 <AlliedVehicle>` (leaving one blank or omitting it makes the spawner one-team-only).
     - `MinSpawnDelay` / `MaxSpawnDelay` (or fixed `SpawnDelay`), `SpawnDelayAtStart`.
     - `TimeToLive` (abandoned vehicle self-destruct timer when moved beyond `Distance` meters from its spawner, taking `DamageWhenLost` HP/sec).
     - `teamOnVehicle 1|2` (`76` uses — locks spawned vehicle ownership/icon to that team).
     - **`MaxNrOfObjectSpawned <N>`** (`32` uses — allows a single spawner to keep up to `N` simultaneous instances alive once the previous one leaves the pad; used for `Coral_Sea`'s `Hornet`/`Hiryu` flight deck spawners with `6` fighters/bombers & `3` torpedo bombers, plus `Battle_of_Britain`, `Gazala`, `Kharkov`, `Kursk`, `Wake`, `Invasion_of_the_Philippines`).
     - **`nrOfObjectToSpawn <N>`** (`2` uses — caps total spawns for the entire round, e.g., `1` for `Coral_Sea`'s `Hiryu` and `Hornet`).
   - `ObjectSpawns.con` places each spawner with `Object.absolutePosition`, `Object.rotation`, `Object.setOSId <CP_osId>` (binds to a ControlPoint), and optional `Object.setTeam 1|2` (initial owner).

### 3.2 `CTF` (Capture the Flag — `Ctf.con`)
Supported on 15 of the 16 launch maps (all except the 5 post-launch maps; `Battle_of_the_Bulge`, `Iwo_Jima`, `Market_Garden`, and `Wake` support CTF but omit TDM).
- Uses the exact same `BlueFlag` (`team 1`) and `RedFlag` (`team 2`) declared in `Init.con`.
- **Host vs. Client split (`if v_arg1 == host`)**:
  - **Host (`v_arg1 == host`)**: Runs `Ctf/ControlPoints` (neutral/spawn CPs) and spawns **`UKbase` / `GEbase` (`FlagBase`)** server-side objects that manage flag pickup, carrier tracking, and capture scoring.
  - **Client (`else`)**: Spawns static visual **`FlagPole`** geometry in the same locations instead of server-side `FlagBase` logic.

### 3.3 `TDM` (Team Deathmatch — `TDM.con`)
Supported on 12 of the 16 launch maps.
- Strips out `ControlPoints` entirely (no flag capture or bleed) and runs `TDM/SpawnpointManagerSettings`, `TDM/SoldierSpawnTemplates`, `TDM/SoldierSpawns`, and `TDM/ObjectSpawns` with pure kill-based ticket attrition.

### 3.4 `Coop` & `SinglePlayer` (`Coop.con`, `SinglePlayerAllied.con`, `SinglePlayerAxis.con`)
Supported on 17 maps (all 16 launch maps + `Battle_of_Britain`).
- `GameTypes/Coop.con` loads the map's **`SinglePlayer/`** subfolder (which contains bot-tuned copies of `ControlPoints`, `ObjectSpawns`, `SoldierSpawns`, plus `Bots.con`, `InitPositions.con`, and `Skirmish.con`) and typically raises ticket bleed (e.g., `El_Alamein` `Coop` uses `15`/min vs `5`/min in Conquest) so bot matches finish briskly.
- `SinglePlayerAllied.con` / `SinglePlayerAxis.con` configure bot wave cadence and population cap before starting the host AI subsystem:
  ```con
  run Conquest/ControlPointTemplates
  game.timeToNextWave 20
  game.maxNrofPlayers 18
  if v_arg1 == host
    run ai
    run SinglePlayer/ObjectSpawns
    run Conquest/ControlPoints
    game.timeToNextWave 20
  endIf
  ```
- Notice `run ai` runs **strictly on `v_arg1 == host`** — bots are 100% server-simulated in Refractor 1.

### 3.5 `ObjectiveMode` (`ObjectiveMode.con`)
Introduced in the later patches / XPack2 framework and shipped in vanilla exclusively on **`Battle_of_Britain`** (dissected in detail in Section 4.1 below). Instead of ticket bleed, victory is driven by an **`objectiveManager`** tree composed of `DestroyTargetObjective`, `ANDCompositeObjective`, and `TimerObjective` templates.

---

## 4. Deep Dissection of DICE's 3 Custom-Object Vanilla Maps

These three post-launch official maps demonstrate DICE's most advanced Refractor 1 level-scripting techniques—all achieved purely via level-local `.con` scripts without engine modifications.

### 4.1 `Battle_of_Britain` — `ObjectiveMode`, Destroyable Targets & Custom Bomber (`Ju88A`)
`Battle_of_Britain.rfa` is the most ambitious vanilla map, bundling **14 level-local object folders** (`Objects/objects.con`):
- **Custom Vehicles & Weapons**:
  - `Ju88A` — Complete twin-engine German dive/level bomber with custom physics, multi-seat gunners (nose, rear left/right, belly), and full `High`/`Medium`/`Low` `.ssc` sound suite.
  - `Ju88A_RepairPoint` — Custom `SupplyDepot` (`radius 20`, `team 0`, `workOnVehicles 1`, `workOnSoldiers 0`) using `ObjectTemplate.addVehicleType Ju88A -1 4 0` to repair/rearm the new bomber template explicitly.
  - `Radar_AA` — Dedicated British anti-aircraft emplacement with its own `StandardMesh` assets (`radar_aa_allies_*_m1.sm`).
  - `Willy` — Level-local override of the stock `Willy` jeep (`cullRadiusScale 5`, retaining `WillyHorn`).
- **Custom Team-Locked Spawn Bundles (`Allies_Spawn_Groups/`)**:
  - `Allies_Factory_Spawn`, `Allies_EastAirfield_Spawn`, and `Allies_WestAirfield_Spawn` wrap `SpawnPoint`s inside `Bundle`s mapped to groups `97`, `98`, and `99` (`groupEnableToChangeTeam 0`), anchoring permanent British spawns to facilities.
- **How `ObjectiveMode` Is Wired** (`ObjectiveMode.con` + `ObjectiveSpawnerTemplates.con` + `ObjectiveSpawners.con` + `ObjectiveCommon.con`):
  1. **Tickets are disabled from bleeding** (`Game.setNumberOfTickets 1 100`, `setTicketLostPerMin 1 0`, `setTicketLostPerMin 2 0`).
  2. **5 Destroyable Target PCOs** are spawned via one-shot `ObjectSpawner`s (`SpawnDelay 9999`, `Object.setTeam 2`) with explicit instance names via `Object.setName`:
     - `Factory01` → `Factory_Objective` (`PlayerControlObject`, `hasMobilePhysics 0`, **`1000` HP**, `material 45`, `criticalDamage 50`, `timeToLiveAfterDeath 9999`, staged damage smoke at `750`/`500`/`250`/`50`/`0` HP).
     - `RadarTower01`..`04` → `RadarTower` (`PlayerControlObject`, `hasMobilePhysics 0`, **`600` HP**, `material 45`, `criticalDamage 20`, `timeToLiveAfterDeath 9999`, `GUIIndex 79`, `Radar_Icon.tga`).
  3. **Objective Graph Templates** (`NetworkableInfo ObjectiveInfo` with `PMNone` + `c_NIGhostAlways`):
     - 5 × **`DestroyTargetObjective`** (`DestroyFactory01`, `DestroyRadarTower01`..`04`) watching `ObjectTemplate.setTargetName Factory01` / `RadarTower01`..`04` (`setTeam 1`, `setObjectiveDelay 1.0`), each spawned by an `ObjectSpawner` named `ObjectiveSpawner01`..`05`.
     - 1 × **`ANDCompositeObjective`** (`Composite`, spawned by `ANDCompositeObjectiveSpawner` named `AXIS`): links all 5 via `ObjectTemplate.addObjectiveSpawnerToComposite ObjectiveSpawner01`..`05` (`setObjectiveDelay 3.0`, `setTeam 1`). Axis wins only when **all 5** child objectives succeed.
     - 1 × **`TimerObjective`** (`Timer`, spawned by `TimerObjectiveSpawner` named `ALLIED`): `ObjectTemplate.TimeLimit 900.0` (15 minutes, `setTeam 2`). Allies win if the timer expires before `AXIS` completes.
  4. **Registration (`ObjectiveCommon.con`)**:
     ```con
     objectiveManager.setDefender 2
     objectiveManager.registerObjectSpawner ObjectiveSpawner01
     ...
     objectiveManager.registerObjectSpawner ObjectiveSpawner05
     objectiveManager.registerObjectSpawner AXIS
     objectiveManager.registerObjectSpawner ALLIED
     objectiveManager.setRootObjectSpawner 2 ALLIED
     objectiveManager.setRootObjectSpawner 1 AXIS
     ```
  - *(Historical artifact: `ObjectiveSpawners.con` still contains a commented-out `beginrem` block for `TurbineSpawner` (`Turbine01`/`Turbine02`), carried over from DICE's XPack2 Secret Weapons Telemark objective template.)*

### 4.2 `Coral_Sea` — 0-CP Carrier-vs-Carrier Air Battle
`Coral_Sea` strips Conquest down to a pure naval air duel with **zero ControlPoints**:
- **No static soldier spawns**: `Conquest/SoldierSpawnTemplates.con` is completely commented out (`beginrem ... endrem`). Every player spawns aboard their team's aircraft carrier!
- **Custom Double-HP Carriers (`Objects/Hornet/` and `Objects/Hiryu/`)**:
  - Based on stock `Enterprise` and `Shokaku` (`EnterpriseBodyInfo`/`ShokakuBodyInfo`), but upgraded from `600` HP → **`1200` HP** (`hitpoints 1200`, `maxhitpoints 1200`, `material 55`, `criticalDamage 100`, `hpLostWhileCriticalDamage 1.5`).
  - Both set **`ObjectTemplate.dontClearTeamOnExit 1`** so the carrier retains team ownership (and its mobile `SpawnPoint`s + deck aircraft `ObjectSpawner`s) even when nobody sits in the captain's seat.
  - Both are spawned by `carrierSpawner_1` (`Hiryu`) and `carrierSpawner_2` (`Hornet`) with **`ObjectTemplate.nrOfObjectToSpawn 1`** — each team gets **one** carrier for the entire round.
- **Instant Round-End Bleed**: `Conquest.con` sets `Game.setNumberOfTickets 1 100` / `2 100` and **`Game.setTicketLostPerMin 1 1000` / `2 1000`**. The moment a team's carrier sinks, that team has zero active spawn points, triggering the `1000`/min bleed and ending the round in ~6 seconds.
- *(Historical artifact: `Coral_Sea` retains commented `Texture/ItalyBritts`, `AnimatedItFlag`, and unused `M3Grant`/`M11-39`/`M3GMC`/`SturmGeschutz` spawner entries from DICE's Road to Rome development tree.)*

### 4.3 `Liberation_of_Caen` — Self-Bleeding Sky Paratrooper PCO & Custom Normandy Assets
Released late in BF1942's lifecycle (v1.6), `Liberation_of_Caen` showcases several clever workarounds and unique assets (`Objects/objects.con`):
- **`ParaTrooperSpawnObject` — Conditional CP-Linked Airborne Drop Zone**:
  - Problem: Standard `SpawnPoint`s placed directly in `SoldierSpawns.con` can be bound to a `ControlPoint` via `spawnGroupId`, or an `ObjectSpawner` can spawn a vehicle only for one team (`setObjectTemplate 2 ...`, leaving Team 1 empty). Here, DICE wanted an **Allies-only airborne paratrooper spawn** hovering at `Y = 125m` (`1200.3/125/1260.06`) controlled by ControlPoint `OSId 2`—and they needed it to **disappear automatically** if Axis captured the flag!
  - Solution:
    1. `ParatrooperSpawnObject` is an invisible, stationary `PlayerControlObject` (`hasMobilePhysics 0`, blank minimap icon `minimap_icon_blank_16x16.dds`, no mesh) carrying 6 child `SpawnPoint`s (`ParaTrooperSpawn_1`..`6`) staggered at `Y = +20.3m` to `+35.7m` above the PCO (`~145–160m` total altitude), all in `group 7` (`groupTeam 2`) with **`ObjectTemplate.setSpawnAsParaTroper 1`**.
    2. **The Self-Bleed Heartbeat Trick**: It has `hitpoints 19`, `maxhitpoints 19`, **`criticalDamage 20`**, and `hpLostWhileCriticalDamage 2`. Because `19 < 20`, it begins losing `2` HP/sec the instant it spawns and self-destructs after **~9.5 seconds**!
    3. `ParatroopSpawner` (`Object.setOSId 2`, `setObjectTemplate 2 ParatrooperSpawnObject`, Team 1 blank) has **`MinSpawnDelay 0`, `MaxSpawnDelay 0`**. While Allies hold `OSId 2`, the spawner immediately replaces the expired PCO every 9.5 seconds (keeping the drop zone continuously live). The moment Axis captures `OSId 2`, the spawner stops replacing it and the existing sky PCO bleeds out and vanishes within ≤9.5 seconds!
  - *(Historical artifact: lines 220–421 of `ParaTrooperSpawnObject/Objects.con` still contain unused `Sexton` artillery tank wheel/track definitions from whichever file DICE copied as a starting template.)*
- **Other Level-Local Objects**:
  - **`CDNRaft`**: Lightweight inflatable river-crossing assault raft (`25` HP, `mass 5000`, `timetoliveafterdeath 0`, four corner `CDNRaft_Floater` physics floaters).
  - **`PAK40`**: Stationary German anti-tank gun (`50` HP, `material 45`, `timetoliveafterdeath 0`, `aiTemplate Pak40`).
  - **`Pegasus_Bridge_M1`**: Custom landmark bridge static mesh with climbable `c_CGLadders` collision.
  - **`Plane_Wrecks` & `Tombstones`**: Normandy environmental props.
  - **Canadian Faction**: First and only vanilla map using `CanadianSoldier`, `Canadian_Scout`..`Engineer`, and `textureManager.alternativePath Texture/Canadian`.

---

## 5. Practical Takeaways for Level Modders

1. **Always check `areaValue` totals in `ControlPointTemplates.con`**: A team bleeds only when the enemy controls `areaValue ≥ 100`. Uncapturable main bases use `areaValue 0` so holding only contested flags triggers bleed.
2. **Use `setOSId` consistently**: Linking an `Object.create <Spawner>` in `ObjectSpawns.con` via `Object.setOSId <N>` to a `ControlPoint`'s `ObjectTemplate.objectSpawnerId <N>` makes vehicles switch sides automatically on capture.
3. **Never put `ControlPoints.con` outside `if v_arg1 == host`**, and keep `ObjectSpawns.con` readable by clients (without `if v_arg1 == host`) if you rely on `PreCache.con` / client precaching.
4. **Watch cross-level dependencies**: Because `Battle_of_Britain`, `Coral_Sea`, and `Liberation_of_Caen` define level-local objects (`Ju88A`, `PAK40`, `Hornet`, etc.), referencing those templates from another level creates a hidden cross-level dependency unless you copy the object folder into your own map or mod `Objects.rfa`.
5. **Leverage `textureManager.alternativePath` and `cullRadius.con`**: Rather than duplicating stock vehicles/buildings just to reskin or extend draw distance, stack a level-local `alternativePath` in `Init.con` and override `cullRadiusScale` via `ObjectTemplate.active` in `cullRadius.con`.

---

## 6. Battlecraft 1942 Editor Integration (`.cfg` & `.lst`)

Custom mods can register their archives, factions, skies, and placeable objects inside **Battlecraft 1942** using two plain-text configuration files (verified against `BFHeroes`'s `bfheroes.cfg` + `bfheroes.lst`):

### 6.1 `<mod>.cfg` — Mod Mounts & New-Level Defaults
- **`[Editor Paths]`:** Sets `GamePath`, `ModsPath=Mods\<mod>\`, base `bf1942` fallback paths (`ObjectsPath`, `StandardMeshPath`, `TreeMeshPath`, `TexturePath`), `ObjectsList=<mod>.lst`, and repeatable **`OpenMODArchive=Mods\<mod>\Archives\<Archive>.rfa`** entries (`Objects.rfa`, `StandardMesh.rfa`, `texture.rfa`, `treeMesh.rfa`).
- **`[Defaults]`:** Default parameters written into a new map's `Init.con` and `Init/Terrain.con` (`LevelName`, `MaterialSize`, `WorldSize`, `HeightScale`, `TexOffsetX/Y`, `WaterLevel`, `AlternativePath`, `ShadowColor`, `renderer.*` fog/ambient/diffuse/specular colors, and `water.*` scrolling/color/alpha depth).
- **`[Theatres]` & `[GameModes]`:** New-map wizard options (`Coop`, `Conquest`, `TDM`, `CTF`).
- **`[Skies]`:** 3-line presets mapping directly to `Init/SkyAndSun.con` (`Sky.changeOfsSkyHeight`, `sky.setRotAngle`, `sky.sunLightDirectionVec`):
  ```ini
  Sky=SkyDome
  SkyMesh=Skydome_m1
  SkyDefaults=<HeightOffset>/<RotAngle>/<SunDirX>/<SunDirY>/<SunDirZ>
  ```
- **`[Teams]`:** 7-line faction presets mapping to `Init.con` (`game.setTeamSkin`, `game.setKit 1/2 0..4`) and CTF flag bases:
  ```ini
  Team=<FactionName>/<FlagTemplate>/<SoldierTemplate>
  TeamBase=<CTFFlagBaseTemplate>
  TeamKit=<Kit0>
  ... (5 kits total)
  ```
- Terminated by `[END]`.

### 6.2 `<mod>.lst` — Placeable Object Palette
- Organized into editor categories (`[BUILDINGS]`, `[LADDERS]`, `[PROPS]`, `[SYSTEMS]`, `[VEGETATION]`, `[UNDERGROWTH]`, `[VEHICLES]`, `[EFFECTS]`, `[FLAGS]`, `[AMBIENTS]`).
- Each line binds an **`ObjectTemplate` name** to the **3D viewport preview mesh wrapper** Battlecraft renders when placing `Object.create <TemplateName>`:
  - `<Template>=StandardMesh(<MeshStem>)`
  - `<Template>=AnimatedMesh(<MeshStem>)`
  - `<Template>=TreeMesh(<MeshStem>)`
  - `<Template>=StandardMesh()` *(empty parentheses for meshless `AreaObject` sound emitters)*

### 6.3 Exact Files Generated by `bc42.exe` & Known Boilerplate Quirks
Verified directly against `Battlecraft 1942/bc42.exe`:
- **Scripts generated/edited:** `Init.con`, `Init/SkyAndSun.con`, `Init/Terrain.con`, `StaticObjects.con`, `Menu/Init.con`, `Watershader.rs`, root & `GameTypes/` mode scripts (`Conquest`, `Coop`, `Ctf`, `tdm`, `SinglePlayerAllied`, `SinglePlayerAxis`) + per-mode `ControlPoints*`, `ObjectSpawns*`, `SoldierSpawns*`, `spawnPointManagerSettings.con`, plus `Settings/maplist.con`.
- **Binary & lightmap files generated:** `heightmap.raw`, `materialmap.raw`, `Textures/LightmapShadowBits.lsb`, `Palette.pal`, `terrainPalette.pal`, `lmList.dat`, `loadcounter.dat`, `index.dat`, and temporary `objectsLightmap.con` / `terrainLightmap.con` (`raytracer.light.direction`, executed via `BF1942_r.exe`).
- **Per-instance static overrides:** Battlecraft supports per-placement `Object.geometry.color R/G/B` and `Object.geometry.scale X/Y/Z` in `StaticObjects.con`, and writes the fixed magic checksum `game.setLevelCheck 2242588848` into `Init.con`.
- **Hardcoded boilerplate quirks:**
  - Unconditionally emits **`run ai`** inside `Conquest.con`, `GameTypes/Conquest.con`, and `tdm.con` even on MP-only maps with no `AI.con` (harmlessly ignored by BF1942 in human-only modes; bots only run in `Coop.con` and `SinglePlayer*.con`).
  - Unconditionally emits **`run Sounds/Environment`** inside `Init.con` even though `bc42.exe` never creates a `Sounds/Environment.con` file.
  - **Official Battlecraft typo bug:** `bc42.exe` writes `ObjectTemplate.onlyTakableByTeam` (missing `e`) into `ControlPointTemplates.con`, which `BF1942_r.exe` rejects — the real engine command is **`ObjectTemplate.onlyTakeableByTeam`** (with an `e`).
  - When lightmapping a custom mod, Battlecraft temporarily appends a path line into `Mods\bf1942\init.con` marked `rem Battlecraft 1942 added this command in order to generate lightmaps for this MOD`.
