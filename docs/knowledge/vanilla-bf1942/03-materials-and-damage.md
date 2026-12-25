# Vanilla Battlefield 1942 — MaterialManager, Damage & Surface Physics

> **Provenance:** `[EXE]` Retail `BF1942.exe` v1.61 command table + `[RFA]` vanilla `Mods/bf1942/Archives/bf1942/Game.rfa` (`materialManagerdefine.con`, `materialManagerSettings.con`, 39 `damage_system/*.con` files, 7 `collision_Armor/*.con` files), `Objects.rfa` (`Effects/`, `Soldiers/Common/Sounds/MaterialToSound.con`), and official/community mod `Game.rfa` archives (`XPack1`, `XPack2`, `DEV_GHIBLIMOD`, `fun_racing`).

---

## 1. How the `MaterialManager` Architecture Works

Every surface, collision mesh face, vehicle hull, soldier hitbox bone, and projectile in BF1942 carries a numeric **Material ID** (`0`–`259`). Combat damage, splash damage, impact effects, and wheel/terrain physics are all decoupled from `Objects.con` and resolved through a 2D interaction matrix inside `Game.rfa`:

1. **`Bf1942/Game/materialManagerdefine.con`** (155 defined materials) declares each material's:
   - `materialAttGroup` / `materialDefGroup` — attack and defense row/column indices (normally equal to the material ID, except aliases such as `120 -> 119` and `166 -> 165`).
   - `materialDamage` — **base damage** value when this material acts as an attacker.
   - `materialFriction`, `materialElasticity`, `materialResistance` — surface traction, bounce, and rolling drag (defined on terrain `0`–`15`, grenades `70`, and stairs `96`–`98`).
2. **`Bf1942/Game/materialManagerSettings.con`** (4,574 lines) runs `materialManagerdefine.con`, sets base ground-collision rules, and then `run`s:
   - **39 `damage_system/*.con` tables** (all vanilla weapons, vehicles, bombs, naval guns, plus patch 1.6 `DP`/`Bayonet` and `XPack1` slots).
   - **5 active `Collision_Armor/*.con` tables** (`LightArmor`, `HeavyArmor`, `NoArmor`, `PlaneArmor`, `PTRaftArmor`; `ObjectiveArmor` and `RaftArmor` also exist in `Game.rfa`).
3. **Effective Damage Formula:**
   - Each `(attGroup, defGroup)` cell sets `MaterialManager.damageMod <mult>` and optionally `MaterialManager.setEffectTemplate <Effect>`.
   - **Final damage = `attacker.materialDamage × cell.damageMod`** (e.g., `K98` ID `219` has `materialDamage 5`: vs Head `defGroup 40` [`damageMod 10`] = **50 HP**; vs Torso `41` [`damageMod 4`] = **20 HP**; vs Limbs `42` [`damageMod 2`] = **10 HP**; vs Scout Car `43` [`damageMod 0.3`] = **1.5 HP**).
4. **Dual-Material Projectiles (`material` vs `material2`):**
   - `ObjectTemplate.material` = direct-impact attack group (or inert physics body `70` on bouncing grenades/C4).
   - `ObjectTemplate.material2` = **splash / end-effect blast attack group** (used with `useMMOnEndEffect 1` and `radius`; `-1` disables splash damage).

---

## 2. Terrain & Surface Physics Table (`0`–`15`, `70`, `96`–`98`)

Directly governs vehicle grip, sliding, rolling resistance, and grenade bounce (critical for racing/handling mods):

| ID | Surface | `Friction` | `Elasticity` | `Resistance` (Drag) | Notes |
| ---: | --- | ---: | ---: | ---: | --- |
| `0` | Default | `1.0` | `0` | `0.02` | Standard baseline ground |
| `1` | Water | `0.1` | `0` | `0.10` | Slippery, high drag |
| `2` | Dry grass | `0.8` | `0` | `0.06` | Moderate drag |
| `3` | Juicy grass | `0.8` | `0` | `0.08` | Heavier drag |
| `4` | Dry dirt | `1.0` | `0` | `0.04` | Good grip, medium drag |
| `5` | Wet dirt | `0.8` | `0` | `0.06` | |
| `6` | Mud | `0.5` | `0` | `0.10` | Half grip, 10× road drag |
| `7` | Reserved (Outside map / Deep mud) | `0.5` | `0` | `0.08` | |
| `8` | Gravel | `1.1` | `0` | `0.02` | High grip |
| `9` | Frozen ground | `0.8` | `0` | `0.05` | |
| `10` | Dry sand (*El Alamein*) | `0.8` | `0` | `0.05` | |
| `11` | Wet sand | `0.8` | `0` | `0.04` | |
| `12` | Rock (*Omaha Beach*) | `0.6` | `0` | `0.01` | Low grip, low rolling drag |
| `13` | Sand road / Forest floor | `1.0` | `0` | `0.02` | |
| `14` | Dirt road | `1.0` | `0` | `0.02` | |
| `15` | **Paved road** | **`1.1`** | `0` | **`0.01`** | **Highest grip, lowest rolling resistance** |
| `70` | Grenade / `ExpPack` casing | `2.0` | **`2.0`** | `2.00` | `materialDamage 0`; bouncy rigid body |
| `96`–`98` | Stone / Wood / Iron stairs | **`10.0`** | `0` | `1.00` | Extreme grip to prevent sliding on stairs |

