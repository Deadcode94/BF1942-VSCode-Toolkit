# Blueprint 02 — Weapons, Animations, Damage & Kits

> **Covers:** Items **`#05`–`#08`** of [FOUNDATION_BLUEPRINTS_TODO.md](../../FOUNDATION_BLUEPRINTS_TODO.md)
> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted directly from vanilla `Mods/bf1942/` (`Objects.rfa`, `animations.rfa`, `bf1942/Game.rfa`), `Mods/XPack1/` (`animations.rfa`), and `Mods/XPack2/` (`Objects.rfa`), with every property checked against `BF1942_r.exe` matrices via [bf42_doc.py](../../../Scripts/tools/bf42_doc.py) and validated via [bf42_tool.py](../../../Scripts/tools/bf42_tool.py).
> **Companion References:** [01-mod-setup-overrides-and-debug-loop.md](./01-mod-setup-overrides-and-debug-loop.md) · [02-objects-and-archetypes.md](../vanilla-bf1942/02-objects-and-archetypes.md) · [03-materials-and-damage.md](../vanilla-bf1942/03-materials-and-damage.md) · [03-material-damage-matrix.csv](../vanilla-bf1942/03-material-damage-matrix.csv) · [06-animations.md](../vanilla-bf1942/06-animations.md) · [07-sound-and-music.md](../vanilla-bf1942/07-sound-and-music.md)

---

## Asset Contract: Text (`.con`) vs. Binary Assets

You can create a **fully working custom weapon, projectile, damage profile, and kit 100% in plain `.con` text** by reusing vanilla meshes, skeletons, `.baf` animations, and `.wav`/`.ssc` sounds. Binary authoring tools are only needed if you want brand-new visuals or audio:

| Deliverable | Pure Text (`.con`)? | Binary Requirement / Notes |
| :--- | :---: | :--- |
| Cloned / custom-tuned `HandFireArms` + `Projectile` | **Yes** | Reuse vanilla `.sm`/`.rs` geometry, `.ske` rig, and `.ssc` sound script (packed in `Mods/MyMod/Archives/objects.rfa`). |
| 1P & 3P animation wiring for a new weapon name | **Yes** | Use DICE's `copyState` hook in `Mods/MyMod/Archives/animations.rfa` — **zero `.baf` files required**. |
| Custom damage multipliers, armor penetration & impact FX | **Yes** | `MaterialManager` scripts in `Mods/MyMod/Archives/bf1942/Game.rfa` (or reuse vanilla material IDs for zero `Game.rfa` override). |
| Custom `Kit`, `KitPart`, `ActiveKitPart` & `BFSoldier` tuning | **Yes** | Packed in `Mods/MyMod/Archives/objects.rfa` + registered via `game.setKit` in level `Init.con`. |
| Brand-new 3D weapon/kit mesh | No | Requires `.sm` + `.rs` in `standardMesh.rfa` and mipmapped DXT1 `.dds` in `texture.rfa`. |
| Brand-new 1P/3P weapon animations | No | Requires `.ske` + `.baf` clips in `animations.rfa`. |
| Custom gunfire / reload audio samples | No | Requires PCM `.wav` tiers (`11kHz`/`22kHz`/`44kHz`) in `sound.rfa` + `.ssc` script. |

---

## #05 — Clone or Create a HandWeapon + Projectile

### 5.1 Complete Clean `HandFireArms` + `Projectile` Template (Automatic SMG / Carbine)

Place this file at `Objects/MyMod/MyMod_Carbine/Objects.con` inside `Mods/MyMod/Archives/objects.rfa`. It reuses vanilla `Thompson` geometries, skeleton (`animations/Thompson.ske`), `HandWeaponLodSelector`, `HandFireArmsInfo`, and sound script so it compiles and runs with **zero custom binary assets**:

```con
rem *** Projectile Definition (keep distance falloff on Projectile, NOT HandFireArms) ***
ObjectTemplate.create Projectile MyMod_CarbineProjectile
ObjectTemplate.geometry bullet_m1
ObjectTemplate.timeToLive CRD_NONE/1/0/0
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.gravityModifier 0
ObjectTemplate.hasCollisionEffect 1
ObjectTemplate.hasOnTimeEffect 0
ObjectTemplate.invisibleAtEndEffect 1
ObjectTemplate.dieAfterColl 1
ObjectTemplate.stopAtEndEffect 1
ObjectTemplate.invisible 1
ObjectTemplate.material 216
ObjectTemplate.minDamage 0.5
ObjectTemplate.distToStartLoseDamage 50
ObjectTemplate.distToMinDamage 100
ObjectTemplate.loadSoundScript ../../Common/Sounds/Projectile.ssc

rem *** HandFireArms Definition ***
ObjectTemplate.create HandFireArms MyMod_Carbine
ObjectTemplate.itemIndex 3
ObjectTemplate.networkableInfo HandFireArmsInfo
ObjectTemplate.projectileTemplate MyMod_CarbineProjectile
ObjectTemplate.projectilePosition 0/0/0
ObjectTemplate.hasDynamicShadow 1

rem *** Magazine, Fire Rate & Ballistics ***
ObjectTemplate.magSize 32
ObjectTemplate.numOfMag 6
ObjectTemplate.magType 0
ObjectTemplate.reloadtime 3.2
ObjectTemplate.roundOfFire 11
ObjectTemplate.fireOnce 0
ObjectTemplate.altFireOnce 1
ObjectTemplate.autoReload 1
ObjectTemplate.velocity 900
ObjectTemplate.addRootSpeed 0
ObjectTemplate.AmmoType 1

rem *** 1P Camera, Zoom & HUD ***
ObjectTemplate.zoomFov 0.5
ObjectTemplate.soldierZoomFov 0.6
ObjectTemplate.soldierZoomPosition -0.05/-0.01/0.08
ObjectTemplate.soldierCameraPosition -0.01/-0.04/0.09
ObjectTemplate.fireInCameraDof 1
ObjectTemplate.aiTemplate ThompsonSMG
ObjectTemplate.GUIIndex 2
ObjectTemplate.setHudAmmoType ATAmmoBar
ObjectTemplate.setAmmoBar "Ingame/Magbar_SMG_empty_32x64.tga"
ObjectTemplate.setAmmoBarFill "Ingame/Magbar_SMG_full_32x64.tga"
ObjectTemplate.setAmmoBarSize 46
ObjectTemplate.setAmmoBarPosX 4
ObjectTemplate.setAmmoBarPosY -11
ObjectTemplate.setAmmoBarTextPosX 8
ObjectTemplate.setAmmoBarTextPosY 4
ObjectTemplate.setCrossHairType CHTCrossHair

rem *** Recoil & Deviation ***
ObjectTemplate.setRecoilForceUp CRD_UNIFORM/0.18/0.22/0
ObjectTemplate.setRecoilForceLeftRight CRD_UNIFORM/-0.08/0.08/0
ObjectTemplate.setHasRecoilForce 1
ObjectTemplate.setGoBackOnRecoil 1
ObjectTemplate.setFireDev 1.8 0.30 0.06
ObjectTemplate.setDevMod 1.2 1.05 0.9
ObjectTemplate.setMinDev 0.35
ObjectTemplate.setTurnDev 0 0 0 0
ObjectTemplate.setSpeedDev 0.8 0.2 0.2 0.1
ObjectTemplate.setMiscDev 2.5 2.5 0.1

rem *** Sound, Skeleton, LOD & Muzzle/Shell FX ***
ObjectTemplate.loadSoundScript ../../HandWeapons/Thompson/Sounds/Thompson.ssc
ObjectTemplate.createSkeleton animations/Thompson.ske
ObjectTemplate.useSkeletonPartAsMain Thompson
ObjectTemplate.addTemplate ThompsonLod

ObjectTemplate.addTemplate e_MuzzThomp
ObjectTemplate.setPosition -0.004/0.08/0.38
ObjectTemplate.setRotation 0/0/0

ObjectTemplate.addTemplate e_Shell9mm
ObjectTemplate.setPosition 0/0.08/0.35
ObjectTemplate.setRotation 0/0/0
```

