# Vanilla Battlefield 1942 — Animations & Skeletal Rigging

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted from stock `animations.rfa` and `Objects.rfa` animation state machines, cross-checked against `data/mdt-docs.json`.
> **Scope:** Deep, archive-verified reference of `Mods/bf1942/Archives/animations.rfa` and all animation/skeleton bindings in `Objects.rfa` (v1.61): `.baf` clips, 3ds Max `Bip01` `.ske` rigs, `AnimationStateMachine` split-body graphs, `c_Sst*` animation-driven sound triggers, canned explosion/hit/death states, camera shakes, hand signals, vehicle steering IK (`addSkeletonIK`), weapon bone attachment (`bindToSkeletonPart`), weapon cloning `.inc` hooks, and 1P/3P speed tweaking.
>
> **Companion files:**
> - [01-architecture-and-archives.md](./01-architecture-and-archives.md) — Engine boot, `.rfa` layering, and `Objects.rfa` census
> - [02-objects-and-archetypes.md](./02-objects-and-archetypes.md) — Vehicle, weapon, kit, and physics blueprints (including deformable tank tracks)
> - [05-ai-and-pathfinding.md](./05-ai-and-pathfinding.md) — AI & Pathfinding
> - [09-ui-fonts-and-localization.md](./09-ui-fonts-and-localization.md) — `ControlMap` virtual `c_PI*` inputs driving animation transitions

---

## 1. Archive Anatomy (`animations.rfa`) & Binary Formats

`animations.rfa` contains **1,334 files** organized across 10 functional directories plus root scripts and skeletons:

| Directory | Files | Contents |
| :--- | :---: | :--- |
| `WeaponHandling/` | `405` | 1P & 3P firing, reloading, clip ejection, and draw/holster `.baf` clips per handweapon. |
| `StandWalkRun/` | `309` | Split `LowerBody/` and `UpperBody/` standing, walking, running, turning, and strafing clips. |
| *(root)* | `180` | `28` `.con`/`.inc` state-machine scripts + `64` `.ske` skeletons + root `.baf` clips. |
| `Lie/` | `153` | Prone transitions, crawling, aiming, firing, and reloading clips. |
| `DieHit/` | `68` | Directional hit flinches, blast-launch tumbles, and canned death animations. |
| `3P_NoWeapon/` | `58` | Climbing ladders, swimming, parachuting, splats, and radio **hand signals** (`Handsignals/3pHandSign_*.baf`). |
| `Crouch/` | `56` | Crouching movement, idle, and posture transition clips. |
| `Weapons/` | `50` | Weapon-model bone clips (bolt cycling, trigger pull, magazine/clip ejection). |
| `Facial/` | `28` | Facial expression clips (`FaceAim1/2`, `FaceFire1`, `FaceHit`, `FaceScream`, `FaceDead1/2`, `FaceBlink`, `FaceLook`). |
| `Vehicle/` | `23` | Seated/standing vehicle driver and passenger poses. |
| `Flag/` | `4` | Animated cloth flag waves (`FlagBlow`, `FlagIdle1/2`). |

### 1.1 `.baf` Clips & `.ske` Skeleton Hierarchies
- **`.baf` (Binary Animation File)**: Keyframed bone transform tracks loaded by `AnimationStateMachine.addAnimation <path> <speed> <mode>`.
- **`.ske` (Skeleton Hierarchy, `64` files)**: Binary 3ds Max Character Studio **Biped (`Bip01`)** and custom bone trees spanning **five rig families**:
  1. **Soldiers**: `UsSoldier.ske` (`4,430` B) and `JapSoldier.ske` (`4,020` B) — standard 3ds Max Biped (`Bip01`, `Bip01 Pelvis`, `Thigh`, `Calf`, `Foot`, `Toe0`, `Spine3`, `Neck`, `Head`, `Bip01_L_Hand`, `Bip01_R_Hand`).
  2. **Facial Rigs**: `UsFace.ske` (`1,685` B) and `JapFace.ske` (`1,558` B) — anchored to `Bip01 Spine3` → `Neck` → `Head` → `face` + eye/brow/jaw bones (`bon-eye-right`, `Bone07`–`Bone39`).
  3. **Handweapons**: Minimal 3–6 bone skeletons (e.g., `Thompson.ske` `312` B: `Bip01 Hand`, `Thompson`, `trigger`, `magasin` *(Swedish)*, `flerp` *(cocking bolt)*).
  4. **Deformable Tank Tracks**: `6`–`12` linear track bones (`shermanTrackL.ske` `356` B: `bone0`..`bone5`; also `Tiger`, `PanzerIV`, `T-34`, `Chi-ha`, `Hanomag`, `HoHa`, `Priest`, `Sexton`, `Wespe`, `KettenKrad`).
  5. **Cloth / Misc**: `flag.ske` (`1,188` B, `Bone01`–`Bone17+`) and `Parachute.ske` (`362` B, `Bone01`–`Bone06`).

