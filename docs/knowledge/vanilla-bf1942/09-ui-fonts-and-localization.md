# Vanilla Battlefield 1942 — Menu Meme UI, HUD Bindings, Fonts, Localization & Settings

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Extracted from vanilla `menu.rfa`, `Font.rfa`, byte-verified `lexiconAll.dat`, and `Mods/bf1942/Settings/`.
> **Scope:** Deep, archive-verified reference of Battlefield 1942's UI, HUD, font, localization, and configuration systems in vanilla `Mods/bf1942/` (v1.61): compiled `menu.rfa` screens and non-mipmapped UI `.dds` specs, complete `Objects.rfa` → HUD enum bindings (`GUIIndex`, `CrossHairType`, `AmmoBar`, `VehicleType`, `ToolTipType`, `MinimapIcon`), `Font.rfa` `.dif`/`.font` descriptors, the exact binary UTF-16LE `lexiconAll.dat` format, and `Mods/bf1942/Settings/` (`ControlMap`, `ServerSettings.con`, `AliasedCommands.con`, `SinglePlayerSettings.con`).
>
> **Companion files:**
> - [01-architecture-and-archives.md](./01-architecture-and-archives.md) — Engine boot, `Init.con`, and `Game.rfa`
> - [04-levels-and-gamemodes.md](./04-levels-and-gamemodes.md) — Level `Menu/Init.con` briefing keys and `Menu/briefing.dds`
> - [07-sound-and-music.md](./07-sound-and-music.md) — `MenuSound.ssc`, `MenuRadioSound*.ssc`, `Music/*.bik`, `Movies/background.bik`
> - [08-shaders-and-materials.md](./08-shaders-and-materials.md) — World `.dds` rules (mipmapped `DXT1`) vs. UI `.dds` rules below

---

## 1. Menu Meme UI System (`menu.rfa`)

`Mods/bf1942/Archives/menu.rfa` contains **618 files**:
- **`91` extensionless compiled binary UI files** (`dice::meme::*` scene graphs).
- **`507` `.dds` + `16` `.tga` textures** under `menu/texture/`.
- **`4` `.ssc` sound scripts** (`MenuSound.ssc`, `MenuRadioSound.ssc`, `MenuRadioSoundHigh.ssc`, `MenuRadioSoundLow.ssc`).

### 1.1 Compiled Binary `dice::meme::*` Scene Graphs (All 91 Screens)
**`menu.rfa`'s 91 screen and HUD files are NOT plain-text `.con` scripts**—they are compiled binary `dice::meme::*` node graphs containing serialized C++ widget/logic classes (`BfTextNode`, `BfVariablePictureFillNode`, `BfScrollPictureNode`, `BfTransformNode`, `TranslateNode`, `RotateEffect`, `ActionNode`, `SetStringAction`, `BfVariableTimeoutActionNode`, `AndData`, `LessData`, `MulData`, `DivData`) bound directly to live engine HUD variables (`Ticket/AxisTicketBlink`, `ControlPoint/ControlPoint1..7`, `HitFromDir/HitFromDir`, `KillMessage/KillMessage`, `Chat/ChatMessages`, `Submarine/Oxygen`, `Submarine/Depth`, `Submarine/PeriscopeDepth`, `Outside/OutsideText`, `Camera/CameraTimer`, `MedicNeeded`, `EngineerNeeded`).

**Complete Grouping of All 91 Compiled Screens:**
- **In-Game HUD & Overlays**: `InGame`, `LoadMenu`, `RadioLayer`, `RadioMenu`, `MenuChatLayer`, `MenuChatNotActive`, `HelpLayer`, `HelpMenu`, `ConfirmationLayer`, `ConfirmationMenu`, `ExitLayer`, `ExitMenu`.
- **Main Shell & Navigation**: `BattleField`, `BattlefieldMenu`, `MainMenu`, `MainMenuNavigation`, `Background`, `BackgroundLayer`, `LogoLayer`, `MainLogo`, `MenuLayer`, `MainNavigationLayer`, `MainNavigationSingleplayer`, `MainNavigationMultiplayer`, `MainNavigationOptions`, `MainNavigationCustomGame`, `MainNavigationCredits`, `MainNavigationIntro`, `ButtonNavigationLayer/Menu`, `KeyboardNavigationLayer/Menu`, `SecondNavigationLayer/Menu`, `SplashScreenEmptyMenu/Layer/Menu`, `IntroMenu/Navigation`, `CreditsMenu`, `MapPath`, `Path`.
- **Singleplayer & Multiplayer**: `CampaignMenu/Navigation`, `SingleplayerNavigation`, `SkirmishMenu/Navigation`, `MultiplayerNavigation`, `InternetMenu/Navigation`, `LocalMenu/Navigation`, `CreateGameMenu`, `CreateGameMenuPage1/2/Layer`, `CreateGameNavigation`, `CustomGameMenu/Navigation`, `CustomGameFilterLayer/MenuHide/MenuShow`, `ProfileLayer/Menu`.
- **Options & Controls**: `OptionsNavigation`, `GeneralOptionsMenu/Navigation`, `VideoMenu/Navigation`, `SoundMenu/Navigation`, `SoundOptionsPage1/2/Layer`, `ControlsLayer/Menu/Navigation/PageLayer`, `CommonControlsMenu`, `CommonControlsPage1..3`, `ControlsInfantryMenu`, `InfantryControlsPage1/2`, `ControlsLandSeaMenu`, `LandSeaControlsPage1/2`, `ControlsAirMenu`, `AirControlsPage1/2`.

