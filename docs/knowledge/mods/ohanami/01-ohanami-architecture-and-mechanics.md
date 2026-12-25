# Ohanami — Bullet-Played Vocaloid Synthesizer, `.bik` Facial Animation & Concert Stage Mechanics

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope:** Archive-verified technical reference for **`Mods/ohanami/`** (*Okazaki Park Cherry-Blossom Festival* mod, version `niku`, `okazakikouen_mmxii.rfa`). Documents five standout Refractor 1 techniques never seen in earlier mods: a **bullet-played multi-voice Vocaloid piano synthesizer** built via `MaterialManager` impact effects (`mat 16`–`28`), **live `.bik` Bink video eye-blinking & lip-syncing** on 3D characters, **shoot-to-peel layered concert backdrops** (`stage_bg_1..7`), **dance-emote `HandFireArms`**, an **inverted-hull backface-culled cartoon black outline** (`ginbaniku_on_bisyamon`), and custom `.tm` cherry-blossom `TreeMesh` assets.
>
> **Companion files:**
> - [../../vanilla-bf1942/03-materials-and-damage.md](../../vanilla-bf1942/03-materials-and-damage.md) — Vanilla `MaterialManager` `attGroup` × `defGroup` → `setEffectTemplate` dispatch
> - [../../vanilla-bf1942/08-shaders-and-materials.md](../../vanilla-bf1942/08-shaders-and-materials.md) — Refractor 1 `.rs` shader syntax baseline
> - [../interstateEpic/01-interstate-epic-delta.md](../interstateEpic/01-interstate-epic-delta.md) — Earlier loose `.bik` mesh-texture technique (forcefield walls)

---

## 1. Mod Cascade & Archive Footprint

```con
rem Mods/ohanami/Init.con
game.CustomGameName ohanami
game.addModPath Mods/ohanami/
game.addModPath Mods/BF1942/
game.setCustomGameVersion niku
```

| Archive / Folder | Size | Contents & Notes |
| :--- | :-: | :--- |
| **`Archives/objects.rfa`** | `2.23 MB` (`935` files) | `5` Buildings (`stage_miku`, `stage_niku`, `campanile`, `terrain_mesh`), `12` `newHandWeapons` (dances & festival food), `30+` Vehicles (Vocaloid keyboards, `stage_bg1..7`, Meitetsu trains, samurai procession, `tower_of_Babel`, `leopold`, figurines), `3` Soldiers (`hatune_nikuSoldier`, `oazaeSoldier`), `14` Effects (`voice_ah`, `voice_da`, `e_music`, `e_Exsakura`), `25` `MOVE_FILES` props. |
| **`Archives/bf1942/game.rfa`** | `0.74 MB` (`44` files) | Defines **`14` new collision materials (`16`–`29`)** for musical notes; adds `damage_system/hajyouzuti.con` & `ikazuti.con`; maps `colt.con` / `sg44.con` × `defGroup 16..28` to Vocaloid pitch effects (`171` changed `damageMod` cells). |
| **`Archives/Animations.rfa`** | `2.87 MB` (`277` files) | `218` `.baf`, `24` `.ske`, `22` `.skn`: custom singing/dancing sets (`miku_sings`, `mob_otaku_tefuri` glowstick crowd, `nikudance`, `okazae_dance.ske`, `banby.ske`, `pedeswalk`). |
| **`Archives/sound.rfa`** | `156.55 MB` (`272` files) | Full concert/festival WAV soundbanks (`11/22/44 kHz`) plus individual pitched Vocaloid notes. |
| **`Archives/standardMesh.rfa` / `texture.rfa`** | `31.29 MB` / `119.98 MB` | Okazaki Castle, Higashi-Okazaki station, Meitetsu trains, singing Miku & Okazaemon character meshes, `.bik`-textured face shaders. |
| **`Archives/treemesh.rfa`** | `1.36 MB` (`12` files) | Compiled custom **`sakur_M1.tm`** cherry-blossom `TreeMesh` + `11` billboard DDS textures (`billboardDistance 200`). |
| **`Movies/`** | `5.39 MB` (`4` loose `.bik`) | `miku_mabataki.bik`, `miku_mabataki_kutipaku.bik`, `okazae_face.bik`, `okazaemon_body.bik`. |
| **`Archives/bf1942/levels/okazakikouen_mmxii.rfa`** | `11.37 MB` (`124` files) | `worldSize 2048`, `yScale 0.6`, `ViewDistance 850`, `waterLevel 90.0` (Conquest, CTF, TDM). |

---

## 2. Bullet-Played Real-Time Vocaloid Synthesizer (`vocaloid_niku_keyboad`)

Refractor 1 has no MIDI, key-press audio API, or dynamic pitch control for musical instruments. `ohanami` invents a **multi-voice playable synthesizer** by turning `MaterialManager`'s `(attGroup, defGroup) → EffectTemplate` impact dispatch into a **musical note lookup table**:

