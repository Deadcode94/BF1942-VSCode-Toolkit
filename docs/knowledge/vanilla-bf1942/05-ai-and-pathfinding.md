# Vanilla Battlefield 1942 — AI & Pathfinding

> **Provenance:** `[EXE]` Retail `BF1942.exe` v1.61 command tables (`data/mdt-docs.json`) + `[RFA]` vanilla `Mods/bf1942/` archives (`Game.rfa`, `ai.rfa`, `Objects.rfa`, `aiMeshes.rfa`, and all 21 official level `.rfa`s) + `[MDT]` DICE AI design PDFs (`BasicAI.pdf`, `StrategyAI1.pdf`, `VehicleAI.pdf`, intent cross-checked against retail `[EXE]`).
>
> **Scope:** Deep, binary- and archive-verified reference of Battlefield 1942's bot AI and pathfinding architecture in vanilla `Mods/bf1942/` (v1.61): global behavioural planning (`Game.rfa/Bf1942/Game/AI*`, `ai.rfa`), per-object AI plugins & weapon scoring (`Objects.rfa/*/AI/`), bot name pools (`Game.rfa/common/*Names.con`), per-level Strategic AI (SAI) & multi-resolution A* search maps across all 21 official maps, retail-verified AI command tables, strategy state-machine grammar, and `aiMeshes.rfa`.
>
> **Companion files:**
> - [01-architecture-and-archives.md](./01-architecture-and-archives.md) — Engine boot, `.rfa` layering, and `Objects.rfa` census
> - [02-objects-and-archetypes.md](./02-objects-and-archetypes.md) — Vehicle, weapon, kit, and physics blueprints
> - [03-materials-and-damage.md](./03-materials-and-damage.md) — `MaterialManager` armor/damage formulas and full matrix
> - [04-levels-and-gamemodes.md](./04-levels-and-gamemodes.md) — All 21 official maps, game modes, and custom-object tricks

---

## 1. Three-Tier Host-Only AI Architecture

Battlefield 1942's bot AI is **100% host-simulated** (all level AI scripts run strictly inside `if v_arg1 == host ... endIf`) and operates across three coupled layers:

1. **Global Engine Rules & Behavioural Planner (`Game.rfa/Bf1942/Game/AI*`, `common/*Names.con`, `ai.rfa`)**: Core behaviour table, personalities/utility curves, 18 AI vehicle classes, low-level motor/BAPST interpreters, radio subscriptions, bot name pools, and LOD manager.
2. **Per-Object AI Templates (`Objects.rfa/*/AI/*.con`)**: `aiTemplate`s, 7 `aiTemplatePlugIn` types, acoustic sound spheres, and `weaponTemplate` scoring matrices teaching bots how to drive, fly, sail, aim, heal, repair, and shoot every asset.
3. **Per-Level Strategic AI & Pathfinding (`<Level>/AI.con`, `AIPathFinding.con`, `AI/*.con`, `SinglePlayer/*.con`, `Pathfinding/*.raw`, `aiMeshes.rfa`)**: Map-specific tactical graph (`StrategicAreas`), vehicle groups (`air`/`land`), fuzzy strategy selector (`Conditions` → `Prerequisites` → `Strategies`), and multi-resolution A* navigation grids.

---

## 2. Tier 1 — Global AI Engine & Behavioural Planner (`Game.rfa` & `ai.rfa`)

### 2.1 `Game.rfa/Bf1942/Game/AIdefault.con`
Bootstraps the AI runtime whenever a Coop or SinglePlayer match initializes:
```con
rem **** This line is really important, it forces the AITemplates information to be loaded! ****
game.isAiLevel 1

aiSettings.setNSides 2
run AI/Conditions.con
run AI/Prerequisites.con
run AI/Strategies.con
aiSettings.setMaxNBots 64
aiSettings.createLODManager 200 2
aiSettings.lodEnable 1
run ai/radio.con
game.showAIStats 0
game.autospawnbots 1
```
- **`game.isAiLevel 1`** is required so the engine parses object `AI/` definitions during load.
- **`aiSettings.createLODManager 200 2`** + `lodEnable 1` reduces AI evaluation frequency for distant bots beyond `200m`.

### 2.2 `Game.rfa/Bf1942/Game/AIbehaviours.con` (763 lines)
Defines the entire tactical decision-making engine for all bots:

1. **8 Core Behaviours (`0`–`7`)**:
   `0 Avoid`, `1 MoveTo`, `2 Idle`, `3 Fire`, `4 Scout`, `5 TakeCover`, `6 Change`, `7 Special`.
   - **Hard Engine Crash Invariant** (verbatim DICE warning in `AIbehaviours.con`):
     ```con
     rem * NEVER ALLOW IDLE's urgency to become 0.
     rem * The AI will CRASH in that case.
     ```
2. **Personalities & Inhibition Weight Sets (`createBehaviourModifiers`)**:
   - `UnitWeights`: All 8 behaviours weighted `1.0` (`setBasicBotWeights`).
   - `StandardWeights` (default infantry/vehicle personality for both teams via `setStandardPersonality`): `Fire=7.5`, `TakeCover=2.0`, `Change=1.9`, `MoveTo=1.5`, `Avoid/Special/Scout=1.0`, `Idle=0.1`.
   - `PlaneWeights`: `Fire=1.5`, `MoveTo/Special/Scout=1.0`, `Idle=0.1`, `Avoid=0.0`, `TakeCover=0.0`, `Change=0.0` (aircraft never stop to take cover or bail mid-dogfight).
   - `AvoidInhibit`: Dampens `MoveTo=0.3`, `Special=0.5` while avoiding obstacles.
   - `ChangeInhibit`: Blocks `MoveTo=0.0`, `Special=0.0`, keeps `Idle=0.01` (never `0`!) while switching vehicles/seats.
