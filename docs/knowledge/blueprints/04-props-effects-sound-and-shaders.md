# Blueprint 04 — Static Props, Effects, Sound & Shaders

> **Covers:** Items **`#14`–`#17`** of [FOUNDATION_BLUEPRINTS_TODO.md](../../FOUNDATION_BLUEPRINTS_TODO.md)
> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted directly from vanilla `Mods/bf1942/` (`Objects.rfa`, `standardMesh.rfa`, `El_Alamein.rfa`) and cross-checked against `BF1942_r.exe` matrices via [bf42_doc.py](../../../Scripts/tools/bf42_doc.py) and [bf42_tool.py](../../../Scripts/tools/bf42_tool.py).
> **Companion References:** [01-mod-setup-overrides-and-debug-loop.md](./01-mod-setup-overrides-and-debug-loop.md) · [07-sound-and-music.md](../vanilla-bf1942/07-sound-and-music.md) · [08-shaders-and-materials.md](../vanilla-bf1942/08-shaders-and-materials.md) · [12-binary-formats-and-asset-pipeline.md](../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md) · [13-effects-and-particles.md](../vanilla-bf1942/13-effects-and-particles.md)

---

## Asset Contract: Text (`.con` / `.ssc` / `.rs`) vs. Binary Assets

| Deliverable | Pure Text? | Binary Requirement / Format Contract |
| :--- | :---: | :--- |
| Static props, destructible PCO props, `Obstacle`, `SupplyDepot` | **Yes (`.con`)** | Reuse vanilla `.sm`/`.rs` meshes, or export custom `.sm` v10 (`Col0`/`Col1` collision & matIDs) into `standardMesh.rfa`. |
| Particle effects (`EffectBundle`, `Emitter`, `SpriteParticle`, `Particle`) | **Yes (`.con`)** | Reuse vanilla particle sprites (`e_water3`, `e_Smoke*`) or ship custom mipmapped DXT3/DXT5 `.dds` in `texture.rfa`. |
| SoundScripts (`.ssc`) & ambient map `AreaObject`s | **Yes (`.ssc`/`.con`)** | `.wav` samples in `sound.rfa` under `11kHz/`, `22kHz/`, `44kHz/` (uncompressed PCM; **mono** for 3D positional audio). |
| Menu / loading / win / lose music | Hook only | Loose Bink `.bik` files under `Mods/<MyMod>/Music/` referenced from `Mods/<MyMod>/Init.con`. |
| Mesh shaders (`.rs`) | **Yes (`.rs`)** | Paired 1-to-1 with `.sm` inside `standardMesh.rfa`; subshader names must match the material names embedded inside the `.sm`. |
| World / prop / particle textures (`.dds`) | No | Power-of-2 **mipmapped** `DXT1` (opaque) or `DXT3`/`DXT5` (alpha) in `texture.rfa` (unlike UI `.dds`, which must have **0 mipmaps**). |

---

## #14 — StaticObject, Building, Destructible Prop, `Obstacle` & `SupplyDepot`

### 14.1 Static Building or Prop (`Geometries.con` + `Objects.con`)

Place both files inside `Objects/MyMod/<PropName>/` in `Mods/MyMod/Archives/objects.rfa`:

```con
rem *** Objects/MyMod/MyCrate/Geometries.con ***
GeometryTemplate.create StandardMesh MyCrate_m1
GeometryTemplate.file Ammobox_m1
GeometryTemplate.setLodDistance 0 0
GeometryTemplate.setLodDistance 1 20
GeometryTemplate.setLodDistance 2 60
GeometryTemplate.setLodDistance 3 150
GeometryTemplate.setLodDistance 4 300
```

```con
rem *** Objects/MyMod/MyCrate/Objects.con ***
ObjectTemplate.create SimpleObject MyCrate
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.geometry MyCrate_m1
ObjectTemplate.setHasCollisionPhysics 1
ObjectTemplate.cullRadiusScale 3.0
```