---

## 2. How `Objects.rfa` Binds Objects to Skeletons, IK & Shakes

Before `AnimationStateMachine` can animate anything, templates in `Objects.rfa` declare their skeleton, skin, bone attachments, IK targets, seat poses, and recoil shakes (`Objects.rfa` command census):

| Command (`Objects.rfa`) | Uses | Role |
| :--- | :---: | :--- |
| `createSkeleton <path.ske>` | `124` | Attaches a `.ske` rig to an `AnimatedBundle`, `HandFireArms`, or soldier mesh. |
| `setSkin` / `buildSkin` | `114` / `8` | Associates a skinned mesh (`.sm`) with its skeleton. |
| `bindToSkeletonPart <bone>` | `71` | Pins a child `SimpleObject` / sub-mesh (magazine, bolt, barrel) to a named `.ske` bone. |
| `addSkeletonIK <bone> pos rot` | `48` | Defines a 3P inverse-kinematics target on steering wheels, weapon grips, or emplacements so soldier hands track moving controls! |
| `useSkeletonPartAsMain <bone>` | `29` | Designates the root weapon bone inside a weapon `.ske`. |
| `setFireCameraShakeAnimationState` | `13` | Links a `FireArms` firing event to a shake state in `AnimationStatesCameraShakes.con`. |
| `seatAnimationLowerBody` / `UpperBody` | `11` / `9` | Overrides seated soldier `Lb_*` / `Ub_*` states on open vehicles (`Hanomag`, `Willy`, `Kubelwagen`, `M3A1`). |
| `setAnimationState` | `7` | Sets default animation state on non-soldier animated objects (e.g., `FlagBlow` on `AnimatedFlag`). |

**Verbatim Weapon Bone Binding (`Objects/HandWeapons/Thompson/Objects.con`):**
```con
ObjectTemplate.createSkeleton animations/Thompson.ske
ObjectTemplate.useSkeletonPartAsMain Thompson
ObjectTemplate.create AnimatedBundle ThompsonComplex
ObjectTemplate.createSkeleton animations/Thompson.ske
ObjectTemplate.bindToSkeletonPart magasin
ObjectTemplate.bindToSkeletonPart flerp
```

**Verbatim Vehicle Steering-Wheel Hand IK (`Objects/Vehicles/Land/Willy/Objects.con`):**
```con
ObjectTemplate.seatAnimationUpperBody Ub_PassengerInWilly
ObjectTemplate.seatAnimationLowerBody Lb_PassengerInWilly
ObjectTemplate.create AnimatedBundle WillySteeringDummy
ObjectTemplate.addSkeletonIK Bip01_R_Hand 0.24/-0.1/-0.82 -80/60/50
ObjectTemplate.addSkeletonIK Bip01_L_Hand -0.26/-0.1/-0.82 -80/-60/50
```
As `WillySteeringDummy` rotates with steering input, the engine solves arm IK in real time so the driver's hands remain locked to the wheel!

*(Note: Separate from `.baf` skeletal animations, `Objects.rfa` also uses `setAnimatedTextureSpeed` (`27` uses) for UV-scrolling tank treads and `numAnimationFrames` / `initAnimationFrame` / `animationSpeed` / `animationSpeedOverTime` (`32` uses) for 2D particle sprite flipbooks.)*

---

## 3. `AnimationStateMachine` Architecture

`animations/AnimationStates.con` runs `AnimationStateMachine.init`, creates `StopDummyState` (`resetSkeleton`), and loads 21 specialized state modules plus 7 cloning/tweaking tables (`28` scripts total, `284` `createState` definitions).

### 3.1 Four Parallel Channels & Input Transitions
Soldiers simultaneously run **four coupled animation channels**:
1. **Lower Body (`Lb_*`)**: Legs & pelvis locomotion (`AnimationStatesLower`, `Crouching`, `Lie`, `Jump`, `Climb`, `Swim`, `Parachute`).
2. **Upper Body (`Ub_*`)**: Torso, arms, and weapon handling (`AnimationStatesUpper`, `Shoot`, `Reload`, `EjectClip`, `ChangeWeapon`, `Vehicle`).
3. **Weapon Bone Channel (`c_AsmWeaponState`)**: Synced via `setOtherState c_AsmWeaponState <State>` (`AnimationStatesFireWeapon.con`, `AnimationStatesReload.con`, `AnimationStatesEjectClip.con`).
4. **Facial & Hand-Signal Channel (`c_AsmFaceState`)**: Synced via `setOtherState c_AsmFaceState <State>` (`AnimationStatesFace.con` — facial expressions + 3P radio hand signals `HandSign_Freeze`, `Come`, `Medic`, `Shout`, `Down`, `Roger`).