### 1.2 UI Texture Format Rules & All 16 `menu/texture/` Categories (`523` Textures)
**Critical UI `.dds` Difference from World Textures:**
- While world textures in `texture.rfa` are `100%` mipmapped and mostly `DXT1`, binary header inspection of `menu/texture/*.dds` (`100` sampled) reveals:
  - **`99%` (`99/100`) have NO mipmaps** (`hasMipmaps = False`) — exporting HUD icons or crosshairs *with* mipmaps causes blurry UI scaling!
  - **`89%` use `DXT3`** (`10%` `DXT5`, `1%` `DXT1`) for crisp icon edges and alpha cutouts.

| Subfolder (`menu/texture/...`) | Files | Contents |
| :--- | :---: | :--- |
| `Menu/` | `104` | Main menu chrome, buttons, frames, server browser icons. |
| *(root)* | `68` | Shared HUD frames, crosshairs, compass/reticle textures. |
| `Ingame/` | `60` | Ticket bars, health/ammo widgets, capture icons, hit markers. |
| `Radio/` | `55` | Radio command icons and faction portraits. |
| `Vehicle/` | `48` | Vehicle silhouettes referenced by `ObjectTemplate.setVehicleIcon "Vehicle/Icon_*.tga"` + `setVehicleIconPos`. |
| `Debriefing/` | `34` | Victory/defeat screen artwork per theater and faction. |
| `Weapon/` | `30` | 1P weapon HUD slot icons (`GUIIndex`). |
| `Minimap/` | `27` | Minimap vehicle, flag, kit, and blank icons. |
| `Soldier/` | `21` | Posture indicators (stand/crouch/prone) and soldier silhouettes. |
| `ToolTip/` | `16` | Context-sensitive tooltip graphics (`setToolTipType`). |
| `Ammo/` | `15` | Ammo-bar fill textures (`setPrimaryAmmoBar`/`setSecondaryAmmoBar`). |
| `Kits/` | `15` | 5-class kit selection icons (`Scout`, `Assault`, `AT`, `Medic`, `Engineer`). |
| `Submarine/` | `13` | Submarine depth gauge, periscope overlay, and oxygen bar graphics. |
| `Load/` | `7` | Theater loading backdrops referenced by `game.setLoadPicture Load/<Name>.tga`. |
| `Voting/` | `6` | Kick/map-vote HUD icons. |
| `Briefing/` | `4` | Campaign briefing frame textures. |

---

## 2. How `.con` Templates Hook Into the Compiled HUD (`Objects.rfa` Census)

Because `menu/InGame` is compiled binary, vehicles, seats, and weapons drive HUD widgets through declarative `ObjectTemplate.*` properties:

- **`ObjectTemplate.GUIIndex <1..115>`** (`111` unique vanilla IDs): Maps each handweapon, vehicle, or gunner seat to its hardcoded icon/slot table in `menu.rfa`:
  - `1`–`18`: Handweapons & tools (`1` `WalterP38`, `2` `Thompson`, `3` `M1Garand`/`Sg44`/`Type5`, `4` `RepairPack`, `5` `Panzershreck`, `6` `No4`, `7` `DP`/`Mp18`/`Mp40`/`Type99`, `9` `MedPack`, `10` `Landmine`, `11` `K98`, `12` `GrenadeAxis`, `13` `GrenadeAllies`, `14` `ExpPack`, `15` `Detonator`, `16` `Colt`, `17` `Bazooka`, `18` `Bar1918`/`JohnsonLMG`).
  - `19`–`115`: Vehicles, emplacements, and gunner seats (`19` `Flak38`, `20` `Katyusha`, `22` `M3A1`, `24` `PanzerIV`, `25` `Sherman`, `26` `Willy`/`Lynx`/`BlackMedal`, ...).