- **`.sm` `Col0` / `Col1` Material Rules:** Collision triangles inside a `.sm` file store Refractor 1 **material IDs** (e.g., `60` concrete/stone, `65` wood, `84` solid metal — see [03-materials-and-damage.md](../vanilla-bf1942/03-materials-and-damage.md)). `Col0` handles projectiles/infantry; `Col1` handles vehicle collisions.
- **Drivable Floor Rule:** Keep drivable bridges, ramps, and building floors as **top-level `SimpleObject` / root `Bundle`s** (`setHasCollisionPhysics 1`) — vehicle `Spring` wheels fall straight through deeply nested child building sub-objects ([11-engine-limits-and-debugging.md §2.3](../vanilla-bf1942/11-engine-limits-and-debugging.md#23-vehicle-spring-wheels-vs-nested-building-sub-objects)).

### 14.2 Destructible Prop / Bridge / Bunker (Static PCO + Wreck `LodObject`)

To make a static prop take damage and swap into a ruined wreck mesh without moving:

```con
rem *** Network.con (PMNone = zero physics prediction on stationary destructibles) ***
NetworkableInfo.createNewInfo MyDestrCrateInfo
NetworkableInfo.setPredictionMode PMNone
```

```con
rem *** Objects.con (Destructible Static PCO) ***
ObjectTemplate.create PlayerControlObject MyDestrCrate
ObjectTemplate.setNetworkableInfo MyDestrCrateInfo
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.hasArmor 1
ObjectTemplate.hitpoints 40
ObjectTemplate.maxhitpoints 40
ObjectTemplate.material 45
ObjectTemplate.criticalDamage 10
ObjectTemplate.hpLostWhileCriticalDamage 2
ObjectTemplate.timeToLiveAfterDeath 30
ObjectTemplate.addArmorEffect 10 e_WillyFire 0/0.5/0
ObjectTemplate.addArmorEffect 0 e_ExplGas 0/0.5/0
ObjectTemplate.addTemplate lodMyDestrCrate

ObjectTemplate.create LodObject lodMyDestrCrate
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.addTemplate MyCrate
ObjectTemplate.addTemplate MyCrateWreck
ObjectTemplate.lodselector WillyLodSelector

ObjectTemplate.create SimpleObject MyCrateWreck
ObjectTemplate.geometry Wreck_Willy_M1
ObjectTemplate.setHasCollisionPhysics 1
```

### 14.3 `Obstacle` (Pass-Through Barbed Wire / Hazard) & `SupplyDepot` (Ammo / Repair / Heal Crate)

```con
rem *** Obstacle: blocks/damages soldiers while letting projectiles pass through ***
ObjectTemplate.create Obstacle MyBarbwire
ObjectTemplate.geometry stebarbwire_m1
ObjectTemplate.setHasCollisionPhysics 1
ObjectTemplate.addToCollisionGroup c_CGProjectiles
ObjectTemplate.addTemplate e_Barbwire
ObjectTemplate.setPosition 0/0/0

rem *** SupplyDepot Bundle: dual infantry + vehicle resupply crate (Ammobox pattern) ***
ObjectTemplate.create Bundle MyResupplyCrate
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.geometry Ammobox_m1
ObjectTemplate.hasCollisionPhysics 1
ObjectTemplate.hasResponsePhysics 1
ObjectTemplate.cullRadiusScale 3.0
ObjectTemplate.addTemplate MyInfantrySupply
ObjectTemplate.addTemplate MyVehicleSupply

ObjectTemplate.create SupplyDepot MyInfantrySupply
ObjectTemplate.radius 3
ObjectTemplate.team 0
rem setHealth <team> <hpPerSec> <0> (negative hpPerSec creates a damage/hazard zone!)
ObjectTemplate.setHealth 0 3 0
rem addAmmoType <ammoType 0..10> <max=-1> <ratePerSec> <0>
ObjectTemplate.addAmmoType 1 -1 15 0
ObjectTemplate.addAmmoType 2 -1 1.2 0
ObjectTemplate.addAmmoType 3 -1 1.2 0
ObjectTemplate.workOnVehicles 0
ObjectTemplate.workOnSoldiers 1
ObjectTemplate.loadSoundScript ../../Common/Sounds/SupplyDepot.ssc

ObjectTemplate.create SupplyDepot MyVehicleSupply
ObjectTemplate.radius 15
ObjectTemplate.team 0
ObjectTemplate.setHealth 0 5 0
ObjectTemplate.addAmmoType 0 -1 20 0
ObjectTemplate.workOnVehicles 1
ObjectTemplate.workOnSoldiers 0
ObjectTemplate.loadSoundScript ../../Common/Sounds/SupplyDepot.ssc
```

---

## #15 — Create or Edit Particle Effects (`EffectBundle` + `Emitter` + `SpriteParticle` / `Particle`)

### 15.1 2D Billboard Burst Effect (`e_RichoSand` Pattern)

Place under `Objects/MyMod/Effects/e_MyBurst/Effects.con` (`Effects.con` is auto-discovered by `Objects*.rfa`):

```con
rem *** EffectBundle Root ***
ObjectTemplate.create EffectBundle e_MyBurst
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.addTemplate Em_MyBurst
ObjectTemplate.setStartOnEffects 1
ObjectTemplate.timeToLive CRD_NONE/0.8/0/0

rem *** Emitter (spawns 2D SpriteParticles for 0.15 s at 30/sec) ***
ObjectTemplate.create Emitter Em_MyBurst
ObjectTemplate.template Fx_MyBurst
ObjectTemplate.lodDistance 600
ObjectTemplate.timeToLive CRD_NONE/0.15/0/0
ObjectTemplate.intensity CRD_NONE/30/0/0
ObjectTemplate.positionalSpeedInDof CRD_UNIFORM/-0.5/0.5/0
ObjectTemplate.positionalSpeedInUp CRD_UNIFORM/2/4.5/0
ObjectTemplate.positionalSpeedInRight CRD_UNIFORM/-0.5/0.5/0
ObjectTemplate.startRotation CRD_UNIFORM/0/180/1

rem *** 2D SpriteParticle (alpha-blended dust/smoke; use destBlendMode BMOne for additive fire/glow) ***
ObjectTemplate.create SpriteParticle Fx_MyBurst
ObjectTemplate.timeToLive CRD_NONE/0.6/0/0
ObjectTemplate.size CRD_NONE/0.4/0/0
ObjectTemplate.gravityModifier CRD_NONE/1.5/0/0
ObjectTemplate.sizeOverTime 0/0.3|100/1.4
ObjectTemplate.texture e_water3
ObjectTemplate.initRotation CRD_NONE/90/0/0
ObjectTemplate.XYSizeRatio CRD_UNIFORM/1/1.2/0
ObjectTemplate.destBlendMode BMInvSourceAlpha
ObjectTemplate.colorRGBAOverTime 0/120/105/80/255|75/140/125/95/180|100/145/130/100/0
```

### 15.2 3D Mesh Particle & Terrain-Filtered Wheel Dust (`addWorkOnMaterial` + `IntensityAtSpeed`)

- **3D Mesh Particle (`Particle`):** Swap `SpriteParticle` for `ObjectTemplate.create Particle Fx_MyDebris` with `ObjectTemplate.geometry <StandardMeshName>`, `sizeModifier X/Y/Z`, and `rotationalSpeedInDof`/`Up`/`Right` on the `Emitter` (used for shell casings, flak chunks, and rocket flame cones).
- **Terrain-Filtered Continuous Emitter (`e_wdustWheelF` Pattern):** Attach an `EffectBundle` to a vehicle `Spring` wheel with `timeToLive CRD_NONE/-1/0/0`, `addWorkOnMaterial <terrainMatId>` (only emits on dirt/sand/grass/snow IDs `2..15`, stays silent on asphalt/water), and `IntensityAtSpeed <val>` on the `Emitter`:

```con
ObjectTemplate.create EffectBundle e_MyWheelDust
ObjectTemplate.saveInSeparateFile 1
ObjectTemplate.addTemplate Em_MyWheelDust
ObjectTemplate.timeToLive CRD_NONE/-1/0/0
ObjectTemplate.addWorkOnMaterial 2
ObjectTemplate.addWorkOnMaterial 3
ObjectTemplate.addWorkOnMaterial 4
ObjectTemplate.addWorkOnMaterial 5

ObjectTemplate.create Emitter Em_MyWheelDust
ObjectTemplate.template Fx_MyBurst
ObjectTemplate.looping 1
ObjectTemplate.startAtCreation 1
ObjectTemplate.addEmitterSpeed 1
ObjectTemplate.emitterSpeedScale 1
ObjectTemplate.timeToLive CRD_NONE/10/0/0
ObjectTemplate.intensity CRD_NONE/15/0/0
ObjectTemplate.IntensityAtSpeed 20
```

**`CRD_*` Distribution & Curve Quick Reference (see [13-effects-and-particles.md](../vanilla-bf1942/13-effects-and-particles.md)):**
- `CRD_NONE/<val>/0/0` — constant value.
- `CRD_UNIFORM/<min>/<max>/<symmetric 0|1>` — uniform random between `min` and `max` (`1` mirrors `±`).
- `CRD_NORMAL/<mean>/<stddev>/<symmetric>` / `CRD_EXPONENTIAL/<lambda>/0/<sym>`.
- `*OverTime` keyframe format: `<pct0>/<val0>|<pct1>/<val1>|...` (`0`..`100`% of particle lifetime; `colorRGBAOverTime` uses `<pct>/<R>/<G>/<B>/<A>` in `0..255`).

---

## #16 — SoundScripts (`.ssc`), Ambient Map Audio & Music (`.bik`)

### 16.1 Quality-Tier Wrapper (`#templateLevel`)

Top-level `.ssc` files referenced by `ObjectTemplate.loadSoundScript` dispatch to `High/`, `Mid/`, and `Low/` detail scripts:

```text
#templateLevel HIGH
    #include High/MyEngine.ssc
#templateLevel MEDIUM
    #include Mid/MyEngine.ssc
#templateLevel LOW
    #include Low/MyEngine.ssc
```

### 16.2 Weapon Fire & Timed Reload `.ssc` Pattern

Each `newPatch` binds one engine sound slot (e.g., Patch 0 = fire loop/shot, Patch 1 = reload sequence). `@ROOT/Sound/@RTD/` automatically resolves to the active `11kHz/`, `22kHz/`, or `44kHz/` sample-rate folder inside `sound.rfa`:

```text
newPatch
#################
### Weapon Fire ###
#################
load @ROOT/Sound/@RTD/thompson.wav
minDistance 5
dopplerOff
priority 10
*** Distance Volume ***
beginEffect
    controlDestination Volume
    controlSource Distance
    envelope Ramp
    param 80
    param 220
    param 1
    param -1
endEffect

newPatch
#####################
### Reload Clicks ###
#####################
load @ROOT/Sound/@RTD/rl2thomp.wav
dopplerOff
priority 1
minDistance 1
*** Trigger at t = 1.97 s into reload ***
beginEffect
    controlDestination Volume
    controlSource Time
    envelope Ramp
    param 1.97
    param 1.97
    param 0
    param 1
endEffect
trigger Volume
```

### 16.3 Vehicle Engine RPM Pitch & Volume `.ssc` Pattern (`WillyEngine.ssc`)

Use `controlSource Default` (engine RPM `0..1`) to drive `Pitch`, `Time` for startup fade-in, `TimeRelease` for shutdown fade-out, and `Distance` for 3D falloff:

```text
newPatch
load @ROOT/Sound/@RTD/Willyengine3.wav
loop
minDistance 2
relativePosition 0/0/0
priority 9
*** Engine Start Fade-In ***
beginEffect
    controlDestination Volume
    controlSource Time
    envelope Ramp
    param 0.2
    param 0.8
    param 0
    param 1
endEffect
*** RPM-Driven Pitch Envelope ***
beginEffect
    controlDestination Pitch
    controlSource Default
    envelope Linear
    param 0.45
    param 0.55
endEffect
*** 3D Distance Attenuation ***
beginEffect
    controlDestination Volume
    controlSource Distance
    envelope Ramp
    param 220
    param 300
    param 1
    param -1
endEffect
*** Engine Shutdown Fade-Out ***
beginEffect
    controlDestination Volume
    controlSource TimeRelease
    envelope Ramp
    param 0
    param 0.2
    param 1
    param -1
endEffect
```

### 16.4 Level Ambient Sound (`Environment.con` & `AreaObject`) & `.bik` Music

Inside a level's `Sounds/Environment.con` (verified in `El_Alamein.rfa`):
- **Global map ambience:** `EnvironmentSound.load Environment.ssc` (looping wind/battle bed with `priority -10`).
- **Shoreline / river / zone ambience (`AreaObject` polyline):**
  ```con
  ObjectTemplate.create AreaObject MyLakeSound
  ObjectTemplate.saveInSeparateFile 1
  ObjectTemplate.loadSoundScript lake.ssc
  ObjectTemplate.triggerRadius 50
  ObjectTemplate.addLinePoint -38.1/-9.9
  ObjectTemplate.addLinePoint -37.5/-28.8
  ObjectTemplate.addLinePoint -35.2/-37.3
  ```
- **`.wav` Binary Contract:** Uncompressed PCM `.wav` (`16-bit`, mono for 3D positional emitters — stereo `.wav`s ignore 3D spatialization!), matching `11025 Hz` (`11kHz/`), `22050 Hz` (`22kHz/`), and `44100 Hz` (`44kHz/`).
- **Menu / Loading / Win / Lose Music:** Loose `.bik` files under `Mods/<MyMod>/Music/` hooked via `Game.setMenuMusicFilename` / `setLoadMusicFilename` / `setWinMusicFilename` / `setLoseMusicFilename` in `Mods/<MyMod>/Init.con` (see [Blueprint 01 §1.2](./01-mod-setup-overrides-and-debug-loop.md#12-minimal-working-modsmyModinitcon)).

---

## #17 — Author or Edit Shaders (`.rs`) & Textures (`.dds`)

Every `.sm` mesh in `standardMesh.rfa` pairs with a same-named `.rs` text file whose `subshader "<MatName>" "StandardMesh/Default"` blocks match the material names stored inside the `.sm`. Texture paths omit the `.dds` extension and resolve relative to `texture.rfa` (`texture/<name>`):

### 17.1 Five Standard `.rs` Subshader Patterns

```text
// 1. Standard Opaque Diffuse + Specular (vehicles, weapons, buildings)
subshader "MyProp_Material0" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular true;
    materialDiffuse 1 1 1;
    materialSpecular 0.15 0.15 0.15;
    materialSpecularPower 12.5;
    texture "texture/my_prop_diffuse";
}

// 2. Alpha-Test Cutout (foliage, camouflage nets, chain-link fences — crisp edges, no depth-sorting bugs)
subshader "MyFence_Material0" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular false;
    materialDiffuse 1 1 1;
    alphaTestRef 0.7;
    twosided true;
    texture "texture/my_fence_alpha";
}

// 3. Alpha-Blended Transparent (glass, decals, translucent canopies)
subshader "MyGlass_Material0" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular false;
    materialDiffuse 1 1 1;
    blendSrc sourceAlpha;
    blendDest invsourceAlpha;
    transparent true;
    depthWrite false;
    alphaTestRef 0.5;
    texture "texture/my_glass_alpha";
}

// 4. Additive Self-Lit Glow (lasers, headlights, holograms, forcefields)
subshader "MyGlow_Material0" "StandardMesh/Default"
{
    lighting false;
    lightingSpecular false;
    materialDiffuse 1 1 1;
    blendSrc one;
    blendDest one;
    transparent true;
    depthWrite false;
    twosided true;
    texture "texture/my_glow_fx";
}

// 5. Glossy Env-Mapped Metal (aircraft skin, chrome, wet surfaces)
subshader "MyMetal_Material0" "StandardMesh/Default"
{
    lighting true;
    lightingSpecular true;
    materialDiffuse 1 1 1;
    materialSpecular 0.6 0.6 0.6;
    materialSpecularPower 21;
    envmap true;
    texture "texture/my_metal_r";
}
```

- **Animated `.bik` Video Textures on 3D Meshes:** Refractor 1 natively plays a Bink video directly on any 3D mesh surface simply by pointing `texture` at a `.bik` file (e.g., `texture "texture/my_screen.bik";` — empirically proven in `interstateEpic` forcefields and `ohanami` live lip-sync faces; see [08-shaders-and-materials.md](../vanilla-bf1942/08-shaders-and-materials.md)).

### 17.2 `.dds` Export Format Contract

| Use Case | Archive | Compression | Mipmaps | Notes |
| :--- | :--- | :--- | :---: | :--- |
| Opaque world / vehicle / weapon textures | `texture.rfa` | **DXT1** | **Yes** | Smallest footprint; prevents shimmering at distance. |
| Alpha-cutout fences / foliage (`alphaTestRef`) | `texture.rfa` | **DXT1 (1-bit alpha)** or **DXT3** | **Yes** | Use DXT3 if semi-transparent edges are needed. |
| Smooth alpha glass / particle sprites | `texture.rfa` | **DXT3** or **DXT5** | **Yes** | Power-of-2 dimensions required (`64`, `128`, `256`, `512`, `1024`). |
| HUD / minimap / vehicle / kit icons & `serverInfo.dds` | `menu.rfa` / mod root | **DXT3** | **NO (0)** | Mipmaps blur 2D HUD overlays! |
