# Vanilla Battlefield 1942 — Sound System, `.ssc` Scripts & Bink Music

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Audited across all `981` vanilla `.ssc` scripts and `sound.rfa`, cross-checked against retail `BF1942.exe` `SoundScript` and Bink behavior.
> **Scope:** Deep, archive-verified reference of Battlefield 1942's audio architecture in vanilla `Mods/bf1942/` (v1.61): `sound.rfa` + `sound_001.rfa` sample-rate tiers and WAV RIFF format specs, `@Language` faction voice folders, complete `.ssc` SoundScript grammar & positional `newPatch` slot tables, `Ramp`/`Linear` envelope math, `#beginMap` external engine variables, `AreaObject` river sound polylines, `Settings/Default/Sound*.con` presets, and loose Bink `.bik` music.
>
> **Companion files:**
> - [01-architecture-and-archives.md](./01-architecture-and-archives.md) — Engine boot and `.rfa` layering
> - [02-objects-and-archetypes.md](./02-objects-and-archetypes.md) — `ObjectTemplate.loadSoundScript` usage on vehicles and weapons
> - [06-animations.md](./06-animations.md) — `c_Sst*` animation-driven soldier sound triggers
> - [09-ui-fonts-and-localization.md](./09-ui-fonts-and-localization.md) — Menu audio, settings, and localization

---

## 1. Sample-Rate Tiers, WAV RIFF Specs & Voice Folders (`sound.rfa` + `sound_001.rfa`)

`sound.rfa` and `sound_001.rfa` store **raw PCM `.wav` samples only** (`4,229` merged files = `4,227` `.wav` + `2` accidental `.sfk` Sound Forge peak files; **zero `.ssc` scripts**). Every `.wav` is mirrored across **three sample-rate folders**:

| Tier Folder | Files | Exact WAV Format (RIFF Header Verified) | Preset Setting (`Sound*.con`) |
| :--- | :---: | :--- | :--- |
| `sound/11khz/` | `1,411` | Uncompressed PCM (`fmtTag=1`), **16-bit signed**, `11,025 Hz` | `game.setQuality 0` (`SoundLow.con`) |
| `sound/22khz/` | `1,409` | Uncompressed PCM (`fmtTag=1`), **16-bit signed**, `22,050 Hz` | `game.setQuality 1` (`SoundMedium.con`) |
| `sound/44khz/` | `1,409` | Uncompressed PCM (`fmtTag=1`), **16-bit signed**, `44,100 Hz` | `game.setQuality 2` (`SoundHigh.con`) |

- **Mono vs. Stereo Channel Rule**:
  - **3D positional SFX** (weapons, engines, explosions, footsteps, voices) **must be 1-channel Mono** (`~89%` of sampled vanilla WAVs). DirectSound3D refuses to spatialize stereo buffers properly unless marked `stereo` in `.ssc`.
  - **2-channel Stereo** WAVs (`~11%`) are reserved strictly for non-positional 2D sounds paired with the `stereo` directive (e.g., `heartbeatloop.wav`, UI, stereo ambience).
- **All 6 `@Language` Voice Subfolders** (verified inside `44khz/`):
  `(root)` (`729` shared SFX), `English` (`116`), `UsEnglish` (`116`), `German` (`116`), `Japanese` (`116`), `Russian` (`116`), and `Canadian` (`117` — added in `sound_001.rfa` alongside `BlackMedal_*`, `BigShellWhine.wav`, and patch weapons for `Liberation_of_Caen`).
- **Dynamic Path Macros**:
  ```text
  load @ROOT/Sound/@RTD/vealtrun.wav
  load @ROOT/Sound/@RTD/@Language/AxisStoleFlag.wav
  ```
  - **`@ROOT`** — active mod root (cascading through `game.addModPath`).
  - **`@RTD`** — expands automatically to `11khz`, `22khz`, or `44khz` matching `game.setQuality`.
  - **`@Language`** — expands to the unit's faction voice folder (`German`, `Japanese`, `Russian`, `English`, `UsEnglish`, `Canadian`), or forces localized English when `game.setLocalizedDialog 1` is set.

