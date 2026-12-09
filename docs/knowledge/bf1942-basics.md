# BF1942 (Refractor 1) Scripting & Architecture Basics

Concise ground-truth reference verified against unpacked BF1942/IS82 game scripts, `reference/constants.txt`, and the official DICE MDT documentation (`MDTDOC/Confiles/`).

---

## 1. Verified Textual File Formats

BF1942 uses **three main textual scripting formats** (everything else — `.rfa`, `.sm`, `.tm`, `.dds`, `.tga`, `.wav`, `.baf`, `.ske`, `.skn`, `.raw`, `.pal`, `.lsb`, `lexicon*.dat` — is binary, except `.rcm` cubemap lists and `.txt` notes):

| Format | Role | Syntax Summary |
|---|---|---|
| **`.con` / `.inc`** | Core engine, object, vehicle, weapon, effect, level, and AI scripts (`AI/*.con`). `.inc` files are fragments loaded via `include`. *(BF1942 has no `.ai` extension; AI uses `.con`.)* | `Class.property args...`, `rem` / `beginrem`..`endrem`, `if`/`elseif`/`else`/`endif`, `var`/`const`, `v_*`, `-> v_*`, `run`/`include`. |
| **`.ssc`** | Sound scripts loaded via `ObjectTemplate.loadSoundScript`. | Standalone commands (`newPatch`, `load @ROOT/Sound/@RTD/...`, `minDistance`, `priority`, `relativePosition`), `beginEffect`..`endEffect`, `#include`/`#templateLevel`, and `###` / `***` / `/* */` comments. |
| **`.rs`** | Refractor shader/material definitions paired with `.sm` meshes (`StandardMesh/*.rs`) and water (`Watershader.rs`). | Brace blocks (`subshader` / `shader` / `technique` / `pass` / `stage` `{ ... }`) with `;`-terminated properties (`lighting`, `materialDiffuse`, `texture`, `envmap`, `transparent`, `twosided`). |

---

## 2. Core `.con` Mental Model