**All 8 `c_PI*` Inputs Used in `addTransitionOne` / `addToLatestTransition`:**
`c_PIThrottle` (`108`), `c_PIYaw` (`66`), `c_PIMouseLookX` (`56`), `c_PIFire` (`49`), `c_PIAltFire` (`20`), `c_PIAction` (`20`), `c_PIWalk` (`16`), `c_PICrouch` (`13`).

**Movement Speed Control (`AnimationStateMachine.setSpeed <forward> <turn> <strafe>`):**
`setSpeed` directly gates soldier locomotion during each state:
- Normal standing/crouching: `setSpeed 1.0 1.0 1.0`.
- Ladder climbing (`Lb_ClimbLadder1`): `setSpeed 0.7 0 0` (vertical climb only; turning & strafing locked).
- Hit flinch (`Lb_HitChestCrouch` / `Lb_HitBackStand`): **`setSpeed 0 1 0`** (freezes forward/strafe movement while still letting the player turn!).
- Airborne fall (`Lb_ParachuteFall`): `setSpeed 0 1 0`.
- Vehicle seats, explosion tumbles & deaths: **`setSpeed 0 0 0`** (completely locks locomotion).

### 3.2 All 11 `c_Asm*` Constants & All 19 `c_Sst*` Sound Triggers
| `c_Asm*` Constant | Uses | Purpose |
| :--- | :---: | :--- |
| `c_AsmPlayOnce` | `162` | Play clip once, then fire `addTransitionWhenDone <State|_POSE_>`. |
| `c_AsmFaceState` | `56` | `setOtherState` target for facial expressions. |
| `c_AsmLooping` / `c_AsmPlayLooping` | `54` / `3` | Loop clip continuously. |
| `c_AsmHideWeapon` | `47` | Hide held weapon (ladders, swimming, falling, vehicle seats, deaths). |
| `c_AsmLockFreeLook` | `37` | Disable independent head/camera freelook (ladders, blast tumbles, deaths). |
| `c_AsmIsCrouching` | `33` | Marks soldier state as crouched (affects hitbox & accuracy). |
| `c_AsmIsLying` | `22` | Marks soldier state as prone. |
| `c_AsmIsClimbing` | `19` | Marks ladder-climbing state. |
| `c_AsmWeaponState` | `17` | `setOtherState` target for weapon-skeleton animations. |
| `c_AsmIsSwimming` | `5` | Marks water-swimming state. |

**Animation-Driven Sound Triggers (`AnimationStateMachine.setSoundTrigger`, 19 `c_Sst*` events):**
Animations themselves trigger soldier footsteps, gear rustles, parachute pops, and death cries:
`c_SstKilled` (`24`), `c_SstCrawlMove` (`8`), `c_SstClimbLadder` (`7`), `c_SstCrouchMove` (`4`), `c_SstRun` (`4`), `c_SstParachuteLand` (`4`), `c_SstJump` (`3`), `c_SstToCrawl` (`2`), `c_SstStand` (`2`), `c_SstWalk` (`2`), `c_SstFallingHigh` (`2`), `c_SstOpenParachute` (`2`), `c_SstSwim` (`2`), `c_SstToCrouch`, `c_SstFromCrouch`, `c_SstStandUp`, `c_SstToSwim`, `c_SstSwimStand`, `c_SstFromSwim`.

---

## 4. Specialized State Systems

### 4.1 Canned Explosion Launches, Hit Flinches & Deaths (No Ragdoll Physics)
Because Refractor 1 has **no ragdoll physics**, blast knockback and deaths use multi-stage state machines:
- **Blast Launch (`AnimationStatesExplosionFly.con`)**: `Lb_ExplosionForward`/`Backward` (`FaceScream`, `c_AsmHideWeapon`, `c_AsmLockFreeLook`, `setSpeed 0 0 0`) → `Lb_ExplosionBounceFront`/`Back` → `Lb_ExplosionLandFront`/`Back` (fatal) **or** `Lb_ExplosionLandFrontSurvive` → `Lb_ExplosionLandFrontSurviveStandUp` (non-fatal recovery!).
- **Directional Deaths (`AnimationStatesDie.con`)**: Separate standing/crouching/prone and chest/back clips (`Lb_DieChestStand`, `Lb_DieBackStand`, plus `Lb_DieHitGround` splat from falling without a parachute) setting `FaceDead1` and `c_SstKilled`.
- **Directional Hit Flinches (`AnimationStatesHit.con`)**: `Lb_HitBackCrouch`, `Lb_HitChestCrouch`, `Lb_HitBackStand`, etc. (`c_AsmPlayOnce`, `setSpeed 0 1 0`, returning immediately to `Lb_Crouch`/`Lb_Stand`).

