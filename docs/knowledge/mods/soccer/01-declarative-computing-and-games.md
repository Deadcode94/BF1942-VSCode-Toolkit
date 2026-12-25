# SOCCER MOD 2026 (`Mods/soccer`) — Declarative Computing, Board Games & Appliances

> **Provenance:** **`[RFA]`** — Empirically extracted directly from this mod's shipped `.rfa` archives; verify any individual `.con` command against retail `BF1942.exe` (`[EXE]`) via `bf42_doc.py` before reusing.
> **Scope & Provenance:** Archive-verified technical analysis of the declarative computing systems inside **SOCCER MOD 2026** (`Mods/soccer/`), covering its HP-register / `SupplyDepot`-bus architecture, Suika Game (watermelon physics merge), Othello cellular automaton, Shogi / Chess / Go / Mahjong / Cardgames, `11,425`-line digital stopwatch & scoreboards, live `.bik` video player PC, and coin-op vending machine.
>
> **Companion document:** [SOCCER MOD 2026 Sports Physics, 3D Drawing & High School Sandbox](./02-sports-physics-drawing-and-sandbox.md) · **Related references:** [Vanilla Objects & Archetypes](../../vanilla-bf1942/02-objects-and-archetypes.md) · [Vanilla Materials & Damage](../../vanilla-bf1942/03-materials-and-damage.md) · [Ohanami Vocaloid Piano & `.bik` Shaders](../ohanami/01-ohanami-architecture-and-mechanics.md) · [GRIT State Machines](../GRIT/01-grit-architecture-and-mechanics.md) · [DEV_GHIBLIMOD `SupplyDepot` Triggers](../DEV_GHIBLIMOD/01-ghiblimod-architecture-and-mechanics.md)

---

## 1. Mod Cascade & Archive Footprint

`Mods/soccer/init.con` declares a two-layer cascade over vanilla `BF1942` with `game.customGameFlushArchives 0`:

```text
game.setCustomGameName soccer
game.addModPath Mods/soccer/
game.addModPath Mods/BF1942/
game.customGameFlushArchives 0
game.setCustomGameVersion 2026
game.setCustomGameInfo "SOCCER MOD 2026"
```

| Archive / Asset | Size | Entries | Highlights |
|---|---:|---:|---|
| `Archives/Objects.rfa` | `3.00 MB` | **`3,261`** | `1,425` Vehicles (incl. `777` files across 8 board/puzzle games!), `846` Effects, `473` HandWeapons (`107` folders), `315` Buildings, `184` Items (`65` folders), `12` Soldiers |
| `Archives/Standardmesh.rfa` | `9.67 MB` | **`3,293`** | High-school campus, sports equipment, board game pieces, 7-segment digits, instruments, appliances, `25` `.rs` shaders referencing `.bik` videos |
| `Archives/Sound.rfa` | `536.30 MB` | `1,431` | Massive multi-instrument note banks, meme audio tracks, sports SFX, referee whistles, school chimes |
| `Archives/Texture.rfa` | `12.34 MB` | `573` | Jerseys, game boards, Mahjong/Shogi/card faces, classroom props |
| `Archives/Animations.rfa` | `1.38 MB` | `646` | Custom kicking, throwing, sports gestures, instrument playing, DSLR/smartphone animations |
| `Archives/menu.rfa` + `Font.rfa` | `2.65 MB` | `349` | Custom sports HUD, kit icons, camera/scope overlays |
| `Archives/bf1942/game.rfa` | `0.04 MB` | `46` | `10` custom `collision_Armor/*.con` + `32` custom `damage_system/*.con` tables |
| `Movies/*.bik` | `46.57 MB` | `27` | `Intro.bik`, `cyalume.bik`, `crown.bik`, `radio.bik`, and **`20+` playable in-world PC meme videos** |
| `Archives/bf1942/levels/The_Highschool.rfa` | `12.42 MB` | `99` | Single comprehensive Japanese high school campus hosting `71` unique spawned interactive systems |