1. **Physical 3D keyboard with per-key collision materials (`piano_pal` + `Game.rfa`):**
   - `Game.rfa` registers `14` new materials (`16`–`29`), and the `piano_pal` mesh assigns one distinct collision material ID (`16`–`28`) to each key on the keyboard.
2. **Dual-syllable firing turret (`vocaloid_niku_keyboad/Objects.con` + `Weapons.con`):**
   - A stationary turret (`VehicleFOV 0.4`, `CrossHair`) sits directly facing `piano_pal` (`vocaloid_jpPoint` rotated `0/90/0`, `±80°` yaw).
   - **Left-click (`vocaloid_jp_voice_da`):** fires `sg44Projectile` (`vel 1000`, `roundOfFire 8`, infinite ammo).
   - **Right-click (`vocaloid_jp_voice_ah`, `c_PIAltFire`):** fires `coltProjectile` (`vel 1000`, `roundOfFire 8`, infinite ammo).
3. **`MaterialManager` note routing (`bf1942/game/damage_system/colt.con` & `sg44.con`):**

| Key Material (`defGroup`) | Musical Pitch | Right-Click (`colt.con`) Effect | Left-Click (`sg44.con`) Effect |
| :-: | :-: | :--- | :--- |
| **`16`** | `D#4` | `e_voice_ah_jp_d4+` (`dmg 0.0`) | `e_voice_da_jp_d4+` (`dmg 0.0`) |
| **`17`** | `E4` | `e_voice_ah_jp_e4` | `e_voice_da_jp_e4` |
| **`18`** | `F4` | `e_voice_ah_jp_f4` | `e_voice_da_jp_f4` |
| **`19`** | `F#4` | `e_voice_ah_jp_f4+` | `e_voice_da_jp_f4+` |
| **`20`** | `G4` | `e_voice_ah_jp_g4` | `e_voice_da_jp_g4` |
| **`21`** | `G#4` | `e_voice_ah_jp_g4+` | `e_voice_da_jp_g4+` |
| **`22`** | `A4` | `e_voice_ah_jp_a4` | `e_voice_da_jp_a4` |
| **`23`** | `A#4` | `e_voice_ah_jp_a4+` | `e_voice_da_jp_a4+` |
| **`24`** | `B4` | `e_voice_ah_jp_b4` | `e_voice_da_jp_b4` |
| **`25`** | `C5` | `e_voice_ah_jp_c5` | `e_voice_da_jp_c5` |
| **`26`** | `B2` | `e_voice_ah_jp_b2` | `e_voice_da_jp_b2` |
| **`27`** | `A#2` | `e_voice_ah_jp_a2+` | `e_voice_da_jp_a2+` |
| **`28`** | `A2` | `e_voice_ah_jp_a2` | `e_voice_da_jp_a2` |

- `vocaloid_niku_keyboad` also includes an **`oke_starter`** seat (karaoke backing track player) and a **`cameraseat`** (concert camera view), paired with a second player keyboard (`niku_keyboad_playonly`) on `stage_niku`.

---

## 3. Live `.bik` Facial Expressions (Eye Blinking & Lip-Sync) on 3D Characters

Expanding on the `.rs` → `.bik` video-texture capability seen on `interstateEpic`'s forcefield walls, `ohanami` streams **animated Bink video loops onto 3D character faces and bodies**:

```rs
// standardMesh/miku.rs
subshader "eri" "StandardMesh/Default"
{
	lighting false;
	lightingSpecular false;
	materialDiffuse 1.0 1.0 1.0;
	texture "Mods\ohanami\Movies\miku_mabataki_kutipaku.bik";
}
```
- **Singing stage character (`from_c_mod/miku_sings`):** Combines an `AnimatedMesh` (`miku.skn` + `miku_hand_l`/`r.skn`, `Animations/miku_sings/`) with `miku_mabataki_kutipaku.bik` (eye blinking + mouth lip-sync) so the idol character blinks and moves her mouth while dancing on `stage_miku` / `stage_niku`.
- **Mascot character (`okazae_head.rs`, `okazae_body.rs`):** Streams `Mods\ohanami\Movies\okazae_face.bik` and `okazaemon_body.bik` onto Okazaemon (`oazaeSoldier`).
- **Path syntax verified:** Both explicit `.bik` paths with backslashes (`Mods\ohanami\Movies\*.bik`) and extensionless forward-slash paths (`interstateEpic`) work in Refractor 1 `.rs` shaders, provided the `.bik` sits loose on disk rather than inside `texture.rfa`.

---

## 4. Shoot-to-Peel Concert Backdrops & Dance-Emote Weapons

### 4.1 Layered `1 HP` PCO Backdrops (`stage_niku` + `stage_bg_1..7`)
`objects/Buildings/stage_niku/Objects.con` spawns **`stage_bg_1`..`stage_bg_7`** (`1 HP` stationary PCOs, `material 59`, `timeToLiveAfterDeath 60`) stacked **2 cm apart along the Z axis** (`0/0/7.60`, `0/0/7.62`, `0/0/7.64`, `0/0/7.66`). Shooting the frontmost backdrop destroys it for 60 s, peeling away the layer to reveal the next stage graphic behind it!