3. **Utility Curves (`UC*`)**:
   - `aiSettings.createUCConstant UCUnion 1.0`
   - `aiSettings.createUCLinear UCFire -0.22 1.3`
   - `aiSettings.createUCXInverse UCScout 2.5 0.9 1.0 0.5`
4. **3-Layer Execution Stack per AI Vehicle Type**:
   - **Behaviour → Planner binding**: `aiSettings.setVehicleBehaviour <VehicleType> <Behaviour> <BB*> <BBP*> <priority> <arg> <UtilityCurve> <WeightSet>` (e.g., `Tank MoveTo BBMoveTo BBPGotoWaypoint2d 4 0 UCUnion UnitWeights`; `Tank Fire BBFireInfantery BBPFireInfantery 4 0 UCFire UnitWeights`).
   - **Motor Interpreters**: `aiSettings.addInterpreterEntry <VehicleType> <Action>` registers vehicle-specific atomic actions (`TankMoveTo`, `TankTurnTo`, `TankMoveToDirection`, `MouseTurretAimAt`, `MouseTurretLookAt`, `TankResetControls`, `Trigger`, `TriggerContinously`, `Sense`).
   - **BAPST Execution Tree**: `aiSettings.activateDefaultInterpreter <VehicleType> <BAPST*> Full` enables the Behaviour Action Plan Syntax Tree runtime nodes (`BAPSTParallel`, `BAPSTSerial`, `BAPSTPlanEnd`, `BAPSTIf`, `BAPSTWait`, `BAPSTWhile`, `BAPSTWeaponWrapper`, `BAPSTAimingWrapper`, `BAPSTFinishedWrapper`, `BAPSTUpdateVehicle`, `BAPSTChangeWeapon`, `BAPSTNotifyBot`, `BAPSTIdle`).

### 2.3 All 18 AI Vehicle Types (`equipmentType` ↔ `AIbehaviours.con` ID Table)
The `aiTemplatePlugIn.equipmentType <id>` property on every `Unit` plugin in `Objects.rfa` maps **1-to-1** onto the 18 vehicle types registered in `AIbehaviours.con`:

| ID | `AIbehaviours.con` Name | Verified Vanilla Objects (`Objects.rfa`) |
| :-: | :--- | :--- |
| `0` | `Tank` | `Sherman`, `Tiger`, `PanzerIV`, `T34`, `T34-85`, `Chi-ha`, `M10`, `Sexton` |
| `1` | `Plane` | `Spitfire`, `Mustang`, `Corsair`, `Yak9`, `B17`, `SBD`/`-T`, `Stuka`, `Zero`, `AichiVal`/`-T`, `Ilyushin` |
| `2` | `Boat` | Armed warships: `Yamato`, `PrinceOW`, `Fletcher`, `Hatsuzuki` |
| `3` | `Infantery` | `Common` soldier (`Objects/Soldiers/Common/AI/`) |
| `4` | `Fixed` | Stationary AA (`Flak_38`, `AA_Allies`), tank/APC MG turrets, aircraft rear/belly gunners (`23` total) |
| `5` | `Car` | `Willy`, `Kubelwagen`, `Katyusha`, `KettenKrad`, `Lynx`, `BlackMedal` |
| `6` | `UnarmedTank` | APC drivers: `Hanomag`, `M3A1` |
| `7` | `LandingCraft` | `LCVP`, `Daihatsu` pilots |
| `8` | `Passenger` | Open car/APC passenger seats (`12` total) |
| `9` | `BoatFixed` | Shipboard deck guns & AA emplacements (`15` total across carriers/battleships/destroyers) |
| `10` | `LandingCraftPassenger` | `LCVP` / `Daihatsu` troop-bay seats (`8` total) |
| `11` | `LandingCraftFixed` | `LCVP` / `Daihatsu` bow machine-gunners |
| `12` | `UnarmedBoat` | Aircraft carrier captains: `Enterprise`, `Shokaku` |
| `13` | `FixedLargeBore` | Artillery guns: `DefGun`, `Katyusha` launcher, `Priest`/`Wespe` main guns |
| `14` | `ArtilleryDriver` | Self-propelled artillery drivers: `Priest`, `Wespe` |
| `15` | `UnarmedPlane` | *(Unused in vanilla `Objects.rfa`; reserved for unarmed transports/gliders)* |
| `16` | `AmphibiousCar` | *(Unused in vanilla `Objects.rfa`; used in XPack2 `Schwimmwagen`)* |
| `17` | `FixedGuidedMissileLauncher` | *(Unused in vanilla `Objects.rfa`; used in XPack2 `Wasserfall` / `V2`)* |

*(Note: Submarines `Sub7C` and `Gato` have **no `AI/` folders at all** — vanilla bots never pilot submarines.)*

