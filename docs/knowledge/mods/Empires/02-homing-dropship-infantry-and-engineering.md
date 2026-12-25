# Empires V0.2 (Krenzo) — Homing Missiles, Dropship Airlift, Infantry & Engine Lessons

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Source:** `Mods/Empires/Archives/Objects.rfa` (`Imperial/` & `Northern_Faction/`), `EMP_BaenIsland.rfa`, `EMP_DesertValley.rfa`, `EMP_GlycenPipeline.rfa`, and `changelog.txt` (`Empires V0.2`, April 10, 2004).
> **Companion Doc:** [01-rts-commander-fog-of-war-and-economy.md](./01-rts-commander-fog-of-war-and-economy.md) — RTS Commander Camera, Fog of War, 3D shoot-to-click menus, `0..999` economy, and Tech Tree.
> **Cross-references:** [Vanilla Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Multiplayer & Networking](../../vanilla-bf1942/10-networking-and-multiplayer.md) · [Engine Limits & Debugging](../../vanilla-bf1942/11-engine-limits-and-debugging.md)

---

## 1. True 3D Autonomous Homing Missiles (`IMP_rocketHoming` & `IMP_shellHoming`)

One of the most ambitious weapons ever scripted in Refractor 1 (`Objects/Empires/Imperial/homing/rocketHoming/Objects.con`, `1,298` lines):

```con
ObjectTemplate.create PlayerControlObject IMP_rocketHoming
ObjectTemplate.drag 0.0001
ObjectTemplate.mass 10
ObjectTemplate.inertiaModifier 0.01/0.01/0.01
ObjectTemplate.hitpoints 10
ObjectTemplate.maxhitpoints 131
ObjectTemplate.addArmorEffect 131 IMP_rocketHoming_TurnReset 0/0/0
ObjectTemplate.addArmorEffect 130 IMP_rocketHoming_1x3-4Turn 0/0/0
ObjectTemplate.addArmorEffect 100 IMP_rocketHoming_1x4-1Turn 0/0/0
ObjectTemplate.addArmorEffect 90  IMP_rocketHoming_1x4Turn 0/0/0
ObjectTemplate.addArmorEffect 70  IMP_rocketHoming_1x2-3Turn 0/0/0
ObjectTemplate.addArmorEffect 50  IMP_rocketHoming_1x3Turn 0/0/0
ObjectTemplate.addArmorEffect 40  IMP_rocketHoming_1x1-2Turn 0/0/0
ObjectTemplate.addArmorEffect 30  IMP_rocketHoming_1x2Turn 0/0/0
ObjectTemplate.addArmorEffect 20  IMP_rocketHoming_1x1Turn 0/0/0
ObjectTemplate.addArmorEffect 0   IMP_e_rocketHoming_destroyRadars 0/0/0
```

- **Closed-Loop 3D Steering Architecture:**
  1. **8-Sector 3D Radar Cone:** The flying rocket PCO (`c_ETRocket`, `torque 1,000,000`, `differential 100,000`) projects **8 invisible radar-probe PCOs** ahead of itself in two forward rings:
     - Near ring (`Radar1x1..1x4`) at `(±5, ±5, +15)`
     - Far ring (`Radar2x1..2x4`) at `(±15, ±15, +44)`
  2. **Sector Detection → HP State Encoding:** When an enemy target enters one of the 8 spatial radar zones, that probe's `SupplyDepot` heals `IMP_rocketHoming` to an exact sector HP code (`20` = quadrant 1, `30` = quadrant 2, `40` = between 1–2, ..., `130` = between 3–4).
  3. **Off-Center Thruster Actuation:** `addArmorEffect <hp>` spawns a steering sub-PCO (`IMP_rocketHoming_1x1Turn_Object`) carrying **angled off-center `c_ETRocket` thrusters** (`setPosition 0/0/0.7`, `setRotation -0.8/0.8/0`) that torque the missile nose toward that quadrant, before `TurnReset` (`131 HP`) restores straight flight.
  4. **Cleanup on Impact:** At `0 HP`, `IMP_e_rocketHoming_destroyRadars` cleans up all 8 spatial radar probes so no orphaned PCOs remain in the world.

