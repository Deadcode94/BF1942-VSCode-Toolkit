# Galactic Conquest 8.5 (`Mods/GCMOD`) — Mod Overview & Refractor 1 Mechanics

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope & Provenance:** Archive-verified technical analysis of **Galactic Conquest 8.5** (`Mods/GCMOD/`), covering the base mod cascade, archive architecture, live `.bik` video shaders, custom armor/damage system, walkers, repulsorlift craft, VTOL starfighters, remote-controlled droids, and infantry sci-fi gadgets.
>
> **Companion document:** [GCMOD Levels, Space Objectives & Podracing](./02-levels-space-and-podrace.md) · **Related references:** [Vanilla Objects & Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Vanilla Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [XPack2 Vehicles & Mechanics](../xpack2/01-vehicles-and-mechanics.md) · [XPack2 Objectives & Levels](../xpack2/02-weapons-materials-objectives-and-levels.md) · [Interstate Epic `.bik` Shaders](../interstateEpic/01-interstate-epic-delta.md) · [Throw `ActiveKitPart`](../Throw/01-throw-architecture-and-mechanics.md)

---

## 1. Mod Cascade & Archive Footprint

`Mods/GCMOD/init.con` layers `GCMOD` (`v8.5`) directly over vanilla `bf1942`:

```text
game.setCustomGameName GCMOD
game.addModPath Mods/GCMOD/
game.addModPath Mods/bf1942/
game.setCustomGameVersion 8.5
```

| Archive / Asset | Size | Entries | Highlights |
|---|---:|---:|---|
| `Archives/objects.rfa` | `1.38 MB` | `2,794` | `1,175` Buildings, `950` Vehicles (`99` vehicle folders: `46` Air/Space, `47` Land, `2` Sea), `185` Effects, `157` HandWeapons (`37` folders), `94` Soldiers (`11` types), `57` Items, `28` Stationary_Weapons |
| `Archives/standardmesh.rfa` | `69.16 MB` | `2,781` | Walkers, Starfighters, Capital Ships, Droids, Blasters, Death Star / Hoth / Endor / Tatooine architecture |
| `Archives/texture.rfa` | `272.92 MB` | `3,950` | Full Star Wars texture replacement |
| `Archives/sound.rfa` | `251.48 MB` | `2,654` | Blasters, TIE screams, walker footsteps, droid beeps, Star Wars voiceovers & ambience |
| `Archives/animations.rfa` | `8.78 MB` | `1,665` | Custom weapon/soldier/droid skeletons and `.baf` animations |
| `Archives/menu.rfa` | `17.41 MB` | `561` | Complete sci-fi UI, HUD, and class/vehicle icon overhaul |
| `Archives/treemesh.rfa` | `6.99 MB` | `25` | Endor redwoods & alien flora |
| `Archives/Font.rfa` | `0.27 MB` | `6` | Custom Star Wars HUD/menu bitmap fonts |
| `Archives/bf1942/game.rfa` | `0.10 MB` | `78` | **9 custom `GCMOD*Armor*.con` tiers** + **42 custom `damage_system/*.con` tables** |
| `Movies/*.bik` + `Music/*.bik` | `66.15 MB` + `20.28 MB` | `21` + `13` | **Live in-world 3D `.bik` video textures** + planet-specific music (`bonusrace`, `deathstar`, `hoth`, `judicator`, `tanaab`, `tatooine`) |
| `Archives/bf1942/levels/*.rfa` | `30` maps | `3.4–59.3 MB` | Conquest, CTF, TDM, Push, and 4 `ObjectiveMode` space/assault maps (see [companion doc](./02-levels-space-and-podrace.md)) |

### Live In-World `.bik` Video Textures (`standardmesh.rfa`)
`GCMOD` uses loose `.bik` files in `Movies/` directly inside StandardMesh `.rs` shaders to render animated cockpit displays, blinking explosives, and flickering holograms on 3D geometry:

| `.rs` Shader | `.bik` Video Texture(s) | In-World Use |
|---|---|---|
| `StandardMesh/Vehicles/TieFighter/tie_cockpit.rs` | `Movies/tietest.bik` | Animated TIE Fighter cockpit targeting HUD |
| `StandardMesh/Vehicles/R2D2x/R2D2x_Projector.rs` | `Movies/R2_projector2.bik` | Animated R2-D2 hologram beam |
| `StandardMesh/Vehicles/R2/r2_head.rs` | `Movies/r2.bik` | Blinking R2-D2 dome lights |
| `StandardMesh/Vehicles/MouseDroidControl/mousedroid_control.rs` | `Movies/pro2.bik`, `Movies/New_Pro.bik` | Live animated remote-droid operator monitors |
| `StandardMesh/Buildings/Hoth/SuperEcho/echo_contpan.rs` | `Movies/hud2.bik`, `Movies/TieHud1_1.bik` | Animated Echo Base command consoles |
| `StandardMesh/ammobox_m1.rs`, `detpack.rs`, `rebmine.rs` | `ammobox_m1.bik`, `detpack.bik`, `reb_av_mine.bik` | Pulsing indicator LEDs on crates, detpacks, and AV mines |

*(Additional cockpit and energy-clutch `.bik` shaders live inside `GC_Podrace.rfa` — `PodRacerCockpit.bik`, `Gasgano_EnergyClutch.bik`, `Teemto_EnergyClutch.bik`.)*

---

## 2. Custom Material & 9-Tier Armor System (`game.rfa`)

Rather than squeezing Star Wars shields, starfighters, walkers, and capital ships into vanilla WW2 armor IDs, `GCMOD` defines dedicated material ranges (`700–750` for infantry/special weapons, `801–833` for vehicle/capital armor, plus `543–554` for special ordnance) across `9` `GCMOD*Armor*.con` collision-armor files and `42` `damage_system/*.con` tables:

| Armor Tier File | Primary Material ID | Typical Units |
|---|---:|---|
| `GCMODLightArmor1.con` | `801` | Starfighters (`X-Wing`, `AWing`, `B-Wing`, `YWing`, `TIE` variants, `Snowspeeder`, `Cloudcar`, `EscapePod`), droids (`MouseDroid`, `R2D2`), `BactaTank`, `CammoPlace` |
| `GCMODLightArmor2.con` | `802` | Light repulsor/scout vehicles |
| `GCMODMediumArmor1.con` | `811` | `ATST`, `MilleniumFalcon`, `Slave1`, `Lambda`, `DestroyableSG`, `endor_bunkerdoor` |
| `GCMODMediumArmor2.con` | `812` | **`ATAT`** heavy walker |
| `GCMODCapitalArmor1.con` | `821` | **Capital ships & station targets** (`ISD`, `NebulonB`, `Carrack`, `Lancer`, `Runner`, `ds_objective_new` Death Star Reactor) |
| `GCMODHeavyArmor1..3.con` | `831`, `832`, `833` | Heavy armored ground vehicles and fortified turrets |

`damage_system/*.con` splits every major weapon family into separate `*Direct.con` and `*Splash.con` tables (`LightLaser`, `MediumLaser`, `HeavyBlaster`, `CapitalLaser`, `BeamLaser`, `ProtonTorpedo`, `Rocket1`, `Rocket2`, `SpaceRocket`, `Artillary`, `MediumExplosive`, `Grenade1`), plus individual blaster files (`E11`, `E11Sniper`, `A295`, `DH17`, `DL44`, `Dressilian`, `Kylan`, `Razor`, `Lethal_Injection`).

---

## 3. Walkers (`ATAT` & `ATST`)

### 3.1 Mechanical Walking AT-AT (`objects/Vehicles/Land/ATAT/`)
Refractor 1 has no native inverse-kinematics or skeletal vehicle legs. `GCMOD` engineers a giant walking **`ATAT`** (`mass 1,000,000`, `850 HP`, `material 812`, onboard `atatde_soldierspawn`, exit at `0/16.3845/7`) by decoupling **locomotion** from **leg animation**:
1. **Hidden Tank Chassis:** `atatdedummyengine` (`c_ETTank`, `torque 60`, `differential 1`, `maxSpeed 0/0/5`) drives 4 invisible wheel springs (`atatdedummyfrontwheelr/l`, `atatdedummybackspringr/l`), with front wheels steering `±20°` via `c_PIYaw`.
2. **Throttle-Driven Crank-and-Linkage Legs:** All four legs are multi-stage nested `RotationalBundle` chains (`drive_wheelfl` → `upperlegfl` → `lowerlegfl` → `drive_wheellfoot` → `footsegmentrot` → `footl`, mirrored for `FR`, `BL`, `BR`) bound to **`ObjectTemplate.setInputToYaw c_PIThrottle`** with unbounded **`minRotation 0/0/0` / `maxRotation 0/0/0`**. Holding forward throttle spins the nested cranks in sync, producing a smooth, continuous mechanical stride without any animation script.
3. **Lethal Crushing Feet:** Each animated foot assembly (`footsegmentrot` / `footsegmentrotr`) mounts **`Obstacle atatde_footcrush`** (`geometry footcrush`) alongside zero-strength visual `Spring footl`/`footr`, so infantry caught underneath a stepping AT-AT foot are physically crushed.

### 3.2 `ATST` Scout Walker (`objects/Vehicles/Land/ATST/`)
- `mass 100,000`, `355 HP`, `material 811`, `damageFromWater 0`.
- Uses a `c_ETCar` dummy chassis (`ATSTDummyEngine`, `torque 5`, `differential 5`, 4 hidden springs at `strength 25` / `damping 5`) paired with articulated throttle-driven leg bundles and an independent mouse-aimed turret head (`ATSTDesert` and `ATSTEndor` camo variants included).

---

## 4. Repulsorlift Craft, Starfighters & Capital Ships

### 4.1 Repulsorlift / Hover Vehicles (`Land/`)
- **`Speederbike`** (`Speederbike/Physics.con`): Combines a **`c_ETPlane` thrust engine** (`torque 100`, `differential 15`, `c_PIThrottle`) + a **`c_ETPlane` tail yaw thruster** (`setInputToRoll c_PIYaw`, `torque 7`) + a constant-force **`SpeederbikeDEngine`** (`minRotation 0/0/99`) gliding on 4 invisible hover springs (`SpeederbikeFrontWheelR/L`, `BackSpringR/L`).
- **`Landspeeder`**: Hybrid **`c_ETCar`** (`torque 110`, `diff 30`) + **`c_ETPlane GravEngine`** (`torque 10`, `diff 7`) hovering on stiff `strength 40` springs.
- **`Uplift` (Repulsorlift Elevator)**: Stationary/vertical hover platform (`mass 3000`, `drag 15`, `50 HP`) stacking **`FloatingBundle UPlift_Floater`** (`setHullHeight 30000`, locked `min/maxRotation 0/5/0`) with a vertical `c_ETPlane UpliftEngine` (`torque 50`, `c_PIThrottle`) and `strength 30`/`damping 12` cushion springs.

### 4.2 Starfighters, S-Foils via `LandingGear` & Capital Ships (`Air/`)

| Craft | Mass | HP | Mat | Torque | Spawns | `LandingGear` | VTOL | Weapons | Notes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `X-Wing` | `2,750` | `90` | `801` | `160` | `0` | `3` | Yes | `6` | Auto-opening **S-Foils + canopy** via `LandingGear` + `X-WingVTOLEngineRack` + `R2D2DummyEngine` |
| `AWing` | `2,500` | `65` | `801` | `100` | `0` | `0` | Yes | `2` | High-speed interceptor |
| `B-Wing` | `2,750` | `180` | `801` | `190` | `0` | `3` | Yes | `4` | Heavy assault fighter with articulating wings (`3× LandingGear`) |
| `YWing` | `2,500` | `130` | `801` | — | `0` | `0` | Yes | `3` | Bomber with rear ion/laser turret |
| `TieFighter` | `2,500` | `55` | `801` | `100` | `0` | `0` | Yes | `1` | Fragile agile fighter; live `tietest.bik` cockpit HUD |
| `TieInterceptor` | `2,500` | `80` | `801` | `100` | `0` | `0` | Yes | `2` | Upgraded Imperial interceptor |
| `TieBomber` | `3,000` | `80` | `801` | `160` | `0` | `0` | Yes | `3` | Heavy ordnance bomber |
| `TieAdvanced` | `2,500` | `130` | `801` | `100` | `1` | `0` | Yes | `1` | Vader's TIE (`GC_DeathStar` hero fighter with spawn) |
| `Snowspeeder` | `2,500` | `68` | `801` | `100` | `0` | `0` | Yes | `3` | Forward lasers + rear gunner + alt-fire `Harpoon_Weapon` (`HSS` winged rocket projectile, `c_ETRocket` `torque 210`, `ProximityFusePrimer 0.1`, `radius 10`) |
| `MilleniumFalcon` | `13,000` | `600` | `811` | `25` | `1` | `1` | Yes | `2` | Multi-crew transport with mobile `SpawnPoint` & 4 sub-PCO turret seats |
| `Slave1` | `3,000` | `85` | `811` | `65` | `0` | `1` | Yes | `3` | VTOL gunship with pivoting gear |
| `Lambda` | `3,000` | `600` | `811` | `65` | `0` | `9` | Yes | `2` | Imperial shuttle with **9 `LandingGear` assemblies** (folding wings & boarding ramp) |
| `Cloudcar` | `2,500` | `70` | `801` | `23` | `0` | `0` | Yes | `2` | Twin-pod Bespin patrol craft |
| `EscapePod` | `2,500` | `5` | `801` | `500` | `0` | `0` | Yes | `2` | High-thrust emergency escape pod |
| `NebulonB` | `100,000` | `5,000` | `821` | `2` | `2` | `0` | No | `2` | Flyable Rebel frigate with 2 mobile `SpawnPoint`s |
| `Carrack` | `100,000` | `5,500` | `821` | `3` | `2` | `0` | No | `2` | Flyable Imperial light cruiser (`2` spawns) |
| `Lancer` | `50,000` | `2,500` | `821` | `7` | `2` | `0` | No | `2` | Anti-starfighter frigate (`2` spawns) |
| `Runner` | `50,000` | `1,300` | `821` | `13` | `2` | `0` | No | `2` | Corellian Corvette / Blockade Runner (`2` spawns) |
| `ISD` | `4,500` | `5,500` | `821` | *(static)* | `0` | `0` | No | `0` | Imperial Star Destroyer setpiece hull |

#### Signature `LandingGear` S-Foil & Canopy Automation (`X-Wing`)
`X-Wing/Objects.con` defines **`X-WingS_Foil_1`**, **`X-WingS_Foil_2`**, and **`Transparisteel_Canopy`** as `LandingGear` templates triggered by height and engine throttle:
```text
ObjectTemplate.create LandingGear Transparisteel_Canopy
ObjectTemplate.setMinRotation 0/-28/0
ObjectTemplate.setGearDownHeight 2.75
ObjectTemplate.setGearUpHeight 2.76
ObjectTemplate.setGearDownEngineInput 0.09
ObjectTemplate.setGearUpEngineInput 0.1
```
Increasing throttle above `0.1` or lifting off above `2.76 m` automatically closes the `-28°` cockpit canopy and opens both S-foil assemblies — with all four `XWing_Laser_Cannon` barrels physically mounted directly onto the pivoting `LandingGear` wingtips so the cannon muzzles move with the wings.

#### VTOL Hangar Launch (`*VTOLEngineRack`), Carrier Hangars & Guided-Style Rockets
- **VTOL Hangar Launch:** Every starfighter in the matrix mounts a VTOL thruster rack (`RotationalBundle` tilting a secondary `c_ETPlane` engine), allowing pilots to hover vertically off flat landing pads and fly straight out of enclosed capital-ship hangars.
- **All-in-One `50,000 HP` Space Carrier Hangar PCO (`Air/tan_nebfrigate_hanger`):** Packages an entire fleet staging bay inside one destructible `50,000 HP` (`material 821`) PCO: `5` embedded vehicle `ObjectSpawner`s (`falconspawner2`, `runnerspawner2/3`, `NebulonBAWingspawner2`, `NebulonBXWingspawner2`), `2× alliedairplaneammo` rearm depots, and `NebulonBSoldierSpawn`.
- **6-Barrel Winged-Rocket Turret (`Land/I.M.D.S` + `I.M.D.S_Missile`):** `I.M.D.S` (`160 HP`) registers `6× addFireArmsPosition` pods with `visibleDummyProjectileTemplate I.M.D.SMissileDummy` launching self-propelled winged `c_ETRocket` missiles (`torque 50`, `setWingLift 0.1`).
- **Rail-Guided Hover Tram vs. Wheeled Trolley (`Tramcar` / `EchoTrolley`):** `Tramcar` propels itself along tracks with a high-torque `c_ETPlane` engine (`torque 200`) on stiff `strength 30` guide springs, whereas `EchoTrolley` uses a `±35°` steered `c_ETCar` chassis (`torque 6`).

---

## 5. Remote-Controlled Droids (PCO-as-Projectile)

`GCMOD` implements four remotely operated droid consoles (`MouseDroidControl`, `probedroidcontrol`, `R5D4Control`, `R5D4ControlImperial`, `sentrycontrol`) using Refractor 1's **PCO-as-projectile** pattern:

```text
ObjectTemplate.create FireArms MouseDroid_Launcher
ObjectTemplate.projectileTemplate MouseDroid
ObjectTemplate.visibleDummyProjectileTemplate MouseDroid_Dummy
```

1. The player enters a stationary `100 HP` console (`MouseDroidControl`, decorated with animated `.bik` monitors `pro2.bik`/`New_Pro.bik`) showing the docked dummy droid (`visibleDummyProjectileTemplate`).
2. Firing launches a real playable `PlayerControlObject` (`MouseDroid`, `15 HP`; `probedroid`, hovering recon droid; `R5D4Droid`; `Sentry`) directly as the weapon's `projectileTemplate`.
3. The engine automatically transfers camera and vehicle input to the launched droid while the operator's soldier stays protected at the console.

#### Notable Droid & Drone Mechanics
- **Ranged Repair-Beam Gun via `SupplyDepot`-Carrying `Projectile` (`R5D4Droid/Weapons.con`):**
  - `R5D4RepairWeapon` fires an invisible `0.1 s`, `material 0` (zero-damage) `R5D4RepairProjectile` that attaches **`SupplyDepot R5D4RepairPoint`** alongside a visual blue beam (`R5D4DummyProjectile` + `e_laser1blue`). Firing welds and repairs friendly vehicles from a distance without needing a melee `RepairPack`.
- **Alt-Fire Burst-Dash Hover Drone (`Air/Sentry`):**
  - A `2 HP` (`destroyOnExit 1`) remote hover drone combining a `c_ETCar` base, a `c_PIThrottle` hover engine, and a secondary **`c_PIAltFire` burst thruster (`SentrymoveEngine`, `c_ETPlane`, `torque 200`)** so right-click dashes the drone rapidly through corridors.
- **Launch Capsules (`Land/DroidCapsule`, `ImpCapsule`):**
  - Stationary `10 HP` launch pods embedding `R2DroidLauncher` / `projxLauncher` + `CapsuleSupplyDepot` (`destroyOnExit 1` on `ImpCapsule`).

---

## 6. Infantry Kits, Sprint `ActiveKitPart` & Sci-Fi Gadgets

### 6.1 Class Roster & `ActiveKitPart` Tricks (`EmpireKit` / `RebelKit`)
Every standard kit attaches **`ActiveKitPart NoChute`** (`objects/Items/Common/Objects.con`, zero thrust + `OverrideAirMovementInhibitations 1` on `backpack`) to cleanly disable vanilla WW2 parachutes. Both Scout kits also attach **`ActiveKitPart Sprint` / `Sprint2`** — repurposing XPack2's jetpack with **purely horizontal forward thrust (`setActiveAcceleration 0/0/90`)** to give Refractor 1 an actual infantry sprint button!

| Role | Empire Kit (`EmpireKit`) | Rebel Kit (`RebelKit`) |
|---|---|---|
| **Scout** | `E-11Sniper`, `KnifeAllies`, `Cammo`, `BinocularsRebel`, **`Sprint2`**, `NoChute` | `DressilianRifle`, `KnifeAllies`, `Cammo`, `BinocularsRebel`, **`Sprint`**, `NoChute` |
| **Trooper** | `E-11`, `SpeederPistol`, `KnifeAxis`, `cryoban`, `NoChute` | `A295`, `Dl44`, `KnifeAllies`, `ConcussionGrenade`, `NoChute` |
| **AT** | `Flechette` (`RocketProjectile1`), `speederpistol`, `KnifeAxis`, `Impmine`, `NoChute` | `PLX-2M`, `DH-17`, `KnifeAllies`, `RebMine`, `NoChute` |
| **Medic** | `disruptor2`, `lethal_injection` (`mat 750` melee), `Imperialgasgren`, `NoChute` | `disruptor`, `lethal_injection`, `gasgren`, `NoChute` |
| **Engineer** | `speederpistol`, `KnifeAxis`, `Build_Shield`, `Detonator`, `NoChute` | `Dl44`, `KnifeAllies`, `Build_Shield`, `Detonator`, `NoChute` |

### 6.2 Signature Sci-Fi Infantry Gadgets
- **Poison Gas Grenade via Spinning Invisible Blades (`handweapons/gasgren`):**
  - Because Refractor 1 has no native DoT gas volume, `gasgrenProjectile` (`explosionDamage 0`) mounts a **`RotationalBundle gasgrenblades` spinning continuously at `-350°/s`** carrying an invisible **`Obstacle bladeobstical`** (`geometry gasgrenblades`) hidden inside `e_SmokeGrenade2`/`e_SmokeGrenade3`. Anyone standing in the cloud is rapidly sliced by the rotating barbed-wire obstacle.
- **Deployable 4-Minute Energy Shield (`handweapons/Build_Shield`):**
  - Fires `ShieldProjectile` (`velocity 3`, `mass 130`, `timeToLive 240 s`) carrying **`Obstacle ShieldBlock`** (`damage 0`) + `e_glowShield`, erecting a temporary solid bullet-blocking barrier anywhere on the battlefield.
- **Deployable Camouflage Disguise (`Cammo` → `CammoPlace`) & E-Web (`BuildEweb`):**
  - `Cammo` fires a 1-second `ObjectSpawner` projectile (`BuildCammo`) that deploys stationary `PlayerControlObject CammoPlace` (`addTemplate STOPENGINE`) — an enterable camouflage disguise shell. `BuildEweb` similarly deploys a manned E-Web heavy repeater (`Eweb_Base`).
- **Working Laser Sight (`handweapons/LaserSightAddon.con`):**
  - Attaches a secondary alt-fire `FireArms LaserSightAddon` (`setInputFire c_PIAltFire`, `roundOfFire 10`, `setIsFirstPersonPart 0`) firing zero-gravity `LaserSightProjectile` (`timeToLive 5`).
- **Enterable Healing Pod & No-Fly Airspace Kill Zones:**
  - `Land/BactaTank` (`30 HP` PCO) embeds `SupplyDepot bactatank_heal` (`radius 0.5`, `setHealth -1 4.0 0`) around an enterable tank seat.
  - `Stationary_Weapons/impnofly` & `rebnofly` are invisible `radius 400` `SupplyDepot` domes (`workOnVehicles 0`, `workOnSoldiers 1`, `setHealth -1 -15 0`) that drain `-15 HP/s` from trespassing pilots/soldiers in restricted airspace or enemy hangars.

---

## 7. Key Base-Mod Refractor 1 Patterns Worth Reusing

| Pattern | Mechanism | Where Used |
|---|---|---|
| **Mechanical walking legs + crushing feet** | Hidden `c_ETTank`/`c_ETCar` chassis + nested `RotationalBundle` crank chains (`min/max 0/0/0`, `setInputToYaw c_PIThrottle`) + foot `Obstacle` | `ATAT` (`atatde_footcrush`), `ATST` |
| **Auto-opening wings / cockpit canopy** | `LandingGear` triggered by `setGearDownHeight` / `setGearUpEngineInput`, with `FireArms` mounted on the moving `LandingGear` | `X-Wing` S-foils & canopy, `B-Wing`, `Lambda` (9 gears) |
| **Remote-controlled vehicle / droid** | Stationary operator PCO firing a playable PCO directly as `ObjectTemplate.projectileTemplate` + `visibleDummyProjectileTemplate` | `MouseDroidControl`, `probedroidcontrol`, `R5D4Control`, `sentrycontrol` |
| **Ranged vehicle repair beam** | `FireArms` firing a short-lived `material 0` `Projectile` carrying a `SupplyDepot` alongside a visual laser effect | `R5D4Droid` (`R5D4RepairProjectile` → `R5D4RepairPoint`) |
| **Alt-fire burst-dash thruster** | Secondary `c_ETPlane` engine bound to `setInputToRoll c_PIAltFire` (`torque 200`) on a hover drone | `Air/Sentry` (`SentrymoveEngine`) |
| **Infantry sprint button** | `ActiveKitPart` with purely horizontal forward acceleration (`setActiveAcceleration 0/0/90`) | `Empire_Scout` (`Sprint2`), `Rebel_Scout` (`Sprint`) |
| **Poison gas damage cloud** | `Projectile` (`explosionDamage 0`) + `RotationalBundle` (`setContinousRotationSpeed -350/0/0`) + invisible `Obstacle` inside smoke emitter | `gasgren` (`gasgrenblades` / `bladeobstical`) |
| **Deployable solid energy shield** | Low-velocity `Projectile` (`timeToLive 240`, `mass 130`) mounting zero-damage `Obstacle` + glow effect | `Build_Shield` (`ShieldBlock`) |
| **Airspace / hangar no-fly kill dome** | `Bundle` + `SupplyDepot` (`radius 400`, `workOnSoldiers 1`, `setHealth -1 -15 0`) | `impnofly`, `rebnofly` |
| **Live animated 3D HUDs & holograms** | Loose `Movies/*.bik` files referenced directly as `texture` paths inside `.rs` subshaders | `tie_cockpit.rs`, `R2D2x_Projector.rs`, `mousedroid_control.rs`, `echo_contpan.rs` |
