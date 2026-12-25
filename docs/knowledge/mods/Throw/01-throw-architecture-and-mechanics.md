# Throw — Vehicle-Throwing Arsenal, Recoil Super-Jumps & Air-Control `ActiveKitPart`

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Archive-verified technical reference for **`Mods/Throw/`** (v0.7, Japanese community mod from `tori29.s60.xrea.com`). Documents its `game.customGameFlushArchives 0` cascade, the **`HandFireArms` → `Projectile` → `ObjectSpawner` (`holdObject 1`)** vehicle-throwing architecture across 48 handweapons, `Kubelwagen2..b` disguised physics props, `fireingForce 7200` recoil super-jump pistols, **`ActiveKitPart Chutedisabler`** (`OverrideAirMovementInhibitations 1` without thrust), zero-damage `ForceOnExplosion 10000` Ki shockwaves, custom `MaterialManager` IDs `456`/`676`–`679`, and the 1/35-scale bedroom map `Plastic_Models.rfa`.
>
> **Companion files:**
> - [../../vanilla-bf1942/02-objects-and-archetypes.md](../../vanilla-bf1942/02-objects-and-archetypes.md) — Vanilla weapon, projectile & vehicle baseline
> - [../xpack2/01-vehicles-and-mechanics.md](../xpack2/01-vehicles-and-mechanics.md) — Origin of `ActiveKitPart` & `OverrideAirMovementInhibitations`
> - [../GRIT/01-grit-architecture-and-mechanics.md](../GRIT/01-grit-architecture-and-mechanics.md) — Contrasting direct `FireArms` → `ObjectSpawner` dispensing vs. `Throw`'s `Projectile`-carried `holdObject 1` throwing

---

## 1. Mod Cascade, Archive Footprint & Engine Diff

### 1.1 Cascade (`Mods/Throw/Init.con`)
```con
game.SetCustomGameName Throw
game.addmodPath Mods/Throw/
game.addModPath Mods/Bf1942/
game.customGameFlushArchives 0
game.setCustomGameVersion 0.7
```
- **`game.customGameFlushArchives 0`:** Instructs BF1942 not to flush vanilla base archives when loading the mod.
- **Non-vanilla engine commands (`5`):** `GeometryTemplate.scale`, `ObjectTemplate.blastAmmoCount`, `ObjectTemplate.OverrideAirMovementInhibitations`, `ObjectTemplate.spawnDelay`, `ObjectTemplate.spawnDelayAtStart`.

### 1.2 Archive Footprint

| Archive | Size | Contents & Notes |
| :--- | :-: | :--- |
| **`Archives/objects.rfa`** | `1.10 MB` (`422` files) | `48` `HandWeapons` (`Detonator2..9`, `GrenadeAxis1..8`, `KnifeAxis1..6`, `Landmine1..g`, `Colt`, `WalterP38`, `Bazooka`, `Thompson`, `No4Bayonet`, etc.), `37` vehicles (`Kubelwagen1..b`, `BlackMedal`, `Lynx`, `yukidaruma`, `Yamato`, `B17`, etc.), `8` Kits, `6` Soldiers. |
| **`Archives/animations.rfa`** | `5.91 MB` (`1,360` files) | `1,312` `.baf`, `36` `.ske` (`Detonator2..9`, `GrenadeAxis2..8`, `KnifeAxis2..6`, `Landmine2..g`, `no4bayonet`) + `10` `.con` / `2` `.inc` — cloned per weapon variant so each numbered handweapon resolves its own animation states. |
| **`Archives/bf1942/Game.rfa`** | `1.20 MB` (`75` files) | Adds `damage_system/ki1..3.con` & `knife3..4.con`; registers `5` new materials (`456`, `676`–`679`); modifies `mat 203` (`10→25`), `204` (`20→0.0001`), `256` (`6.2→10`), `257` (`12→8`), and `629` `damageMod` cells (including aircraft terrain crash `5 → 0.01`). |
| **`Archives/standardMesh.rfa` / `texture.rfa`** | `0.17 MB` / `5.89 MB` | Compact custom assets: `houtyou.sm` (Japanese kitchen cleaver), `yukidaruma.sm` + `_wreck` (snowman), `Jap_Helmet_m1.sm`, and `12` DDS textures. |
| **`Archives/bf1942/levels/`** | `11` `.rfa`s | **`Plastic_Models.rfa` (`73.08 MB` + `_003.rfa`)** — 1/35-scale hobby room; plus **`9` lightweight `40–70 KB` patch `.rfa`s** adapting stock vanilla maps (`Berlin`, `Stalingrad`, `Kursk`, `Gazala`, `Battleaxe`, `Battle_of_the_Bulge`, `GuadalCanal`, `Kharkov`, `Liberation_of_Caen`). |

---

## 2. Core "Throw Any Vehicle" Engine (`HandFireArms` → `Projectile` → `ObjectSpawner`)

