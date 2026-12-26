# Vanilla Battlefield 1942 — Sound System, `.ssc` Scripts & Bink Music

> **Provenance:** **`[EXE]`** + **`[RFA]`** *(plus explicitly tagged community-tested formulas)* — Audited across all `984` vanilla `.ssc` scripts (`Objects.rfa`, `Game.rfa`, `sound*.rfa`), cross-checked against retail `BF1942.exe` v1.61 `.ssc` parser tables (`0x547644`, `0x547988`), with community-verified runtime math (`bfmods.com` thread `t=1278`: Kerfuffle/Senshi, `exe` 2014, `metan` 2025) clearly separated from `[EXE]`/`[RFA]` facts.
> **Scope:** Deep, archive- and binary-verified reference of Battlefield 1942's audio architecture in vanilla `Mods/bf1942/` (v1.61): `sound.rfa` + `sound_001.rfa` sample-rate tiers and WAV RIFF format specs, `@Language` faction voice folders, complete `.ssc` SoundScript grammar & positional `newPatch` slot tables, `minDistance` & `Ramp`/`Linear` envelope math, `-1` channel termination, `#beginMap` external engine variables, practical pitfalls/debunked myths, `AreaObject` river sound polylines, `Settings/Default/Sound*.con` presets, and loose Bink `.bik` music.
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

### 2.3 Complete Verified `.ssc` Keyword Census (`[EXE]` + `[RFA]`, 984 Vanilla Files)

