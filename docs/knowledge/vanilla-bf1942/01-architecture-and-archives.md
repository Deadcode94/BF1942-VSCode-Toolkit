# Vanilla Battlefield 1942 — Architecture, Archives & Boot Sequence

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted from stock `Mods/bf1942/` (v1.61) archives and verified against retail `BF1942.exe` VFS load order.

Ground-truth structural reference extracted directly from the stock `Mods/bf1942/` installation (patch `1.61`), keeping official DICE assets distinct from community maps and mods.

---

## 1. Directory & Loose-File Layout (`Mods/bf1942/`)

Outside `Archives/`, vanilla `bf1942` holds mod metadata, localization, music, binary mod entry, and player/server config:

| Path | Role |
| --- | --- |
| `Init.con` | Mod entry metadata (`game.CustomGameName`, `game.addModPath Mods/BF1942/`, `game.setCustomGameVersion`, `Game.set*MusicFilename`). |
| `Mod.dll` | Native mod DLL (stock engine entry). |
| `lexiconAll.dat` | Binary localization string table (UI text, map briefings, kill/weapon/kit display names). |
| `contentCrc32.con` | Content integrity checksums for multiplayer pure-server validation. |
| `Movies/`, `Music/*.bik` | Bink intro/background video and menu/load/win/lose/briefing music tracks. |
| `Settings/` | Default & per-profile controls (`Air.con`, `Land.con`, `Infantry.con`, `Common.con`), video/sound presets, `ServerSettings.con`, `AdminSettings.con`, `AliasedCommands.con`, `maplist.con`. |
| `Archives/` | Packed `.rfa` Virtual File System (VFS) layers (15 base archives + level archives). |

> **Important:** Unpacked dev level folders should live **outside** `Mods/bf1942/` — placing loose unpacked folders inside the game install can conflict with BF1942's archive loader.

---

## 2. Base `.rfa` Archive Map (15 Archives)

BF1942 splits core game data into **14 root archives** under `Mods/bf1942/Archives/` plus **1 core game-rules archive** one directory deeper at `Mods/bf1942/Archives/bf1942/Game.rfa`:

| Archive | Files | Dominant Contents | Role |
| --- | ---: | --- | --- |
| `bf1942/Game.rfa` | 70 | `.con` (67), `.ssc` (3) | **Game rules & combat math**: boot scripts, `MaterialManager` damage/collision matrices, scoring, global vehicle spawn groups, campaign list, default AI strategies & bot names. |
| `Objects.rfa` | 2,788 | `.con` (1,751), `.ssc` (981), `.rs` (54), `.inc` (2) | All reusable object, vehicle, weapon, soldier, kit, effect, building, prop, and vegetation templates + their sound scripts. |
| `standardMesh.rfa` | 2,582 | `.rs` (1,297), `.sm` (1,285) | Static, vehicle, weapon, and soldier 3D meshes + paired `.rs` material shaders. |
| `StandardMesh_001.rfa` | 450 | `.sm` (229), `.rs` (221) | Patch layer overriding 130 base meshes/materials (e.g., updated 1P soldier bodies/hands) and adding patch assets. |
| `treeMesh.rfa` | 209 | `.tm` (111), `.dds` (98) | Specialized foliage/tree meshes and bark/leaf textures. |
| `texture.rfa` | 1,605 | `.dds` (1,557), `.tga` (48) | Diffuse/alpha/detail textures referenced by `.rs` shaders and particles. |
| `texture_001.rfa` | 99 | `.dds` (91), `.tga` (8) | Patch layer overriding 3 base textures (`kits_shade_h`, `mg42_r`, `mp44_r`) and adding patch textures. |
| `sound.rfa` | 3,620 | `.wav` (3,618) | Audio samples organized by sample-rate tier (`11kHz/`, `22kHz/`, `44kHz/`) and language. |
| `sound_001.rfa` | 660 | `.wav` (660) | Patch layer overriding 51 base `.wav` samples and adding patch audio. |
| `animations.rfa` | 1,334 | `.baf` (1,154), `.skn` (88), `.ske` (64), `.con` (25), `.inc` (3) | 1P/3P skeletal rigs, skin weights, animation clips, and **animation state-machine scripts** (`AnimationStates*.con`, `copyToAllWeapons.inc`). |
| `menu.rfa` | 618 | `.dds` (507), extensionless (91), `.tga` (16), `.ssc` (4) | 91 Menu Meme UI layout definitions (extensionless), HUD/minimap/kit/vehicle icons, and menu/radio `.ssc` sound scripts. |
| `ai.rfa` | 18 | `.con` (18) | Generic AI initialization (`GenericInit.con`, `Behaviours.con`, `GenericPathFinding.con`, test/spawn helpers). |
| `aiMeshes.rfa` | 180 | `.sm` (90), `.rs` (90) | Simplified collision/pathing meshes used exclusively by bots. |
| `Font.rfa` | 84 | `.tga` (42), `.dif` (40), `.font` (2) | Bitmap font atlases and glyph metrics. |
| `shaders.rfa` | 12 | `.vso` (10), `.vs` (1), `.pso` (1) | Compiled Direct3D 8 vertex/pixel shaders (skinning, sprites, flares, tree billboards). |