### 4.2 Procedural 1P Camera Shakes (`AnimationStatesCameraShakes.con`, 367 lines)
Camera shakes for explosions, hits, deaths, and heavy weapon recoil are authored as animation states using 6-axis shake frequencies/amplitudes + fade envelopes:
```con
AnimationStateMachine.createState BigExplosion
AnimationStateMachine.setCameraShakePitch 0 2 300.0
AnimationStateMachine.setCameraShakeRoll 0 0.8 200.0
AnimationStateMachine.setCameraShakeLeftRight 0 0.7 400.0
AnimationStateMachine.setCameraShakeUpDown 0 0.8 500.0
AnimationStateMachine.setCameraShakeFadeOut 0 1.2
```
Also defines `SmallExplosion`, `HitShake`, `DieShake`, and weapon-specific fire shakes referenced via `ObjectTemplate.setFireCameraShakeAnimationState`.

### 4.3 Vehicle Seat Poses & Flag Variation
- **11 Vehicle Seat States (`AnimationStatesVehicle.con`)**: Generic `Lb_SitInVehicle`, `Lb_StandInVehicle`, `Ub_SitInVehicle`, plus dedicated passenger poses for `Willy`, `M3a1`, `KubelWagen`, and `Hanomag` (`c_AsmHideWeapon`, `setSpeed 0 0 0`).
- **Desynchronized Cloth Flags (`AnimationStatesMisc.con`)**: `FlagBlow` sets **`AnimationStateMachine.setUserRandomStartTime true`** (so multiple flags on a map wave out of phase instead of in robotic unison) and randomly triggers `FlagIdle1` / `FlagIdle2` via `addIdle`.

---

## 5. Weapon State Cloning, Mod Extension Hooks & Speed Tweaking

Rather than repeating every upper-body state for all 25+ handweapons, DICE authors one base weapon state (`Thompson` for automatic/multi-shot, `Bazooka` for single-shot) and clones it via `.inc` macros:

```con
AnimationStateMachine.createState Ub_FireBazooka
AnimationStateMachine.addAnimation Animations/WeaponHandling/3p/Bazooka/3PFireBazooka.baf 1.0 c_AsmPlayOnce
AnimationStateMachine.addAnimation Animations/WeaponHandling/1p/Bazooka/1PFireBazooka.baf 1.0 c_AsmPlayOnce
AnimationStateMachine.setOtherState c_AsmWeaponState WeaponFireBazooka
AnimationStateMachine.addTransitionWhenDone _POSE_
AnimationStateMachine.setMorphFactor 10000.0
AnimationStateMachine.setFlag c_AsmIsCrouching
include singleShotWeapons.inc Bazooka
```

- **`copyToAllWeapons.inc`** invokes `include multiShotWeapons.inc v_arg1` and `include singleShotWeapons.inc v_arg1`.
- **`copyState2 <New> <Base>`** clones both 1P and 3P animation paths for `New` (`Sg44`, `Mp40`, `Bar1918`, `Mp18`, `DP`, `Type99`, `JohnsonLMG`, `Colt`, `No4`, `M1Garand`, `Type5`, `Bazooka`, `MedPack`, `RepairPack`, `ExpPack`, `Landmine`, `Detonator`, `Binoculars`, grenades, knives). Notice `AnimationStatesEjectClip.con` also clones `Ub_StandEjectClipThompson` onto `M1Garand`.
- **`copyState <New> <Base> <3PDonor> <3PScale> <1PDonor> <1PScale>`** mixes another weapon's 3P animations with unique 1P animations (`K98`/`K98Sniper`/`No4Sniper` reuse `No4` 3P; `Panzershreck` reuses `Bazooka` 3P; `WalterP38` reuses `Colt` 3P).
- **Official Mod Extension Hooks**: Both `multiShotWeapons.inc` and `singleShotWeapons.inc` end with:
  ```con
  include multiShotWeaponsMod.inc v_arg1
  include singleShotWeaponsMod.inc v_arg1
  ```
  allowing mods to register new handweapons cleanly without replacing vanilla `AnimationStates*.con`.
- **1P/3P Speed Tweaking (`1pAnimationsTweaking.con` 1,074 lines, `3pAnimationsTweaking.con` 1,286 lines, `MiscAnimationsTweaking.con` 76 lines)**:
  - `set1pAnimationSpeed` (`1,057` calls) and `set3pAnimationSpeed` (`1,337` calls) scale animation playback speed independently of `.baf` keyframes (e.g., `WeaponReloadBazooka 0.18`, `WeaponReloadThompson 0.21`, `WeaponReloadK98 0.60`).
  - **Negative speeds play clips in reverse** so DICE reuses forward/prone animations for walking backwards and standing up (`Ub_WalkBackwardDp -1.0`, `Ub_RunBackwardDp -1.60`, `Ub_LieToCrouchDp -2.00`, `Ub_LieToStandDp -3.00`).