| Directive | Signature | Provenance | Vanilla Uses | Purpose |
| :--- | :--- | :---: | :---: | :--- |
| `newPatch` | `newPatch` | `[EXE]` `[RFA]` | `1,553` | Starts the next 0-based positional sound slot. |
| `load` | `load <path.wav>` | `[EXE]` `[RFA]` | `4,726` | Adds a `.wav` layer to the current patch (`@ROOT/Sound/@RTD/...`). All subsequent commands apply to this sample until the next `load` or `newPatch`. |
| `minDistance` | `minDistance <meters>` | `[EXE]` `[RFA]` | `4,126` | Inner radius (meters) before 3D volume roll-off begins. Community-tested attenuation formula: `volume = min(1.0, minDistance / distance)` (scaled by `Sound.setRolloffFactor`). |
| `priority` | `priority <-10..11>` | `[EXE]` `[RFA]` | `4,133` | Voice channel-stealing priority (`-10` = lowest background wind/river, `-2` = starter/detail, `9` = primary engine/gun, `10` = highest SFX, `11` = reserved for radio/UI/announcer). |
| `randomStartPitch` | `randomStartPitch <down> / <up>` | `[EXE]` `[RFA]` | `2,710` | Randomizes starting pitch in `[1.0 - down, 1.0 + up]` (e.g. `0.05 / 0.0` → `[0.95, 1.00]`; `0.75 / 0.25` → `[0.25, 1.25]`) to avoid phasing on automatic gunfire & footsteps. |
| `dopplerOff` | `dopplerOff` | `[EXE]` `[RFA]` | `2,525` | Disables 3D Doppler pitch shift (cockpit/1P weapons, UI, starter motors). Doppler is ON by default. |
| `volume` | `volume <0.0..1.0>` | `[EXE]` `[RFA]` | `2,414` | Master gain multiplier for the active `load` layer; all `Volume` ramps multiply against this peak (e.g., `volume 0.5` × ramp `0.5` = `0.25`). |
| `loop` | `loop` | `[EXE]` `[RFA]` | `1,355` | Loops the sample continuously while active (no finite repeat count; gate with `Time`/`Distance` ramps). |
| `trigger` | `trigger <Volume\|Release>` | `[EXE]` `[RFA]` | `1,342` | `Volume` (`1,244`): starts sample cleanly from `t=0` of the `.wav` only when a `Time` volume ramp rises above 0. `Release` (`98`): triggers on stop/exit/release (reverb tail, engine shutdown). |
| `relativePosition` | `relativePosition <x/y/z>` | `[EXE]` `[RFA]` | `954` | Offsets the 3D sound origin in meters relative to the owning component (e.g., exhaust pipe vs. muzzle). |
| `stop` | `stop <FinishSample\|Immediate\|ImmediateReset>` | `[EXE]` `[RFA]` | `417` | Controls how a looping sample stops: `FinishSample` (`415`) lets the current cycle finish cleanly (prevents clipped gun taps); `Immediate` (`2`) cuts short; `ImmediateReset` is parsed by retail `BF1942.exe` (`[EXE]`). |
| `randomPlay` | `randomPlay <1\|0>` | `[EXE]` `[RFA]` | `247` | Randomly selects one `load` sample inside the current `newPatch` per trigger instead of layering all of them simultaneously. |
| `stereo` | `stereo` | `[EXE]` `[RFA]` | `186` | Plays a 2-channel stereo sample non-positionally (centered on listener's ears, disables 3D panning; 2× `.wav` size). |
| `#include` | `#include <relPath.ssc>` | `[EXE]` `[RFA]` | `1,006` | Includes another `.ssc` file inline (commonly inside `#templateLevel` blocks or shared `ShellBounce.ssc`). |
| `#templateLevel` | `#templateLevel <HIGH\|MEDIUM\|LOW>` | `[EXE]` `[RFA]` | `814` | Quality tier dispatch matching `SoundHigh` / `SoundMedium` / `SoundLow`. |
| `#beginMap` / `#endMap` | `#beginMap <Group> ... #endMap` | `[EXE]` `[RFA]` | `3` | Declares named external engine variable maps (`Engine`, `Effect`, `HeartBeat`) referenced via `Extern #map<Group::Var>`. |
| `beginSkip` / `endSkip` | `beginSkip ... endSkip` | `[EXE]` `[RFA]` | `1` | Skips/disables an enclosed section of the `.ssc` file during parsing. |
| `beginEffect` / `endEffect` | `beginEffect ... endEffect` | `[EXE]` `[RFA]` | `9,890` | Encloses a real-time modulation block (`controlDestination`, `controlSource`, `envelope`, `param`...). See §3 below. |
| `controlDestination` | `controlDestination <Volume\|Pitch>` | `[EXE]` `[RFA]` | `9,890` | Target audio parameter modulated by an effect block (`Volume` or `Pitch`). |
| `controlSource` | `controlSource <Source\|Extern #map<...>>` | `[EXE]` `[RFA]` | `9,890` | Runtime input signal driving an effect block (see §3.3 for all 7 vanilla sources + `Altitude`). |
| `envelope` | `envelope <Ramp\|Linear>` | `[EXE]` `[RFA]` | `9,890` | Curve shape mapping `controlSource` to `controlDestination` (`Ramp` or `Linear`). |
| `param` | `param <number>` | `[EXE]` `[RFA]` | `39,132` | Numeric curve parameter inside an effect block (`param -1` on fade-outs terminates and frees the voice channel). |
| `addGroup` | `addGroup Volume <GroupName>` | `[EXE]` `[RFA]` | *(menu)* | Routes patch volume through a named mixer group (e.g. `addGroup Volume Menu`). |
| `stream`, `pan`, `paramController` | *(parser tokens)* | `[EXE]` | `0` | Present in retail `BF1942.exe` `.ssc` parser table (`0x547644`), unused in shipped vanilla `.ssc` scripts. |

*(Parser tolerance note: vanilla `Objects.rfa` contains minor DICE typos—`oad` ×4, `volume.2` ×3, `pram` ×2, `endEffec` ×1, `;relativePosition` ×3—confirming Refractor 1 silently ignores malformed lines rather than crashing. All valid `.ssc` directives and enum names are **case-sensitive**; `.wav` file paths are case-insensitive on Windows. Comments use `***`, `###`, `//`, `/* ... */`, `;`, or `rem`.)*

---

## 3. Real-Time Modulation Envelopes (`beginEffect ... endEffect`)

Across all `984` vanilla `.ssc` files (`9,890` effect blocks), shipped scripts modulate **2 destinations** (`Volume`: `8,563`, `Pitch`: `1,327`), use **2 envelope curve types** (`Ramp`, `Linear`), and read **7 `controlSource` inputs**. Retail `BF1942.exe` (`0x547988`) also contains parser tokens for `Altitude`, `MinDistance`, `Controller`, and unused DirectSound8 DSP effect slots (`Reverb`, `Echo`, `Flanger`, `Chorus`, `Distortion`, `Compressor`, `TVA`, `TVF`).

### 3.1 `envelope Ramp` (4-Param & 6-Param) vs. `envelope Linear` (2-Param)
- **`envelope Ramp` — 4 parameters (`8,528` uses, `[EXE]` `[RFA]`):**
  `param x0`, `param x1`, `param yStart`, `param yDelta` — linearly interpolates from `yStart` at `x0` to `yStart + yDelta` at `x1`, clamping flat outside `[x0, x1]`.
  - **Volume example (`River.ssc` Distance Fade):** `param 15`, `param 60`, `param 1`, `param -1` → full volume (`1.0`) up to `15 m`, fading linearly to `0.0` at `60 m`.
  - **Pitch example (`param 0.2`, `param 0.6`, `param 0.70`, `param 0.30`):** at input `0.2` pitch multiplier is `0.70×`; at input `0.6` pitch reaches `0.70 + 0.30 = 1.00×` (or `yStart + yDelta`, e.g. `1.0 + 0.3 = 1.3×` if `yStart = 1.0`).
  - **Critical `-1` Channel Termination Rule (`[RFA]` + community-verified):** To **stop and free** a sound voice beyond `x1`, the fade-out delta must reach **`-1` (e.g. `param 1` → `param -1`)** rather than simply fading to a low non-zero floor without termination. Every looping or distant sound should include a distance or time fade-out ending in `param -1`; unterminated voices remain active across the entire map and exhaust the 16–32 voice channel budget.
- **`envelope Ramp` — 6 parameters (`573` uses, `[RFA]`):**
  Appends `param 5` (observed values `{0, 1, 2, 3}` in vanilla `Objects.rfa`) and `param 6` (positive curve weight/exponent, observed `0.16`–`6`, commonly `2` or `0.35`) to shape non-linear easing curves across `[x0, x1]`.
- **`envelope Linear` — 2 parameters (`786` uses, `[EXE]` `[RFA]`):**
  `param offset`, `param slope` (commonly used for continuous RPM/speed-to-pitch scaling).

### 3.2 `minDistance` Math & Hard-Cutoff Multi-Ramp Pattern *(Community-Verified: `metan`, 2025)*
- **Exact `minDistance` Roll-Off Formula:** Ignoring ramps, 3D distance attenuation follows:
  $$\text{volume}(d) = \min\!\left(1.0,\; \frac{\text{minDistance}}{d}\right)$$
  scaled by the profile's `Sound.setRolloffFactor` (`1` by default). Raising `minDistance` extends the flat full-volume plateau before inverse-distance decay begins.
- **Hard Cutoff at a Non-Zero Volume (3-Ramp Pattern):** Because a single fade-out ramp reaches `0` at termination, you can combine `minDistance` + a wide linear fade + a step cutoff ramp (`param D`, `param D`, `param 1`, `param -1`) to cut a sound cleanly at e.g. `50%` volume at `200 m`:
  ```text
  minDistance 200
  *** Audible at >=100m ***
  beginEffect
      controlDestination Volume
      controlSource Distance
      envelope Ramp
      param 100
      param 100
      param 0
      param 1
  endEffect
  *** Fade 100m..300m (volume = 0.5 at 200m) ***
  beginEffect
      controlDestination Volume
      controlSource Distance
      envelope Ramp
      param 100
      param 300
      param 1
      param -1
  endEffect
  *** Hard terminate at >=200m ***
  beginEffect
      controlDestination Volume
      controlSource Distance
      envelope Ramp
      param 200
      param 200
      param 1
      param -1
  endEffect
  ```

### 3.3 All 7 `controlSource` Inputs & All 3 `#beginMap` Engine Variable Maps

| `controlSource` | Uses | Driving Signal |
| :--- | :---: | :--- |
| **`Distance`** | `4,699` | Listener-to-source distance in meters (custom attenuation / distant-report crossfading). |
| **`Time`** | `1,958` | Seconds since trigger start (engine fade-ins, delayed click/explosion layers). |
| **`Default`** | `1,398` | Object's primary runtime scalar (engine load/RPM on `Engine`, angular velocity on `RotationalBundle`, `0..1`). |
| **`Extern`** | `788` | Named engine variable declared via `#beginMap <Group> ... #endMap` and referenced as `Extern #map<Group::Var>`. |
| **`TimeRelease`** | `683` | Seconds elapsed since trigger release (weapon echo/tail fade-out, engine shutdown). |
| **`Speed`** | `348` | Linear velocity of the object (wind rush, tire roll, tank tread clatter). |
| **`Acceleration`** | `16` | Rate of speed change (engine rev surge / strain). |
| **`Altitude`** | `0` (`[EXE]`) | Present in retail `BF1942.exe` (`0x547988`), unused in vanilla `.ssc` scripts. |

**Complete list of all 3 `#beginMap` external variable maps in vanilla BF1942 (`[RFA]`):**
1. **`Engine`** (`Rpm` ×442, `DiveAngle` ×2) — e.g., `Objects/Vehicles/Air/Common/Sounds/Dive.ssc` drives aircraft dive wind / Stuka dive pitch (`0.95` → `1.00` over `DiveAngle 0.2..1.0`) and volume (`0.0` → `1.0` over `DiveAngle 0.2..0.7`) using 6-param `Ramp` blocks:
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
2. **`Effect`** (`Speed` ×194, `Angle` ×148) — used on bullet whizzes, tire skids (`SideSqueak_High.ssc`), and shell bounces.
3. **`HeartBeat`** (`Pitch` ×1, `Volume` ×1) — used in `Game.rfa/Bf1942/Game/Heartbeats.ssc`.

### 3.4 Practical `.ssc` Authoring Rules & Debunked Tutorial Myths

- **Delayed `Time` Ramps Require `trigger Volume`:** When delaying a sample with `controlSource Time` (`param 0.77`, `param 0.77`, `param 0`, `param 1`), follow the block with `trigger Volume` so the `.wav` begins playing from `0.00 s` at `0.77 s` instead of starting muted at `t = 0` and fading in mid-sample.
- **Projectile `.ssc` Sounds Must Use `loop`:** Attach flying-projectile sound scripts inside `physics.con` and mark the sample `loop` (even for one-shot whizzes, terminating with a `Time` volume ramp ending in `param -1`). Non-looping projectile sounds only evaluate distance once at spawn instead of updating continuously in flight.
- **Avoid Identical `.wav` Overlap (Phasing):** Playing the same `.wav` simultaneously on two layers at matching pitch produces a metallic comb-filter/phaser artifact (useful for multi-prop aircraft, undesirable on weapons or single engines).
- **Debunked Community Myths (`[INVALID]`):**
  - *Myth: `### Section Title ###` headers are read by BF1942 to bind sections.* **False (`[EXE]`):** `###` does not appear in retail `BF1942.exe`; binding is strictly by 0-based `newPatch` order, and `###` lines are ignored decorative comments.
  - *Myth: `randomStartPitch 0.75 / 0.25` multiplies pitch by `0.75` (or randomizes Left vs Right stereo channels).* **False:** Both claims (from the 2012 forum post #1 and Rex Hill's 2003 `SSC_HELP.txt`) are wrong; the real range is `[1.0 - first, 1.0 + second]` (verified by `exe` 2014 and consistent with vanilla `0.03 / 0.0`–`0.05 / 0.0`).
  - *Myth: `triggerVolume` (one word).* **False (`[EXE]`):** The real syntax is `trigger Volume` (with a space).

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