---

## 3. Armor & Target Defense Groups (`39`–`76`)

### Multi-Zone Directional Armor & Impact Angle
Vehicles allocate **5-ID armor blocks** so a `.sm` collision mesh can assign different material IDs to weak (rear/top) vs thick (front glacis) faces. For example, a `Sherman` direct shell (`attGroup 236`, `materialDamage 10`) hitting a Heavy Tank (`50`–`54`):
- `defGroup 50` (weakest / rear): `damageMod 10.0` → **100 HP**
- `defGroup 51`: `damageMod 5.0` → **50 HP**
- `defGroup 52`: `damageMod 4.0` → **40 HP**
- `defGroup 53`: `damageMod 2.5` → **25 HP**
- `defGroup 54` (heaviest / front): `damageMod 1.0` → **10 HP**

- **Angle of Incidence (Sloped Armor):** Refractor 1 scales armor-plate damage by the impact angle relative to the collision face normal — a **perpendicular (`90°`) hit** delivers full `materialDamage × damageMod`, while angled/glancing shots reduce effective damage. Separate sub-object collision meshes (turret, turret ring/joint, tracks) carry their own material faces and can register distinct hit zones.

#### Verified `.sm` Collision-Mesh Armor Face Mapping (`45`–`62`)
Because `.con` files only declare a vehicle's fallback `ObjectTemplate.material` (e.g., `50` on all tanks), per-face armor zones live inside the binary `.sm` collision meshes *(cross-referenced with Eric Haines' `weapongrid.html` `.sm` mesh extraction)*:

| `defGroup` | Actual `.sm` Collision Faces in Vanilla |
| ---: | --- |
| `45` | Rafts / unarmored boats / light plates |
| `46` | Halftracks (sides/rear), `Katyusha` body, `Wespe` turret, `Priest` back/upper sides |
| `47` | Halftracks (hood), `Priest` (top front) *(IDs `48`–`49` are unused in vanilla)* |
| `50` | `Sherman` rear, `Chi-Ha` / `PanzerIV` / `T34-85` top & rear, `Flak38` (all) |
| `51` | `Sherman` side / top / tracks |
| `52` | `Sherman`, `Chi-Ha`, `PanzerIV`, `T34-85` **front** |
| `53` | `Tiger` top/side, `DefGun` (all), `M10` sides, `T34` sides |
| `54` | **`Tiger`, `M10`, `T34` front** |
| `60` | Fighter/bomber engines & cockpit, `SBD` (all), `Zero` fuselage |
| `61` | Most planes' wings, `Mustang` tail |
| `62` | `Mustang` wings, `B17` tail |

