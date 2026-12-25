# Vanilla Battlefield 1942 — Effects, Emitters & Particle Systems

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Full-corpus census of all `228` `.con` files in vanilla `Objects/Effects/`, cross-checked against retail `BF1942.exe` (`data/mdt-docs.json`).
> **Scope & Provenance:** Full-corpus census across all `228` `.con` files in vanilla `Mods/bf1942/Archives/Objects.rfa/Objects/Effects/` (`215` `EffectBundle`, `366` `Emitter`, `244` `SpriteParticle`, `80` `Particle` templates — covering 100% of every property used on all four classes), cross-checked against `data/mdt-docs.json`.
>
> **Related references:** [BF1942 Basics](../bf1942-basics.md) · [Materials & Damage](./03-materials-and-damage.md) · [Sound & Music](./07-sound-and-music.md) · [Shaders & Blend Modes](./08-shaders-and-materials.md) · [Master Index](../INDEX.md)

---

## 1. Three-Layer Effect Hierarchy

Refractor 1 builds every visual/audio effect from a strict three-tier template tree:

```text
EffectBundle  (container: lifetime, sound script, material filters, child offsets)
  └── Emitter (spawner: rate/intensity, velocity/position cones, looping, 1P/3P visibility)
        ├── SpriteParticle  (2D camera-facing billboard texture, optional flipbook animation)
        └── Particle        (3D StandardMesh debris/shell/tracer with 3-axis spin)
```

> **Non-Visual Composition Trick:** Because `EffectBundle` accepts any `ObjectTemplate` via `addTemplate` (not only `Emitter`s), community mods also attach `ObjectSpawner`s, `SupplyDepot`s, or `FloatingBundle`s inside `EffectBundle`s to trigger logic on weapon hits (`MaterialManager.setEffectTemplate`) or HP thresholds (`ObjectTemplate.addArmorEffect`). See [INDEX.md §2A](../INDEX.md).

---

## 2. `CRD_*` Random Distribution Syntax & `*OverTime` Curves

### 2.1 `CRD_*` Distribution Values (Vanilla Census: `4,036` Occurrences)
Every randomized emitter/particle parameter uses a 4-field slash-delimited string:

```text
CRD_<TYPE>/<arg1>/<arg2>/<mirrorFlag>
```

| Distribution | Vanilla Count | Meaning of `<arg1> / <arg2> / <mirrorFlag>` | Example |
|---|---:|---|---|
| **`CRD_NONE`** | `2,348` | Constant value `<arg1>` (`<arg2>` ignored) | `CRD_NONE/1.8/0/0` (`1.8` constant) |
| **`CRD_UNIFORM`** | `1,641` | Uniform random value in `[arg1, arg2]` | `CRD_UNIFORM/0.2/0.7/1` |
| **`CRD_EXPONENTIAL`** | `28` | Exponential distribution (used for shell casing spin, sparks) | `CRD_EXPONENTIAL/-20/0/1` |
| **`CRD_NORMAL`** | `19` | Gaussian / normal distribution | `CRD_NORMAL/0.5/0.5/0.5` |

- **`<mirrorFlag>` (`0` or `1`):** When `1`, randomly negates the sampled value (`±value`), creating symmetric radial spreads around zero (e.g., `relativePositionInRight CRD_UNIFORM/0/2/1` spawns across `[-2, +2]`).

### 2.2 `*OverTime` Keyframe Curve Syntax
Keyframe curves interpolate over the particle's normalized lifetime (`0` = birth, `100` = death) using pipe-separated (`|`) `percent/value` stops:

```text
ObjectTemplate.sizeOverTime 0/0.54|7/1.56|100/1.96
ObjectTemplate.colorRGBAOverTime 0/225/237/255/51|13/234/242/255/212|43/255/255/255/255|100/255/255/255/0
```