### 1.1 1 Hz Hardware Clock Target Beacons & AI-Less Automated Base Defense Turrets (`homingDevices/`)
Verified in `Objects/Empires/homingDevices/IMP_rocketHomingDevice/Objects.con` (and `IMP_shellHomingDevice`):
- Every enemy vehicle/aircraft mounts `IMP_rocketHomingTarget_SD_Object` (`10 HP`), which runs a **continuous `10 HP ↔ 9 HP` oscillator** (`10 HP` self-drains `-1 HP/s` → `9 HP` self-heals `+2 HP/s` → `10 HP`) so its `addArmorEffect` broadcasts refresh continuously.
- Each pulse emits **4 concentric `SupplyDepot` rings**:
  1. **`radius 6` (`IMP_rocketHoming_proximityDetonate_SD`, `-200 HP` on `NF_rocketHoming`):** Proximity-detonation kill ring when a homing missile closes within `6 m`.
  2. **`radius 9` (`IMP_rocketHomingTarget_SD`, `+15 HP` on `NF_rocketHomingRadar_1x1..1x6`):** Inner high-precision tracking ring.
  3. **`radius 29` (`IMP_rocketHomingTarget2_SD`, `+15 HP` on `NF_rocketHomingRadar_2x1..2x6`):** Wide-cone acquisition ring.
  4. **`radius 20` (`IMP_rocketHoming_turretActivate_SD`, `+1 HP` on `NF_rocketTurret_RadarDetector1..5_Object`):** Triggers **AI-less automated base defense turrets** (Rocket Turrets & Shell Turrets fire self-homing missiles at intruding enemy vehicles even on multiplayer servers with **zero bots enabled**).

---

## 2. VTOL Dropship Vehicle Packing & Airlift System (`vehicles/aircraft/transport/`)

Empires implements full RTS **vehicle airlifting** across `7` land vehicles (`KAT`, `APC`, `lightTank`, `mediumTank`, `heavyTank`, `artillery`, `antiAir`) without physics tow-cables:

- **VTOL Flight Rig:** `IMP_transportAircraft` (`75,000 kg`, `500 HP`, `6` interior troop seats + `LandingGear` at `25 m`/`23 m` gear height) mounts a tilting **`RotationalBundle IMP_transportAircraft_VTOL_Engine_Mount`** (`±45°` pitch & roll via `c_PIPitch` / `c_PIRoll`) for hovering pickups and landings.
- **Two Ways to Crate a Vehicle (`changelog.txt` v0.19+):**
  1. **Factory-to-Airlift:** Placing a Commander vehicle build crate near the Aircraft Factory spawns a **Vehicle Cargo Crate** instead of the vehicle itself.
  2. **Field Vehicle Packing (`PIPitch` Hold):** Any friendly vehicle at **100% HP** within `50 m` of an **empty Dropship** (and `>50 m` from other cargo crates) can hold **Pitch Up (Up Arrow) for 4–8 seconds** → plays a `"bail out"` voice warning and gives `10 s` to exit → self-drains HP to `0` → spawns its **Vehicle Cargo Crate** in place.
- **19-State Odd/Even HP-Encoded Cargo Register (`IMP_transportAircraft_cargoVariable_Object`, `Weapons.con` — `1,095` lines):**
  - `83 HP` (`Heal`) / **`84 HP` (`GiveAmmo` = Empty)**: While empty, broadcasts `IMP_dropship_createCargo_Heal_SD` to unlock `PIPitch` self-crating on nearby full-HP friendly vehicles.
  - **`85 HP` (`PickupCargo`)**: Pilot presses RMB (`+1 HP` via `0.3 s` `cargoPickup_SD`, `radius 5`) to query ground crates (`86 HP` `Stabilize` if none found).
  - **7 Paired Odd/Even Vehicle Slots (`87/88` AA, `89/90` Artillery, `91/92` Heavy Tank, `93/94` Medium Tank, `95/96` Light Tank, `97/98` APC, `99/100` KAT):**
    - A nearby ground crate heals `cargoVariable_Object` from `85` to its unique **odd HP** (`87..99`), triggering `IMP_e_cargoVariable_KillCrate` — deleting the ground crate (`radius 50`, `-200 HP`) and displaying the cockpit `"deploy cargo"` icon at `-0.4059/2.0662/6.9004`.
    - Landing and pressing RMB adds **`+1 HP` (odd → even `88..100`)**, spawning that exact carried vehicle behind the Dropship before `101 HP` (`Reset_EB`, `-15 HP`) resets the register to `84 HP`.

---

## 3. Universal Physics-Anchor Pattern & Infantry Class Abilities (`Imperial/infantry/`)

### 3.1 The "Physics-Anchor-to-Static-Object" Ground-Snap Pattern
Used across Engineer walls/turrets, Medic flags, Scout disguises, and dropped buildings (`IMP_engyTurretAnchor_Object`, `IMP_scoutBushesAnchor_Object`, `IMP_medicMediFlagAnchor_Object`):
- Spawns a heavy mobile PCO (`hasMobilePhysics 1`, **`gravityModifier 1000`**, `mass 25000`, `hitpoints 100`, `criticalDamage 100`, `hpLostWhileCriticalDamage 35` ≈ 2.8 s lifetime).
- Slams straight down onto the terrain slope, waits `1 s` (`SpawnDelayAtStart 1`), spawns the final static `hasMobilePhysics 0` PCO at **`0/-0.7/0`** (embedded `70 cm` into the terrain so soldiers cannot crawl underneath on uneven hills!), then cleanly self-destructs (`timetoliveafterdeath 0`).