### 2.4 Radio Subscriptions, Bot Name Pools & `ai.rfa` Helpers
- **`Game.rfa/Bf1942/Game/AI/radio.con`**: Subscribes bots to 21 radio events via `aiRadio.subscribeToMessage <Msg> <Duration> <Weight>` (`RMArmorSpotted`, `RMInfantrySpotted`, `RMUnitSpotted`, `RMShipSpotted`, `RMSubmarineSpotted`, `RMAirplaneSpotted`, `RMScoutSpotted`, plus local squad commands `RMLocalWait`, `Go`, `FireInHole`, `TakeCover`, `BailOut`, `GetIn`, `CheckYourSix`, `AbandonShip`, `CoverMe`, `HoldPosition`, `HoldFire`, `Fire`, `Medic`, `NeedRepairs`).
- **Bot Name Pools (`Game.rfa/Bf1942/Game/common/*Names.con`)**: Five 128-line name lists (`AmericanNames.con`, `BritishNames.con`, `GermanNames.con`, `JapaneseNames.con`, `Russiannames.con`) populated via `game.addFirstNameOnTeam 1|2 <Name>` and loaded per map by `SinglePlayer/Bots.con` and `SinglePlayer/Skirmish.con` (toggling `console.useRelativePaths 0` → `1`).
- **`ai.rfa`** (18 `.con` files): Standalone console/debug helpers (`addBot.con`, `AddUnspawnedBot.con`, `spawnBot.con`, `spawnSoldier.con`, `spawnTank.con`, `spawnTankPos.con`, `AITest.con`, `Behaviours.con`, `GenericInit.con`, `GenericPathFinding.con`, `hq.con`, `smallWar.con`, `soldierWar.con`). Legacy `SinglePlayer/InitPositions.con` calls `run ai/spawnBot KTMedic <pos> <rot> StandardWeights <team> <name> NoEquipment`.

---

## 3. Tier 2 — Object `aiTemplate`, Plugins & `weaponTemplate` (`Objects.rfa`)

`Objects.rfa` contains **225 `*/AI/*.con` files** (`Objects.con` and `Weapons.con`) defining `579` `aiTemplatePlugIn` instances and `78` `weaponTemplate` entries. Every `ObjectTemplate` binds to AI via `ObjectTemplate.aiTemplate <Name>`.

### 3.1 All 7 `aiTemplatePlugIn` Types & Key Properties

| `aiTemplatePlugIn` Type | Uses | Purpose & Key Properties |
| :--- | :---: | :--- |
| **`Cover`** | `140` | Tactical shelter rating (`coverValue 2.0`–`4.0`) drawing infantry bots behind vehicles/buildings. |
| **`Physical`** | `138` | Target armor class (`setStrType`: `HeavyArmour` 19, `LightArmour` 15, `Air` 13, `Infantry` 1). |
| **`Unit`** | `106` | `equipmentType` (`0`–`14`), `setStrategicStrength 0|1 <val>` (offense/defense), `setBattleStrength` (soldier combat rating), `setSelectKey PIMenuSelect1..N`, and **`setHasExposedSoldier 1`** (`41` uses — tells enemy bots they can shoot exposed gunners/passengers in jeeps, LCVPs, AA guns, and open turrets!). |
| **`ControlInfo`** | `78` | 2D ground/turret input axes (`driveTurnControl PIYaw`, `driveThrottleControl PIThrottle`, `aimHorizontalControl PIMouseLookX`, `aimVerticalControl PIMouseLookY`), sensitivities, look-ahead timers, and turret limits (`setCameraRelativeMin/MaxRotationDeg`, `63` uses). |
| **`Armament`** | `64` | Marks an armed seat/emplacement (`setIsAntiAircraft 1` on AA guns and fighters). |
| **`Mobile`** | `40` | Pathfinding search-map selector (`vehicleNumber`), `maxSpeed`, `turnRadius`, `coverSearchRadius`, `lodHeight`, `isTurnable`, plus acoustic detection on soldiers (`setSoundSphereRadius 0.0 15.0`, `setHearingProbability 0.01 0.1`). |
| **`ControlInfo3d`** | `13` | 6DOF aircraft flight mapping (`driveRollControl PIRoll`, `drivePitchControl PIPitch`, `aimRollControl`, `aimThrottleControl`, radian scales `pitchScale`/`rollScale`/`yawScale`, `maxRollAngle 0.9999`, `maxClimbAngle 0.3333`). |

### 3.2 `Mobile.vehicleNumber` ↔ Pathfinding Search Map IDs
Every `Mobile` plugin links its vehicle to a specific level pathfinding grid via `aiTemplatePlugIn.vehicleNumber`:

| `vehicleNumber` | Objects (`Objects.rfa`) | Level Search Map Used |
| :-: | :--- | :--- |
| **`-1`** | All 13 aircraft (`Spitfire`, `B17`, `Stuka`, `Zero`, ...) | None (3D airborne flight) |
| **`0`** | `18` ground vehicles (tanks, APCs, jeeps, artillery, `Katyusha`, `KettenKrad`) | `Tank0` / `Car4` |
| **`1`** | `Common` soldier (`maxSpeed 5.0`, `turnRadius 0.1`, `coverSearchRadius 20.0`) | `Infantry1` |
| **`2`** | `6` capital ships (`Enterprise`, `Shokaku`, `Yamato`, `PrinceOW`, `Fletcher`, `Hatsuzuki`) | `Boat2` |
| **`3`** | `2` landing craft (`LCVP`, `Daihatsu`; `maxSpeed 14.5`, `turnRadius 30.0`, `lodHeight -1.5`) | `LandingCraft3` |

### 3.3 All 19 `aiTemplate.addType` Perception Flags & Secondary Seats
Every `aiTemplate.create <Name>` registers classification tags via `aiTemplate.addType`:
`ITCover` (112), `ITUnit` (95), `ITNoTemperature` (72), `ITStructure` (66), `ITBiological` (58), `ITGround` (46), `ITMobile` (44), `ITNaval` (38), `ITObstructedView` (31), `ITAir` (24), `ITScaleRender` (14), `ITFixed` (13), `ITLowPriority` (3), `ITProduction` (2), `ITTransportation` (2), `ITNoRender` (2), `ITSampling` (1), `ITSoldier` (1), `ITNoChildRender` (1).

Multi-seat vehicles give the driver/hull a primary `aiTemplate` and mark every gunner/passenger seat with **`aiTemplate.secondary 1`** (e.g., `ShermanTopMG`).