### Patch Stacking Order (`_00x.rfa`)
- Base archive loads first, followed by ascending numeric suffixes (`_000.rfa`, `_001.rfa`, `_003.rfa`, ...).
- Identical internal VFS paths perform **file-level replacement** (the highest patch number wins completely for that file).

---

## 3. Boot Sequence & Global Game Rules (`bf1942/Game.rfa`)

Retail `BF1942.exe` (`[EXE]`) directly loads **14 hardcoded root entry files** under `Bf1942/Game/` — everything else in `Game.rfa` is reached via `run`/`include` chains from these masters:

- **`Startup.con`** *(and **`StartupFrench.con`**)*: Plays intro Bink movies (`ea.bik`, `Dice.bik`, `Intro.bik`, `legal.bik`).
- **`Init.con`:** Sets `Console.setAccess c_fullAccess`, `run`s `Init/Menu` (HUD crosshair size, sonar speed, chat/radio RGB colors, player hit flash) and `GlobalSpawnGroups`, and defines victory thresholds (`game.setMinorVictory 0.40`, `game.setMajorVictory 0.80`).
- **`GlobalSpawnGroups.con`:** Reserves global spawn group IDs **`64`–`83`** for mobile vehicle/ship spawn points (`Yamato`, `PrinceOW`, `Fletcher`, `Hatsuzuki`, `Enterprise`, `Shokaku`, `Sub7C`, `Gato` — including `spawnPointManager.onlyForHuman 1` on carrier driver slots) so they never collide with per-map control point spawn groups (`1`–`63`).
- **`ScoreManagerSettings.con` / `ScoreManagerSettingsCTF.con` / `ScoreManagerSettingsTDM.con`:** Scoring weights per mode:
  - Conquest (`ScoreManagerSettings.con`): `kill 1`, `capture 10`, `attack 2`, `defence 5`, `TK -2`
  - CTF (`ScoreManagerSettingsCTF.con`): `kill 1`, `capture 10`, `defence 3`, `TK -2`
  - TDM (`ScoreManagerSettingsTDM.con`): `kill 1`, `TK -2`
- **`MaterialManagerSettings.con` (4,574 lines):** Master entry point for the material/damage system; `run`s `materialManagerdefine.con` plus:
  - `damage_system/*.con` (39 files) — per-weapon damage multipliers (`damageMod`) and impact effects (`setEffectTemplate`) against every target armor group.
  - `collision_Armor/*.con` (7 files: `HeavyArmor`, `LightArmor`, `NoArmor`, `ObjectiveArmor`, `PlaneArmor`, `PTRaftArmor`, `RaftArmor`) — vehicle/object impact damage rules.
- **`CampaignMapList.con`:** Defines the 16-map singleplayer campaign sequence.
- **`AIBehaviours.con` & `AIDefault.con`:** Engine AI entry scripts (`AIDefault.con` `run`s `AI/Conditions.con`, `AI/Prerequisites.con`, `AI/Strategies.con`, `ai/radio.con`); `common/*Names.con` holds the 5 faction bot-name rosters (`American`, `British`, `German`, `Japanese`, `Russian`).
- **Global gameplay audio:** `CTF.ssc`, `GamePlay.ssc`, `Heartbeats.ssc`.

---

## 4. `Objects.rfa` Inventory & Class Taxonomy

### Folder Breakdown (2,788 Files)
| Category | Files | Highlights |
| --- | ---: | --- |
| `Objects/Vehicles/` | 997 | **24 Land** (jeeps, halftracks, APCs, tanks, SPGs, AA, DefGun), **14 Air** (fighters, dive/torpedo/heavy bombers), **17 Sea** (carriers, battleships, destroyers, subs, landing craft, PT boats) + `Common` |
| `Objects/Buildings/` | 396 | Theater-grouped structures (`Africa`, `Common`, `Europe`, `Pacific`, `Russia`, bridges, bunkers, factories, hangars) |
| `Objects/Effects/` | 389 | Explosions, muzzle flashes, smoke, damage/fire states, ricochets, water splashes, gibs |
| `Objects/MOVE_FILES/` | 357 | 163 props, furniture, barrels, crates, signs, wrecks, and destructible/debris pieces |
| `Objects/Vegetation/` | 229 | Trees, palms, bushes, grass linked to `TreeMesh` geometries |
| `Objects/HandWeapons/` | 163 | 28 infantry weapons & tools (rifles, SMGs, LMGs, AT launchers, grenades, mines, `ExpPack`, `Detonator`, `Binoculars`, `MedPack`, `RepairPack`, knives) |
| `Objects/Items/` | 89 | `BaseKit`, `Flag`, and 7 faction kit packs (`BritKit`, `CanadianKit`, `GerKit`, `GerKitDesert`, `JapKit`, `RussKit`, `USKit`, `USMarineKit`) |
| `Objects/Soldiers/` | 89 | 8 faction soldiers (`BFSoldier` + head/body LODs + `Common`) |
| `Objects/Stationary_Weapons/` | 68 | 10 MG variants (`Browning`, `MG42` — stationary, coaxial, air, unlimited) |
| `Objects/Common/` | 11 | Shared tripod geometry + shared sound scripts (`Projectile.ssc`, `BazookaProjectile.ssc`, `ShellBounce.ssc`, `SupplyDepot.ssc`, `mgdist.ssc`) |