Unlike `GRIT`'s stationary dispenser (which sets `projectileTemplate` directly to an `ObjectSpawner` at `velocity 0`), `Throw` launches vehicles and props **at `40–100 m/s` through the air** by embedding an **`ObjectSpawner` (`holdObject 1`, `minSpawnDelay 999`)** inside a short-lived **`Projectile` (`HasPointPhysics 0`)**:

```con
rem Objects/HandWeapons/Landmine/Objects.con (Throws a flying Willy jeep at 55 m/s)
ObjectTemplate.create Projectile ThrowWillyprojectile
ObjectTemplate.createNotInGrid 1
ObjectTemplate.addTemplate ThrowWillySpawner
ObjectTemplate.setPosition 0/0/0
ObjectTemplate.timeToLive CRD_NONE/0.1/0/0       rem Releases vehicle after 0.1 s!
ObjectTemplate.HasMobilePhysics 1
ObjectTemplate.HasCollisionPhysics 1
ObjectTemplate.HasResponsePhysics 0
ObjectTemplate.HasPointPhysics 0
ObjectTemplate.hasCollisionEffect 0
ObjectTemplate.gravityModifier 1.0

ObjectTemplate.create ObjectSpawner ThrowWillySpawner
ObjectTemplate.setObjectTemplate 1 willy
ObjectTemplate.setObjectTemplate 2 willy
ObjectTemplate.holdObject 1                      rem Locks jeep to moving projectile's velocity!
ObjectTemplate.minSpawnDelay 999
ObjectTemplate.maxSpawnDelay 999
ObjectTemplate.MaxNrOfObjectSpawned 1
```

**Why this works:** During the projectile's `0.1 s` lifetime, `holdObject 1` drags the newly spawned vehicle along at the projectile's launch velocity (`velocity 40–100`). When the projectile expires, the vehicle detaches in mid-air with full momentum!

### 2.1 Notable Variations Across the 48-Weapon Arsenal

| Weapon | Projectile / Spawner | Launch Trick |
| :--- | :--- | :--- |
| **`Landmine`–`Landmineg`** (`16` variants) | `Willy`, `Chi-ha`, `T34`, `Tiger`, `PanzerIV`, `KettenKrad`, `Kubelwagen`, `BlackMedal` (`vel 100`, rear offset `0/0/-25`), `yukidaruma` (snowman), `ThrowTrainprojectile`, `HeavyBomberBomb3`, `ThrowKit1/2projectile` | Throws tanks/cars at `45–100 m/s`; `Landmine9`/`f` (`holdObject 0`, `vel 0`) summon upgrade **`Kit` pickups** (`Common_Assault2`) on demand! |
| **`Detonator2`** (Sky-Drop Stuka) | `DropStukaprojectile` → `DropStukaSpawner` (`Stuka`) | **`projectilePosition 0/65/-15`** (65 m up, 15 m behind player), `setRotation 0/90/0`, `rotationalSpeed 0/8/0`, `vel 40`, `TTL 6.0` — drops a dive-bombing Stuka out of the sky! |
| **`Detonator3..9`** | `Sherman`, `HeavyBomberBomb2`, `Gato` submarine, `Log`, `Step`, **`Yamato` battleship**, **`Wall` (`Kubelwagen7`)** | Drops naval vessels (`vel 0`) or instant fortifications (`Detonator9` `ThrowWallSpawner`, `holdObject 0`, `TTL 0.01`). |
| **`GrenadeAxis1..8`** | `Zero` (`vel 60`), `Flag1`/`Flag2`, `Bomb`, `Yak9`, `SBD`, `Log`, `Log2` | Throws fighters (`50–60 m/s`) and logs (`29.5 m/s`). |
| **`Bazooka`** (Cluster Artillery) | `LandminexProjectile` (`vel 65`, `TTL 2.5`) | Mounts **4 `ObjectSpawner`s simultaneously**: `Wespe` (`-12/0/0`), `Sexton` (`+12/0/0`), `Katyusha` (`0/0/12`), `Priest` (`0/-10/0`)! |
| **`Thompson`** | `ThrowDrumProjectile` (`mag 12`, `vel 45`) | Rapid-fire throwable explosive/rolling drum launcher. |

### 2.2 Automatic Entity-Cap Cleanup on Thrown Vehicles
To prevent thrown vehicles from saturating BF1942's object pool, `Throw` sets **`criticalDamage == maxhitpoints`** on almost every throwable vehicle so it self-destructs automatically in `10–20 s`:
- `Yamato`: `hitpoints 300`, `criticalDamage 300`, `hpLostWhileCriticalDamage 20` (**`15 s`**), **`explosionForceMod 1000`**, `explosionRadius 35`, `explosionDamage 100`.
- `BlackMedal`: `150,000 / 10,000` (**`15 s`**); `Lynx`: `100,000 / 6,000` (**`16.7 s`**); `B17`: `1,000 / 50` (**`20 s`**).

---

## 3. Throwable Props & Instant Cover Disguised as `Kubelwagen2..b`