### Complete Armor `defGroup` Directory
| ID Range | Target Class | Base `dmg` | Verified Usage in `Objects.rfa` |
| --- | --- | ---: | --- |
| `39` | Zero-damage / neutral | `0` | Non-damaging armor placeholder |
| `40` | **Infantry — Head** | `10` | `CommonSoldierData.inc` `Bip01_Head` (headshot multiplier) |
| `41` | **Infantry — Torso** | `10` | `CommonSoldierData.inc` `Bip01_Spine2` |
| `42` | **Infantry — Limbs** | `10` | `CommonSoldierData.inc` `Forearm` / `Calf` / `Foot` |
| `43`–`44` | **Scout Cars / Unarmored** | `1` | Jeeps / light unarmored frames |
| `45`–`49` | **Light Armor** (weak → strong) | `1` | `Willy`, `AA_Allies`, `Daihatsu`, `Hanomag`, `M3A1`, `BlackMedal` (`45` default PCO material) |
| `50`–`54` | **Heavy Armor** (weak → strong) | `1` | `Sherman`, `Tiger`, `PanzerIV`, `T34`, `M10`, `Chi-ha`, `DefGun` (`50` default PCO material) |
| `55`–`59` | **Ship Armor** (weak → strong) | `1` | `Enterprise`, `Fletcher`, `Hatsuzuki`, `Yamato`, `PrinceOW` (`55`); Submarines `Gato`, `Sub7C` (`57`) |
| `60`–`64` | **Aircraft Armor** | `1` | `Spitfire`, `BF109`, `B17`, `Mustang`, `Corsair`, `AichiVal`, `Ilyushin` (`60`) |
| `65`–`66` | **Boat Wood / Raft Armor** | `1` | Wooden boats & rafts (`RaftArmor.con`) |
| `72` | **PT Boat Armor** | `1` | `Elco80`, `Type38` (`PTRaftArmor.con`) |
| `76` | **Objective Armor** | `1` | Destroyable `ObjectiveMode` targets (`ObjectiveArmor.con`, e.g., `Battle_of_Britain`) |

---

## 4. World, Building & Prop Surfaces (`79`–`195`)

Used on static `.sm` collision meshes to select ricochet/decal/impact effects (`e_RichoMetal`, `RichoWoodDecal`, `e_collision_Stone`, etc.):

| ID Range | Surface Category | Specific DICE Labels |
| --- | --- | --- |
| `80`–`83` | Wood | `80` Solid Wood, `81` Wood, `82` Thin Wood, `83` Hollow Wood |
| `84`–`87` | Metal | `84` Solid Metal, `85` Metal, `86` Thin Metal, `87` Hollow Metal |
| `88`, `92`–`93` | Stone & Concrete | `88` Solid Stone (Rock), `92` Concrete, `93` Reinforced Concrete |
| `94`–`95` | Organic / Tire | `94` Flesh, `95` Rubber |
| `96`–`98` | Stairs | `96` Stone stairs, `97` Wood stairs, `98` Iron stairs |
| `100`–`112` | Walls & Fences | `100`/`101` Stone wall (ext/int), `102`/`103` Brick wall, `104`/`105` Wood wall, `106`/`109` Wood fence, `107` Sandbags (`dmg 0`), `108` Grate, `110` Wire fence (`dmg 0`), `111` Grated fence, `112` Mesh fence |
| `113`–`120` | Bamboo, Floors, Glass, Barbwire | `113`/`114` Bamboo wall, `115`/`116` Bamboo fence, `117` Wood floor, `118` Stone floor, `119` Glass pane, `120` Barbed wire *(DICE copy-paste typo aliases `120` → `attGroup/defGroup 119`, orphaning the `attGroup 120` block in `materialManagerSettings.con`)* |
| `165`–`166` | Trees | `165`/`166` Tree trunk (`166` aliases `165`) |
| `190`–`195` | Interactive Props | `190` Wood door, `191` Metal door, `192` Wood ladder, `193` Metal ladder, `194` Switch/panel, `195` Climbing net (`dmg 0`) |

---

## 5. Weapon & Splash Attack Groups (`199`–`257`)

### Splash / End-Effect Attack Groups (Used in `Projectile.material2`)
| ID | Base `dmg` | Projectiles Using It |
| ---: | ---: | --- |
| `-1` | — | No splash damage (aircraft/vehicle MGs, bullets) |
| `199` | `10` | AA flak airburst (`AA_Allies`, `Flak38`, `Carrier_AA`, `AA_POW`) |
| `200` | `10` | `BazookaProjectile` / `Panzershreck` splash |
| `201` | `10` | Artillery & rockets (`Priest`, `Sexton`, `Wespe`, `KatyushaRocket`) |
| `202` | `10` | `DiveBomberBomb`, `FighterBomb` |
| `204` | `20` | `ExpPackProjectile`, `HeavyBomberBomb` |
| `205` | `10` | `GrenadeAlliesProjectile`, `GrenadeAxisProjectile` |
| `206` | `10` | Light/medium tank splash (`Sherman`, `PanzerIV`, `Chi-ha`, `T34-85`) |
| `207` | `4` | Heavy tank / TD splash (`Tiger`, `M10`, `T34`) |
| `208` | `8` | Destroyer & coastal gun splash (`Fletcher`, `Hatsuzuki`, `DefGun`, `YamatoMedium`) |
| `209` | `8` | Battleship main gun splash (`YamatoFat`, `POWProjectile`) |
| `232` | `30` | `LandmineProjectile`, `FloatingMine` blast |
| `248` | `10` | `DepthCharge` splash |

