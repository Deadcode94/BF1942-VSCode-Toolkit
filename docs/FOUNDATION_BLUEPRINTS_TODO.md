# Foundational Modding & Mapping Blueprints — TODO

> **Purpose:** Complete inventory of everyday **Battlefield 1942 (Refractor 1)** modding and mapping tasks needed as a reliable foundation before building advanced recipes or running Phase 4 LLM evaluations.
>
> **Authoring Standard (Every Blueprint Must Meet All 4):**
> 1. **Extracted from real working `.rfa`s** (vanilla `bf1942`, `XPack1`/`XPack2`, or clean community mods) and cross-checked against official MDT tutorials — never invented from memory.
> 2. **Explicit `.con`-vs-binary asset contract** — clearly separates what can be authored purely in `.con`/`.ssc`/`.rs` text vs. what requires binary assets (`.sm`, `.dds`, `.raw`, `.wav`, `.ske`, `.baf`, `.bik`).
> 3. **Deterministically verified** with [bf42_doc.py](../Scripts/tools/bf42_doc.py) (`BF1942_r.exe` type matrices, zero DICE vanilla typos/obsolete leftovers) and [bf42_tool.py](../Scripts/tools/bf42_tool.py) (zero missing templates, zero BF2 contamination).
> 4. **Runtime-checkable in `BF1942_r.exe`** (via a minimal mod or `_999.rfa` patch layer) for trimmed skeletons where load order or engine assertions could break silently.

---

## 1. Mod Setup, Overrides, UI & Packaging

> **Completed Blueprint:** [01-mod-setup-overrides-and-debug-loop.md](./knowledge/blueprints/01-mod-setup-overrides-and-debug-loop.md)