### 3.4 `weaponTemplate` Scoring Matrix, Acoustic Spheres & Healing (`AI/Weapons.con`)
Bots pick weapons and targets by comparing `weaponTemplate.setStrength` across 6 target classes (`Infantry`/`Infantery`, `LightArmour`, `HeavyArmour`, `NavalArmour`, `Submarine`, `Air`), constrained by `minRange`/`maxRange`, `burst`, and `indirect`:

| `weaponTemplate` | `burst` / `indirect` | Range (m) | Inf | LtArm | HvArm | Naval | Sub | Air | Special Flags |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `ThompsonSMG` | `1` / `0` | `0–100` | `4.0` | `0` | `0` | `0` | `0` | `0` | `PIMenuSelect3` |
| `BarAI` | `1` / `0` | `0–175` | `5.0` | `1.0` | `0` | `0` | `0` | `2.0` | `PIMenuSelect3` |
| `K98AI` / `SniperK98AI` | `0` / `0` | `0–200` / `300` | `4.0` / `5.0` | `0` | `0` | `0` | `0` | `1.0` | `PIMenuSelect3` |
| `BazookaRPG` | `0` / `0` | `0–100` | `2.0` | `3.0` | `2.0` | `0` | `0` | `1.0` | **`setSoundSphereRadius 180.0`** |
| `GrenadeAxisAI` | `0` / `1` | `5–20` | `2.0` | `2.0` | `1.0` | `0` | `0` | `0` | Lobbed (`indirect 1`) |
| **`MedPackAI`** | `0` / `0` | `0–2.5` | `2.0` | `0` | `0` | `0` | `0` | `0` | **`healing 1`**, `PIMenuSelect5` |
| **`RepairPackAI`** | `0` / `0` | `0–2.5` | `0` | `2.0` | `2.0` | `2.0` | `2.0` | `2.0` | **`healing 1`**, `PIMenuSelect6` |
| `Browning` (mounted MG) | `1` / `0` | `1–250` | `8.0` | `3.0` | `0` | `0` | `0` | `3.0` | — |
| `ShermanMainGun` | `0` / `0` | `2–250` | `10.0` | `7.0` | `2.0` | `0` | `0` | `1.0` | — |
| `TigerMainGun` | `0` / `0` | `2–250` | `12.0` | `10.0` | `6.0` | `0` | `0` | `1.0` | — |
| `PriestMainGun` | `0` / `1` | `10–400` | `15.0` | `8.0` | `5.0` | `3.0` | `0` | `1.0` | Indirect artillery |
| `KatyushaMainGun` | `0` / `0` | `15–400` | `15.0` | `8.0` | `4.0` | `2.0` | `0` | `1.0` | — |
| `DefGunGunAI` | `0` / `0` | `15–750` | `5.0` | `6.0` | `5.0` | `4.0` | `0` | `0` | Coastal/fortress gun |
| `SpitfireMachineGun` | `1` / `0` | `5–300` | `9.0` | `4.0` | `0` | `0` | `0` | `9.0` | `PIFire` |
| `SpitfireBombs` | `0` / `1` | `30–200` | `8.0` | `6.0` | `6.0` | `3.0` | `0` | `1.0` | `PIAltFire` |
| `B17Bombs` | `1` / `1` | `20–200` | `18.0` | `12.0` | `11.0` | `8.0` | `0` | `1.0` | Highest ground threat |
| `YamatoGunAI` | `0` / `1` | `15–1000` | `20.0` | `16.0` | `8.0` | `8.0` | `0` | `1.0` | Longest vanilla AI range (`1000m`) |
| `YamatoAAGunAI` | `0` / `1` | `5–300` | `6.0` | `4.0` | `4.0` | `0` | `0` | `7.0` | Shipboard AA |

- **Friendly-Target Healing (`weaponTemplate.healing 1`)**: Setting `healing 1` flips target selection from enemies to damaged **friendly** units (`MedPackAI` → `Infantry`; `RepairPackAI` → all 5 vehicle armor classes).
- **Acoustic Detection**: Firing `BazookaRPG` emits a `180m` sound sphere (`setSoundSphereRadius 180.0`) alerting nearby bots; running soldiers emit a `15m` footstep sphere (`setSoundSphereRadius 0.0 15.0`, `setHearingProbability 0.01 0.1`).

---

## 4. Tier 3 — Per-Level Strategic AI (SAI) & Pathfinding Across All 21 Official Maps

### 4.1 Complete 21-Map AI & Pathfinding Census
**17 of 21 official maps** ship full bot AI & pathfinding. The **4 multiplayer-only post-launch maps** (`Aberdeen`, `Coral_Sea`, `Invasion_of_the_Philippines`, `Liberation_of_Caen`) contain **zero AI or pathfinding files**.