### Blueprints (`create`), Overrides (`active`), and Assembly (`addTemplate`)
- **Stateful global cursor:** `ObjectTemplate.create <Type> <Name>` defines a new reusable blueprint and points the global cursor at it. Every following `ObjectTemplate.*` line applies to that template until the next `create` or `active` call (or EOF).
- **Modifying existing templates:** `ObjectTemplate.active <Name>` moves the cursor onto an already-created blueprint to override or append properties (never use BF2's `activeSafe`).
- **Attaching children:** `ObjectTemplate.addTemplate <ChildName>` bolts an instance of `<ChildName>` onto the currently active parent. Immediately following `ObjectTemplate.setPosition X/Y/Z` and `ObjectTemplate.setRotation Yaw/Pitch/Roll` apply to that **most recently added child** (relative to the parent).
- **Deferred name resolution:** `addTemplate` only stores a name string while parsing; templates are linked after scripts load. A parent can reference a child defined lower in the file (or in another file), and one blueprint (e.g., `WillyCamera`) can be reused on multiple seats at different positions.
- **Indexed child edits:** Existing child slots on a parent can be re-selected or deleted by index with `setActiveTemplate <idx>` and `removeTemplate <idx>`.

### Distinct Reference Commands (Don't Confuse Them)
- `ObjectTemplate.addTemplate <Name>` — Permanently attaches a child part to a parent object when spawned.
- `ObjectTemplate.template <Name>` — **Used exclusively on `Emitter` templates** to specify which particle blueprint (`SpriteParticle` or `Particle`) the emitter spawns dynamically.
- `ObjectTemplate.projectileTemplate <Name>` — Used on `FireArms` / `HandFireArms` to specify which `Projectile` blueprint is fired.

### Values, Units & Syntax Details
- **Units:** MKS (meters, kilograms, seconds); some engine timers use 1/30 s ticks.
- **Method `set`-prefix equivalence:** Many commands work with or without `set` (e.g., `geometry` / `setGeometry`, `Grip` / `setGrip`).
- **Control flow & arguments:** `run <path> [args...]` binds `v_arg1`, `v_arg2`, ... (commonly `if v_arg1 == host` for server-only setup). Commands return values with `-> v_*` (e.g., `game.gameMode -> v_mode`, `echo True -> v_is_coop`).
- **Vectors & tuples:** 2D (`29/90`) and 3D (`-0.38/0.95/-1.25`) slash-separated floats; engine/editor exports can emit scientific notation for tiny values (e.g., `6.1e-005`, `8.96462e-006`).
- **Random distributions (`CRD_*`):** `CRD_NONE`, `CRD_UNIFORM`, `CRD_EXPONENTIAL`, `CRD_NORMAL` written as `CRD_TYPE/val1/val2/val3` (common in `Emitter` / `SpriteParticle`).
- **Particle `*OverTime` curves (`|`):** Pipe-separated lifetime keyframes from `0%` to `100%`, either `time%/value` (`sizeOverTime 0/0.2|30/0.66|100/0`) or `time%/R/G/B/A` (`colorRGBAOverTime 0/255/255/255/255|100/128/128/0/0`).
- **Constants:** Verified `c_*` engine enums live in `reference/constants.txt` (e.g., `c_ETCar`, `c_PGFEngineGrip`, `c_PIThrottle`, `c_PIMouseLookX`, `c_SeatShowFullBodySoldier`).

---

## 3. The 6 Main BF1942 Blueprint Trees

Every BF1942 asset is built from one of these standard `ObjectTemplate` trees *(excluding the 6 BF Vietnam-only types listed in MDT `AllTypes.htm`: `ClusterProjectile`, `Hook`, `MusicPlayer`, `Turbulence`, `Winch`, `WireLink`)*:

### 1. Land Vehicle (Car / Jeep / Tank)
```text
PlayerControlObject   <- root (mass, drag, armor, hitpoints, HUD, NetworkableInfo)
└── LodObject         <- switches detail/wreck via LodSelectorTemplate
    ├── Bundle        <- "Complex" (active drivable vehicle)
    │   ├── LodObject <- Cockpit (3P SimpleObject external + 1P Bundle internal)
    │   ├── Camera + SeatObject + EntryPoint  (driver)
    │   ├── Engine    <- c_ETCar / c_ETTank (drivetrain)
    │   │   ├── RotationalBundle (steering hub, c_PIYaw)
    │   │   │   └── Spring (front wheel: c_PGFRollGrip or c_PGFEngineGrip)
    │   │   ├── Spring (rear wheel: c_PGFEngineGrip)
    │   │   └── AnimatedBundle -> Spring (tank treads + road wheels)
    │   ├── Wing      <- optional invisible downforce / yaw stability
    │   ├── PlayerControlObject  <- optional passenger/gunner seat (own Camera/Seat/Entry)
    │   └── RotationalBundle (yaw) -> RotationalBundle (pitch) -> FireArms
    ├── SimpleObject  <- "Simple" (distant low-poly LOD)
    └── SimpleObject  <- "Wreck" (destroyed mesh)
```

### 2. Air & Sea Vehicle Variations
- **Plane:** `PlayerControlObject -> LodObject -> Bundle`, with `Engine` (`c_ETPlane`) holding `LandingGear` + propeller `LodObject`, and the `Bundle` holding aerodynamic `Wing` control surfaces + `FireArms`.
- **Boat / Ship:** Root `PlayerControlObject` with `FloatingBundle` buoyancy points directly on the PCO + `Engine` (`c_ETShip`) + `Wing` rudders + gunner PCOs.

### 3. Mounted Weapon / Turret
```text
RotationalBundle (yaw, c_PIMouseLookX)
└── RotationalBundle (pitch, c_PIMouseLookY)
    ├── Camera (aiming sight)
    └── FireArms (magSize, roundOfFire, velocity)
        ├── projectileTemplate -> Projectile (mesh, material, TTL)
        └── addTemplate        -> EffectBundle (muzzle flash)
```

### 4. Infantry Kit & Hand Weapons
```text
Kit (Assault / Medic / Engineer / AT / Scout)
├── HandFireArms (rifle, pistol, grenade, knife)
│   ├── LodObject (1P + 3P weapon meshes)
│   ├── projectileTemplate -> Projectile
│   └── addTemplate        -> EffectBundle (muzzle flash / shell eject)
└── KitPart (pouches, backpacks, helmets bound to soldier bones)
```

### 5. Visual / Particle Effect
```text
EffectBundle (root effect, timeToLive, optional .ssc sound)
└── Emitter (spawn rate, direction, speed via CRD_*)
    └── template -> SpriteParticle (2D texture + | *OverTime curves)
                 OR Particle (3D StandardMesh debris)
```

### 6. Map / Level Gameplay Objects
```text
ControlPoint (capture radius, team, spawnGroupId)
├── FlagBase / Flag (AnimatedBundle waving flag)
├── SpawnPoint      (infantry spawns tied to ControlPoint group)
└── ObjectSpawner   (spawns a PlayerControlObject vehicle per team)
+ Object.create     (places static SimpleObject / Bundle props, buildings, trees)
```

### Companion Non-`ObjectTemplate` Blueprints
- **`GeometryTemplate`** (`StandardMesh`, `AnimatedMesh`, `TreeMesh`, `SkeletonCollisionMesh`, `patchTerrain`) — 3D meshes and LOD distances (`Geometries.con`).
- **`LodSelectorTemplate`** (`DistCompareSelector2`, `DistCompareSelector`, `DistanceSelector`, `CompareSelector`) — Distance/screen-ratio LOD switching rules.
- **`NetworkableInfo`** (`createNewInfo`, `setPredictionMode PMLinear|PMNone|PMUsePhysics`) — Required in `Network.con` for every multiplayer-synced moving/controllable object.
- **`aiTemplate`** + **`aiTemplatePlugIn`** (`Armament`, `ControlInfo`, `ControlInfo3d`, `Cover`, `Mobile`, `Physical`, `Unit`) — Bot definitions (`AI/Objects.con`).

---

## 4. Standard File Roles & Common Pitfalls

- **Per-object folder (`objects/<Category>/<Name>/`):**
  - `Objects.con` — Root templates, PCOs, LODs, seats, cameras, entry points.
  - `Physics.con` — `Engine`, `Spring`, `RotationalBundle` (steering), `Wing`, `FloatingBundle`, `LandingGear`.
  - `Geometries.con` — `GeometryTemplate` mesh definitions.
  - `Network.con` — `NetworkableInfo.createNewInfo` entries.
  - `Weapons.con` — `FireArms` / `Projectile` definitions.
  - `AI/Objects.con` & `AI/Weapons.con` — Bot `aiTemplate` and plugin wiring.
- **Per-level folder (`bf1942/levels/<Level>/`):**
  - `Init.con` (global entry point), `Terrain.con`, `SkyAndSun.con`, `StaticObjects.con`, plus per-gamemode entry scripts (`Conquest.con`, `Coop.con`, `Ctf.con`, `Tdm.con`) calling `ControlPoints*`, `ObjectSpawns*`, and `SoldierSpawns*`.
- **Common silent pitfalls:**
  - Referencing `setNetworkableInfo FooInfo` without defining `NetworkableInfo.createNewInfo FooInfo` in `Network.con` breaks multiplayer sync.
  - Adding a second `Camera` to the same `PlayerControlObject` seat conflicts with the existing driver camera; move/override the existing one or remove its child slot first (`setActiveTemplate` / `removeTemplate`).
  - Map-level overrides that reuse a base template name silently shadow the base mod's template in VFS order.