---

## 2. The Core Paradigm: Declarative Computing in Refractor 1

BF1942's Refractor 1 engine provides **no runtime scripting language** (no Python, no Lua, no variables mutated per tick). `Mods/soccer` overcomes this by systematically mapping five native `.con` primitives into a **general-purpose declarative computing architecture** (equivalent to a counter/Minsky machine with spatial message passing):

| Computing Primitive | BF1942 Refractor 1 Implementation | Example in `Mods/soccer` |
|---|---|---|
| **Integer Register / State Variable** | `PlayerControlObject.hitpoints` (`0..100`, `0..3100`, `0..10000`) | `timer_time` (`3,100 HP`), `othello_piece_rest` (`96/100 HP`), `soccer_ball` (`10,000 HP`), `pc_desk` (`40 HP`) |
| **ALU Add / Subtract & Message Bus** | `SupplyDepot` (`radius 0.01..2.0`, positive or negative `addVehicleType <tpl> -1 <delta> 0`) | `othello_reverser_depot` (`radius 0.01`, `-1 HP`), `fruits_cherry_0_damager_depot`, `soccer_ball_1..7_damager_depot` |
| **Switch-Case Branch / Display Decoder** | `ObjectTemplate.addArmorEffect <exact_hp> <template> <offset>` | `timer_time` (`11,425` lines of digit effects for `HP 3100..0`), `pc_desk` (`HP 40..15` video channels) |
| **One-Shot Logic Pulse** | `Bundle` with `ObjectTemplate.destroyed 1` + `ObjectTemplate.timeToLiveAfterDeath 0.1` wrapping a `SupplyDepot` | `othello_reverser`, `othello_reversing_killer` |
| **Spatial Event Dispatch** | `MaterialManager.setEffectTemplate` on `(attGroup, defGroup)` collision | `vending_machine.con` (drink buttons `defGroup 333..335`), `Chalk_Draw.con`, `whiteboard.con`, `put_ball.con` |
| **Hardware RNG (Sampling With & Without Replacement)** | `FireArms` with `setMinDev 1..10` firing an invisible bullet into a target array or a **360° circular roulette wheel of destructible slices** | `suika_randomer` (`setMinDev 1`), `mahjong_random` (`136` slices at `2.647°`, `setMinDev 10`), `daifugo` (`magSize 108`, `setMinDev 8`), `karuta`, `concent`, `fishing` |

---

## 3. Suika Game (Watermelon Physics Merge) — Distributed Leader Election

`Objects/Vehicles/suika_game/` (`4` files) + `Objects/Vehicles/fruits/` (`18` files across `11` progression tiers: **`cherry → berry → grape → ponkan → kaki → apple → pear → peach → pine → melon → suika`**) implement a full physics-driven *Suika Game* inside BF1942.

### 3.1 Solving the Symmetric Merge Problem Without Duplication
If two identical falling `fruits_cherry` PCOs shared the same template name, mounting a proximity `SupplyDepot` would cause a cherry to kill *itself* — and if both triggered a merge on collision, two cherries would illegally spawn **two** berries instead of one.

`Mods/soccer` solves symmetric distributed leader election purely declaratively using an **upper-triangular indexed template matrix** (`Objects/Vehicles/fruits/cherry/Objects.con`, `1,080` lines):

1. Every fruit tier defines **`10` numbered `2 HP` PCO templates** (`fruits_cherry_0` through `fruits_cherry_9`, `mass 100`, `drag 10`, `criticalDamage 0`).
2. **Upper-Triangular `SupplyDepot` Targeting:**
   - `fruits_cherry_0` mounts **no** cherry damager.
   - `fruits_cherry_1` mounts `fruits_cherry_0_damager_depot` (damages **only** index `0`).
   - `fruits_cherry_2` mounts `fruits_cherry_0_damager_depot` + `fruits_cherry_1_damager_depot` (damages **only** indices `< 2`).
   - In general, `fruits_cherry_k` damages strictly indices `0 .. k-1` (never itself, never `> k`).