- **`setCrossHairType`** (`3` exact values): `CHTNone` (`64`), `CHTIcon` (`49`), `CHTCrossHair` (`37`).
- **`setPrimaryAmmoBar` / `setSecondaryAmmoBar`** (`7` exact values): `ABNone` (`42`), `ABAmmoBarReloadBar` (`36`), `ABAmmoBar` (`20`), `ABAmmoBarHeatBar` (`20`), `ABIconOnly` (`14`), `ABReloadBarOnly` (`11`), `ABHeatBarOnly` (`4`).
- **`setVehicleCategory`**: `VCLand` (`58`), `VCSea` (`40`), `VCAir` (`13`) *(plus legacy `Sea`/`Land`)*.
- **`setVehicleType`** (`16` values): `VTLcvp`, `VTApc`, `VTDiveBomber`, `VTScoutCar`, `VTCarrier`, `VTDestroyer`, `VTLightTank`, `VTBattleship`, `VTArtillery`, `VTFighter`, `VTBomber`, `VTHeavyTank`, `VTStationaryMG`, `VTSubmarine`, `VTDefGun`, `VTAAGun`.
- **`setToolTipType`** (`19` values): `TTApc`, `TTDiveBomber`, `TTLcvp`, `TTCarrier`, `TTDestroyer`, `TTScoutCar`, `TTLightTank`, `TTBattleship`, `TTArtillery`, `TTFighter`, `TTPTBoat`, `TTPTRaft`, `TTBomber`, `TTHeavyTank`, `TTStationaryMG`, `TTAAGun`, `TTKettenkrad`, `TTSubmarine`, `TTDefGun`.
- **`setMinimapIcon`**: Uses `.tga`/`.dds` icons sized by unit scale:
  - `16×16`: `minimap_icon_plane_16x16.tga`, `tank`, `apc`, `common`, `stationary`, `blank` (`Liberation_of_Caen`).
  - `32×32`: `minimap_icon_destoyer_32x32.tga` *(note DICE's missing `r` typo in `destoyer`!)*, `submarine_32x32.tga`.
  - `64×64`: `minimap_icon_aircraft_carrier_64x64.tga`, `battleship_64x64.tga`.
  - Flags: `flag_ger.tga`, `flag_us.tga`, `flag_brit.tga`, `flag_can.tga`, `flag_jp.tga`, `flag_rus.tga`.

---

## 3. Bitmap Fonts (`Font.rfa`)

`Mods/bf1942/Archives/Font.rfa` contains **`84` files** (`42` `.tga` glyph atlases, `40` `.dif` DICE font v2 descriptors, and `2` legacy `.font` descriptors) across **6 language folders**:
`(root)` (`22`), `Chinese/` (`18`), `Japanese/` (`18`), `Korean/` (`18`), `Italian/` (`4`), `Spanish/` (`4`).

**Both `.dif` and `.font` are plain-text ASCII glyph coordinate tables:**
- **`.dif` (DICE Font v2, e.g., `standard6 - Latin.dif`)**:
  ```text
  header
  2
  standard 07_55
  256
  72
  8
  glyphs
  326
  32	0	1	2	0	0	0	1	1
  33	1	1	1	7	2	0	3	7
  ```
  Header gives version (`2`), font name, atlas width/height (`256×72`), line height (`8`), glyph count (`326`), followed by tab-separated per-character metrics: `<unicodeCodePoint> <bearingX> <width> <advance> <height> <x0> <y0> <x1> <y1>`.
- **`.font` (legacy `BF1942.font`)**: Key-value header (`Texture`, `TextureWidth`, `TextureHeight`, `BetweenWidth`, `SpaceWidth`, `Height`, `AlphaTest`, `AlphaBlend`) followed by `-------` and `<char> <x0> <y0> <x1>` entries.

---

## 4. Localization Binary Format (`Mods/bf1942/lexiconAll.dat`)

**Critical Format Warning:** Despite containing readable UTF-16LE strings, `Mods/bf1942/lexiconAll.dat` (`1,981,590` bytes) is **NOT plain tab-delimited text**—it is a **binary-framed null-terminated UTF-16LE table**:

```text
Offset 0x00 (4 bytes)       : uint32 LE = 1693  (0x0000069D — total rows, including header)
Offset 0x04 (4 bytes)       : uint32 LE = 9     (0x00000009 — total columns: Key + 8 languages)
Offset 0x08..EOF - 4*cols   : 1693 × 9 null-terminated (0x0000) UTF-16LE strings packed sequentially
Last 4*cols bytes (36 B)    : 9 × uint32 LE column pool sizes (col 0 = ASCII char count incl. NULs; cols 1..8 = UTF-16LE byte count incl. NULs)
```

- **9 Columns (Row 0 Header)**:
  `LANGUAGE` | `English` | `French` | `Italian` | `Spanish` | `German` | `Japanese` | `Korean` | `Chinese`.
- **Modding Implication**: Editing `lexiconAll.dat` in a plain text editor corrupts the leading `uint32` row/column counts and null terminators! Mods must generate or patch `lexiconAll.dat` using a proper binary lexicon tool (or a tiny Python script packing `<II` + `\x00\x00`-terminated UTF-16LE cells). For unlocalized custom maps, setting `Game.setLocalized 0` in `<Level>/Menu/Init.con` bypasses `lexiconAll.dat` lookup and displays literal English strings directly.

---

## 5. Settings, ControlMaps, Server Rules & Console Aliases (`Mods/bf1942/Settings/`)

- **Four Context-Specific `ControlMap` Files (`Settings/Default/Controls/`)**:
  1. `Common.con` (`defaultGameControlMap`) — Global UI/chat `c_GI*` triggers (`c_GISayAll` `K`, `c_GISayTeam` `L`, `c_GIInGameMenu` `Enter`, `c_GITogglePause` `P`, `c_GIShowScoreBoard` `Tab`, `c_GIShowMapVote` `Insert`, `c_GIToolTip` `T`).
  2. `Infantry.con` (`defaultPlayerInputControlMap`) — On-foot `c_PI*` axes & triggers (`c_PIThrottle` `W/S`, `c_PIYaw` `D/A`, `c_PIAction` `Space`, `c_PIWalk` `LShift`, `c_PICrouch` `LCtrl`, `c_PILie` `Z`, `c_PIDrop` `G`, `c_PIReload` `R`, `c_PIMenuSelect1..6` `1..6`, `c_PIFire`/`c_PIAltFire` mouse buttons, `c_PIMouseLookX/Y`).
  3. `Land.con` (`LandSeaPlayerInputControlMap`) — Ground & naval vehicle controls (adds `c_PIPitch` arrow keys for turret/artillery elevation).
  4. `Air.con` (`AirPlayerInputControlMap`) — Dual mouse + keyboard aircraft flight axes (`c_PIPitch`, `c_PIRoll`, `c_PIYaw`, `c_PIThrottle`).
- **`Settings/ServerSettings.con` & `maplist.con`**:
  - Core server rules (`game.serverMaxPlayers`, `serverNumberOfRounds`, `serverSpawnTime`, `serverSpawnDelay`, `serverTicketRatio`, `serverSoldierFriendlyFire`, `serverVehicleFriendlyFire`, `serverCoopAiSkill`, `serverCoopCpu`, `serverAllowNoseCam`, `serverExternalViews`, `serverNameTagDistance`, `serverNameTagDistanceScope`, `serverAutoBalanceTeams`).
  - `maplist.con` registers map rotation entries as `game.addLevel <MapName> <GameModeId> <ModName>` (e.g., `GPM_CQ`, `GPM_CTF`, `GPM_TDM`, `GPM_COOP`, `GPM_OBJECTIVE`).
- **`Settings/Default/SinglePlayerSettings.con`**: Controls campaign & skirmish bot difficulty (`Game.setSkirmishAiSkill`, `setSkirmishBotRatio`, `setSkirmishNrOfLives`, `setCampaignAiSkill`, etc.).
- **`Settings/AliasedCommands.con`**: Defines built-in console command `alias` shortcuts useful for mod testing and server administration:
  - Diagnostics: `fps` → `console.showfps`, `hud` → `game.usehud`, `suicide` → `game.suicide`.
  - Match/Admin: `lp`/`players` → `game.listplayers`, `lm` → `game.listmaps`, `vm` → `game.voteMap`, `ftk`/`ptk` → `game.TKForgive`/`game.TKPunish`.
  - Chat UI: `killtext` → `chat.killMessageSize`, `flagtext` → `chat.gameInfoMessageSize`, `chattext` → `chat.chatMessageSize`, `oldtext` → `chat.oldChatListStyle`.