> **Four Vanilla DICE Leftovers Cleaned Out Above (Do Not Copy Blindly From Stock Files!):**
> 1. **`minDamage` / `distToStartLoseDamage` / `distToMinDamage`** are valid on **`Projectile`**, NOT `HandFireArms` (stock `Thompson/Objects.con` and `Colt/Objects.con` mistakenly put them on `HandFireArms`, which `BF1942_r.exe` rejects).
> 2. **`setAmomBarPosX/Y` & `setAmomBarTextPosX/Y`** in vanilla files are deprecated typos — use **`setAmmoBarPosX/Y`** and **`setAmmoBarTextPosX/Y`**.
> 3. **`startoneffects 0`** on `HandFireArms` (in stock `Colt`/`Thompson`) is invalid in `BF1942_r.exe` — `startOnEffects` belongs on `EffectBundle`, not `HandFireArms`.
> 4. **`hasStartEffect` / `timeOnEndEffect`** on `Projectile` (in stock `Common/Weapons.con`) are unimplemented legacy properties rejected by `BF1942_r.exe` — omit them.

### 5.2 Explosive Rocket / Splash `Projectile` Variant (Bazooka Pattern)

To make a projectile deal **splash area damage** with a visible flight trail and arc (`Objects/HandWeapons/Common/Weapons.con` `BazookaProjectile` pattern):

```con
ObjectTemplate.create Projectile MyMod_RocketProjectile
ObjectTemplate.geometry projectile_m1
ObjectTemplate.timeToLive CRD_NONE/10/0/0
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.gravityModifier 0.2
ObjectTemplate.hasCollisionEffect 1
ObjectTemplate.invisibleAtEndEffect 1
ObjectTemplate.damageType 1
ObjectTemplate.material 226
ObjectTemplate.material2 200
ObjectTemplate.radius 4
ObjectTemplate.ForceOnExplosion 1
ObjectTemplate.addTemplate e_rocketFume
ObjectTemplate.loadSoundScript ../../Common/Sounds/BazookaProjectile.ssc
```

- **`damageType 1`**: Enables radial splash damage on detonation (direct-hit bullets leave it at default `0`).
- **`material` vs. `material2`**: `material` (`226`) is the **direct impact** attack material; `material2` (`200`) is the **splash blast** attack material applied within **`radius`** (`4` m).
- **`ForceOnExplosion`**: Scales physical knockback impulse on nearby vehicles/soldiers.

### 5.3 Sniper Scope Variant (`No4Sniper` Pattern)

Add these properties to a semi-auto or bolt-action `HandFireArms` (`fireOnce 1`) to enable a 2D fullscreen sniper scope overlay:

```con
ObjectTemplate.zoomFov 0.1
ObjectTemplate.unZoomBetweenFireTime 3.0
ObjectTemplate.useScope 1
ObjectTemplate.setScopeIcon "sniper.tga"
ObjectTemplate.setSniperSight 1
ObjectTemplate.setCrossHairType CHTNone
```

### 5.4 Key Ballistics & Deviation Tuning Reference

| Property (`HandFireArms`) | Arguments / Meaning |
| :--- | :--- |
| `roundOfFire <rps>` | Rounds per second (`10` = 600 RPM SMG; `0.3` = bolt-action sniper). |
| `fireOnce <0\|1>` | `0` = full-auto while LMB held; `1` = semi-auto / bolt-action (one shot per click). |
| `numOfMag <n>` | Spare magazines (`-1` = infinite ammo; `magSize` = rounds per magazine). |
| `reloadtime <sec>` | Logical reload lockout in seconds (match to `WeaponReload*` animation speed in `#06`). |
| `velocity <m/s>` | Initial muzzle speed (`1000` SMG/rifle, `400` pistol, `50` rocket). |
| `setFireDev <max> <inc> <cool>` | Max firing bloom, per-shot bloom added, cooldown recovery rate. |
| `setDevMod <stand> <crouch> <prone>` | Posture accuracy multipliers (lower = tighter; e.g., `1.2 1.05 0.9`). |
| `setMinDev <deg>` | Minimum base spread angle even when still. |
| `setSpeedDev <max> <fwd> <strafe> <cool>` | Movement spread cap, forward/strafe penalty, recovery. |
| `setMiscDev <max> <jump> <cool>` | Jumping / turning shock spread and recovery. |

---

## #06 — Wire a Weapon to Vanilla 1P/3P Animations (Zero `.baf` Files)

### 6.1 How Refractor 1 Links a Weapon Name to Animations