3. **Guaranteed Single-Leader Merge:** Whenever any two cherries `i` and `j` (`i < j`) touch inside the drop box, **strictly one** of them (`j`) decrements `i` from `2 HP → 1 HP`.
4. At `HP 1`, cherry `i` fires two `addArmorEffect`s simultaneously:
   ```text
   ObjectTemplate.addArmorEffect 1 fruits_berry_spawner 0/0/0
   ObjectTemplate.addArmorEffect 1 fruits_cherry_killer_spawner 0/0/0
   ```
   `fruits_berry_spawner` spawns **exactly one** next-tier fruit (`berry`), while `fruits_cherry_killer_spawner` emits a tight-radius `SupplyDepot` that deletes both colliding cherries cleanly.

### 3.2 Hardware RNG via Weapon Spread (`suika_randomer`)
To randomize which fruit drops next without a random-number API, `suika_game/Weapons.con` defines **`FireArms suika_randomer`** (`velocity 1000`, **`setMinDev 1`**, `fireDelay 0.5`, `timeToLive 0.1`, `material 210`). Each drop fires an invisible spread-deviated bullet into an internal selector target array, using Refractor 1's ballistic cone deviation as a physical entropy generator.

---

## 4. Playable Board & Card Games (`777` Files in `Objects/Vehicles/`)

| Game Directory | Files | Technical Architecture |
|---|---:|---|
| **`mahjong/`** | `281` | Full tile wall, hand racks, and collision-mapped tile interaction (`collision_Armor/Mahjong_Tiles.con`, `damage_system/mahjong.con`) |
| **`cardgames/`** | `192` | Working `daifugo` (Big Two / President), `karuta`, and `concentration` (Memory) card tables (`damage_system/cardgame.con`) |
| **`shogi/`** | `174` | Complete Japanese Chess state machine across `13` sub-folders (`koma`, `idle`, `move`, `movepoint`, `moving`, `capturing`, `capturing_reverse`, `captured`, `captured_idle`, `captured_moving`, `reverse`, `spawnpoint`, `start`) supporting **piece promotion (`reverse`) and captured-piece drops (`captured_*`)** |
| **`chess/`** | `43` | Full playable chess board with `collision_Armor/chess.con` |
| **`othello/`** | `32` | **8-directional cellular automaton** piece flipping (see §4.1) |
| **`diamond_game/`** | `17` | Chinese Checkers (`e_diamond_game_piece_move` / `movepoint_spawner`) |
| **`go/`** | `16` | Playable Go board (`collision_Armor/go.con`) |