### Direct-Hit Weapon Attack Groups (Used in `Projectile.material`)
| ID Range | Category | Key IDs & Verified Vanilla Projectiles (Base `dmg`) |
| --- | --- | --- |
| `210`–`212` | Melee | `210` `KnifeProjectile` (`4`), `212` Shovel (`4`) |
| `213` | Aircraft MGs | `213` `Spitfire`/`BF109`/`Mustang`/`Corsair`/`AichiVal`/`Ilyushin` (`8`) |
| `214`–`215` | Pistols | `214` `ColtProjectile` (`5`), `215` `P38Projectile` (`5`) |
| `216`–`217` | SMGs | `216` `Thompson` / generic rifle/SMG (`5`), `217` `Mp40Projectile` (`5`) |
| `218`–`221` | Rifles | `218` `No4` (`5`), `219` `K98` (`5`), `220` `M1Garand` (`5`) |
| `222`–`223` | Assault Rifles | `222` `BAR` (`9`), `223` `SG44` (`7`) |
| `224`–`225` | Heavy MGs | `224` `Browning` / Allied aircraft turrets (`7`), `225` `MG42` / tracer (`5`) |
| `226`–`227` | AT Launchers | `226` `BazookaProjectile` (`10`) |
| `228`–`229` | AA & Depth Charge | `228` `Flak38`/`AA_Allies`/`Carrier_AA`/`DepthCharge` (`5`) |
| `230`–`232` | Mines | `230` `Landmine` body (`0`), `232` `FloatingMine` (`30`) |
| `236`–`239` | Tank Cannons | `236` Allied medium `Sherman`/`T34-85` (`10`), `237` Axis medium `PanzerIV`/`Chi-ha` (`10`), `238` Allied heavy/TD `M10`/`T34` (`13`), `239` Axis heavy `Tiger` (`11`) |
| `240`–`242` | Artillery & Bombs | `240` `Priest`/`Sexton`/`Katyusha`/`HeavyBomberBomb` (`7`), `241` `Wespe` (`10`), `242` `DiveBomberBomb`/`FighterBomb` (`10`) |
| `250`–`254` | Naval & Torpedoes | `250` `Torpedo`/`AircraftTorpedo`/`PTBoatTorpedo` (`20`), `252` `Fletcher`/`Hatsuzuki`/`DefGun`/`YamatoMedium` (`10`), `254` `YamatoFat`/`POW` (`10`) |
| `256`–`257` | Patch 1.6 / XPack1 | `256` `DPProjectile` (`6.2`), `257` `BayonetProjectile` (`12`) |

---

## 6. Effective-Damage Summary Matrix & Crash Rules

> For the complete raw dump of every active `(attGroup, defGroup)` cell (including all `damageMod`, computed `effectiveDamage`, `setEffectTemplate`, and source `.con` file), see `03-material-damage-matrix.csv` in this folder.

### Effective Damage (`materialDamage × damageMod`) for Key Vanilla Weapons
Reference HP pools: **Soldier = `30` HP** (`CommonSoldierData.inc`, `WaterDamageDelay 90`, `hpLostWhileDamageFromWater 1`), **Willy / Priest / DefGun = `50` HP**, **Spitfire = `100` HP**.