---

## 2. `.ssc` SoundScript Language & Positional `newPatch` Slots

Plain-text `.ssc` files live directly alongside the templates that load them (`981` in `Objects.rfa`, `3` in `Game.rfa`, `4` in `menu.rfa`, plus `95` across official levels), bound via `ObjectTemplate.loadSoundScript Sounds/<File>.ssc` or `EnvironmentSound.load Environment.ssc`.

### 2.1 Quality LOD Dispatch (`#templateLevel` & `#include`)
Entry `.ssc` scripts route to quality-specific implementations (`814` `#templateLevel`, `1,006` `#include` in `Objects.rfa`):
```text
#templateLevel HIGH
    #include High/ShermanEngine.ssc
#templateLevel MEDIUM
    #include Mid/ShermanEngine.ssc
#templateLevel LOW
    #include Low/ShermanEngine.ssc
```

### 2.2 Positional `newPatch` Slot Architecture
**Critical `.ssc` invariant:** `newPatch` declarations carry **no names**—the engine binds sound events strictly by **0-based positional index**! Inserting or removing a `newPatch` shifts every subsequent sound event out of alignment.

| Engine Context | Verified Positional `newPatch` Slot Order |
| :--- | :--- |
| **`HandFireArms`** (`Thompson/Sounds/High.ssc`, 6 patches) | `0`: Primary/Single Fire → `1`: Reload → `2`: Release/Tail → `3`: Shell Bounce → `4`: Distant MG report → `5`: Continuous Fire Loop |
| **Soldier Footsteps** (`SoldierRun.ssc`, 10 patches) | `0`: Sand (`SOWASAND1`) → `1`: Metal (`SORUNMTL1`) → `2`: Wood (`SOWAWD1`) → `3`: Concrete (`SORUNCRT1`) → `4`: Grass (`SORUNGRASS1`) → `5`: Gravel (`SOWAROAD1`) → `6`: Frozen/Ice (`SOWAICE1`) → `7`: Mud (`SOWAMUD1`) → `8`: Fabric/Cloth rustle (`SoFaRun1`) → `9`: Harness/Gear clink (`SoMeRu1`) |
| **Radio Commands** (`menu/MenuRadioSoundHigh.ssc`, 23 patches) | `0`: `RogerThat` → `1`: `Negative` → `2`: `GoForTheEnemyFlag` → `3`: `ProtectOurFlag` → `4`: `ProtectTheFlagCarrier` → `5`: `GetOurFlagBack` → `6`: `Pickup` → *(patches 7–22 cover remaining F1–F7 voiceovers)* |
| **Game Announcer** (`Game.rfa/GamePlay.ssc`, 5 patches) | `0`: `GainControlPoint` → `1`: `LoseControlPoint` → `2`: `AutoLoseTickets` → `3`: `TicketLow` → `4`: `LeavingCombat` (`WarningDesertersShot.wav`) |
| **Menu UI** (`menu/MenuSound.ssc`) | `0`: `Victory` → `1`: `toggleItem` → `2`: `selectItem` → ... (using `addGroup Volume Menu`) |
| **`EffectBundle` / Explosions** (`e_ExplSmall2/Sounds/explsmall2.ssc`) | **All `newPatch` tracks fire simultaneously** as parallel layers (e.g., `impact` + 2× `debrie` + `draft` + `rev` + `impactdist`), each independently gated by its own `randomPlay 1` and `Distance`/`Time` envelopes. |

### 2.3 Complete Verified `.ssc` Keyword Census (`Objects.rfa`, 981 files)