### Verified Engine Class Usage in Vanilla `Objects.rfa`
- **33 `ObjectTemplate` types used** (most common: `SimpleObject` 889, `Emitter` 366, `SpriteParticle` 244, `EffectBundle` 215, `RotationalBundle` 199, `Bundle` 193, `LodObject` 176, `Spring` 166, `Wing` 145, `PlayerControlObject` 122, `AnimatedBundle` 117, `Camera` 90, `Particle` 80, `Projectile` 73, `FireArms` 73, `EntryPoint` 69, `KitPart` 66, `SeatObject` 66, `Engine` 54, `Kit` 45, `LandingGear` 39, `HandFireArms` 28, `FloatingBundle` 22, `SpawnPoint` 20, `SupplyDepot` 17, `ObjectSpawner` 12, `FlagBase` 8, `BFSoldier` 8, `Flag` 6, `FireArmsBundle` 3, `FreeCamera` 2, `Obstacle` 2, `SonarObject` 2).
- **All 6 `EngineType`s:** `c_ETPlane` (16), `c_ETShip` (14), `c_ETTank` (13), `c_ETCar` (8), `c_ETTorpedo` (2), `c_ETRocket` (1).
- **4 `GeometryTemplate` types:** `StandardMesh` (1,274), `AnimatedMesh` (114), `TreeMesh` (112), `SkeletonCollisionMesh` (1).
- **4 `LodSelectorTemplate` types:** `DistCompareSelector2` (49), `DistanceSelector` (46), `DistCompareSelector` (40), `CompareSelector` (13).
- **7 `aiTemplatePlugIn` types:** `Cover` (140), `Physical` (138), `Unit` (106), `ControlInfo` (78), `Armament` (63), `Mobile` (40), `ControlInfo3d` (13).

---

## 5. Official DICE Vanilla Levels (21 Stock Maps)

Vanilla BF1942 (through patch 1.61) includes **21 official maps** under `Mods/bf1942/Archives/bf1942/levels/`:

### 16 Launch Campaign Maps (3-Layer Stacks: `<Map>.rfa` + `_000.rfa` + `_003.rfa`)
`Battleaxe`, `Gazala`, `Wake`, `Kursk`, `Tobruk`, `Midway`, `Stalingrad`, `El_Alamein`, `Guadalcanal`, `Kharkov`, `Omaha_Beach`, `Bocage`, `Market_Garden`, `Battle_of_the_Bulge`, `Berlin`, `Iwo_Jima`.
- All 16 support `Conquest`, `Coop`, `CTF`, `SinglePlayerAllied`/`Axis`, `AI.con`, `PreCache.con`, and `Watershader.rs` (most also include `TDM` and `cullRadius.con`).
- Zero map-embedded custom `Objects/` — everything comes from base `Objects.rfa`.
- Official `_000.rfa` / `_003.rfa` patches most commonly update `Menu/Init.con`, `Init.con`, `Conquest.con`, `Conquest/ObjectSpawns.con`, `Conquest/ControlPoints.con`, and `AI/` scripts.

### 5 Post-Launch / Patch Maps (DICE's Map-Embedded Modding Examples)
| Map | Archives | Modes | Embedded Custom Objects | Notable Features |
| --- | --- | --- | --- | --- |
| `Aberdeen` | `.rfa`, `_003.rfa` | Conquest | None | Large armor-only map; `PreCache.con` + `cullRadius.con` |
| `Battle_of_Britain` | `.rfa` | Conquest, Coop, **ObjectiveMode**, SP | 14 folders (`Ju88A`, 4 radar towers, factories, `Willy` override, `Allies_Spawn_Groups`, `CoastBridge`, `Radar_AA`) | **Only vanilla `ObjectiveMode` map** (`ObjectiveSpawnerTemplates`, destroyable targets) |
| `Coral_Sea` | `.rfa`, `_003.rfa` | Conquest | `Hiryu`, `Hornet` | Carrier-focused air battle with custom carrier variants |
| `Invasion_of_the_Philippines` | `.rfa` | Conquest | None | Patch 1.6 naval/island Conquest |
| `Liberation_of_Caen` | `.rfa` | Conquest | 6 folders (`Pegasus_Bridge_M1`, `PAK40`, `CDNRaft`, `ParaTrooperSpawnObject`, `Plane_Wrecks`, `Tombstones`) | Patch 1.6 map showcasing DICE custom bridge, AT gun, and paratrooper spawn object |