### 3.2 Handheld 3D Infantry Build Menus & Class Abilities
- **Weapon-Bound Floating 3D Menus (`IMP_engySpawnMenu` — `990` lines, plus `medicSpawnMenu` & `scoutSpawnMenu`):**
  - `HandFireArms IMP_engySpawnMenu` (`itemIndex 5`, `velocity 0`, `magSize 1`, `numOfMag 999`) fires a zero-velocity invisible projectile (`TTL 1`) that spawns a floating 3D build menu `2.1 m` directly in front of the soldier (`setPosition 0/0/2.1`).
  - The `HandFireArms` itself mounts `IMP_engyBuildMenuVisible_SD` (`radius 2.5`, `+1 HP/s` on `IMP_engyBuildMenu_Object`) — keeping the menu alive only while slot 5 is equipped, so switching weapons closes the 3D menu automatically.
- **Engineer Snappable Chained Walls (`engyWallStraight`, `engyWallCorner`, `engyWallU`), Deconstruct Tool & 5-Turret Cap (`engyTurretLimiter`):**
  - Each `600 HP` wall is an **enterable PCO** (`Vehicle/Icon_wall.tga`, `dontClearTeamOnExit 1`) with end support struts; entering an existing wall rotates a builder turret to align and spawn adjacent connecting wall segments cleanly on either side.
  - `IMP_engyKillProxObject_Object` (`1 HP`, `criticalDamage 1`, `radius 7`, `-1000 HP` on `engyTurret` and `engyWall*`) provides an instant "Deconstruct Nearby Structure" option.
  - `engyTurretLimiter` spawns at **`hitpoints 45 / maxhitpoints 50`**. Each placed turret heals the limiter `+1 HP`; at **`50 HP`**, `addArmorEffect 50` spawns `IMP_engyTurretLimiterRestrict_Object`, locking out further turrets until one is destroyed (`49 HP` resets the lock via `radius 9999` `SupplyDepot`).
- **Scout Prop-Hunt Disguise (`scoutBushes`, `scoutRock`, `scoutDummy`):** Deploys an enterable `30 HP` prop PCO (`IMP_scoutBushes_Object` using map-specific `emp_levelSpecificGrass`, blank minimap icon, `Vehicle/Icon_grass.tga` HUD, `5` hidden passenger seats) — scouts literally enter the bush or rock to hide in plain sight (`scoutDummy` deploys a `2`-minute invisible decoy/cooldown).
- **Assault Shield & Passive Medic/Engineer Auras:** `assaultShield` (`25 HP` deployable cover), `medicAura` (`99,999 HP` `holdObject 1` PCO emitting a `radius 10` `+1 HP/s` team soldier heal aura + boosting `IMP_mediFlagHeal_SD`), `engyAura`, and `medicFlag`.
- **Clone Tooling Artifact (`Objects/Empires/TextReplacerv1.4e.exe`):** Krenzo mirrored the entire `610`-file `Imperial` (`IMP_`) logic tree into `Northern_Faction` (`NF_`) via automated text replacement.

---

## 4. Battle-Tested Engine Limits & MP Crash Rules (`changelog.txt`)

Krenzo's `37 KB` `changelog.txt` documents hard-won Refractor 1 engine limits verified in live multiplayer testing:

| Verified Rule | Cause & Fix (Empires `changelog.txt`) |
|---|---|
| **>4 Active/Networked Tank Tread `Spring` Wheels Crash Without `PreCache.con`** (`v0.194`) | When `PreCache.con` is removed from maps (so vehicles instantiate dynamically from factory `ObjectSpawner`s mid-match), tanks with **>4 active networked `Spring` wheels** crash on spawn. Fix: keep **only 4 wheels with `setNetworkableInfo SpringInfo`** (FL/FR/BL/BR) and omit `setNetworkableInfo` on extra cosmetic roadwheels (`IMP_heavyTankWheelDummyL/R`, `IMP_heavyTankSWheelL/R`). |
| **Dedicated `NetworkableInfo` Per Dynamic Template** | Sharing a single `NetworkableInfo` across unrelated spawned PCOs caused crashes and join-in-progress failures; Empires assigns distinct `NetworkableInfo` definitions per object class. |
| **Remove Prediction (`PMNone`) on Non-Vehicles** | Applying `PMLinear` prediction to static/logic PCOs wasted bandwidth and caused jitter/desync; remove prediction on non-mobile logic objects. |
| **Position `1` (`PcoId 0`) Crash on Non-Drivable Menu/Building PCOs** | Pressing `1` while inside a Commander camera, factory, or radar PCO crashed the client if position `0` wasn't properly defined/guarded. |
| **Dedicated Server Content Stripping (`v0.193`)** | Dedicated Linux/Windows servers run cleanly on stripped builds containing **no textures or sounds** (`.con`/collision `.sm` only). |
| **Per-Map Grass Disguise & Level Architecture** | Maps (`EMP_BaenIsland`, `EMP_DesertValley`, `EMP_GlycenPipeline`) define map-specific `emp_levelSpecificGrass` templates and `textureManager.alternativePath` overrides so Scout bush disguises blend with each map's biome. |