BF1942 binds a `HandFireArms` template to its 1P and 3P upper-body animations **strictly by exact template name suffix**:
- `HandFireArms MyMod_Carbine` expects `Ub_StandMyMod_Carbine`, `Ub_FireMyMod_Carbine`, `Ub_StandReloadMyMod_Carbine`, `WeaponReloadMyMod_Carbine`, etc.
- If you create a new `HandFireArms` name without registering it in `animations.rfa`, the soldier will have missing/broken 1P hands and 3P weapon poses!

### 6.2 Official DICE Mod Extension Hooks (Zero `.baf` Authoring)

Vanilla `Animations/AnimationStates.con` includes three built-in mod hooks that run automatically at boot — you do **not** need to overwrite vanilla `AnimationStates*.con`:
1. **`Animations/multiShotWeaponsMod.inc`** — called for every full-auto / multi-shot state (clones `Thompson` base states).
2. **`Animations/singleShotWeaponsMod.inc`** — called for every single-shot / pistol / bolt-action / launcher / grenade / tool state (clones `Bazooka` / single-shot base states).
3. **`Animations/AnimationStatesMod.con`** — called at the very end of `AnimationStates.con` for custom speed tweaks, camera shakes, and custom transitions.

To wire **`MyMod_Carbine`** to reuse **100% of vanilla `Thompson`'s 1P and 3P `.baf` clips**, ship a tiny `Mods/MyMod/Archives/animations.rfa` containing:

**`Animations/multiShotWeaponsMod.inc`:**
```con
rem *** Clone all 3P & 1P animation states from vanilla Thompson onto MyMod_Carbine ***
rem Syntax: AnimationStateMachine.copyState <NewWeapon> v_arg1 <3PDonor> <3PScale> <1PDonor> <1PScale>
AnimationStateMachine.copyState MyMod_Carbine v_arg1 Thompson 1.0 Thompson 1.0
```

> **`copyState` vs. `copyState2` (Critical Distinction):**
> - **`copyState2 <New> v_arg1`** expects brand-new `.baf` files to exist under `Animations/WeaponHandling/1p/<New>/` and `3p/<New>/`! Only use `copyState2` if you authored custom `.baf` animations.
> - **`copyState <New> v_arg1 <3PDonor> 1.0 <1PDonor> 1.0`** redirects both 3P and 1P lookups to an existing vanilla weapon's `.baf` clips — **zero `.baf` files required** (verified in vanilla `K98` → `No4`, `WalterP38` → `Colt`, and `XPack1` `No4Bayonet` → `No4`).
> - You can even **mix donors** (e.g., `No4` 3P rifle hold + `M1Garand` 1P viewmodel) as long as the weapon's `.ske` matches the 1P donor's skeleton!

### 6.3 Syncing Reload Speed & Adding Camera Shake (`Animations/AnimationStatesMod.con`)