| Map | AI | StrategicAreas | Search Maps | `.raw` Files | Notable SAI Strategies |
| :--- | :-: | :-: | :--- | :-: | :--- |
| **Battle_of_Britain** | Yes | `19` | `Tank0`, `Infantry1` | `10` | `Attack`, `Defend` + **`air`/`land` vehicle groups** (`viewDistance 600`) |
| **Battle_of_the_Bulge** | Yes | `7` | `Tank0`, `Infantry1`, `Car4` | `15` | `west`, `east`, `bridge`, `doubleFlank`, `holdFront3`, `retake`, `finalPush`, `breakOut` |
| **Battleaxe** | Yes | `10` | `Tank0`, `Infantry1` | `10` | `germanWest/East`, `britishWest/East`, `double`, `finalPush`, `breakOut` |
| **Berlin** | Yes | `10` | `Tank0`, `Infantry1`, `Car4` | `15` | `west`, `east`, `north`, `south`, `wide`, `finalPush`, `breakOut` |
| **Bocage** | Yes | `5` | `Tank0`, `Infantry1`, `Car4` | `17` | `bridgeRush`, `german/britishSecureIsland`, `double`, `finalPush`, `breakOut` |
| **El_Alamein** | Yes | `9` | `Tank0`, `Infantry1`, `Car4` | `15` | `flank`, `broad`, `breakOut`, `cleanUp` |
| **Gazala** | Yes | `11` | `Tank0`, `Infantry1`, `Car4` | `13` | `north`, `south`, `both`, `behind`, `finalPush`, `breakOut` |
| **Guadalcanal** | Yes | `11` | `Tank0`, `Infantry1`, `Boat2`, `LandingCraft3`, `Car4` | `27` | `normal`, `east`, `west`, `finalPush`, `breakOut` |
| **Iwo_Jima** | Yes | `12` | `Tank0`, `Infantry1`, `Boat2`, `LandingCraft3`, `Car4` | `28` | `land`, `defendBeachHead`, `beachDefence`, `one/two/threePointsRepulse`, `cleanUp` |
| **Kharkov** | Yes | `7` | `Tank0`, `Infantry1`, `Car4` | `15` | `normal`, `bridge`, `finalPush`, `breakOut` |
| **Kursk** | Yes | `9` | `Tank0`, `Infantry1`, `Car4` | `15` | `breakOut`, `holdAndCamp`, `single`, `double` |
| **Market_Garden** | Yes | `7` | `Tank0`, `Infantry1`, `Car4` | `15` | `holdBridges`, `spreadOut`, `breakOut`, `finalPush`, `singleAttack`, `doubleAttack` |
| **Midway** | Yes | `7` | `Tank0`, `Infantry1`, `Boat2`, `LandingCraft3`, `Car4` | `31` | `OutPost`, `Base`, `Both`, `NavyDestroy`, `rush`, `rushed`, `seaSingle/Double`, `land` |
| **Omaha_Beach** | Yes | `12` | `Tank0`, `Infantry1`, `Boat2`, `LandingCraft3`, `Car4` | `31` | `land`, `west/eastWallAttack`, `wallTake`, `cityAttack`, `beachDefence`, `wallRepulse`, `retake` |
| **Stalingrad** | Yes | `10` | `Tank0`, `Infantry1`, `Car4` | `15` | `flank`, `centre`, `broad`, `baseAttack`, `holdCentre`, `halted`, `breakOut` |
| **Tobruk** | Yes | `12` | `Tank0`, `Infantry1`, `Car4` | `13` | `flankNorth/South/Double`, `centre`, `spear`, `holdFront3/2`, `retake`, `retakeBase` |
| **Wake** | Yes | `12` | `Tank0`, `Infantry1`, `Boat2`, `LandingCraft3`, `Car4` | `31` | **20 staged strategies** (`centreStep1/2`, `single/doubleFlankStep1..4`, `crossroadsLanding`, `multipleLanding`, `maxOneCP`, ...) |
| *4 MP-only patch maps* | No | `0` | *(none)* | `0` | `Aberdeen`, `Coral_Sea`, `Invasion_of_the_Philippines`, `Liberation_of_Caen` |

### 4.2 `AI.con` — BotManager & Strategic AI Pipeline
From `El_Alamein_003.rfa`:
```con
if v_arg1 == host
  aiSettings.setWorldMapSize 2048 2048
  aiSettings.setViewDistance 300
  aiSettings.setInformationGridDimension 32
  ai.init 2

  AIBotManager.setLodLevelTicks 6 6 6
  AIBotManager.setLodLevelPriority 3 3 3
  AIBotManager.setPlannedDecisionMakingThreshold 0.5 0.5 0.5
  AIBotManager.setUnplannedDecisionMakingThreshold 0.3 0.4 0.4
  AIBotManager.setDecisionMakingInterleave 2 2
  AIBotManager.setSensingQuotient 1 1
  AIBotManager.setSystemQuotient 40 40 20

  ai.saiMapXDimension 64
  ai.saiMapYDimension 64
  ai.createSAI
  ai.saiEnable 1
  ai.botStatisticUpdateSpeed 3
endIf
```
- **Order invariant**: `ai.saiMapXDimension` / `YDimension` (`64×64`) **must** precede `ai.createSAI`.
- `AI.con` then runs `AIPathFinding.con`, `ai/StrategicAreas`, `ai/conditions.con`, `ai/prerequisites.con`, `ai/Strategies.con`, and registers team strategy pools via `ai.addSAIStrategy 1|2 <StrategyName>`.

### 4.3 `StrategicAreas.con`, Vehicle Groups & Strategy State Machine
- **`StrategicAreas.con`**: Defines tactical rectangles (`aiStrategicArea.create <Name> x1/z1 x2/z2 <priority>`), adjacency edges (`addNeighbour`), semantic tags (`addObjectTypeFlag Base|AirField|ControlPoint|Close|Centre|Flank|Front|Safe|ChokePoint|LandSpawner`), per-vehicle waypoints (`setOrderPosition Tank|Infantery|Car x/z`), vehicle scan radius (`vehicleSearchRadius 190.0`), and uncapturable locks (`setTakeable 1 0`).
- **Air vs. Land Vehicle Groups (`Battle_of_Britain`)**: To keep planes attacking radar towers/factories while AA gunners and infantry defend ground zones, `Battle_of_Britain`'s `StrategicAreas.con` defines explicit vehicle groups:
  ```con
  aiSettings.createVehicleGroup air
  aiSettings.createVehicleGroup land
  aiSettings.addVehicleToVehicleGroup 1 air
  aiSettings.addVehicleToVehicleGroup 4 air
  aiSettings.addVehicleToVehicleGroup 0 land
  aiSettings.addVehicleToVehicleGroup 3 land
  ```