Because `ObjectSpawner` can only spawn `PlayerControlObject`s or `Kit`s (not physics-enabled static props), `Throw` creates **10 reskinned `Kubelwagen` PCO templates** (`Kubelwagen2` through `Kubelwagenb`) swapping `Hull_M1` for vanilla static meshes:

| Template | Hull Mesh (`Geometries.con`) | Mass / HP | Explosion (`Dmg` / `Rad` / `ForceMod`) | Tactical Role |
| :--- | :--- | :-: | :-: | :--- |
| **`Kubelwagen2`** | `stecrate2_m1` | **`250,000`** / `15,000` | `0` / `0` / `20` | Immovable 250-ton heavy crate barricade. |
| **`Kubelwagen7`** | `rh_pacfac_door_m1` | **`50,000`** / `15,000` | `0` / `0` / — | 50-ton deployable steel cover wall (`Detonator9`). |
| **`Kubelwagen3` / `5`** | `cabledrm_m1` | `2,500` / `300` | `18` / `15–16` / `100` | Rolling explosive cable drums. |
| **`Kubelwagen6` / `8`** | `stebarrel1_m1` / `stebarrel2_m1` | `2,500` / `9,000–13,000` | `15–20` / **`25–30`** / **`500`** | High-impulse explosive barrels. |
| **`Kubelwagen9` / `a` / `b`** | `eu_lumber2_m1` | `2,500` / `10–13,000` | `5–7` / `3–5` / `500` | Throwable logs and buildable stairs (`Detonator6`/`7`, `GrenadeAxis7`/`8`). |

---

## 4. Mobility, Air-Control & Physics-Push Tricks

### 4.1 Pure-Recoil Super-Jump Pistols (`Colt` & `WalterP38`)
Both sidearms fire a **`timeToLive 0`, `radius 0`, `ForceOnExplosion 0`** `JumpProjectile` (`velocity 1`) with **`ObjectTemplate.fireingForce 7200`** — converting a single pistol shot into an instant high-altitude rocket-jump without self-damage!

### 4.2 Zero-Thrust Air-Control & Parachute Lockout (`ActiveKitPart Chutedisabler`)
Found in `Objects/Items/JapKit/Common/Objects.con` (equipped on Scout kits alongside `WalterP38`):
```con
ObjectTemplate.create ActiveKitPart Chutedisabler
ObjectTemplate.OverrideAirMovementInhibitations 1
ObjectTemplate.setBoneName HipPack
ObjectTemplate.setCopyLinksCount 0
```
Using XPack2's `ActiveKitPart` class **without any acceleration/thrust properties** and only `OverrideAirMovementInhibitations 1` unlocks full mid-air WASD air-strafing while suppressing parachute deployment—turning `WalterP38` super-jumps into controllable aerial dashes!

### 4.3 Zero-Damage Shockwaves ("Ki Blasts") & Triple-Blade Throw (`KnifeAxis2..6`)
- **Non-lethal physics push (`KnifeAxis3..5` → `ki1..3_Projectile`):** Uses custom material **`678`** (`Bf1942/Game/damage_system/ki1.con`: **`damageMod 0` vs. soldiers**, `0.001` vs. armor) combined with **`radius 25`** and **`ForceOnExplosion 10000`** (`e_PanzShootTrail`), hurling thrown tanks, crates, and players violently through the air without killing infantry.
- **Triple-blade spread (`KnifeAxis2` → `Knife3Projectile`):** Uses 3 `addFireArmsPosition` barrels (`0/0.12/-0.5`, `0/0/0`, `0/-0.12/-0.5`, `velocity 80`, custom `mat 679` dealing `10×`/`6×`/`4×` multiplier on `materialDamage 4`).

---

## 5. `Plastic_Models.rfa` — 1/35-Scale Hobbyist Bedroom Map

`Plastic_Models.rfa` (`73.08 MB`, `336` files + `2`-file `Plastic_Models_003.rfa` patch; briefing `"Welcome to world of_ 1/35 scale."`) stages battles across a giant Japanese plastic-modeler's bedroom (`worldSize 1024`, `yScale 0.6`, `ViewDistance 400`) built from **`43` custom giant room props**:
- **Hobby workbench & model kits:** `cuttingmat`, `runner` (model kit sprue!), `paints`, `Athinner`/`Ethinner`/`Rthinner` (acrylic/enamel/lacquer thinners), `nogisu` (vernier calipers), `ruler`, `penstandA`, `toolclr`, `Tbooth` (spray paint booth), `BF_hako` (giant BF1942 retail box).
- **Room & electronics:** `room`, `bed`, `sofa`/`sofa-S`, `table`, `deskset`, `shelf*`, `hikidasi` (drawers), `wagon`, `pc`, `CRT`, `TFT`, `TV`/`TVdai`, `keyboard`, `mouse`, `joystick`, `aircon`, `lightstd`, `beer`, `petbottle`, `dustbox`.
