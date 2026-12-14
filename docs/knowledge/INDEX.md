# Battlefield 1942 (Refractor 1) — Knowledge Base Master Index

> **Purpose:** Task-oriented routing hub for humans and AI agents authoring or debugging **Battlefield 1942 (Refractor 1)** mods. Every fact in this knowledge base is empirically verified against live game and community-mod `.rfa` archives.
>
> **Deterministic Authoring Workflow:**
> 1. **Start here** — find your goal in the [Task-Oriented Pattern Matrix](#2-task-oriented-pattern--mechanic-matrix) below.
> 2. **Ground syntax & engine rules** in [bf1942-basics.md](./bf1942-basics.md) and [`vanilla-bf1942/`](#1-document-directory) (`01`–`13`, including MP networking, engine limits, binary asset contracts, and effects/particles).
> 3. **Look up exact properties, types & constants** via the read-only CLI [bf42_doc.py](../../Scripts/tools/bf42_doc.py) (queries `data/mdt-docs.json` without loading the full 999 KB file):
>    - `python Scripts/tools/bf42_doc.py doc <prop>` — signature, valid types, description, and arg ranges (`set`-prefix aware)
>    - `python Scripts/tools/bf42_doc.py type <TypeName> [--filter <substr>]` — exact `BF1942_r.exe`-supported properties for a template type (`--list` for all 53 types)
>    - `python Scripts/tools/bf42_doc.py const <substr>` — search all 254 `c_*` constants and enums
>    - `python Scripts/tools/bf42_doc.py search <keyword> [--type <Type>] [--class <Class>]` — search property names, usage, and descriptions
>    - `python Scripts/tools/bf42_doc.py check <TypeName> <prop>` — exit `0` if valid on that type in `BF1942_r.exe`, `1` if invalid (+ prints valid types)
> 4. **Validate deterministically** with [bf42_tool.py](../../Scripts/tools/bf42_tool.py) (checks template references, `BF1942_r.exe`-supported properties, constants, cross-level dependencies, and BF2 anti-poisoning). Never invent `.con` commands or introduce BF2 syntax (`.tweak`, `activeSafe`, `GenericFireArm`, `newCar2`, `import bf2`).

---

## 1. Document Directory

### Core Engine Reference (Vanilla BF1942)
| File | Scope |
|---|---|
| [bf1942-basics.md](./bf1942-basics.md) | `.con` mental model (`create`/`active`/`addTemplate`), blueprint trees, coordinate/unit rules, common pitfalls |
| [01-architecture-and-archives.md](./vanilla-bf1942/01-architecture-and-archives.md) | Mod cascade, `.rfa` load order, `Init.con`, archive layout |
| [02-objects-and-archetypes.md](./vanilla-bf1942/02-objects-and-archetypes.md) | Land/Air/Sea vehicle trees, weapons, infantry `BFSoldier`, kits, `KitPart`s |
| [03-materials-and-damage.md](./vanilla-bf1942/03-materials-and-damage.md) | `MaterialManager`, terrain physics (`0`–`15`), directional armor (`39`–`76`), `.sm` collision materials, weapon attack groups (`199`–`257`) |
| [03-material-damage-matrix.csv](./vanilla-bf1942/03-material-damage-matrix.csv) | Complete raw vanilla `(attGroup, defGroup)` damage multiplier dump |
| [04-levels-and-gamemodes.md](./vanilla-bf1942/04-levels-and-gamemodes.md) | All 21 official maps, level archive anatomy, `v_arg1 == host`, Conquest/CTF/TDM/Coop |
| [05-ai-and-pathfinding.md](./vanilla-bf1942/05-ai-and-pathfinding.md) | 3-tier host-only AI, `AIbehaviours.con`, 18 AI vehicle types, `aiTemplatePlugIn`, pathmaps |
| [06-animations.md](./vanilla-bf1942/06-animations.md) | `.ske`/`.skn`/`.baf`, `AnimationStateMachine`, `c_Asm*`, `c_Sst*`, IK, camera shakes |
| [07-sound-and-music.md](./vanilla-bf1942/07-sound-and-music.md) | WAV tiers, `.ssc` SoundScript syntax, `#templateLevel`, positional `newPatch`, envelopes, `.bik` music |
| [08-shaders-and-materials.md](./vanilla-bf1942/08-shaders-and-materials.md) | DX8 shaders, DDS rules, complete `.rs` subshader reference & all 11 blend modes |
| [09-ui-fonts-and-localization.md](./vanilla-bf1942/09-ui-fonts-and-localization.md) | `menu.rfa` Meme UI, HUD template bindings, `Font.rfa`, `lexiconAll.dat`, ControlMaps |
| [10-networking-and-multiplayer.md](./vanilla-bf1942/10-networking-and-multiplayer.md) | `NetworkableInfo` census (`PMLinear`/`PMNone`/`PMUsePhysics`, `c_NIGhostAlways`), `if v_arg1 == host`, multi-crew `addPcoPosId`, MP desync checklist |
| [11-engine-limits-and-debugging.md](./vanilla-bf1942/11-engine-limits-and-debugging.md) | Empirical ceilings, crash triggers (cross-level leakage, `setRandomGeometries`, `Spring` sub-objects, Linux case sensitivity), `BF1942_r.exe` & debug console commands |
| [12-binary-formats-and-asset-pipeline.md](./vanilla-bf1942/12-binary-formats-and-asset-pipeline.md) | `.con` vs. binary boundary, `.rfa` patch layering, `.sm` v10 collision `matId`s, `.raw` heightmap/materialmap/pathfinding, `.ske`/`.baf`/`.tm`/`.dds`/`.wav`/`.bik` |
| [13-effects-and-particles.md](./vanilla-bf1942/13-effects-and-particles.md) | 100% vanilla census of `EffectBundle`, `Emitter`, `SpriteParticle`, `Particle`, `CRD_*` distributions, `*OverTime` curves, blend modes, `addWorkOnMaterial` & `IntensityAtSpeed` |

### Analyzed Expansions & Community Mods (`11` Mods, `16` Docs)
| Mod | File(s) | Primary Technical Highlights |
|---|---|---|
| **XPack1** (*Road to Rome*) | [01-road-to-rome-delta.md](./mods/xpack1/01-road-to-rome-delta.md) | Mod cascade delta, new armor/weapons/vehicles over vanilla |
| **XPack2** (*Secret Weapons*) | [01-vehicles-and-mechanics.md](./mods/xpack2/01-vehicles-and-mechanics.md) · [02-weapons-materials-objectives-and-levels.md](./mods/xpack2/02-weapons-materials-objectives-and-levels.md) | `ActiveKitPart` jetpacks, `Flettner` helicopters, guided missiles, `ObjectiveMode`, shoreline water SFX |
| **Interstate '82** | [01-mod-overview-and-mechanics.md](./mods/interstate/01-mod-overview-and-mechanics.md) · [02-level-mechanics-and-patterns.md](./mods/interstate/02-level-mechanics-and-patterns.md) | 3-stage hydraulics, `blimp` hover, 6-engine heli, snowboard, 117 scanned / 27 deep-dived stunt & racing maps |
| **Interstate Epic** | [01-interstate-epic-delta.md](./mods/interstateEpic/01-interstate-epic-delta.md) | 3-tier cascade, AWD rally physics, invisible `Spring` + collidable `SimpleObject` wheels, `LensFlare` car lights, destructible debris props, `.bik` forcefields |
| **GRIT** | [01-grit-architecture-and-mechanics.md](./mods/GRIT/01-grit-architecture-and-mechanics.md) | 8-tier progressive car-unlock state machine, OutRun checkpoint fuel timer, 6DOF hover broadcast drone, 30 s 3D countdown gate |
| **RCC** | [01-rcc-delta.md](./mods/rcc/01-rcc-delta.md) | Micro-scale (`17 × 28 cm`) RC cars, seatless direct-entry spawning, hidden vehicle icons, locked-camera `Strict` mode |
| **Throw** | [01-throw-architecture-and-mechanics.md](./mods/Throw/01-throw-architecture-and-mechanics.md) | Throw-any-vehicle `HandFireArms` → `Projectile` → `ObjectSpawner`, recoil super-jump, `ActiveKitPart` air-control, zero-damage shockwaves |
| **Ohanami** | [01-ohanami-architecture-and-mechanics.md](./mods/ohanami/01-ohanami-architecture-and-mechanics.md) | Inverted-hull backface-culled cartoon outline (`.sm` verified), bullet-played Vocaloid synth, live `.bik` lip-sync, 2 cm peelable stage backdrops |
| **DEV_GHIBLIMOD** | [01-ghiblimod-architecture-and-mechanics.md](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) | Kit-gated `.sm` material-56 secret wall, `UsSoldier.ske` `BipA1..E2` full-body animated character-swap kits, buoyancy-crash airship, altitude-capped elevator, trapdoor floor |
| **Pirates 1.0** | [01-pirates-architecture-and-mechanics.md](./mods/Pirates/01-pirates-architecture-and-mechanics.md) | `addFireArmsPosition` multi-pellet shotguns, rolling broadsides, hot-air balloon, 1775 diving sub, amphibious lizard, operable gates, `LightningFX` storm loop |
| **GCMOD 8.5** | [01-mod-overview-and-mechanics.md](./mods/GCMOD/01-mod-overview-and-mechanics.md) · [02-levels-space-and-podrace.md](./mods/GCMOD/02-levels-space-and-podrace.md) | Walking AT-AT legs + crushing feet, `LandingGear` S-foils/canopies, VTOL space fighters, remote droids, ranged repair beam, `ActiveKitPart` sprint, gas-blade grenade, Push mode, Podracing |
| **SOCCER MOD 2026** | [01-declarative-computing-and-games.md](./mods/soccer/01-declarative-computing-and-games.md) · [02-sports-physics-drawing-and-sandbox.md](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) | Declarative computing (HP registers, `SupplyDepot` bus, Suika leader-election merge, 136-slice roulette RNG, Othello 8-ray automaton, Shogi, 11,425-line MM:SS clock), soccer physics, erasable 3D drawing |

---

## 2. Task-Oriented Pattern & Mechanic Matrix

### A. State Machines, Timers, Counters, Logic & RNG
| What You Want to Build | Core Refractor 1 Mechanism | Proven In |
|---|---|---|
| **Integer counter / digital MM:SS clock / scoreboard** | `PCO.hitpoints` (`0..3100`) as register + `addArmorEffect` digit meshes at every integer + `-1 HP/s` `SupplyDepot` or damage/heal steps | [soccer/01 §5.1](./mods/soccer/01-declarative-computing-and-games.md) (`timer_time`, `othello_piece_rest`) |
| **Multi-tier progressive unlock state machine** | Finish-line vehicle-specific `SupplyDepot` kill → death `EffectBundle` spawns remote paddock PCO → `FireArms` firing `ObjectSpawner` car dispenser | [GRIT/01 §2](./mods/GRIT/01-grit-architecture-and-mechanics.md) |
| **Hardware RNG (with or without replacement)** | `FireArms` with `setMinDev 1..10` shooting a target array or a `360°` wheel of destructible slices (`136` slices at `2.647°`, hit slice self-destructs) | [soccer/01 §3.2, §4.2](./mods/soccer/01-declarative-computing-and-games.md) (`suika_randomer`, `mahjong/random`) |
| **Anti-duplication physics merge (leader election)** | `10` indexed PCO templates (`_0.._9`, `2 HP`) where index `k` only damages `0..k-1`; `HP 1` spawns exactly 1 upgraded object + dual killer | [soccer/01 §3.1](./mods/soccer/01-declarative-computing-and-games.md) (`Suika Game`) |
| **Grid cellular automaton (8-directional wave)** | 8 compass wave-front PCOs + `radius 0.01` `destroyed 1` / `TTL 0.1` `SupplyDepot` logic pulses | [soccer/01 §4.1](./mods/soccer/01-declarative-computing-and-games.md) (`othello`) |
| **HP-encoded multi-state color / video channel bus** | Unique `-1..-7` damage codes jump PCO into color/channel `addArmorEffect` slots; guard healer resets HP for next event | [soccer/01 §5.3](./mods/soccer/01-declarative-computing-and-games.md) (`pc_desk`), [soccer/02 §1.3](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`soccer_ball`) |
| **Arcade checkpoint fuel / countdown timer** | Self-draining PCO (`criticalDamage == maxHP`) refilled by checkpoint `SupplyDepot`s + anti-bail drainer | [GRIT/01 §3](./mods/GRIT/01-grit-architecture-and-mechanics.md) |
| **Accelerating pacer / countdown appliance** | Self-draining PCO (`criticalDamage == HP - 1`) with shrinking `addArmorEffect` intervals or staged open/spin/ding states | [soccer/01 §5.5](./mods/soccer/01-declarative-computing-and-games.md) (`shuttle_run`, `microwave`) |
| **Scriptless periodic ambient FX loop** | Self-draining PCO (`criticalDamage == HP`, `TTLAfterDeath 0`) firing `addArmorEffect`s on an `ObjectSpawner` respawn loop | [Pirates/01 §5.3](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`LightningFX`), [GCMOD/02 §2.3](./mods/GCMOD/02-levels-space-and-podrace.md) (`ion_autofire`) |

### B. Doors, Gates, Elevators, Traps & Game Modes
| What You Want to Build | Core Refractor 1 Mechanism | Proven In |
|---|---|---|
| **Kit-gated secret wall / keyhole door** | Per-triangle `.sm` collision material (`56` keyhole inside `102` wall) + 1-line `knife.con` override + ranged `KnifeProjectile` (`velocity 400`) + collision-free wreck LOD | [DEV_GHIBLIMOD/01 §3](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) (`kierukabe`) |
| **Remote console-linked door / remote shield generator** | Mount the distant door/shield (`156–536 m` offset) as a child inside the breakable console/generator PCO; wreck LOD drops the remote barrier | [GCMOD/02 §2.3](./mods/GCMOD/02-levels-space-and-podrace.md) (`consoledoor`, `Alaris_shieldgen`) |
| **Player-cranked & breachable fortress gate** | Stationary PCO (`material 500`) with `EntryPoint` + `RotationalBundle` doors (`setInputToYaw c_PIPitch`, `-90°..0°`) + wreck breach LOD | [Pirates/01 §5.1](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`Gate01`, `waterDoor01`) |
| **Timed self-opening laser door / race start gate** | Self-draining PCO (`criticalDamage == HP`) combining `Obstacle` blocker + negative-HP `SupplyDepot tabuzone` (or start FX at `0 HP`) | [GCMOD/02 §3–4](./mods/GCMOD/02-levels-space-and-podrace.md) (`jud_destr_door`, `pod_shieldgate`), [GRIT/01 §5](./mods/GRIT/01-grit-architecture-and-mechanics.md) |
| **Triggered trapdoor floor** | Zero-velocity `Projectile` → `ObjectSpawner` → short-lived PCO carrying negative-repair `SupplyDepot` draining `1–5 HP` floor PCOs | [DEV_GHIBLIMOD/01 §5.4](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) (`floor_opener` → `tenboudai_yuka1..5`) |
| **Zero-physics multi-floor teleport elevator** | Stationary `9,999 HP` PCO placing sub-PCO seats/exits at each floor's Y-height (`+21.55 m`) with `Y = +500 m` HUD camera | [GCMOD/02 §5](./mods/GCMOD/02-levels-space-and-podrace.md) (`Lift_Cabine`) |
| **Altitude-capped buoyancy lift / repulsor elevator** | Stacking `FloatingBundle`s (`setHullHeight 30000` + `950`) with roll/yaw stabilization (or vertical `c_ETPlane` + `drag 15`) | [DEV_GHIBLIMOD/01 §5.2](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) (`stone_elevator`), [GCMOD/01 §4.1](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`Uplift`) |
| **Destructible forward spawn tunnel** | Embedding a `SpawnPoint` inside a PCO's working LOD so destroying the structure disables spawns | [Pirates/01 §5.2](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`bTunnelExit01`) |
| **One-way "Push" mode / `ObjectiveMode` raids** | `ControlPoint.onlyTakeableByTeam <team>` for irreversible Push; `DestroyTargetObjective` + `ANDCompositeObjective` vs `TimerObjective` | [GCMOD/02 §2–3](./mods/GCMOD/02-levels-space-and-podrace.md) (`GC_Judicator_Push`, `GC_DeathStar`, `GC_Taskforce`), [xpack2/02](./mods/xpack2/02-weapons-materials-objectives-and-levels.md) |

### C. Weapons, Projectiles, Gadgets & Infantry Mobility
| What You Want to Build | Core Refractor 1 Mechanism | Proven In |
|---|---|---|
| **True multi-pellet shotgun / volley fan** | Multiple angled `ObjectTemplate.addFireArmsPosition 0/0/0 <yaw>/<pitch>/0` lines + `magSize` equal to barrel count + `fireOnce 1` + `autoReload 1` | [Pirates/01 §3.1](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`Blunderbuss` 13-pellet, `DucksFoot` 5-shot fan) |
| **Deployable turret / vehicle / shield / cover / geometric formation** | `HandFireArms` → short-TTL `Projectile` → `ObjectSpawner` (`holdObject 1`) or `Obstacle` (`TTL 240 s`); `10×` `addFireArmsPosition` for instant 10-pin racks | [Throw/01 §2–3](./mods/Throw/01-throw-architecture-and-mechanics.md), [Pirates/01 §3.2](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`8_Pounder`), [GCMOD/01 §6.2](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`Build_Shield`), [soccer/02 §1.5](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`bowling_pin_setting`) |
| **Ranged vehicle repair beam / mid-race self-repair** | `FireArms` firing a short-TTL `material 0` `Projectile` carrying a `SupplyDepot` alongside a visual laser effect | [GCMOD/01 §5](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`R5D4Droid`), [GCMOD/02 §4.1](./mods/GCMOD/02-levels-space-and-podrace.md) (`PodRacerRepair`) |
| **Poison gas damage cloud** | `Projectile` (`explosionDamage 0`) mounting `RotationalBundle` (`setContinousRotationSpeed -350/0/0`) + invisible `Obstacle` inside smoke emitter | [GCMOD/01 §6.2](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`gasgren`) |
| **Buoyant floating naval mine / thrown keg** | Attaching `FloatingBundle`s directly onto a `Projectile` template | [Pirates/01 §3.2](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`PowderKegProjectile`) |
| **Working laser sight / alt-fire voice lines** | Secondary child `FireArms` (`c_PIAltFire`) firing zero-gravity tracer or playing custom `.ssc` + `Ub_AltFire*` animation | [GCMOD/01 §6.2](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`LaserSightAddon`), [DEV_GHIBLIMOD/01 §5.5](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) (`enfield_revolver`) |
| **Infantry sprint / air-control / parachute disable** | `ActiveKitPart` with horizontal `setActiveAcceleration` (`0/0/90` or `setTrigger PIThrottle` + `ActiveHeatIncrement 0`), or zero-thrust `OverrideAirMovementInhibitations 1` | [GCMOD/01 §6.1](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`Sprint`, `NoChute`), [soccer/02 §1.5](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`sprint`), [Throw/01 §4.2](./mods/Throw/01-throw-architecture-and-mechanics.md) (`Chutedisabler`) |
| **Recoil super-jump & goalkeeper lateral dive + shield** | High `fireingForce` (`7200`–`10000`) angled `FireArms` (`±90/-65/0`) on LMB/RMB + `SimpleObject` (`hasCollisionPhysics 1`) mounted on weapon | [Throw/01 §4.1](./mods/Throw/01-throw-architecture-and-mechanics.md) (`Colt`), [soccer/02 §1.5](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`gk_step`) |
| **Physics ball impulse kicking & catch-to-hand handoff** | `4×` `addFireArmsPosition` `0.034 s` projectiles spawning `1 HP` `TTL 0.001` `KickCollision` PCOs; `Catch_Ball` kills ball → death `e_BallSupply` refills `Put_Ball` | [soccer/02 §1.2, §1.4](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) |

### D. Vehicles, Walkers, Aircraft, Helicopters, Ships & Remote Craft
| What You Want to Build | Core Refractor 1 Mechanism | Proven In |
|---|---|---|
| **Mechanical walking legs + crushing feet** | Hidden `c_ETTank`/`c_ETCar` chassis + nested `RotationalBundle` crank chains (`min/max 0/0/0`, `setInputToYaw c_PIThrottle`) + foot `Obstacle` | [GCMOD/01 §3](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`ATAT`, `ATST`) |
| **Auto-opening wings / cockpit canopy & VTOL** | `LandingGear` (`setGearDownHeight` / `setGearUpEngineInput`) with `FireArms` mounted on moving wingtips + tilting `*VTOLEngineRack` | [GCMOD/01 §4.2](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`X-Wing`, `B-Wing`, `Lambda`) |
| **Remote-controlled drones / droids (safe operator)** | Stationary console PCO firing a playable PCO directly as `ObjectTemplate.projectileTemplate` + `visibleDummyProjectileTemplate` | [GCMOD/01 §5](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`MouseDroidControl`, `probedroidcontrol`), [GRIT/01 §4](./mods/GRIT/01-grit-architecture-and-mechanics.md) (`CamUnitAssist1`) |
| **Hovercraft, speederbikes & podracers** | `c_ETPlane` primary thruster + `c_ETPlane` yaw thruster (`c_PIYaw`) + downforce/boost engine gliding on 4 invisible hover springs | [GCMOD/01 §4.1](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`Speederbike`), [GCMOD/02 §4.1](./mods/GCMOD/02-levels-space-and-podrace.md) (`PodRacerV1`) |
| **Helicopters & 6DOF hovering spectator drones** | `Flettner` co-axial hover rig, 6-engine `Dauphin2`, or `9.81` `FloatingBundle` lift + 4 orthogonal `c_ETPlane` thrusters | [xpack2/01](./mods/xpack2/01-vehicles-and-mechanics.md), [interstate/01](./mods/interstate/01-mod-overview-and-mechanics.md), [GRIT/01 §4](./mods/GRIT/01-grit-architecture-and-mechanics.md), [DEV_GHIBLIMOD/01 §5.5](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) |
| **Hot-air balloon & buoyancy-loss airship crash** | `gravityModifier 0.01` + `FloatingBundle` (`setHullHeight 1250`) + `c_PIfire` burner; or mounting `FloatingBundle`s inside `addArmorEffect <hp>` so hull damage causes sinking | [Pirates/01 §4.2](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`Montgolfier`), [DEV_GHIBLIMOD/01 §5.1](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) (`goliate`) |
| **AWD rally cars, hydraulics & micro RC cars** | `4× c_PGFEngineGrip`, invisible `Spring` + collidable `SimpleObject` wheels, `centerOfMassOffset`, 3-stage parallelogram hydraulics, `17 × 28 cm` RC wheelbase + `CVM* 0` camera lock | [interstateEpic/01](./mods/interstateEpic/01-interstate-epic-delta.md), [interstate/01](./mods/interstate/01-mod-overview-and-mechanics.md), [rcc/01](./mods/rcc/01-rcc-delta.md) |
| **Rolling ship broadsides, diving subs & amphibious creatures** | Asymmetric `roundOfFire` (`1.4/0.91/1.19/0.77`) across parallel cannons; `c_PIPitch` diving `FloatingBundle`; dual `c_ETCar` + `c_ETShip` + `FloatingBundle`s | [Pirates/01 §4.1, §4.3, §4.4](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`blueGalleon`, `Turtle`, `komodo_dragon`) |
| **Recoil-hopping vehicles & alt-fire dash thrusters** | Downward/rearward `WhistleProjectile` `FireArms` (`fireingForce 100–220`) or `c_ETPlane` bound to `c_PIAltFire` | [soccer/02 §4](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`skebo`, `chair03`), [GCMOD/01 §5](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`Sentry`) |

### E. Visuals, Shaders, Characters, Audio & Interactive World Props
| What You Want to Build | Core Refractor 1 Mechanism | Proven In |
|---|---|---|
| **Cartoon / cel-shaded black outline** | Inverted-hull backface-culled shell inside `.sm`: duplicate mesh inflated `0.8–1.0 cm`, reversed triangle winding (negative signed volume), unlit single-sided `texture/black` | [ohanami/01 §5](./mods/ohanami/01-ohanami-architecture-and-mechanics.md) (`ginbaniku_on_bisyamon.sm`) |
| **Live animated video on 3D meshes / HUDs / faces** | Reference loose `Movies/*.bik` directly as `texture` inside `.rs` subshaders | [GCMOD/01 §1](./mods/GCMOD/01-mod-overview-and-mechanics.md), [ohanami/01](./mods/ohanami/01-ohanami-architecture-and-mechanics.md), [interstateEpic/01](./mods/interstateEpic/01-interstate-epic-delta.md), [soccer/01 §5.3](./mods/soccer/01-declarative-computing-and-games.md) |
| **Per-kit full-body animated character swap** | Append state-switch bones (`BipA1..BipE2`) to `UsSoldier.ske` + `KitPart` (`setCopyLinksCount 0`) wrapping independent `AnimatedBundle`s with bespoke skeletons | [DEV_GHIBLIMOD/01 §4](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md) (`Kitman_sita`, `Kitman_gen_mouro`) |
| **Randomized squad jersey numbers / vehicle paint** | `ObjectTemplate.setRandomGeometries N` on a `KitPart` or `Bundle` | [soccer/02 §1.5, §4](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`bibs_numbers`, `jog`) |
| **Bullet-played instruments & linear-slide seat / stadiometer** | Per-key `.sm` collision materials dispatching audio `setEffectTemplate`s + 3-stage `RotationalBundle` horizontal/vertical straight-line linkages (`-90°/+180°/-90°`) | [ohanami/01](./mods/ohanami/01-ohanami-architecture-and-mechanics.md) (`vocaloid_niku_keyboad`), [soccer/02 §3](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`piano`, `height_meter`) |
| **Erasable 3D drawing & coin-op button props** | `roundOfFire 100` color-coded `attGroup`s stamping `MaterialManager.setEffectTemplate` decals (`defGroup 266`) destroyed by `Eraser` (`damageMod 1000`); per-button `.sm` `defGroup`s | [soccer/02 §2](./mods/soccer/02-sports-physics-drawing-and-sandbox.md) (`Chalks`, `Eraser`), [soccer/01 §5.4](./mods/soccer/01-declarative-computing-and-games.md) (`vending_machine`) |
| **Destructible physics debris / peelable stage backdrops** | `noCollisionAsDestroyed 1` + emitted `destroyed 1` physics `SimpleObject` debris; or `1 HP` PCO backdrops spaced `2 cm` apart | [interstateEpic/01](./mods/interstateEpic/01-interstate-epic-delta.md), [ohanami/01](./mods/ohanami/01-ohanami-architecture-and-mechanics.md) |
| **Sky-wide event BGM, shoreline SFX & orbiting sky traffic** | `addArmorEffect <hp> <bgm> 0/1000/0`; shoreline sound emitters; `800–1500 m` `RotationalBundle` boom arms (`0.5–1°/s`) | [DEV_GHIBLIMOD/01 §1, §5.3](./mods/DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md), [xpack2/02](./mods/xpack2/02-weapons-materials-objectives-and-levels.md), [GCMOD/02 §4.1](./mods/GCMOD/02-levels-space-and-podrace.md) |
| **Environmental heal, hazard & kill zones** | Static `Bundle` or destructible PCO wrapping `SupplyDepot` (`+4 HP/s` heal, `-2..-15 HP/s` fire/no-fly zone, or `-100` vehicle-targeted barrier) | [Pirates/01 §5.3](./mods/Pirates/01-pirates-architecture-and-mechanics.md) (`lizardLunch`, `Fire_Damage`, `ammoKegs`), [GCMOD/01 §6.2](./mods/GCMOD/01-mod-overview-and-mechanics.md) (`impnofly`), [GCMOD/02 §3](./mods/GCMOD/02-levels-space-and-podrace.md) (`droid_kill`) |

---

## 3. Quick Primitive Hack Reference ("What Can This Engine Block Do?")

- **`PlayerControlObject` (`hitpoints` + `criticalDamage` + `hpLostWhileCriticalDamage`):** Timer/countdown (`criticalDamage == HP`), integer register (`0..10000`), destructible door/wall/prop, or self-looping ambient FX trigger (`TTLAfterDeath 0`).
- **`SupplyDepot` (`radius`, `setHealth`, `addVehicleType <tpl> -1 <rate> 0`):** Message bus, vehicle-specific kill/unlock trigger, trapdoor opener, repair/heal aura, no-fly/hazard zone, or ranged repair when mounted inside a short-TTL `Projectile`.
- **`ObjectTemplate.addArmorEffect <hp> <tpl> <pos>`:** Exact-HP switch-case decoder, 7-segment display driver, `.bik` channel switcher, buoyancy-loss crash trigger (mounting `FloatingBundle`), or sky-wide BGM (`0/1000/0`).
- **`MaterialManager` + `.sm` per-triangle `defGroup`s:** Lock-and-key doors (`kierukabe` mat `56`), musical keyboard keys, vending-machine buttons, erasable 3D chalk/marker/foam drawing, and creature-specific armor (`Komodo` mat `299`).
- **`FireArms` (`addFireArmsPosition`, `setMinDev`, `fireingForce`, PCO-as-`projectileTemplate`):** Multi-pellet shotguns, 10-pin geometric formation spawners, ballistic hardware RNG (`setMinDev`), recoil jumps/dives (`fireingForce 10000`), and remote-controlled vehicles/droids.
- **`RotationalBundle` (`setContinousRotationSpeed`, chained linkages, `min/max 0/0/0`):** Walking AT-AT crank legs, 3-stage linear-slide piano bench & vertical stadiometer, spinning barbed-wire gas clouds, operable crank gates, and `800–1500 m` orbiting clouds/sky traffic.
- **`LandingGear` (`setGearDownHeight`, `setGearUpEngineInput`):** Auto-opening starfighter S-foils and cockpit canopies with live guns mounted on the pivoting wings.
- **`ActiveKitPart` (`setActiveAcceleration`, `setTrigger`, `OverrideAirMovementInhibitations`):** Jetpacks, horizontal sprint (`0/0/90` or `PIThrottle`), mid-air movement control, and clean parachute disabling (`NoChute`).