### 4.1 Othello / Reversi — 8-Directional Wave-Front Cellular Automaton (`Vehicles/othello/`)
`Objects/Vehicles/othello/` implements automatic Reversi piece flipping across an `8 × 8` grid (`count`, `next`, `piece`, `piece_rest`, `piece_reverse`, `piece_reversing`, `start`):
- **Directional Wave Tokens (`piece_reversing/Objects.con`):** Placing a stone spawns 8 directional wave-front PCOs (`othello_reversing_black_r / fr / f / fl / l / bl / b / br` and `_white_*`) that propagate one square at a time along all 8 compass rays.
- **Micro-Radius Logic Pulses (`radius 0.01`):** Transient `Bundle`s (`destroyed 1`, `timeToLiveAfterDeath 0.1`) carrying `SupplyDepot othello_reverser_depot` (`radius 0.01`, `addVehicleType othello_black/white -1 -1 0`) and `othello_reversing_killer_depot` (`-1000`) probe adjacent squares, flip bracketed enemy stones, and self-terminate once a ray completes.
### 4.2 Riichi Mahjong — `136`-Slice 360° Roulette Shuffler & 4-Seat Turn Locking (`Vehicles/mahjong/`)
Across `281` files and `26` sub-directories (`dice`, `dora`, `kandora`, `yama`, `wanpai`, `chiicha`, `renchan`, `score`, `exposepoint`, `pickpoint`, `throwpoint`, `random`, `random_position`, `checker`, `button`, `tile`, `mount`), `mahjong/` implements full 4-player Japanese Riichi Mahjong:
- **True Sampling-Without-Replacement Shuffler (`mahjong/random/Objects.con`):**
  - Arranges all **`136` individual tile targets** (`1m..9m`, `1p..9p`, `1s..9s`, honors × 4 copies each) in a **complete `360°` circular roulette wheel** at exact **`2.647°` angular increments** (`360 / 136 = 2.6470588°`: `0°`, `2.647°`, `5.294°`, `7.941°`, ...).
  - Drawing a tile fires a spread-deviated bullet (`setMinDev 10`) into the wheel; whichever `2.647°` target slice is hit deals that exact tile **and destroys that slice from the wheel**, guaranteeing true sampling without replacement (no 5th copy of any tile can ever be dealt).
  - `cardgames/daifugo/Weapons.con` (`daifugo_random_start`, `magSize 108`, `setMinDev 8`), `cardgames/concent`, `karuta`, and `fishing` (`setMinDev 10`) reuse this exact ballistic-spread roulette architecture.
- **4-Seat Turn-Order Lock & Closed-Hand Tracking (`mahjong/pickpoint/Objects.con`):**
  - Places 4 seat stations around the table (`(0.28, -0.02)`, `(0.02, 0.28)`, `(-0.28, 0.02)`, `(-0.02, -0.28)`), holding 3 inactive seats on `mahjong_pickpoint_wait` while only the active player receives `mahjong_pickpoint`.
  - Tracks per-player closed-hand eligibility (`mah_flag_menzen_spawner` — Menzenchin flag for Riichi) and open-meld positions (`exposepoint`), plus live `dora`/`kandora` dead-wall (`wanpai`) flips and `renchan` dealer-streak counters.

### 4.3 Shogi — `30 HP` Piece-ID Register & 2-Player/4-Spectator Arena (`Vehicles/shogi/`)
- **Piece-Type Encoding in `shogi_move` (`shogi/move/Objects.con`, `697` lines):** When moving a piece to a destination square, `shogi_move` (`30 HP` PCO) receives a specific damage code corresponding to piece type and side (`29` = Sente Pawn `fu`, `28` = Gote Pawn `fu`, `27` = Sente Lance `kyo`, down through all unpromoted and promoted pieces). The matching `addArmorEffect` spawns the exact `shogi_idle_*` piece at the destination square and fires `shogi_move_killer_spawner` to clean up the transient register.
- **Left/Right-Click Promotion Choice (`shogi/Weapons.con`):** Left-click (`material 320`, `shogi_koma_select`) moves normally; right-click (`c_PIAltFire`, `material 321`, `shogi_koma_select_alt`) triggers the promotion (`reverse`) path.
- **Built-in Multi-Seat Spectator Rig:** `shogi` (and `boardgame_spectator`) embeds 4 dedicated spectator sub-PCOs (`shogi_spectator1..4`) around the board with unobstructed overhead views so bystanders can watch matches live.

---

## 5. Digital Stopwatch, Scoreboards, `.bik` Video PC & Appliances

### 5.1 `11,425`-Line Digital MM:SS Stopwatch & Scoreboard (`Vehicles/timer/`)
- **`timer_time` (`Objects/Vehicles/timer/Timer/Objects.con`, `11,425` lines!):** A single `3,100 HP` (`51m 40s`) `PlayerControlObject` (`material 260`, `criticalDamage 99`) that binds 7-segment digit objects (`timer_number_0_object`..`9` at exact X-offsets such as `0.324/0/0`) for **every single second from `3100` down to `0`**. Ticked at `-1 HP/s`, it operates as a true live MM:SS stadium clock with `Timer_Resetter` (`c_PIAltFire`) resetting the register.
- **Score Registers (`timer/Points/Objects.con` & `baseball_scoreboard/`):** `timer_point_left` and `timer_point_right` (`100 HP` PCOs, `material 260`, `damage_system/timer.con`) increment/decrement match scores via `attGroup 261 / 445 / 448` projectiles, displaying digits `0..99` via `addArmorEffect`.