| Directive | Uses | Purpose |
| :--- | :---: | :--- |
| `newPatch` | `1,538` | Starts the next positional sound slot. |
| `load <path>` | `4,700` | Adds a `.wav` layer to the current patch (pair multiple `load` lines with `randomPlay 1` for randomized variants). |
| `minDistance <m>` | `4,126` | Inner radius (meters) before 3D volume roll-off begins. |
| `priority <n>` | `4,118` | Channel-stealing priority (`11` = UI/announcer/radio, `9` = primary engine/gun, `-2` = starter/detail, `-10` = background wind/river). |
| `randomStartPitch <r> / <o>` | `2,710` | Random pitch jitter (`range / offset`) to prevent repetitive phasing on automatic gunfire & footsteps. |
| `dopplerOff` | `2,525` | Disables 3D Doppler pitch shift (cockpit/1P weapons, UI, starter motors). |
| `volume <0..1>` | `2,414` | Base gain multiplier for the active `load` layer. |
| `loop` | `1,354` | Loops the sample continuously while active. |
| `trigger <mode>` | `1,342` | **Only 2 valid values in vanilla**: `Volume` (`1,244`) and `Release` (`98`, fires reverb/echo tail on trigger release). |
| `relativePosition x/y/z` | `954` | Offsets the 3D sound origin relative to parent object (e.g., exhaust pipe vs. muzzle). |
| `stop` | `417` | Terminates playback cleanly when an envelope fades to zero. |
| `randomPlay 1` | `238` | Randomly selects one `load` sample per trigger instead of layering all of them simultaneously. |
| `stereo` | `185` | Plays a 2-channel stereo sample non-positionally. |
| `addGroup Volume Menu` | *(menu)* | Routes patch volume through the Menu mixer group. |

*(Parser tolerance note: vanilla `Objects.rfa` contains minor DICE typos—`oad` ×4, `volume.2` ×3, `pram` ×2, `endEffec` ×1, `;relativePosition` ×3—confirming Refractor 1 silently ignores malformed lines rather than crashing. Comments use `#`, `***`, `//`, `/* ... */`, or `rem`.)*

---

## 3. Real-Time Modulation Envelopes (`beginEffect ... endEffect`)

Across all `981` `Objects.rfa` `.ssc` files (`9,888` effect blocks), modulation targets **only 2 destinations** (`Volume`: `8,562`, `Pitch`: `1,326`), uses **only 2 envelope curve types**, and reads **7 `controlSource` inputs**:

### 3.1 `envelope Ramp` (4-Param & 6-Param) vs. `envelope Linear` (2-Param)
- **`envelope Ramp` — 4 parameters (`8,526` uses)**:
  `param x0`, `param x1`, `param yStart`, `param yDelta` — linearly interpolates from `yStart` at `x0` to `yStart + yDelta` at `x1`.
  - *Example (`River.ssc` Distance Fade)*: `param 15`, `param 60`, `param 1`, `param -1` → full volume (`1.0`) up to `15m`, fading linearly by `-1.0` down to `0.0` at `60m`.
- **`envelope Ramp` — 6 parameters (`573` uses)**:
  Appends `param clampLow` (`2` = clamp) and `param clampHigh` (`2` = clamp) to pin output strictly outside `[x0, x1]`.
- **`envelope Linear` — 2 parameters (`786` uses)**:
  `param slope`, `param offset` → computes `output = slope * input + offset` (commonly used for RPM-to-pitch scaling).

### 3.2 All 7 `controlSource` Inputs & All 3 `#beginMap` Engine Variable Maps

| `controlSource` | Uses | Driving Signal |
| :--- | :---: | :--- |
| **`Distance`** | `4,699` | Listener-to-source distance in meters (custom attenuation / distant-report crossfading). |
| **`Time`** | `1,958` | Seconds since trigger start (engine fade-ins, delayed click/explosion layers). |
| **`Default`** | `1,398` | Object's primary runtime scalar (RPM/throttle on `Engine`, angular velocity on `RotationalBundle`). |
| **`Extern`** | `786` | Named engine variable declared via `#beginMap <Group> ... #endMap` and referenced as `Extern #map<Group::Var>`. |
| **`TimeRelease`** | `683` | Seconds elapsed since trigger release (weapon echo/tail fade-out). |
| **`Speed`** | `348` | Linear velocity of the object (wind rush, tire roll, tank tread clatter). |
| **`Acceleration`** | `16` | Rate of speed change (engine rev surge / strain). |