- **Conditions → Prerequisites → Strategies (with Abort Triggers)**:
  - `Conditions.con` defines crisp or fuzzy evaluators (`createConstantCondition`, `createHomogenousCondition ... Fuzzy QuotientGreater Both Ticket`, `createAreaCondition`) rated `Required`, `Advisory`, or **`AdvisoryNegative` + `aiStrategy.setIsAbortCondition 1`** (aborts a running strategy immediately if the battlefield shifts).
  - `Prerequisites.con` combines weighted conditions (`addCondition <cond> <weight>`).
  - `Strategies.con` sets `Aggression`, `NumberOfAttacks`, `NumberOfDefences`, `TimeLimit`, and `setStrategicObjectsModifier <Flag> <Weight> [Owned|Hostile|Neutral]`.

### 4.4 `AIPathFinding.con`, `Pathfinding/*.raw` & `aiMeshes.rfa`
Each AI-enabled map allocates A* workers (`ai.numAStarResources 12`) and registers search maps with terrain/water passability rules:
```text
ai.addSearchMap <name> <waterHeight> <waterDepth> <maxSlope> <brush> <lowClipLevel> <hiClipLevel> <considerAITypes> [extra...]
```
- **Land vs. Naval Clearance (`Midway_003`)**:
  - `Tank0`: `waterHeight=0`, `waterDepth=0`, `maxSlope=25°–30°`, `brush=3.0m`, `smoothing=20`.
  - `Infantry1`: `waterDepth=1.5m` (wades shallows), `maxSlope=30°`, `brush=1.0m`, `considerAITypes=1`, `smoothing=10`.
  - `Car4`: `maxSlope=20°–25°`, `brush=3.0–4.0m`, `smoothing=6`.
  - **`Boat2`**: `waterHeight=1`, `waterDepth=8m`, **`brush=125.0m`** (massive standoff margin keeping carriers & battleships off islands/reefs!), `minSearchLevel=2`.
  - **`LandingCraft3`**: `waterHeight=1`, **`waterDepth=1.4m`**, **`brush=4.0m`** (shallow draft & tight radius allowing LCVPs to run right onto beaches!), `minSearchLevel=2`.
- **`Pathfinding/*.raw`** (`10`–`31` files per map): Pre-baked hierarchical quadtree/multi-resolution navigation grids (`*level0map.raw`, `*level1map.raw`, `*level2map.raw`, `*info.raw`, `car.raw`, `infantery.raw`, `tank*`, `boat*`, `landingcraft*`) loaded by `ai.loadMaps`.
- **`aiMeshes.rfa`** (`180` files = `90` `*_a1.sm` + `90` `*_a1.rs`): Simplified low-poly AI obstruction meshes for buildings, bridges, and bunkers used offline when baking level pathfinding grids so complex architectural trim never traps bots.

---

## 5. Retail-Verified AI Command Reference (`[EXE]`)

Every command below is confirmed registered in retail `BF1942.exe` v1.61 (`[EXE]`), with vanilla `.rfa` usage counts (`[RFA]`):

### 5.1 `aiStrategy.*` (Strategic AI Conditions, Prerequisites & Strategies — 43 `[EXE]` commands)
| Command | Vanilla Uses | Signature / Purpose |
| :--- | ---: | :--- |
| `aiStrategy.createConstantCondition` | `305` | `<name> <CompareType> <Compare> <Side> <Conditional> <float>` — compares one world metric against a constant. |
| `aiStrategy.createHomogenousCondition` | `5` | `<name> <CompareType> <Compare> <Side> <Conditional>` — compares friendly vs. enemy values of the same metric. |
| `aiStrategy.createHeterogeneousCondition` | `0` | `<name> <CompareType> <Compare> <Side> <Cond1> <Cond2>` — compares two different metrics. |
| `aiStrategy.createAreaCondition` | `1` | `<name> <strategicArea> <Owned\|Hostile\|Neutral>` — checks one area's status (**requires `completeConditions`**). |
| `aiStrategy.setConditionStrength` | `311` | `Required \| RequiredPositive \| RequiredNegative \| Advisory \| AdvisoryPositive \| AdvisoryNegative` |
| `aiStrategy.setIsAbortCondition` | `30` | `<0\|1>` — evaluates condition only while strategy is active; aborts immediately when tripped. |
| `aiStrategy.TargetValue` | `5` | `<float>` — threshold offset for comparison (default `0.0`). |
| `aiStrategy.completeConditions` | `0` | Must run *after* `StrategicAreas.con` whenever `createAreaCondition` is used (else CTD). |
| `aiStrategy.createPrerequisite` | `245` | `<name>` — creates a prerequisite container. |
| `aiStrategy.addCondition` | `329` | `<condName> [weight]` — adds weighted condition to active prerequisite (default weight `1.0`). |
| `aiStrategy.setPrerequisiteWeight` | `1` | `<float>` — scales overall prerequisite output. |
| `aiStrategy.createStrategy` | `248` | `<name>` — creates a named strategy. |
| `aiStrategy.Aggression` | `248` | `<0.0..1.0>` — fraction of team resources devoted to offensive orders. |
| `aiStrategy.NumberOfAttacks` | `248` | `<int>` — **maximum** simultaneous attacks allowed. |
| `aiStrategy.NumberOfDefences` | `248` | `<int>` — **minimum** simultaneous defences required. |
| `aiStrategy.TimeLimit` | `114` | `<seconds>` — optional decay timer encouraging strategy rotation. |
| `aiStrategy.setPrerequisite` | `248` | `<prereqName>` — binds prerequisite evaluator to active strategy. |
| `aiStrategy.setStrategicObjectsModifier` | `1,199` | `<Flag> <mult> [Owned\|Hostile\|Neutral]` — skews strategic area temperature by flag. |
| `aiStrategy.addSpecificObjectModifier` | `0` | `<areaName> <mult>` — skews one specific area's temperature (**requires `completeStrategies`**). |
| `aiStrategy.completeStrategies` | `0` | Must run *after* `StrategicAreas.con` whenever `addSpecificObjectModifier` is used (else CTD). |
| `aiStrategy.addRequiredPrecedingStrategy` / `addProhibitedPrecedingStrategy` | `0` | `<strategyName>` — state-machine transition guards requiring/forbidding a prior strategy. |
| `aiStrategy.setTreeModifier` / `setTreeModifierCombatStrength` | `10` / `6` | `<node> [strengthType] <float>` — tunes SAI temperature-tree weights. |
| `aiStrategy.setActiveCondition` / `setActivePrerequisite` / `setActiveStrategy` | `0` | `<name>` — re-selects an existing entry for overrides. |
| `aiStrategy.forceStrategy` / `enableDebug` / `list*` / `get*` | `0` | Live console debugging & inspection (`forceStrategy <name> <side>`). |