| Curve Property | Vanilla Count | Target Class | Value Format Per Stop |
|---|---:|---|---|
| `sizeOverTime` | `283` | `SpriteParticle`, `Particle` | `<pct>/<scaleMultiplier>` |
| `colorRGBAOverTime` | `241` | `SpriteParticle` | `<pct>/<R>/<G>/<B>/<A>` (`0`–`255` each) |
| `rotationSpeedOverTime` | `75` | `SpriteParticle` | `<pct>/<spinMultiplier>` |
| `gravityModifierOverTime` | `56` | `SpriteParticle`, `Particle` | `<pct>/<gravityScale>` |
| `XYSizeRatioOverTime` | `35` | `SpriteParticle` | `<pct>/<widthToHeightRatio>` (stretches sparks/flames/wakes) |
| `alphaOverTime` | `31` | `Particle` | `<pct>/<alpha 0..1>` (fades 3D mesh particles) |
| `intensityOverTime` | `23` | `Emitter` | `<pct>/<rateMultiplier>` |
| `animationSpeedOverTime` | `21` | `SpriteParticle` | `<pct>/<fpsMultiplier>` (flipbook sprite sheets) |
| `dragOverTime` | `8` | `SpriteParticle` | `<pct>/<dragMultiplier>` |
| `alphaTestRefOverTime` | `4` | `SpriteParticle` | `<pct>/<alphaCutoff>` |

---

## 3. Complete Property Reference (100% Vanilla Census)

### 3.1 `EffectBundle` (`215` Vanilla Templates, `11` Unique Properties)
| Property | Count | Purpose & Typical Values |
|---|---:|---|
| `addTemplate <name>` | `521` | Attaches child `Emitter`s (or spawners/objects); followed by optional `setPosition`, `setRotation`, and `timeToLive` |
| `timeToLive <CRD>` | `229` | Lifetime in seconds (`CRD_NONE/3/0/0` for one-shot explosions; **`CRD_NONE/-1/0/0`** for infinite vehicle/weapon-mounted bundles) |
| `saveInSeparateFile 1` | `191` | Editor metadata flag |
| `setPosition x/y/z` | `138` | Offsets the immediately preceding `addTemplate` child |
| `setRotation yaw/pitch/roll` | `90` | Orients the immediately preceding `addTemplate` child |
| `loadSoundScript <path>` | `83` | Plays a `.ssc` sound when the `EffectBundle` spawns (e.g., `Sounds/ExplGas.ssc`) |
| `addWorkOnMaterial <id>` | `48` | Restricts a ground/wheel `EffectBundle` to trigger **only** when contacting listed `MaterialManager` terrain IDs (`2`–`15` for dirt/grass dust; water IDs for wakes) |
| `minDistanceUnderwaterSurface` / `maxDistanceUnderwaterSurface` | `20` / `20` | Depth window (in meters, e.g., `0.5`..`6`) for underwater/torpedo surface plumes |
| `lodDistance <m>` | `17` | Max render distance for the bundle (`900`) |
| `setStartOnEffects <0\|1>` | `8` | Controls automatic start behavior when triggered by parent input |

> **Parent-Side Attachment Traps:** When mounting an `EffectBundle` onto a vehicle/weapon via `addTemplate`, `ObjectTemplate.setInputId <id>` (`-1` for weapon fire) and `ObjectTemplate.startoneffects <0|1>` belong on the **parent-to-child binding** (note: `BF1942_r.exe` warns that `startoneffects` is invalid directly on `FireArms` — see [11-engine-limits-and-debugging.md](./11-engine-limits-and-debugging.md)).