- [x] **01. Minimal Standalone Mod Skeleton** (`.con`)
  - `Mods/<MyMod>/Init.con` (`game.setCustomGameName`, `game.addModPath` cascade over `bf1942`, `game.customGameFlushArchives 0`), folder layout, optional `Mod.dll`, `Settings/`, `serverInfo.dds`.
  - Blueprint: [01-mod-setup-overrides-and-debug-loop.md](./knowledge/blueprints/01-mod-setup-overrides-and-debug-loop.md#01--minimal-standalone-mod-skeleton) · Reference: [01-architecture-and-archives.md](./knowledge/vanilla-bf1942/01-architecture-and-archives.md)
- [x] **02. Clean Vanilla Asset Override & Patch Layering** (`.con` + `.rfa`)
  - Overriding a single vanilla `.con` / `.ssc` / `.rs` via mod cascade or `_001`/`_999.rfa` patch archive without duplicating whole base archives or breaking MP compatibility.
  - Blueprint: [01-mod-setup-overrides-and-debug-loop.md](./knowledge/blueprints/01-mod-setup-overrides-and-debug-loop.md#02--clean-vanilla-asset-override--_001_999-patch-layering) · Reference: [01-architecture-and-archives.md](./knowledge/vanilla-bf1942/01-architecture-and-archives.md), [12-binary-formats-and-asset-pipeline.md](./knowledge/vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)
- [x] **03. Localization, HUD & Menu Icons** (`.dat` / `.con` + `.dds`)
  - Adding `lexiconAll.dat` strings (with byte-exact 36-byte column-pool trailer), HUD crosshairs, minimap, loading screen, and vehicle/kit icons.
  - Blueprint: [01-mod-setup-overrides-and-debug-loop.md](./knowledge/blueprints/01-mod-setup-overrides-and-debug-loop.md#03--localization-hud--menu-icons) · Reference: [09-ui-fonts-and-localization.md](./knowledge/vanilla-bf1942/09-ui-fonts-and-localization.md)
- [x] **04. Fast Pack, Test & `BF1942_r.exe` Debug Loop** (CLI / `.rfa`)
  - Packing small delta `.rfa`s (`bf1942_r +makeArchive`), launching `BF1942_r.exe +game <Mod> +level <Map> +restart 1 +hostServer 1`, capturing `Logs/`, `+getContentCRC 1`, Linux case-sensitivity checks, and `bf42_tool.py` pre-flight validation.
  - Blueprint: [01-mod-setup-overrides-and-debug-loop.md](./knowledge/blueprints/01-mod-setup-overrides-and-debug-loop.md#04--fast-pack-test--bf1942_rexe-debug-loop) · Reference: [11-engine-limits-and-debugging.md](./knowledge/vanilla-bf1942/11-engine-limits-and-debugging.md)

---

## 2. Infantry, Kits & Weapons

> **Completed Blueprint:** [02-weapons-animations-damage-and-kits.md](./knowledge/blueprints/02-weapons-animations-damage-and-kits.md)

- [x] **05. Clone or Create a HandWeapon + Projectile** (`.con`, optional `.sm`/`.rs`)
  - `HandFireArms` + `Projectile`, fire rate, mag/reload, recoil & deviation (`setFireDev`, `setMiscDev`, `setMinDev`), velocity/gravity/TTL, zoom/scope, fire sound & muzzle flash hooks.
  - Blueprint: [02-weapons-animations-damage-and-kits.md](./knowledge/blueprints/02-weapons-animations-damage-and-kits.md#05--clone-or-create-a-handweapon--projectile) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md)
- [x] **06. Wire a Weapon to Vanilla 1P/3P Animations** (`.con`, optional `.ske`/`.baf`)
  - Reusing existing vanilla `AnimationStateMachine` bindings (`copyState` via `multiShotWeaponsMod.inc` / `singleShotWeaponsMod.inc`), reload/fire animation timings, and bone hooks without authoring custom `.baf` animations.
  - Blueprint: [02-weapons-animations-damage-and-kits.md](./knowledge/blueprints/02-weapons-animations-damage-and-kits.md#06--wire-a-weapon-to-vanilla-1p3p-animations-zero-baf-files) · Reference: [06-animations.md](./knowledge/vanilla-bf1942/06-animations.md)
- [x] **07. Configure Weapon Damage & Armor Penetration** (`.con`)
  - `MaterialManager` `attGroup` vs `defGroup` multipliers, directional armor, splash damage (`damageType 1` + `material2` + `radius` + `ForceOnExplosion`), and impact FX (`setEffectTemplate`).
  - Blueprint: [02-weapons-animations-damage-and-kits.md](./knowledge/blueprints/02-weapons-animations-damage-and-kits.md#07--configure-weapon-damage-armor-penetration--impact-fx) · Reference: [03-materials-and-damage.md](./knowledge/vanilla-bf1942/03-materials-and-damage.md), [03-material-damage-matrix.csv](./knowledge/vanilla-bf1942/03-material-damage-matrix.csv)
- [x] **08. Create or Edit a Kit & Soldier Loadout** (`.con`)
  - `Kit` + `KitPart` + `itemIndex 1..5`, ammo pools, drop-on-death geometry, optional `ActiveKitPart` (parachute/jetpack/sprint), and `BFSoldier` tuning.
  - Blueprint: [02-weapons-animations-damage-and-kits.md](./knowledge/blueprints/02-weapons-animations-damage-and-kits.md#08--create-or-edit-a-kit-activekitpart--bfsoldier-loadout) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md)

---

## 3. Vehicles & Emplacements

> **Completed Blueprint:** [03-vehicles-and-emplacements.md](./knowledge/blueprints/03-vehicles-and-emplacements.md)

- [x] **09. Clone or Build a Land Vehicle (Wheeled & Tracked)** (`.con`, optional `.sm`)
  - `PlayerControlObject`, `Engine` (`c_ETCar` / `c_ETTank`), `Spring` wheels/treads (`c_PGFEngineGrip`, `c_PGFRollGrip`, `c_PGFEngineDummyGrip`), `centerOfMassOffset`, `EntryPoint`, `Camera`, `SeatObject`, armor & wreck `LodObject`, and the `>4` networked tread-wheel crash rule.
  - Blueprint: [03-vehicles-and-emplacements.md](./knowledge/blueprints/03-vehicles-and-emplacements.md#09--clone-or-build-a-land-vehicle-wheeled--tracked) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md)
- [x] **10. Build a Vehicle Turret, Mounted Weapon & Multi-Crew Seats** (`.con`)
  - `RotationalBundle` yaw/pitch limits, primary + coax `FireArms` (`c_PIAltFire`), child PCO gunner/passenger positions, `addPcoPosId`, `setAsynchronyFire`, and dedicated `NetworkableInfo`.
  - Blueprint: [03-vehicles-and-emplacements.md](./knowledge/blueprints/03-vehicles-and-emplacements.md#10--vehicle-turret-mounted-weapon--multi-crew-seats) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md), [10-networking-and-multiplayer.md](./knowledge/vanilla-bf1942/10-networking-and-multiplayer.md)
- [x] **11. Clone or Build an Aircraft** (`.con`, optional `.sm`)
  - `c_ETPlane` engine, `Wing` lift/flaps/ailerons/rudder/elevator, `LandingGear`, bombs/rockets/MGs, stall and drag balance.
  - Blueprint: [03-vehicles-and-emplacements.md](./knowledge/blueprints/03-vehicles-and-emplacements.md#11--clone-or-build-an-aircraft-c_etplane-wing--landinggear) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md)
- [x] **12. Clone or Build a Ship / Boat / Amphibious Craft** (`.con`, optional `.sm`)
  - `FloatingBundle` (`setHullHeight`, `setFloatMinLift`/`MaxLift`), `c_ETShip` propeller, rudder `Wing`, amphibious combination, and mobile `SpawnPoint` + global spawn group wiring (`64`–`83`).
  - Blueprint: [03-vehicles-and-emplacements.md](./knowledge/blueprints/03-vehicles-and-emplacements.md#12--clone-or-build-a-ship-boat-or-amphibious-craft) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md)
- [x] **13. Create a Stationary Emplacement** (`.con`)
  - Fixed PCO (without `hasMobilePhysics 1`), traverse/elevation `RotationalBundle`, gun shield collision, gunner entry/exit, and wreck LOD.
  - Blueprint: [03-vehicles-and-emplacements.md](./knowledge/blueprints/03-vehicles-and-emplacements.md#13--create-a-stationary-emplacement-flak38--defgun-pattern) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md)

---

## 4. Static Props, Effects, Sound & Shaders

> **Completed Blueprint:** [04-props-effects-sound-and-shaders.md](./knowledge/blueprints/04-props-effects-sound-and-shaders.md)

- [x] **14. Add a StaticObject, Building or Destructible Prop** (`.con` + `.sm`/`.rs`/`.dds`)
  - `Objects.con` + `Geometries.con`, static `SimpleObject` vs. destructible PCO wreck vs. `Obstacle` / `SupplyDepot` (ammo/repair crates), plus `.sm` `Col0`/`Col1` material ID rules.
  - Blueprint: [04-props-effects-sound-and-shaders.md](./knowledge/blueprints/04-props-effects-sound-and-shaders.md#14--staticobject-building-destructible-prop-obstacle--supplydepot) · Reference: [02-objects-and-archetypes.md](./knowledge/vanilla-bf1942/02-objects-and-archetypes.md), [12-binary-formats-and-asset-pipeline.md](./knowledge/vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)
- [x] **15. Create or Edit Particle Effects** (`.con`, optional `.dds`)
  - `EffectBundle` + `Emitter` + `SpriteParticle`/`Particle`, `CRD_*` distributions, `*OverTime` curves, blend modes, and `addWorkOnMaterial` terrain impacts.
  - Blueprint: [04-props-effects-sound-and-shaders.md](./knowledge/blueprints/04-props-effects-sound-and-shaders.md#15--create-or-edit-particle-effects-effectbundle--emitter--spriteparticle--particle) · Reference: [13-effects-and-particles.md](./knowledge/vanilla-bf1942/13-effects-and-particles.md)
- [x] **16. Create or Edit SoundScripts & Music** (`.ssc` + `.wav`/`.bik`)
  - Weapon fire/reload `.ssc`, vehicle engine RPM pitch/volume envelopes, `#templateLevel` tiers, ambient map sound emitters (`AreaObject`), `.wav` format rules, and `.bik` menu/loading music.
  - Blueprint: [04-props-effects-sound-and-shaders.md](./knowledge/blueprints/04-props-effects-sound-and-shaders.md#16--soundscripts-ssc-ambient-map-audio--music-bik) · Reference: [07-sound-and-music.md](./knowledge/vanilla-bf1942/07-sound-and-music.md)
- [x] **17. Author or Edit Shaders & Textures** (`.rs` + `.dds`)
  - Diffuse, alpha-test (foliage/fences), additive/transparent (glass/particles), envmap/gloss, animated `.bik` mesh textures, and `.dds` DXT1/3/5 + mipmap rules.
  - Blueprint: [04-props-effects-sound-and-shaders.md](./knowledge/blueprints/04-props-effects-sound-and-shaders.md#17--author-or-edit-shaders-rs--textures-dds) · Reference: [08-shaders-and-materials.md](./knowledge/vanilla-bf1942/08-shaders-and-materials.md)

---

## 5. Level / Map Creation & Game Modes

> **Completed Blueprints:** [05-levels-and-gamemodes.md](./knowledge/blueprints/05-levels-and-gamemodes.md) (`#18`–`#22`) · [06-ai-and-multiplayer-safety.md](./knowledge/blueprints/06-ai-and-multiplayer-safety.md) (`#23`–`#24`)

- [x] **18. Create a Map Skeleton, `Init.con` & Battlecraft `.cfg`/`.lst` Support** (`.con` + `.cfg`/`.lst`)
  - Level folder layout, `Init.con` (`game.setTeamSkin`, `game.setKit`, `game.setActiveCombatArea`, water shader, spawn cameras), `SkyAndSun.con`, `Menu/Init.con`, plus Battlecraft 1942 `<mod>.cfg` / `<mod>.lst` integration and `bc42.exe` quirks.
  - Blueprint: [05-levels-and-gamemodes.md](./knowledge/blueprints/05-levels-and-gamemodes.md#18--map-skeleton-initcon--battlecraft-cfglst-support) · Reference: [04-levels-and-gamemodes.md](./knowledge/vanilla-bf1942/04-levels-and-gamemodes.md)
- [x] **19. Set up Terrain, Heightmap & MaterialMap** (`.con` + `.raw`/`.dds`)
  - `.raw` heightmap/materialmap binary contracts, terrain textures, material IDs `0`–`15`, `createNotInGrid 1`, water level & deep-water damage.
  - Blueprint: [05-levels-and-gamemodes.md](./knowledge/blueprints/05-levels-and-gamemodes.md#19--terrain-heightmap-materialmap--water) · Reference: [03-materials-and-damage.md](./knowledge/vanilla-bf1942/03-materials-and-damage.md), [12-binary-formats-and-asset-pipeline.md](./knowledge/vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)
- [x] **20. Place Static Objects & Ambient World Props** (`.con`)
  - `StaticObjects.con` + `AmbientObjects.con`, `absolutePosition`/`rotation`, foliage scale/color, collision-scale rules, and ambient emitters.
  - Blueprint: [05-levels-and-gamemodes.md](./knowledge/blueprints/05-levels-and-gamemodes.md#20--placing-static-objects--ambient-world-props) · Reference: [04-levels-and-gamemodes.md](./knowledge/vanilla-bf1942/04-levels-and-gamemodes.md)
- [x] **21. Configure Game Modes (`Conquest`, `CTF`, `TDM`, `ObjectiveMode`)** (`.con`)
  - `ControlPoints` + `SoldierSpawns` + `ObjectSpawns` & `setOSId` linking (`unableToChangeTeam`, `onlyTakeableByTeam`); `CTF` `FlagBase`/`Flag`; `TDM`; `ObjectiveMode` (`DestroyTargetObjective`, `TimerObjective`, `ANDCompositeObjective`).
  - Blueprint: [05-levels-and-gamemodes.md](./knowledge/blueprints/05-levels-and-gamemodes.md#21--configuring-game-modes-conquest-ctf-tdm-objectivemode) · Reference: [04-levels-and-gamemodes.md](./knowledge/vanilla-bf1942/04-levels-and-gamemodes.md), [xpack2/02](./knowledge/mods/xpack2/02-weapons-materials-objectives-and-levels.md)
- [x] **22. Embed Map-Specific Custom Objects Safely** (`.con`)
  - Shipping custom vehicles, weapons, or props inside a single level `.rfa` via `Init.con` `run objects/objects` without cross-level state leakage or map-transition crashes.
  - Blueprint: [05-levels-and-gamemodes.md](./knowledge/blueprints/05-levels-and-gamemodes.md#22--embedding-map-specific-custom-objects-safely) · Reference: [04-levels-and-gamemodes.md](./knowledge/vanilla-bf1942/04-levels-and-gamemodes.md), [11-engine-limits-and-debugging.md](./knowledge/vanilla-bf1942/11-engine-limits-and-debugging.md)
- [x] **23. Set up Coop / Singleplayer Bot AI** (`.con` + `.raw`)
  - Host-only `Coop.con` → `run ai`, `AI.con`, `AI/StrategicAreas.con`, `AIPathFinding.con`, `weaponTemplate` & `aiTemplatePlugIn` for custom weapons/vehicles, and pathmap `.raw` contracts.
  - Blueprint: [06-ai-and-multiplayer-safety.md](./knowledge/blueprints/06-ai-and-multiplayer-safety.md#23--setting-up-coop--singleplayer-bot-ai) · Reference: [05-ai-and-pathfinding.md](./knowledge/vanilla-bf1942/05-ai-and-pathfinding.md)

---

## 6. Cross-Cutting Essentials

- [x] **24. Multiplayer & Dedicated Server Safety Checklist** (`.con`)
  - 10-point dedicated-server checklist: `NetworkableInfo`, `PMLinear`/`PMNone`/`c_NIGhostAlways`, `if v_arg1 == host` splits, `ObjectSpawner` vs. `StaticObjects.con`, `>4` tread-wheel crash rule, `timeToLiveAfterDeath 0`, pure-server CRC, and Linux case sensitivity.
  - Blueprint: [06-ai-and-multiplayer-safety.md](./knowledge/blueprints/06-ai-and-multiplayer-safety.md#24--multiplayer--dedicated-server-safety-checklist) · Reference: [10-networking-and-multiplayer.md](./knowledge/vanilla-bf1942/10-networking-and-multiplayer.md), [11-engine-limits-and-debugging.md](./knowledge/vanilla-bf1942/11-engine-limits-and-debugging.md)