### 5.2 `aiSettings.*`, `aiStrategicArea.*`, `AIBotManager.*`, `aiLandingZone.*` & Core `ai.*` (`[EXE]`)
| Class | Key Retail Commands (`[EXE]`) | Purpose |
| :--- | :--- | :--- |
| **`aiSettings.*`** *(47 cmds)* | `setNSides`, `setMaxNBots`, `setNBehaviours`, `setBehaviour`, `setNVehiclesTypes`, `setVehicle`, `setVehicleBehaviour`, `setVehicleDefaultBehaviour`, `createVehicleGroup`, `addVehicleToVehicleGroup`, `createBehaviourModifiers`, `setBehaviourModifier`, `setBasicBotWeights`, `activeBehaviourModifiers`, `activateDefaultInterpreter`, `addInterpreterEntry`, `createUCConstant`/`CreateUCLinear`/`CreateUCXInverse`, `createLODManager`, `lodEnable`, `setInformationGridDimension`, `setWorldMapSize`, `setViewDistance`, `setBotSkill`, `setRespawnAllowed`, `setSAIUpdateFrequency` | Global AI configuration, vehicle groups (`air`/`land`), behaviour weights, BAP interpreters, utility curves, and map dimensions. |
| **`aiStrategicArea.*`** *(48 cmds)* | `create <name> <x1/z1> <x2/z2> <priority> [cat]`, `setActive`, `setSide`, `setTakeable <side> <bool>`, `addNeighbour`, `addObjectTypeFlag`, `setOrderPosition <type> <x/z>`, `addAllowedVehicleGroup`, `addAllowedUnit`, `addExpelledUnit`, `vehicleSearchRadius`, `attachLandingZone`, `addLandingZoneUnit`, `createNewCategory`, `setBasicTemperature`, `setAreaObjectiveRelation`, `showNeighbours`, `drawVehicleSearchRadi` | Defines tactical map graph, adjacency edges, vehicle waypoints, amphibious landing zones, and area flags. |
| **`AIBotManager.*`** *(27 cmds)* | `setSystemQuotient`, `setSensingQuotient`, `setLodLevelTicks`, `setLodLevelPriority`, `setDecisionMakingInterleave`, `setPlannedDecisionMakingThreshold`, `setUnplannedDecisionMakingThreshold`, `enableBotScriptDebugger` | Controls AI CPU time-slicing budgets and LOD update cadence. |
| **`aiLandingZone.*`** *(6 cmds)* | `createLandingZone <name> <minX/Z> <maxX/Z> <dir>`, `activeZone`, `minCorner`, `maxCorner`, `beachDirection`, `listZones` | Declares beach drop-off zones attached to `aiStrategicArea`s for `LandingCraft` bots. |
| **`ai.*`** *(114 cmds — core runtime)* | `init <bots>`, `saiEnable`, `saiMapXDimension`, `saiMapYDimension`, `createSAI`, `addSAIStrategy <side> <strat>`, `numAStarResources`, `addSearchMap`, `addSearchType`, `setSmoothing`, `setMapSpawnPoints`, `loadMaps`, `addBot`, `addUnspawnedBot`, `botGiveOrder`, `showBotStats`, `showStrategicAreas`, `compileAIMeshes`, `createAllMaps` | Bootstraps SAI, registers team strategies, builds/loads pathfinding grids, and runs live bot inspection. |
| **`aiTemplate.*` / `weaponTemplate.*` / `aiRadio.*`** | `aiTemplate.create`/`active`/`addPlugIn`/`addType`/`basicTemp`/`commonKnowledge`/`degeneration`/`allowedTimeDiff`/`secondary`; `weaponTemplate.create`/`active`/`minRange`/`maxRange`/`burst`/`indirect`/`isThrown`/`healing`/`deviation`/`exitVelocity`/`setStrength`/`setSoundSphereRadius`/`weaponActivate`/`weaponFire`/`useAimerOnly`; `aiRadio.subscribeToMessage` | Per-object AI wiring, combat strength scoring, acoustic spheres, and radio reactions. |

---

## 6. Verified SAI Strategy State-Machine Grammar (`[RFA]` / `[EXE]`)

A complete SAI strategy flows through **three linked blocks** (`Conditions.con` → `Prerequisites.con` → `Strategies.con`) registered per team in `AI.con` via `ai.addSAIStrategy 1|2 <name>` (real excerpt from `El_Alamein.rfa`):