| Attacker (`attGroup`) | Base | Head (`40`) | Torso (`41`) | Limb (`42`) | Scout (`43`) | Light (`45`) | Heavy Rear (`50`) | Heavy Front (`54`) | Ship (`55`) | Plane (`60`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Ground / Fall (`0`) | 30.0 | 0.03 | 0.03 | 0.03 | 0.3 | 0.3 | 0.3 | 0.3 | 0 | 0.3 |
| LightArmor ram (`45`) | 1.0 | 1 | 0.8 | 0.8 | 0.1 | 0.1 | 0.1 | 0.1 | 0 | 0.1 |
| HeavyArmor ram (`50`) | 1.0 | 0.6 | 0.6 | 0.6 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 | 0.1 |
| Knife (`210`) | 4.0 | 32 | 16 | 8 | 0 | 0 | 0 | 0 | 0 | 0 |
| Colt (`214`) | 5.0 | 17.5 | 10 | 5 | 1.5 | 1 | 0 | 0 | 0 | 2.5 |
| MP40 (`217`) | 5.0 | 15 | 9 | 5 | 2.5 | 2.5 | 0 | 0 | 0 | 2 |
| K98 (`219`) | 5.0 | 50 | 20 | 10 | 1.5 | 5 | 0 | 0 | 0 | 5 |
| M1Garand (`220`) | 5.0 | 37.5 | 15 | 7.5 | 1.5 | 5 | 0 | 0 | 0 | 5 |
| BAR (`222`) | 9.0 | 22.5 | 14.4 | 9 | 4.5 | 2.7 | 0 | 0 | 0 | 3.6 |
| SG44 (`223`) | 7.0 | 18.9 | 11.2 | 7 | 3.5 | 2.1 | 0 | 0 | 0 | 2.8 |
| Browning (`224`) | 7.0 | 28 | 17.5 | 5.6 | 2.1 | 2.8 | 0 | 0 | 0 | 12.25 |
| MG42 (`225`) | 5.0 | 20 | 10 | 4 | 1.25 | 2 | 0 | 0 | 0 | 8.75 |
| Plane MG (`213`) | 8.0 | 32 | 32 | 32 | 24 | 24 | 0 | 0 | 0 | 24 |
| AA Flak direct (`228`) | 5.0 | 50 | 50 | 15 | 10 | 20 | 7.5 | 1 | 2 | 17.5 |
| AA Flak splash (`199`) | 10.0 | 0 | 0 | 0 | 2 | 10 | — | — | — | 20 |
| Grenade splash (`205`) | 10.0 | 120 | 40 | 40 | 20 | 30 | 20 | 2.5 | 0 | 40 |
| ExpPack splash (`204`) | 20.0 | 240 | 80 | 80 | 40 | 60 | 70 | 5 | 0 | 80 |
| Landmine blast (`232`) | 30.0 | **0** | **0** | **0** | 120 | **3000** | **3000** | **3000** | 81 | **3000** |
| Bazooka direct (`226`) | 10.0 | 100 | 100 | 100 | 30 | 100 | **100** | **13** | 9 | 300 |
| Sherman direct (`236`) | 10.0 | 100 | 100 | 100 | 50 | 60 | **100** | **10** | 40 | 200 |
| Tiger direct (`239`) | 11.0 | 44 | 44 | 44 | 110 | 110 | **132** | **22** | 44 | 220 |
| Priest direct (`240`) | 7.0 | 700 | 700 | 700 | 700 | 700 | 28 | 10.5 | 14 | 140 |
| Priest splash (`201`) | 10.0 | — | — | — | 150 | 60 | 50 | 50 | 0 | 300 |
| DiveBomb direct (`242`) | 10.0 | 40 | 40 | 40 | 100 | 200 | 200 | 100 | 50 | 200 |
| Torpedo (`250`) | 20.0 | 120 | 120 | 120 | 100 | 80 | 100 | 10 | 140 | 300 |
| Destroyer direct (`252`) | 10.0 | 60 | 60 | 60 | 100 | 100 | 120 | 30 | 60 | 200 |
| Battleship direct (`254`) | 10.0 | 100 | 100 | 100 | 200 | 200 | 120 | 50 | 80 | 1500 |

### Distance Damage Drop-Off (`Objects.rfa` v1.61)
Only pistols and SMGs/LMG apply linear distance damage falloff (`distToStartLoseDamage` → `distToMinDamage`, dropping to `minDamage 0.5` = 50% damage):

| Weapon / Projectile | Start Drop-Off | Min-Damage Distance | `minDamage` |
| --- | ---: | ---: | ---: |
| `Colt`, `WalterP38` (`ColtProjectile`, `P38Projectile`) | `20 m` | `40 m` | `0.5` |
| `MP40`, `Thompson` (weapon / projectile) | `50 m` / `40 m` | `100 m` / `80 m` | `0.5` |
| `MP18`, `Type99` | `50 m` | `100 m` | `0.5` |

### Vanilla v1.61 Hitpoint Reference (Shots-to-Kill Baseline)
| Category | HP | Vehicles / Entities |
| --- | ---: | --- |
| Infantry | `30` | All `BFSoldier` (`CommonSoldierData.inc`, `WaterDamageDelay 90`) |
| Rafts | `35` | `Elco80Raft`, `Type38Raft` |
| Scout Cars / SPGs / Coastal Gun | `50` | `Willy`, `Kubelwagen`, `Kettenkrad`, `BlackMedal`, `Katyusha`, `Priest`, `Sexton`, `Wespe`, `DefGun` (`Lynx` = `60`) |
| APCs / Medium Tanks / Fighters / AA | `100` | `Hanomag`, `Ho-Ha`, `M3A1`, `Sherman`, `PanzerIV`, `Chi-ha`, `T34`, `T34-85`, `M10`, `Flak38`, `Spitfire`, `BF109`, `Mustang`, `Corsair`, `Yak9`, `Zero` |
| Heavy Tank | **`125`** | `Tiger` *(buffed to 125 HP in late patches)* |
| Dive / Torpedo / Ground-Attack Planes | `130` | `Stuka`, `SBD`, `SBD-T`, `AichiVal`, `AichiVal-T`, `Ilyushin` |
| Landing Craft | `150` | `LCVP`, `Daihatsu` |
| Submarines | `200` | `Sub7C`, `Gato` *(also `Fletcher2` / `Hatsuzuki2`)* |
| Destroyers | `300` | `Fletcher`, `Hatsuzuki` |
| Heavy Bomber | `450` | `B17` |
| Battleships & PT Boats | `500` | `PrinceOW`, `Elco80`, `Type38` |
| Carriers & Super-Battleship | `600` | `Enterprise`, `Shokaku`, `Yamato` |

### World, Terrain & Static-Object Crash Rules (`materialManagerSettings.con` L1–4522)
- The bulk of `materialManagerSettings.con` (before the `damage_system/` includes at line 4523) defines **impact-velocity-scaled crash damage** when terrain (`0`–`15`), rafts (`65`–`66`), or static building/prop/tree materials (`80`–`166`) collide with vehicles (`43`–`64`).
- Dedicated blocks govern **objects colliding with planes (`60`–`64`)** and **light vehicles (`46`+)** — explaining why clipping a tree or roof in a plane is lethal while bumping the same tree in a tank causes minimal damage.

### Unused / Expansion-Slot Quirks in Vanilla `Game.rfa`
- **7 files present in vanilla `Game.rfa` are NOT `run` by `materialManagerSettings.con`:** `C47.con`, `Commandoknife.con`, `shotgun.con`, `throwknife.con`, `wasserfall.con` *(XPack2 / Secret Weapons prototypes left inside vanilla 1.61 `Game.rfa`)*, plus `ObjectiveArmor.con` and `RaftArmor.con`.
- **10 `run` calls in `materialManagerSettings.con` point to XPack1 / absent files:** `Bayonet`, `BF110`, `Carro_Armato_Gun`, `CarroArmato_MG`, `Grant_Gun`, `Grant_MG`, `M3GMC_Gun`, `Mosquito`, `Sturmgeschutz`, and `GrenadeAxis` (`GrenadeAxisProjectile` reuses `material2 205` defined by `GrenadeAllies.con`).

---

## 7. Modding Implications & Pitfalls
- **Changing a weapon's real damage:** You cannot change bullet/shell damage purely inside `Weapons.con` (there is no per-projectile `damage` field for direct hits) — you either switch `ObjectTemplate.material` / `material2` to another existing attack group ID, or override the `MaterialManager` table in your mod's `Game.rfa` (or map `Init.con`).
- **Missing `MaterialManager.material` or `materialDamage 0` pitfall:** Adding `damage_system/*.con` rules for a custom `attGroup`/`defGroup` without defining `MaterialManager.material <id>` (and a non-zero `materialDamage` for weapons/splashes) evaluates to `0 × damageMod = 0 HP` — the weapon or splash deals zero damage silently in-game. Conversely, bounce-only casings (e.g., grenade bodies `#70`) intentionally set `materialDamage 0` so impact rules can spawn bounce FX/audio without dealing bullet damage.
- **Velocity-scaled crash factors vs. weapon HP:** For physical collisions (`Ground #0`, `Water #1`, vehicle hull rams `#45`/`#50`/`#60`, and static prop collisions), `materialDamage × damageMod` is multiplied by the physics engine's **impact velocity/force** rather than applied as a flat hit — which is why tiny factors like `0.001` (Ground → Infantry) and `0.000015` (Water → Infantry) are non-zero and meaningful for fall/crash tuning.
- **Surface handling (`Materialmap`):** A map's `Materialmap` paints IDs `0`–`15` onto the terrain; swapping Mud (`6`, `friction 0.5`, `resistance 0.10`) for Paved Road (`15`, `friction 1.1`, `resistance 0.01`) more than doubles tire grip and cuts rolling drag by 10×.
- **Barbed wire & pass-through hazard damage (`[RFA]`):** Vanilla barbed wire (`Stebarbwire`, `Stebarbwire2`) does **not** deal infantry damage via `MaterialManager` `#120`. Its `.sm` (`stebarbwire_m1.sm`) uses `COL 0` material `#110` (`Wire Fence`, `materialDamage 0`, no infantry rules); soldier damage is driven in C++ by **`ObjectTemplate.create Obstacle`** paired with `ObjectTemplate.addToCollisionGroup c_CGProjectiles` (the same pattern is reusable for laser fences or environmental damage volumes).
- **Window pass-through & undefined anti-clipping faces:** To block soldiers/vehicles while letting bullets pass through windows, place blocking triangles in **`COL 1` only** (leaving **`COL 0`** open; community wikis also cite `#90` `[COMMUNITY]` on vanilla windows). Giving internal anti-glitch faces an undefined material ID (e.g., `#99` on vanilla churches) keeps them physically solid while taking 0 damage and spawning no impact FX/audio.
- **Most common impact effects:** `e_collision_metal`, `e_Collision_ship`, `e_RichoMetal`, `e_ExplArmor`, `e_richoPHeavy`, `RichoWoodDecal`, `e_ExplGranade`, `e_RichoGround`, `e_blood01`, `e_collision_Soldier`.

---

## 8. Retail-Verified `MaterialManager.*` Commands (`[EXE]`)

All 14 `MaterialManager` console commands confirmed in retail `BF1942.exe` v1.61 (`[EXE]`):

| Command | Scope | Purpose |
| :--- | :--- | :--- |
| `MaterialManager.material <id>` | Definition cursor | Selects/creates material `<id>` for subsequent `material*` property lines. |
| `MaterialManager.materialAttGroup <grp>` | Material property | Assigns the attacker row index (usually equal to `<id>`). |
| `MaterialManager.materialDefGroup <grp>` | Material property | Assigns the defender column index (usually equal to `<id>`). |
| `MaterialManager.materialDamage <float>` | Material property | Base damage dealt when this material is the attacker. |
| `MaterialManager.materialFriction <float>` | Material property | Surface grip / traction coefficient (`0.1` water .. `1.1` paved/gravel). |
| `MaterialManager.materialElasticity <float>` | Material property | Surface bounce / restitution (`0` terrain; `>0` grenades / bouncy props). |
| `MaterialManager.materialResistance <float>` | Material property | Rolling resistance / drag (`0.01` paved .. `0.10` mud/water). |
| `MaterialManager.attGroup <grp>` | Matrix cursor | Sets active attacker group row for subsequent cell rules. |
| `MaterialManager.defGroup <grp>` | Matrix cursor | Sets active defender group column for subsequent cell rules. |
| `MaterialManager.setCell <att> <def>` | Matrix cursor | Shorthand setting both `attGroup` and `defGroup` in one line. |
| `MaterialManager.damageMod <mult>` | Cell property | Multiplier applied to `attacker.materialDamage` for `(att, def)`. |
| `MaterialManager.getDamageMod` | Cell query | Returns current cell's `damageMod`. |
| `MaterialManager.setEffectTemplate <name>` | Cell property | Spawns `<EffectBundle>` on impact for `(att, def)` (visuals + audio). |
| `MaterialManager.dumpMaterialList` | Utility | Prints registered material definitions to console. |

> **`[INVALID]` Non-Existent Commands:** `MaterialManager` has **no** direct sound or effect-creation commands — `MaterialManager.createEffect` and `MaterialManager.setSoundTemplate` do **not** exist in `BF1942.exe` or `BF1942_r.exe`. All impact audio is routed through `setEffectTemplate <EffectBundle>`.

---

## 9. Mod `Game.rfa` Layering & Override Rules (`[RFA]`)

1. **Archive level stacks file-by-file (never replaces the whole archive):**
   - `Mods/<MyMod>/Archives/bf1942/Game.rfa` overlays per-file on top of vanilla `Mods/bf1942/Archives/bf1942/Game.rfa` (and any parent mods in `Init.con`'s `game.addModPath`).
   - Verified in official expansions: `XPack1`'s `Game.rfa` ships only **14 files** and `XPack2`'s ships only **24 files** (vs. `70` in vanilla); untouched `damage_system/*.con` and `AI*.con` files fall through cleanly to vanilla.
2. **Individual `.con` files replace the whole file (lines are NOT auto-merged):**
   - **Overriding `materialManagerdefine.con`:** Always copy the full vanilla file first and append/edit your custom IDs (as done in `DEV_GHIBLIMOD`, `interstate`, `Pirates`, `fun_racing`). Shipping a partial `materialManagerdefine.con` with only new IDs will erase all vanilla terrain, armor, and weapon definitions.
   - **Tweaking an existing weapon/armor table** (e.g. `damage_system/knife.con`): Ship **only** that single file in your mod's `Game.rfa`; vanilla's `materialManagerSettings.con` will automatically `run` your overriding copy.
   - **Adding new material IDs or new `damage_system/<mygun>.con` files cleanly:** Copy vanilla `materialManagerSettings.con` into your mod and append `run damage_system/mygun` at the end. To avoid duplicating all ~920 lines of `materialManagerdefine.con`, leave vanilla's untouched, put new `MaterialManager.material <newID>` blocks in a separate file (e.g. `Bf1942/Game/modMaterialsDefine.con`), and `run modMaterialsDefine.con` right after `Run materialManagerdefine.con` in `materialManagerSettings.con`.
3. **Safe custom ID ranges:** Use unused IDs (e.g. `500+` or verified gaps) so you never collide with vanilla terrain (`0`–`15`), armor (`39`–`76`), world surfaces (`79`–`195`), or weapon groups (`199`–`257`).

---

## 10. Material-to-Sound & End-to-End Impact FX Pipeline (`[RFA]` / `[EXE]`)

Materials trigger audio through **two separate engine systems**:

1. **Impact / Collision / Explosion Audio (`MaterialManager` → `EffectBundle` → `.ssc` → `.wav`):**
   ```text
   .sm COL 0 triangle (faces[i].materialID & sm_bsp.faceNormals[i].materialID)
     -> Game.rfa/Bf1942/Game/damage_system/*.con  (attGroup/defGroup or setCell)
       -> MaterialManager.setEffectTemplate <EffectBundle>
         -> Objects.rfa/Objects/Effects/<Bundle>/Effects.con
           -> ObjectTemplate.loadSoundScript Sounds/<file>.ssc
             -> #include / #templateLevel HIGH|MEDIUM|LOW / newPatch / randomPlay 1
               -> sound.rfa/Sound/@RTD/*.wav
   ```
   - Audio-only impact effects (e.g. `e_collision_debrie_metal`, `e_Collision_Granade_Sand`) attach `Em_silent` so they emit zero particles and exist solely to trigger their `.ssc`.
   - Note the `.sm` binary invariant ([refractor1-engine-internals.md §5](../refractor1-engine-internals.md)): projectile raycasts read `sm_bsp.faceNormals[i].materialID` (`u32` @ `+28`), so in-place material remaps must update **both** `faces[]` and `sm_bsp.faceNormals[]`.
   - **Vanilla DICE bug (`e_RichoGrass`):** `Objects/Effects/e_RichoGrass/Effects.con` (line 6) calls `ObjectTemplate.loadSoundScript Sounds/richoSand.ssc`, which does not exist in `e_RichoGrass/Sounds/` (where `Richograss.ssc` lives), so light-caliber hits on Juicy Grass (`3`) silently fail to play audio while heavy hits (`e_RichoGrsHvy` → `Sounds/Richograss.ssc` → `grassimpact1..2.wav`) work properly.
2. **Soldier Footsteps (`SoldierSound.addMaterialToSound` — independent of `MaterialManager`):**
   - `Objects.rfa/Objects/Soldiers/Common/Sounds/MaterialToSound.con` maps each numeric material ID to a surface sound category (`Grass`, `Sand`, `Mud`, `Gravel`, `Concrete`, `Wood`, `Metal`, `Frozen`, `Water`) — e.g. `SoldierSound.addMaterialToSound 3 Grass` maps Juicy Grass (`3`) to the `Grass` positional `newPatch` slot (`SORUNGRASS*.wav` / `SOWAGRASS*.wav`) in `SoldierRun.ssc` / `SoldierWalk.ssc` (see [07-sound-and-music.md §2.2](./07-sound-and-music.md)).
3. **Ground-Contact Emitters (`ObjectTemplate.addWorkOnMaterial <id>`):**
   - Tire/tread dust bundles (`e_wdustWheelF`, `e_wdirtPanz`, `e_wdustPanz`, `e_wDustPlane`) bind to terrain IDs via `addWorkOnMaterial` (e.g. `addWorkOnMaterial 3` for Juicy Grass). These emitters are visual-only; vehicle rolling/tread sounds live in the vehicle's own `.ssc`.