### 4.2 Dance-Emote `HandFireArms` (`okazae_dance`, `tunak_dance_1`) & Festival Props
- **`okazae_dance` & `tunak_dance_1`:** `HandFireArms` (`itemIndex 3`, `velocity 0.01`, `donkiProjectile` / `fukiyaProjectile`, `fireOnce c_True`, `altFireOnce 1`) bound to dedicated dance skeletons (`okazae_dance.ske`, `nikudance`) so clicking performs custom full-body 3P dance emotes on stage (while `mob_otaku_tefuri` animates cheering otaku waving glowsticks).
- **Festival food & prop weapons (`newHandWeapons/`):** `hanamidango` (skewered dango), `negima` (yakitori), `watagasi` (cotton candy), `beerbin`, `melini_chianti`, `fukiya` (blowgun), `flankfuhato` (frankfurter), `sude_hand` (bare hands), and `enfield_revolver`.

---

## 5. Inverted-Hull Cartoon Outline Technique (`bisyamon_v` / `ginbaniku_on_bisyamon`)

Refractor 1's `StandardMesh/Default` pipeline has no edge-detection post-process or cel-outline pixel shader. `bisyamon_v` (`standardMesh/ginbaniku_on_bisyamon.sm` + `.rs`) emulates a crisp anime/cartoon black ink border using pure geometry + default DirectX 8 backface culling:

1. **Unlit single-sided `.rs` subshaders:** All 5 subshaders set `lighting false; lightingSpecular false;` and leave `twosided` disabled (so single-sided backface culling remains active), mapping the bike/rider colors to flat textures and the outline submeshes (`ginbaniko_on_bisyamon_Material2`, `niko_Material1`) to `texture "texture/black"`.
2. **Inflated, reversed-winding outer shell (verified in `.sm` binary):**

| Submesh | Triangles | Signed Volume | Bounding Box (`X` / `Y` / `Z`) | Role |
| :--- | :-: | :-: | :--- | :--- |
| **`ginbaniko_on_bisyamon_Material0` + `1`** | `605` + `620` | `+0.0293`, `+0.0038` *(outward)* | `X: [-0.277, +0.277]`, `Z: [-0.696, +0.854]` | Colored bike body |
| **`ginbaniko_on_bisyamon_Material2`** | `1,901` | **`-0.0518`** *(inverted)* | `X: [-0.286, +0.286]`, `Z: [-0.704, +0.861]` | Black outline shell (`+0.8–0.9 cm`) |
| **`niko_Material0`** | `2,550` | `+0.1466` *(outward)* | `X: [-0.398, +0.140]`, `Y: [+0.050, +1.267]` | Colored rider body |
| **`niko_Material1`** | `2,502` | **`-0.1733`** *(inverted)* | `X: [-0.409, +0.151]`, `Y: [+0.040, +1.277]` | Black outline shell (`+1.0 cm`) |

Because the duplicated shell is extruded `~0.8–1.0 cm` outward with flipped triangle winding, its camera-facing side is backface-culled (invisible), while its far side faces the camera and peeks past every silhouette edge as a consistent black cartoon border from any angle.

---

## 6. Custom Soldiers, Vehicles & `okazakikouen_mmxii.rfa`

- **Custom Playable Soldiers:** `hatune_nikuSoldier` (`3Phatune_nikuBody`, `niku_zura` twin-tail hair attachment, `setRandomGeometries 3` heads) and `oazaeSoldier` (`3PokazaeBody`).
- **Okazaki Park & Vehicles (`okazakikouen_mmxii.rfa`):**
  - **Trains:** `meitetu_f`, `meitetu_b`, `meitetukyukou`, `meitetu_bus`, `a-train_*` armored train, and `train_pusher`.
  - **Historical & novelty PCOs:** 5-unit feudal Tokugawa samurai procession (`gyouretu_honda`, `gyouretu_ieyasu`, `gyouretu_ii`, `gyouretu_sakai`, `gyouretu_sakakibara` — 250-ton, `600 HP` `VTHeavyTank` PCOs), `tower_of_Babel` artillery tower (`artPos 1`, `setSoldierExitLocation 10/78/0`), `leopold` railway gun, `bisyamon_v`, `bakagaras`, and anime figurine PCOs (`fig_miku`, `fig_qb`, `fig_chise`, `fig_angel`, `fig_bllosum`, `fig_bubbles`, `fig_buttercup`, `fig_koyuki`).
- **Custom `.tm` Cherry-Blossom Trees:** `treemesh.rfa` ships a compiled custom **`sakur_M1.tm`** with 11 billboard DDS sheets (`EU_asp1_M1` `billboard 1`, `billboardDistance 200`).