**Complete list of all 3 `#beginMap` external variable maps in vanilla BF1942:**
1. **`Engine`** (`DiveAngle`, `Rpm`) — e.g., `Objects/Vehicles/Air/Common/Sounds/Dive.ssc` drives aircraft dive wind / Stuka dive pitch (`0.95` → `1.00` over `DiveAngle 0.2..1.0`) and volume (`0.0` → `1.0` over `DiveAngle 0.2..0.7`) using 6-param clamped `Ramp` blocks:
   ```text
   beginEffect
       controlDestination Volume
       controlSource Extern #map<Engine::DiveAngle>
       envelope Ramp
       param 0.2
       param 0.7
       param 0
       param 1
       param 2
       param 2
   endEffect
   ```
2. **`Effect`** (`Angle`, `Speed`) — used on bullet whizzes, tire skids (`SideSqueak_High.ssc`), and shell bounces.
3. **`HeartBeat`** (`Pitch`, `Volume`) — used in `Game.rfa/Bf1942/Game/Heartbeats.ssc`.

---

## 4. Spatial River Polylines (`AreaObject`), Global Audio, Presets & Bink Music

- **Spatial Sound Polylines (`AreaObject` + `addLinePoint`)**:
  Rivers and shorelines do not spam dozens of static emitters. Levels like `Battle_of_the_Bulge` (`Sounds/river.con`) define an **`AreaObject`** polyline so the sound tracks the point on the river closest to the listener:
  ```con
  ObjectTemplate.create AreaObject river
  ObjectTemplate.loadSoundScript river.ssc
  ObjectTemplate.triggerRadius 50
  ObjectTemplate.addLinePoint 0/0
  ObjectTemplate.addLinePoint 2.8349/-98.7723
  ObjectTemplate.addLinePoint 133.085/-187.485
  ```
- **Soldier & Shared Sound Suites**:
  - `Objects/Soldiers/Common/Sounds/` (`25` top-level `.ssc` scripts with `High`/`Medium`/`Low` tiers): footsteps (`SoldierWalk`, `Run`, `CrawlMove`, `CrouchMove`, `ClimbLadder`), movement (`Jump`, `JumpLand`, `Swim`, `OpenParachute`, `FallingHigh`), and feedback (`HitDamage`, `FFHitDamage`, `Killed`, `HealedByMedic`, `RefillAmmo`, `Voice`).
  - `160` shared `Common/` `.ssc` scripts (`Objects/Common/Sounds/ShellBounce.ssc`, `SupplyDepot.ssc`, `Objects/Effects/Common/Sounds/debrie*.ssc`, ambient mills/factories).
- **Official Audio Presets (`Settings/Default/SoundLow/Medium/High.con`)**:
  - Global 3D tuning: `Sound.setDopplerFactor 1`, `Sound.setRolloffFactor 1`, `Sound.setDistanceFactor 1`, `Sound.setPitchChangeRate 15`, `game.setHardware 0` (DirectSound3D hardware accel off by default).
  - Tier scaling: `SoundLow` (`16` channels, `quality 0` [`11khz`], `soundDetail 1`) → `SoundMedium` (`16` channels, `quality 1` [`22khz`], `soundDetail 1`) → `SoundHigh` (`32` channels, `quality 2` [`44khz`], `soundDetail 3`).
- **Streaming Bink Music & Video (`Mods/bf1942/Music/` & `Movies/`)**:
  - BF1942 streams music exclusively as loose **Bink (`.bik`)** audio containers (never `.wav` or `.mp3`): `Menu.bik`, `Briefing.bik`, `Theme2.bik`, `Slaughter4.bik`, `Vehicle3.bik`, `Vehicle4.bik`, plus the main menu video backdrop `Movies/background.bik`.