When you shorten `ObjectTemplate.reloadtime` (e.g., from Thompson's `4.8 s` to `3.2 s`), scale the 1P/3P reload animation playback speeds proportionally in `Animations/AnimationStatesMod.con` so the clip finishes when the weapon becomes ready to fire:

```con
rem *** Match reload animation speed to reloadtime 3.2 (Thompson default 4.8 -> 1.5x faster) ***
AnimationStateMachine.set1pAnimationSpeed Ub_StandReloadMyMod_Carbine 1.5
AnimationStateMachine.set3pAnimationSpeed Ub_StandReloadMyMod_Carbine 1.5
AnimationStateMachine.set1pAnimationSpeed Ub_LieReloadMyMod_Carbine 1.5
AnimationStateMachine.set3pAnimationSpeed Ub_LieReloadMyMod_Carbine 1.5
AnimationStateMachine.set3pAnimationSpeed WeaponReloadMyMod_Carbine 0.31

rem *** Optional: 1P firing camera shake ***
AnimationStateMachine.setActiveState Ub_FireMyMod_Carbine
AnimationStateMachine.setCameraShakeRoll 0 0.25 800.0
AnimationStateMachine.setCameraShakePitch 0 0.05 900.0
AnimationStateMachine.setCameraShakeYaw 0 0.05 700.0
AnimationStateMachine.setCameraShakeLeftRight 0 0.01 2000
AnimationStateMachine.setCameraShakeInOut 0 0.01 2000
```

### 6.4 Weapon Skeleton Bone Binding Rule
If you build a custom `AnimatedBundle` for a cloned weapon reusing a vanilla `.ske`, child sub-meshes (`SimpleObject`) must bind to **that `.ske`'s exact bone names**:
- `animations/Thompson.ske`: root `Thompson`, bolt `flerp`, magazine `magasin` *(Swedish)*.
- `animations/Colt.ske`: root `Colt`, `Trigger`, `hane`, `mantel`, `mag`.
- If you reuse vanilla `ThompsonLod` (as in `#05` above), all sub-mesh bindings are already wired for you.

---

## #07 — Configure Weapon Damage, Armor Penetration & Impact FX

### 7.1 The Refractor 1 Damage Formula

Every hit in BF1942 computes damage from the **attacker projectile's `material`** (`attGroup`) vs. the **target collision mesh's `material`** (`defGroup`):

$$\text{FinalDamage} = \text{materialDamage}(\text{attMat}) \times \text{damageMod}(\text{attGroup}, \text{defGroup}) \times \text{distanceFalloff}$$

- **Soldier Hitpoints & Hitbox Materials (`CommonSoldierData.inc`):**
  - Default `BFSoldier` `HitPoints` = **`30`**.
  - `40` = **Head** (`Bip01_Head`), `41` = **Chest/Torso** (`Bip01_Spine2`), `42` = **Arms/Legs/Feet**.
  - Example (vanilla Thompson, mat `216`, `materialDamage 5`): Head `5 × 3.0 = 15` (2-shot kill), Chest `5 × 1.8 = 9` (4-shot kill), Limbs `5 × 1.0 = 5` (6-shot kill).
- **Vehicle Directional Armor (`defGroup` `43`–`76`):**
  - Tanks and APCs assign distinct material IDs to Front, Side, Rear, Top, and Bottom collision faces inside their `.sm` `Col0` mesh (see [03-materials-and-damage.md](../vanilla-bf1942/03-materials-and-damage.md) and [03-material-damage-matrix.csv](../vanilla-bf1942/03-material-damage-matrix.csv) for all 160 vanilla material IDs).

### 7.2 Option A — Zero `Game.rfa` Override (Fastest)
If vanilla damage curves fit your weapon, simply point your `Projectile` at an existing vanilla attack material in `Objects.con` (no `Game.rfa` needed at all):
- `216` — Thompson SMG (`materialDamage 5`: 15 head / 9 chest / 5 limb)
- `219` — K98 Rifle (`materialDamage 10`: 1-shot headshot, high body damage)
- `213` — Colt Pistol
- `226` (direct) + `200` (splash) — Bazooka AT Rocket (penetrates tank rear/side armor, high splash vs. infantry)

### 7.3 Option B — Custom Weapon Material & Penetration (`Mods/MyMod/Archives/bf1942/Game.rfa`)

To give `MyMod_CarbineProjectile` its own unique damage table and impact FX without altering vanilla weapons:

1. **Copy & append `bf1942/Game/materialManagerdefine.con`** (choose an unused material ID above vanilla max `257`, e.g., `300`):
   ```con
   rem *** Append at end of bf1942/Game/materialManagerdefine.con ***
   MaterialManager.material 300
   MaterialManager.materialAttGroup 300
   MaterialManager.materialDefGroup 300
   MaterialManager.materialDamage 10
   ```
2. **Create `bf1942/Game/damage_system/mymod_carbine.con`** (define infantry hitboxes, terrain ricochets, and armor penetration):
   ```con
   rem *** MyMod_Carbine (attGroup 300, base materialDamage 10) ***
   rem Infantry: Head (40) = 30 dmg (1-shot), Chest (41) = 12 dmg (3-shot), Limbs (42) = 8 dmg
   MaterialManager.attGroup 300
   MaterialManager.defGroup 40
   MaterialManager.damageMod 3.0
   MaterialManager.setEffectTemplate e_blood01

   MaterialManager.attGroup 300
   MaterialManager.defGroup 41
   MaterialManager.damageMod 1.2
   MaterialManager.setEffectTemplate e_blood01

   MaterialManager.attGroup 300
   MaterialManager.defGroup 42
   MaterialManager.damageMod 0.8
   MaterialManager.setEffectTemplate e_blood01

   rem Scout Cars / Light Vehicles (43 = light unarmored, 44 = APC light armor)
   MaterialManager.attGroup 300
   MaterialManager.defGroup 43
   MaterialManager.damageMod 0.4
   MaterialManager.setEffectTemplate e_RichoMetal

   MaterialManager.attGroup 300
   MaterialManager.defGroup 44
   MaterialManager.damageMod 0.1
   MaterialManager.setEffectTemplate e_RichoMetal

   rem Terrain Impact FX (0 = sand/dirt example; add 1..15 as needed)
   MaterialManager.attGroup 300
   MaterialManager.defGroup 0
   MaterialManager.damageMod 0
   MaterialManager.setEffectTemplate e_RichoSand
   ```
3. **Register in `bf1942/Game/materialManagerSettings.con`**: Copy vanilla `materialManagerSettings.con` into `Mods/MyMod/Archives/bf1942/Game.rfa` and append:
   ```con
   run damage_system/mymod_carbine
   ```
4. **Assign on your `Projectile`:** Change `ObjectTemplate.material 216` → `ObjectTemplate.material 300` on `MyMod_CarbineProjectile`.

> **Tip:** For splash explosives, define **two** materials (`300` direct hit + `301` blast splash), put `damageType 1`, `material 300`, `material2 301`, `radius 4` on the `Projectile`, and write `(attGroup 301, defGroup ...)` entries in `damage_system/` for splash multipliers.

---

## #08 — Create or Edit a Kit, `ActiveKitPart` & `BFSoldier` Loadout

### 8.1 The `itemIndex 1..5` Slot Contract

Every weapon/tool added to a `Kit` binds to a numbered keyboard slot via `ObjectTemplate.itemIndex`:
- **`1`** — Melee (Knife)
- **`2`** — Sidearm (Pistol)
- **`3`** — Primary Weapon (Rifle / SMG / LMG / Sniper / Rocket Launcher)
- **`4`** — Throwables (Grenades)
- **`5`** — Class Gadget / Tool (`Binoculars`, `MedPack`, `RepairPack`, `ExpPack` + `Detonator`, `Landmine`)

> **Pitfall:** Never add two `HandFireArms` with the **same `itemIndex`** to the same `Kit` — the second weapon will overwrite or block the HUD slot! Also match `ObjectTemplate.addWeaponIcon` order to the kit's ascending `itemIndex` weapons (`1` → `2` → `3` → `4` → `5`).

### 8.2 Complete Clean `Kit` Template (`Objects/MyMod/MyMod_Kits/Objects.con`)

This verified `Kit` equips our new `MyMod_Carbine` in slot `3` while reusing vanilla Allied helmet/backpack `KitPart`s and drop-on-death geometry:

```con
ObjectTemplate.create Kit MyMod_US_Assault
ObjectTemplate.setType Assault
ObjectTemplate.setKitTeam 2

rem *** Spawn Menu & HUD Icons ***
ObjectTemplate.setHealthBarIcon "Ingame/Healthbar_empty_assault_64x64.tga"
ObjectTemplate.setHealthBarFullIcon "Ingame/Healthbar_full_assault_64x64.tga"
ObjectTemplate.addWeaponIcon "Weapon/Icon_alliesKnife.tga"
ObjectTemplate.addWeaponIcon "Weapon/Icon_colt.tga"
ObjectTemplate.addWeaponIcon "Weapon/Icon_thompson.tga"
ObjectTemplate.addWeaponIcon "Weapon/Icon_grenadeallies.tga"
ObjectTemplate.setKitIcon 1 "kits/Icon_assault_allies_selected.tga"
ObjectTemplate.setKitName 1 "RESPAWN_ASSAULT"
ObjectTemplate.setKitActiveName 1 "RESPAWN_ACTIVE_ASSAULT"

rem *** Drop-on-Death Pickup Mesh & NetworkableInfo ***
ObjectTemplate.geometry Kit_Allies_Assault
ObjectTemplate.setHasCollisionPhysics 1
ObjectTemplate.networkableInfo KitInfo

rem *** Cosmetic KitParts (attached to soldier skeleton bones A / backpack / HipPack) ***
ObjectTemplate.addTemplate Us_Helmet
ObjectTemplate.addTemplate US_Assault_BackPack
ObjectTemplate.addTemplate US_Hip_Pack

rem *** Loadout Weapons (itemIndex 1, 2, 3, 4) ***
ObjectTemplate.addTemplate KnifeAllies
ObjectTemplate.addTemplate Colt
ObjectTemplate.addTemplate MyMod_Carbine
ObjectTemplate.addTemplate GrenadeAllies
ObjectTemplate.aiTemplate Assault
```

**Wiring the Kit Into a Map (`bf1942/levels/<Map>/Init.con`):**
Set each team's soldier model (`game.setTeamSkin`) and assign one of the 5 kit slots (`0` = Scout, `1` = Assault, `2` = AT, `3` = Medic, `4` = Engineer) for Team `1` (Axis) or Team `2` (Allies):
```con
rem Syntax: game.setTeamSkin <team 1|2> <SoldierTemplateName>
rem         game.setKit <team 1|2> <slot 0..4> <KitTemplateName>
game.setTeamSkin 2 USSoldier
game.setKit 2 1 MyMod_US_Assault
```

### 8.3 Optional `ActiveKitPart` (Jetpack / Sprint / Air-Control)

Unlike passive `KitPart` cosmetics, **`ActiveKitPart`** applies real-time acceleration bursts to the soldier when a trigger (`PIAction` = Space, `PIThrottle` = W) is pressed (proven in `XPack2`'s `GermanElite_RocketPack` and community sprint kits):

```con
ObjectTemplate.create ActiveKitPart MyMod_SprintPack
ObjectTemplate.geometry US_Assult_Bacpac
ObjectTemplate.setBoneName backpack
ObjectTemplate.setCopyLinksCount 0
rem Forward sprint impulse (X/Y/Z; use 0/72/0 + setTrigger PIAction for XPack2 jetpack lift)
ObjectTemplate.setActiveAcceleration 0/0/45
ObjectTemplate.setPassiveAcceleration 0/0/0
ObjectTemplate.setTrigger PIThrottle
ObjectTemplate.addToNegativeMask Climbing
ObjectTemplate.addToNegativeMask Crouching
ObjectTemplate.addToNegativeMask Swiming
ObjectTemplate.addToNegativeMask Lying
ObjectTemplate.ActiveHeatIncrement 1.2
ObjectTemplate.PassiveHeatIncrement 0.0
ObjectTemplate.CoolingFactor 0.15
ObjectTemplate.OverrideAirMovementInhibitations 0
```

> **Exact Engine Spelling:** Notice DICE spelled swimming as **`Swiming`** (single `m`) in `ObjectTemplate.addToNegativeMask Swiming`! Always keep that exact spelling.

### 8.4 `BFSoldier` Tuning Quick Reference (`Objects/Soldiers/Common/CommonSoldierData.inc`)

All 8 vanilla faction soldiers (`USSoldier`, `GermanSoldier`, `BritishSoldier`, `JapaneseSoldier`, `RussianSoldier`, etc.) `include ../Common/CommonSoldierData.inc`. Override either a single faction's `Objects.con` or `CommonSoldierData.inc` to adjust global infantry feel:

| Property (`BFSoldier`) | Vanilla Default | Effect |
| :--- | :--- | :--- |
| `HitPoints` / `MaxHitPoints` | `30` / `30` | Soldier health pool (must match weapon `materialDamage × damageMod` math). |
| `SpeedMod` | `0.5` | Global infantry movement speed multiplier. |
| `setSkeletonCollisionBone` | `Bip01_Head ... 40`, `Spine2 ... 41`, limbs `42` | Hitbox bone radius, vertical offset, and material ID (`40`/`41`/`42`). |
| `setPoseCameraPos` | Standing `0/0.65/0`, Crouch `0/0.12/0`, Prone `0/-0.7/0` | 1P eye camera offset per posture (`c_BfSoldierStanding`/`Crouching`/`Lying`). |
| `setParachuteDrag` / `Speed` | `24.00` / `30.00` | Parachute descent braking and glide speed. |
| `healFactor` / `selfHealFactor` / `repairFactor` | `0.25` / `0.15` / `0.15` | Medic heal and Engineer wrench repair rates. |
| `healDistance` / `repairDistance` / `disarmMinesDistance` | `10.0` / `2.0` / `2.0` | Interaction radii in meters. |
| `WaterDamageDelay` / `hpLostWhileDamageFromWater` | `90` / `1` | Seconds before drowning damage starts and HP lost per tick. |
| `timeToLiveAfterDeath` | `10` | Seconds corpse remains before despawning. |