```con
rem 1. Conditions.con — evaluate world state (Crisp: -1/0/+1, Fuzzy: continuous)
aiStrategy.createConstantCondition timeCond Fuzzy EqualSmaller Friendly StartTime 200
aiStrategy.setConditionStrength AdvisoryNegative
aiStrategy.setIsAbortCondition 1

aiStrategy.createConstantCondition flankCond Crisp EqualGreater Enemy Front 2
aiStrategy.setConditionStrength Required

rem 2. Prerequisites.con — combine weighted conditions (<= 0 means strategy invalid)
aiStrategy.createPrerequisite flankPrereq
aiStrategy.addCondition flankCond 5.0

rem 3. Strategies.con — skew StrategicArea temperatures & resource split
aiStrategy.createStrategy flank
aiStrategy.Aggression 0.65
aiStrategy.NumberOfAttacks 1
aiStrategy.NumberOfDefences 1
aiStrategy.TimeLimit 400
aiStrategy.setPrerequisite flankPrereq
aiStrategy.setStrategicObjectsModifier Centre 2.0 Owned
aiStrategy.setStrategicObjectsModifier ControlPoint 2.0
aiStrategy.setStrategicObjectsModifier Flank 5.0 Hostile
aiStrategy.setStrategicObjectsModifier Front 10.0 Owned
aiStrategy.setStrategicObjectsModifier Safe 0.25 Owned

rem 4. AI.con — bind strategy to Team 1 (Axis) and/or Team 2 (Allies)
ai.addSAIStrategy 1 flank
ai.addSAIStrategy 2 flank
```

### Valid Enums (`StrategyAI1.pdf` + `[RFA]`)
- **`CompareType`:** `Crisp` (`-1.0 / 0.0 / +1.0`), `Fuzzy` (continuous), `FuzzySqr` (signed square).
- **`Compare`:** `Equal`, `EqualGreater`, `EqualSmaller`, `Quotient`, `QuotientGreater`, `QuotientSmaller` (`Difference*` aliases `Equal*`).
- **`ConditionSide`:** `Friendly`, `Enemy`, `Both` (friendly vs. enemy).
- **Dynamic Area Flags** *(computed automatically at runtime by SAI — do not manually assign in `StrategicAreas.con`)*: `Front` (has non-friendly neighbour), `Safe` (all neighbours friendly), `Enemy`, `Neutral`, `UnReachable`.
- **Static Area Flags** *(assigned via `aiStrategicArea.addObjectTypeFlag`)*: `Base`, `Close`, `Centre`, `Flank`, `Remote`, `Route`, `Bridge`, `ChokePoint`, `StrongPoint`, `ControlPoint`, `AirField`, `SupplyPoint`, `AirSpawner`, `LandSpawner`, `NavalSpawner`, `SoldierSpawner`, `North`, `South`, `East`, `West`.
- **Notable Spelling Quirks (`[EXE]`):** `Infantery` (not `Infantry`) is required in `setOrderPosition Infantery ...` and `Conditional` enums.

---

## 7. Practical Coop / Pathmap Rules & `[INVALID]` Pitfalls

### 7.1 Crash-Prevention & Architecture Rules (`BasicAI.pdf`, `StrategyAI1.pdf`, Community Coop Workflow)
- **Fallback strategy mandatory (CTD prevention):** Every team must *always* have at least one strategy whose prerequisite evaluates `> 0`. If all strategies return `<= 0` simultaneously, the SAI can CTD. Always keep a low-weight fallback condition using `UnitConstant` (always returns `1.0`).
- **Required completion calls (CTD prevention):** Call `aiStrategy.completeConditions` after loading `StrategicAreas.con` whenever `createAreaCondition` is used, and `aiStrategy.completeStrategies` whenever `addSpecificObjectModifier` is used.
- **2D Pathmap Ceiling & 8-bit Painting Rules:** BF1942's hierarchical A* operates on a **strictly 2D bitmap** (1 pixel per XZ cell) — bots cannot navigate stacked multi-story floors directly above one another. When editing `Level0Map8bit.raw` (for conversion via `Import_Pathfind.exe` / `genpathmaps`), **pure black (`0`) = passable** and **pure white (`255`) = impassable**; always paint with a hard 1 px non-anti-aliased square brush (blurry/grey edges trap bots).
- **Time-Slicing Starvation Symptoms (`BasicAI.pdf`):** Because all AI subsystems are CPU time-sliced, bots freezing in place, ignoring visible enemies, failing to enter vehicles, or holding stale steering inputs is often **CPU budget starvation** (tune `AIBotManager.SetSystemQuotient` / `ai.numAStarResources` or reduce bot count) rather than a broken `.con` script.
- **Per-Level Debug Console Flag (`[EXE]`):** `game.aiPathfindingDebuggingActive 1` and `ai.showStrategicAreas 1` visualize live pathmaps and strategic areas in `BF1942_r.exe`.

### 7.2 `[INVALID]` / Unsupported AI Commands (Do Not Use)
Verified absent from retail `BF1942.exe` (`data/mdt-docs.json` `unsupported`):
- **`ai.setSmoothin`** *(typo of `ai.setSmoothing` — accidentally shipped 28× in vanilla `Battle_of_the_Bulge` `AIPathFinding.con`, silently ignored by retail `BF1942.exe`)*.
- **`ai.setNSearchTypes`** *(deprecated pre-release command left in 2 vanilla files; ignored)*.
- **`aiRadio.playerRadioModifier`**, **`aiTemplatePlugIn.maxWireLength`**, **`aiTemplatePlugIn.minAlt`**, **`aiTemplatePlugIn.wireActivate`**, **`weaponTemplate.precision`** *(Battlefield Vietnam-only — absent in BF1942)*.
- **Non-existent community/LLM hallucinations:** `aiStrategy.createTimeCondition`, `aiStrategy.setStrategy`, `aiSettings.setUnitWeights` (none exist in `BF1942.exe` or `BF1942_r.exe`).