### 5.2 Variable-BPM Mechanical Metronome (`Vehicles/metronome/`, `1,432` Lines)
- `metronome` (`1,000 HP`, `material 260`) uses its `1,000`-step HP register and `addArmorEffect` states (`metronome_hand_idle`, animated swinging pendulum arms, and audio ticks) to provide an adjustable-tempo practice metronome for the mod's musical instruments.

### 5.3 Channel-Switching `.bik` Video Player PC (`Vehicles/PC/`)
- `pc_desk` (`40 HP` PCO, `criticalDamage 15`, `hpLostWhileCriticalDamage 1`) places a clickable mouse-cursor `FireArms pc_desk_click` (`velocity 1`, `roundOfFire 10`) in front of a classroom computer monitor.
- Each click deals `1 HP` of damage to `pc_desk`, stepping its `addArmorEffect` display at `0/0.73/0.08` through **`20+` live `.bik` video shaders** (`pc_screen_onmyoji`, `pc_screen_tunak`, `pc_screen_donald`, `pc_screen_gachi`, `pc_screen_parn`, `haruhi.bik`, `railgun.bik`, `rakisuta.bik`, `elshaddai.bik`, `bfv.bik`, `1055.bik`, etc.) — turning BF1942's armor-effect system into an in-world desktop video player.

### 5.4 Coin-Op Button-Mapped Vending Machine (`Vehicles/vending_machine/`)
- Combines **two** Refractor 1 tricks in one `100 HP` PCO (`criticalDamage 78`, `hpLostWhileCriticalDamage 2`):
  1. Right-click (`c_PIAltFire`, `vending_machine_100yen`, `attGroup 539`) inserts a 100-yen coin, dealing `damageMod 10` to `defGroup 538` to step the machine's credit/state.
  2. Left-click (`attGroup 540`) aims at **per-button collision materials** baked into `vending_machine.sm` (`defGroup 333`, `334`, `335`, ...) in `damage_system/vending_machine.con`, firing `MaterialManager.setEffectTemplate` (`e_vend_budou`, `e_vend_tropicana`, `e_vend_nashi`, etc.) to dispense each specific drink physically into the tray.

### 5.5 Working 40-Second Microwave Oven (`Vehicles/microwave/`) & 20 m Shuttle Run Beep Test (`Vehicles/shuttle_run/`)
- **Microwave Oven (`microwave/Objects.con`):** A `40 HP` PCO (`criticalDamage 39`, `hpLostWhileCriticalDamage 1`, `timeToLiveAfterDeath 10`). At `40 HP` it displays `microwave_open`; clicking drops it to `39 HP`, switching to `microwave_close` (closed door + glowing `microwave_orange` interior + continuously spinning `microwave_turntable_rotating` at `-30°/s`) and counting down `39 s` until **`0 HP` triggers `e_microwave` ("DING!")** and `e_rocketFumeBack` steam/smoke.
- **Accelerating 20-Meter Shuttle Run Pacer Test (`shuttle_run/Objects.con`, `194` lines):** A `1,460 HP` (`24m 20s`) self-draining PCO (`criticalDamage 1459`, `hpLostWhileCriticalDamage 1`) that places `addArmorEffect` audio cues (`e_shuttle_run_0`, `_9`, `_18`, `_27`, `_36`, `_47`, `_54`, `_64`, `_74`, `_80`, `_87`, `_97`, ...) at **progressively shrinking HP intervals** (`9 s → 8 s → 7 s → 6 s...`) to reproduce the real accelerating Japanese school pacer beep test.