### 3.2 `Emitter` (`366` Vanilla Templates, `29` Unique Properties)
| Group | Properties (Vanilla Count) | Behavior |
|---|---|---|
| **Core Emission** | `template` (`364`), `timeToLive` (`362`), `intensity` (`357`), `delay` (`27`), `intensityOverTime` (`23`), `startProbability` (`28`) | Particle template to spawn, emission window (`CRD_*`), particles/sec (`intensity`), optional startup `delay`, and probability (`0..1`) |
| **Lifecycle & Looping** | `looping` (`130`), `startAtCreation` (`90`), `lodDistance` (`303`), `hasOverDamage` (`33`) | `looping 1` + `startAtCreation 1` for continuous smoke/fire/wakes; omit both for one-shot bursts or weapon-triggered flashes |
| **Speed & Water Coupling** | `addEmitterSpeed` (`247`), `emitterSpeedScale` (`247`), `IntensityAtSpeed` (`52`), `moveToWaterSurface` (`31`) | Inherits parent velocity (`0..1`); **`IntensityAtSpeed`** scales dust/wake emission rate by vehicle speed (zero when parked!); `moveToWaterSurface 1` snaps boat wakes onto water Y |
| **Local Spawn Offset** | `relativePositionInDof` (`181`), `relativePositionInUp` (`158`), `relativePositionInRight` (`91`) | Spawns particles in a local box/volume along forward (`Dof`), vertical (`Up`), and lateral (`Right`) axes |
| **Initial Velocity** | `positionalSpeedInDof` (`195`), `positionalSpeedInUp` (`175`), `positionalSpeedInRight` (`163`) | Initial launch velocity vector (`CRD_*` per axis) |
| **Initial Spin** | `startRotation` (`343`), `rotationalSpeedInRight` (`83`), `rotationalSpeedInUp` (`68`), `rotationalSpeedInDof` (`62`) | Initial orientation and 3-axis angular spin (crucial for tumbling 3D `Particle` shell casings and scrap metal) |
| **View & Physics Flags** | `addChild` (`19`), `showInThirdPerson` (`17`), `showInFirstPerson` (`6`), `noPhysics` (`11`) | `addChild 1` locks particles to move with parent (muzzle flashes, glow); `showInFirstPerson` / `showInThirdPerson` split 1P vs. 3P shell ejection emitters (`e_Shell792D`) |

### 3.3 `SpriteParticle` (2D Billboards — `244` Templates, `27` Properties)
| Group | Properties (Vanilla Count) | Notes |
|---|---|---|
| **Visuals & Blending** | `texture` (`244`), `destBlendMode` (`226`), `srcBlendMode` (`23`), `colorRGBAOverTime` (`241`), `hasStaticColor` (`35`), `useMipMaps` (`18`) | Texture basename (no `.dds` extension, e.g., `e_water1`). **`destBlendMode BMInvSourceAlpha`** (`126×`) = standard alpha smoke/dust; **`destBlendMode BMOne`** (`98×`) = additive fire/sparks/flashes! |
| **Size & Shape** | `size` (`227`), `sizeOverTime` (`236`), `XYSizeRatio` (`34`), `XYSizeRatioOverTime` (`35`) | Base billboard diameter (`CRD_*`), lifetime scaling, and non-square stretching |
| **Motion & Rotation** | `timeToLive` (`242`), `gravityModifier` (`229`), `gravityModifierOverTime` (`37`), `drag` (`101`), `dragOverTime` (`8`), `initRotation` (`242`), `rotationSpeed` (`181`), `rotationSpeedOverTime` (`75`), `turnsInMovingDirection` (`2`) | Negative `gravityModifier` (e.g., `-0.2`) makes smoke/fire rise; positive (`1.0`) makes water/sparks fall; `turnsInMovingDirection 1` aligns elongated sprites along velocity |
| **Flipbook Animation** | `numAnimationFrames` (`32`), `initAnimationFrame` (`32`), `animationSpeed` (`32`), `animationSpeedOverTime` (`21`) | Grid sprite sheets (e.g., `numAnimationFrames 16` = `4 × 4` tile grid, `animationSpeed CRD_NONE/70/0/0`) |

### 3.4 `Particle` (3D Mesh Particles — `80` Templates, `9` Unique Properties)
Used for ejected brass shells (`e_Shell792D`), tumbling vehicle debris (`e_scrapmetal_*`), and 3D ricochet/tracer meshes:

| Property | Count | Example |
|---|---:|---|
| `geometry <GeomTemplate>` | `80` | `Richo_main_m1` (references a `GeometryTemplate` `StandardMesh`) |
| `timeToLive <CRD>` | `80` | `CRD_NONE/0.1/0/0` |
| `gravityModifier <CRD>` | `74` | `CRD_NONE/1/0/0` (falling debris) or `CRD_NONE/0/0/0` (tracers) |
| `size <CRD>` | `55` | `CRD_NONE/1/0/0` or `CRD_NONE/30/0/0` |
| `sizeModifier x/y/z` | `47` | `0.6/0.7/0.6` (non-uniform 3D mesh scaling) |
| `sizeOverTime <curve>` | `47` | `0/0.2|100/1.8` |
| `alphaOverTime <curve>` | `31` | `0/0.6|100/0` (smooth mesh fade-out) |
| `gravityModifierOverTime` | `19` | `0/0.5|86/0.53|100/1` |
| `drag <CRD>` | `12` | `CRD_NONE/0/0/0` |

---

## 4. Three Canonical Vanilla Patterns

### Pattern 1 — One-Shot Explosion With Sound (`e_ExplGas`)
```con
ObjectTemplate.create EffectBundle e_ExplGas
ObjectTemplate.loadSoundScript Sounds/ExplGas.ssc
ObjectTemplate.addTemplate Em_ExplGas
ObjectTemplate.addTemplate Em_ExplGas_Smoke
ObjectTemplate.addTemplate Em_ExplGas_Flash
ObjectTemplate.addTemplate Em_ExplGas_Sparks
ObjectTemplate.timeToLive CRD_NONE/3/0/0

ObjectTemplate.create Emitter Em_ExplGas
ObjectTemplate.template Fx_ExplGas
ObjectTemplate.startAtCreation 1
ObjectTemplate.lodDistance 900
ObjectTemplate.delay CRD_UNIFORM/0/0.3/0
ObjectTemplate.timeToLive CRD_NONE/0.1/0/0
ObjectTemplate.intensity CRD_NONE/50/0/0
ObjectTemplate.relativePositionInDof CRD_UNIFORM/0/2/1
ObjectTemplate.relativePositionInUp CRD_UNIFORM/0/2/0
ObjectTemplate.relativePositionInRight CRD_UNIFORM/0/2/1
ObjectTemplate.positionalSpeedInUp CRD_UNIFORM/1/2.5/0
ObjectTemplate.startRotation CRD_NONE/1/0/0
```

### Pattern 2 — Speed- & Surface-Filtered Wheel Dust (`e_wdustWheelF`)
```con
ObjectTemplate.create EffectBundle e_wdustWheelF
ObjectTemplate.addTemplate Em_wdustWheelF
ObjectTemplate.timeToLive CRD_NONE/-1/0/0
ObjectTemplate.addWorkOnMaterial 2
ObjectTemplate.addWorkOnMaterial 3
ObjectTemplate.addWorkOnMaterial 4

ObjectTemplate.create Emitter Em_wdustWheelF
ObjectTemplate.template Fx_wdustWheelF
ObjectTemplate.looping 1
ObjectTemplate.startAtCreation 1
ObjectTemplate.addEmitterSpeed 1
ObjectTemplate.emitterSpeedScale 1
ObjectTemplate.timeToLive CRD_NONE/10/0/0
ObjectTemplate.intensity CRD_NONE/15/0/0
ObjectTemplate.IntensityAtSpeed 20
```

### Pattern 3 — Split 1P / 3P Tumbling 3D Shell Casing (`e_Shell792D`)
- `e_Shell792D` mounts **two** `Emitter`s on one `EffectBundle` (`timeToLive CRD_NONE/-1/0/0`): `Em_Shell792D` (`showInThirdPerson 1`, `lodDistance 35`) and `Em_Shell792D1P` (`showInFirstPerson 1`), using `rotationalSpeedInDof CRD_EXPONENTIAL/-20/0/1` to spin the 3D `Particle` brass casing realistically out of the breech without blocking the 1P camera.
