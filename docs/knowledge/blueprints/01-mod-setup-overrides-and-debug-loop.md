# Blueprint 01 — Mod Setup, Clean Overrides, Localization/HUD & `BF1942_r.exe` Debug Loop

> **Covers:** Items **`#01`–`#04`** of [FOUNDATION_BLUEPRINTS_TODO.md](../../FOUNDATION_BLUEPRINTS_TODO.md)
> **Provenance:** **`[RFA]`** + **`[EXE]`** + **`[MDT]`** — Extracted directly from vanilla `Mods/bf1942/` (v1.61), `Mods/XPack1/`, clean cascade mods (`Throw`, `rcc`, `interstateEpic`, `Empires`), and DICE's official MDT *HUD Tutorial*, then verified against [bf42_doc.py](../../../Scripts/tools/bf42_doc.py) (`BF1942_r.exe` matrices) and [bf42_tool.py](../../../Scripts/tools/bf42_tool.py).
> **Companion References:** [01-architecture-and-archives.md](../vanilla-bf1942/01-architecture-and-archives.md) · [09-ui-fonts-and-localization.md](../vanilla-bf1942/09-ui-fonts-and-localization.md) · [11-engine-limits-and-debugging.md](../vanilla-bf1942/11-engine-limits-and-debugging.md) · [12-binary-formats-and-asset-pipeline.md](../vanilla-bf1942/12-binary-formats-and-asset-pipeline.md)

---

## Asset Contract: Text (`.con`) vs. Binary Assets

Before starting, separate what you can author purely as plain text from what requires binary compilation or image/audio tools:

| Deliverable | Pure Text (`.con`)? | Binary Requirement / Format Contract |
| :--- | :---: | :--- |
| Mod boot & cascade (`Mods/<MyMod>/Init.con`) | **Yes** | None — plain loose `.con` file. |
| Vanilla template tweaks / new templates (`Objects/*.con`) | **Yes** | Must be packed into `Mods/<MyMod>/Archives/objects.rfa` (or `objects_001.rfa`). |
| Level menu config (`<Level>/Menu/Init.con`) | **Yes** | Packed inside `<Level>.rfa`; `Game.setLocalized 0` skips `lexiconAll.dat` entirely. |
| Custom server icon (`Mods/<MyMod>/serverInfo.dds`) | No | `16×16` **DDS DXT3**, **0 mipmaps** (loose file in mod root). |
| HUD / minimap / vehicle / kit / crosshair icons | No | Power-of-2 **DDS DXT3**, **0 mipmaps** inside `menu.rfa` (`menu/Texture/...`). |
| Loading screen / map thumbnail | No | `.tga` or non-mipmapped `.dds` inside `menu.rfa` or `<Level>.rfa`. |
| Localization table (`Mods/<MyMod>/lexiconAll.dat`) | Source only | Binary header (`uint32` rows, `uint32` cols=`9`) + null-terminated UTF-16LE cells; compile from UTF-16LE `lexiconAll.txt` (`lexTxt.exe`) or Python. |
| Menu/load/win/lose music (`Music/*.bik`) | Hook only | Bink Video/Audio `.bik` loose under `Mods/<MyMod>/Music/`. |
| `Mod.dll` | **Not needed** | Optional for cascade mods (`Throw`, `rcc`, `interstateEpic`, `Empires` omit it and inherit `Mods/bf1942/Mod.dll`). |

---

## #01 — Minimal Standalone Mod Skeleton

### 1.1 Folder Layout (Release `.rfa` Boundary vs. `BF1942_r.exe` Unpacked Dev Root)

**Retail `BF1942.exe` (and release distribution)** only reads a handful of loose files from `Mods/<MyMod>/` — all game scripts, objects, textures, meshes, sounds, menus, and maps **must** live inside `.rfa` archives under `Mods/<MyMod>/Archives/`.

```text
<BF1942_Install>/Mods/MyMod/
├── Init.con                       # REQUIRED (loose): mod name, search path cascade, archive flush
├── lexiconAll.dat                 # Optional (loose): binary localization strings (inherits bf1942 if omitted)
├── serverInfo.dds                 # Optional (loose): 16x16 DXT3 (0 mipmaps) server-browser icon
├── contentCrc32.con               # Optional (loose): pure-server MP checksums (generate before release)
├── Music/                         # Optional (loose): custom .bik tracks referenced by Init.con
├── Movies/                        # Optional (loose): custom background.bik / intro .bik
├── Settings/                      # Optional (loose): mod-specific ServerSettings.con / maplist.con
├── Logs/                          # Auto-created by BF1942_r.exe when logging is enabled
└── Archives/                      # REQUIRED for retail BF1942.exe (.rfa only — never leave loose folders here)
    ├── objects.rfa                # Delta object/weapon/vehicle .con & .ssc files
    ├── menu.rfa                   # Optional: custom HUD/icon .dds files (under menu/Texture/...)
    ├── texture.rfa                # Optional: custom world textures (mipmapped DXT1/DXT3)
    ├── standardMesh.rfa           # Optional: custom .sm + .rs meshes
    ├── sound.rfa                  # Optional: custom .wav samples
    └── bf1942/
        ├── Game.rfa               # Optional: only if overriding Game/Init/Menu.con or MaterialManager
        └── levels/
            └── MyMap.rfa          # Optional: custom maps for this mod
```

> **Unpacked Dev Mode (`BF1942_r.exe` Fast Iteration — Zero Packing Needed!):**
> Unlike retail `BF1942.exe`, the debug binary **`BF1942_r.exe`** natively reads **loose unpacked folders placed directly in the game root alongside `BF1942_r.exe`** (`<DevRoot>/objects/`, `bf1942/game/`, `bf1942/levels/<Map>/`, `animations/`, `standardmesh/`, `texture/`, `sound/`, `menu/`, `Font/`) and overlays them on top of `Mods/bf1942/Archives/*.rfa`!
> Both veteran mod teams (e.g., *Galactic Conquest* `src/` and ApacheThunder's `BF242`/`BFHeroes`/`GCN`/`PoE` dev trees) keep a dedicated unpacked dev copy next to `BF1942_r.exe` during iteration, and only pack `.rfa`s when testing in retail `BF1942.exe` or cutting a release. Keep loose folders **out of `Mods/<MyMod>/Archives/`** (which is `.rfa`-only).

### 1.2 Minimal Working `Mods/MyMod/Init.con`

This verified minimal template inherits all vanilla `bf1942` archives, maps, meshes, textures, and sounds so your mod only has to ship the exact files it changes or adds:

```con
rem *** Minimal Standalone Delta Mod (cascades over vanilla bf1942) ***
game.CustomGameName MyMod
game.addModPath Mods/MyMod/
game.addModPath Mods/bf1942/

game.setCustomGameVersion 0.1
game.setCustomGameUrl "http://example.invalid"
game.setCustomGameInfo "Minimal BF1942 delta mod"
```

**Optional 3-tier cascade (sub-mod on top of another mod, as used by `interstateEpic`):**
```con
game.CustomGameName MySubMod
game.addModPath Mods/MySubMod/
game.addModPath Mods/ParentMod/
game.addModPath Mods/bf1942/
```

**Optional music overrides (loose `.bik` paths relative to `Mods/<Mod>/` cascade):**
```con
Game.setMenuMusicFilename "music/slaughter4.bik"
Game.setLoadMusicFilename "music/vehicle4.bik"
Game.setWinMusicFilename "music/vehicle3.bik"
Game.setLoseMusicFilename "music/menu.bik"
Game.setCampaignLoseMusicFilename "music/theme2.bik"
Game.setDebriefingMusicFilename "music/briefing.bik"
```

### 1.3 Key `Init.con` Invariants
- **`[INVALID]` Pitfall — Do NOT use `game.customGameFlushArchives 0`:** Although several older community mods (`Throw`, `Empires`, `Pirates`, `soccer`) copied this line into their `Init.con`, binary inspection of retail `BF1942.exe` and `BF1942_r.exe` v1.61 confirms the command does not exist — `BF1942_r.exe` logs `Warning: Io: Error Mods/<Mod>/init.con: Unknown object or method!` on boot. Official `XPack1`/`XPack2` omit it and cascade cleanly via `game.addModPath`.
- **Path order matters**: The first `game.addModPath` has highest priority. Put `Mods/MyMod/` first and `Mods/bf1942/` last.
- **Lowercase `Mods/bf1942/`**: On Windows casing is ignored, but Linux dedicated servers (`bf1942_lnxded`) match exact folder casing (`Mods/bf1942/`, not `Mods/BF1942/`).
- **`game.setCustomGameName` vs. `game.CustomGameName`**: Both forms are parsed at mod boot (`bf1942` / `XPack1` / `rcc` use `game.CustomGameName`; `Throw` / `interstateEpic` / `Empires` use `game.setCustomGameName`).

---

## #02 — Clean Vanilla Asset Override & `_001`/`_999` Patch Layering

### 2.1 How BF1942 Auto-Discovers `.con` Files in `Objects*.rfa`

There is **no** master `Objects/Objects.con` index in vanilla `Objects.rfa`. Instead, when mounting `Objects*.rfa`, the engine recursively scans folders under `Objects/` and automatically executes standard filenames:
- `Geometries.con`
- `Objects.con`
- `Physics.con`
- `Weapons.con`
- `Network.con`
- `Effects.con`
- `AI/Objects.con` and `AI/Weapons.con`

Any `.con` with a **custom filename** (e.g., `enclosure.con`, `variables.con`) is **not** auto-executed — it must be explicitly loaded via `run <relativePath>` from one of the standard files above.

### 2.2 Four Clean Override Patterns (Choose the Right One)

| Goal | Recommended Mechanism | MP Pure-Server Safe? |
| :--- | :--- | :--- |
| Override an existing vanilla weapon/vehicle/building across all maps in your mod | **Pattern A:** Exact VFS path replacement in `Mods/MyMod/Archives/objects.rfa` | **Yes** (when server & clients run `+game MyMod`) |
| Add a brand-new template without touching vanilla objects | **Pattern B:** Dedicated folder `Objects/MyMod/<Template>/Objects.con` in `Mods/MyMod/Archives/objects.rfa` | **Yes** |
| Tweak a vanilla template on **one map only** | **Pattern C:** `ObjectTemplate.active <Name>` inside `<Level>/Init.con` | **Yes** (map-scoped; see cross-level reset rule) |
| Hot-patch an existing mod archive without repacking a 200 MB base `.rfa` | **Pattern D:** Numeric patch layer `objects_001.rfa` / `objects_999.rfa` inside `Mods/MyMod/Archives/` | **Only** if server & all clients have the same `_00x.rfa` (never put `_999.rfa` in stock `Mods/bf1942/` for public MP!) |

#### Pattern A — Single-File Vanilla Override (Exact VFS Path Replacement)
When `Mods/MyMod/Archives/objects.rfa` contains a file whose internal path matches a file in `Mods/bf1942/Archives/Objects.rfa`, BF1942 performs **complete file-level replacement** (it does **not** merge lines).

Example: tweaking vanilla `Colt` magazine size & reload time cleanly without duplicating the other 2,787 files in vanilla `Objects.rfa`:
1. Extract **only** `Objects/HandWeapons/Colt/Objects.con` from `Mods/bf1942/Archives/Objects.rfa` into your staging folder:
   ```text
   staging/objects/HandWeapons/Colt/Objects.con
   ```
2. Keep the entire vanilla file intact (all sub-templates like `ColtComplex`, `ColtSimple`, `ColtLod`, skeleton bindings, and sound hooks) and modify only the target lines:
   ```con
   ObjectTemplate.create HandFireArms Colt
   rem ... keep all original vanilla lines intact ...
   ObjectTemplate.magSize 12
   ObjectTemplate.numOfMag 6
   ObjectTemplate.reloadtime 2.5
   rem ... keep ColtComplex, ColtTrigger, ColtMantel, ColtHane, ColtLod intact ...
   ```
3. Pack **only** `staging/objects/` into `Mods/MyMod/Archives/objects.rfa` (resulting archive is ~2 KB!).

> **Pitfall:** Never write a 3-line `Objects/HandWeapons/Colt/Objects.con` containing only `ObjectTemplate.active Colt` — because file-level replacement hides vanilla's `Colt/Objects.con`, `Colt` would never be `create`d at all!

#### Pattern B — Adding Brand-New Templates Cleanly
Place new templates in their own namespace folder inside `Mods/MyMod/Archives/objects.rfa` so they never collide with vanilla paths:
```text
staging/objects/MyMod/SuperColt/Geometries.con
staging/objects/MyMod/SuperColt/Objects.con
```
Because `Geometries.con` and `Objects.con` are standard auto-discovered filenames, the engine registers `SuperColt` automatically at boot without touching any vanilla file.

#### Pattern C — Map-Only Non-Destructive Tweaks (`<Level>/Init.con`)
Inside a level's `Init.con` (which runs *after* all base `Objects*.rfa` archives have loaded), you can modify an already-created vanilla template with `ObjectTemplate.active`:
```con
rem Inside bf1942/levels/MyMap/Init.con
ObjectTemplate.active Colt
ObjectTemplate.magSize 12
ObjectTemplate.reloadtime 2.5
```
> **Warning (Cross-Level Leakage):** Changes applied via `ObjectTemplate.active` persist in the global template registry when transitioning to the next map on the same server unless the next map resets them or uses a separate custom template name. For permanent mod-wide tweaks, prefer Pattern A or Pattern B.

#### Pattern D — Numeric Patch Layering (`_001.rfa` .. `_999.rfa`)
Within any mod's `Archives/` folder, BF1942 mounts base archives first, then numeric suffixes in ascending order:
```text
Objects.rfa  <  Objects_001.rfa  <  Objects_002.rfa  <  ...  <  Objects_999.rfa
```
- The highest suffix wins file-by-file for identical internal paths (the exact mechanism DICE used for `StandardMesh_001.rfa`, `texture_001.rfa`, `sound_001.rfa`, and `<Map>_003.rfa`).
- **CRITICAL Packing Trap:** The internal VFS path inside `objects_999.rfa` **must still begin with `objects/...`**, NOT `objects_999/...`! See `#04` Step 2 for the exact `bf1942_r +makeArchive` rename workflow.
- **MP Warning:** Never drop local `_999.rfa` patches into stock `Mods/bf1942/Archives/` if you plan to join public vanilla MP servers — pure-server `contentCrc32.con` validation will kick you. Keep test patches inside `Mods/MyMod/Archives/`.

---

## #03 — Localization, HUD & Menu Icons

### 3.1 Localization (`lexiconAll.dat` & `lexiconAll.txt`)

`Mods/<Mod>/lexiconAll.dat` is a **binary-framed UTF-16LE table**, NOT a plain text file (editing it in Notepad corrupts the file):

```text
Offset 0x00 (4 bytes)       : uint32 LE = row_count  (including header row 0)
Offset 0x04 (4 bytes)       : uint32 LE = 9          (Key + 8 language columns)
Offset 0x08 .. EOF - 4*cols : row_count * 9 null-terminated (0x0000) UTF-16LE strings
Last 4*cols bytes (36 B)    : 9 x uint32 LE column pool sizes:
                              col 0 (keys)      = sum(len(row[0]) + 1)        (1-byte ASCII chars + NUL)
                              col 1..8 (langs)  = sum((len(row[c]) + 1) * 2)  (UTF-16LE bytes + NUL)
```

Row `0` is always the 9-column header:
`LANGUAGE` | `English` | `French` | `Italian` | `Spanish` | `German` | `Japanese` | `Korean` | `Chinese`.

**Source format (`lexiconAll.txt`, UTF-16LE with BOM, compiled with DICE's `lexTxt.exe`):**
```text
**
Language
##
English
##
French
##
Italian
##
Spanish
##
German
##
Japanese
##
Korean
##
Chinese
##

**
MYMOD_BRIEFING_OBJECTIVES
##
Capture all control points to win!
##
Capture all control points to win!
##
Capture all control points to win!
##
Capture all control points to win!
##
Capture all control points to win!
##
Capture all control points to win!
##
Capture all control points to win!
##
Capture all control points to win!
##
```

**Deterministic Python helper to append/override keys in `lexiconAll.dat` (stdlib only, verified byte-for-byte identical against vanilla `bf1942`, `XPack1`, and `Throw`):**
```python
import struct

def read_lexicon(path: str) -> list[list[str]]:
    raw = open(path, "rb").read()
    rows, cols = struct.unpack_from("<II", raw, 0)
    cells = raw[8:].decode("utf-16-le", errors="ignore").split("\x00", rows * cols)
    return [cells[i * cols : (i + 1) * cols] for i in range(rows)]

def write_lexicon(path: str, table: list[list[str]]) -> None:
    rows, cols = len(table), len(table[0])
    body = b"".join(cell.encode("utf-16-le") + b"\x00\x00" for row in table for cell in row)
    trailer = [sum(len(row[0]) + 1 for row in table)] + [
        sum((len(row[c]) + 1) * 2 for row in table) for c in range(1, cols)
    ]
    with open(path, "wb") as f:
        f.write(struct.pack("<II", rows, cols) + body + struct.pack(f"<{cols}I", *trailer))

# Usage: copy vanilla Mods/bf1942/lexiconAll.dat -> Mods/MyMod/lexiconAll.dat, then patch:
table = read_lexicon("Mods/bf1942/lexiconAll.dat")
table.append(["MYMOD_BRIEFING_OBJECTIVES"] + ["Capture all control points!"] * 8)
write_lexicon("Mods/MyMod/lexiconAll.dat", table)
```

> **Quick Unlocalized Map Shortcut:** For a custom map that only needs English briefing text without touching `lexiconAll.dat`, set `Game.setLocalized 0` in `<Level>/Menu/Init.con` and pass literal quoted strings directly.

### 3.2 Level `Menu/Init.con`, Loading Screen & Thumbnail

Verified against `El_Alamein_003.rfa` and `Liberation_of_Caen.rfa`:

```con
rem *** Inside bf1942/levels/MyMap/Menu/Init.con ***
rem Use 1 to resolve keys from lexiconAll.dat, or 0 for literal strings:
Game.setLocalized 0

game.setMultiplayerBriefingObjectives "Capture and hold the valley bridge."
game.setMultiplayerBriefingMapType "Head-On"

rem Reuse a vanilla backdrop from menu.rfa (menu/Texture/Load/...):
game.setLoadPicture Load/Desert.tga

rem OR ship a custom loading backdrop inside the level .rfa itself
rem (proven in vanilla Liberation_of_Caen.rfa):
rem game.setLoadPicture ../../bf1942/levels/MyMap/Menu/Texture/Load/MyMap_Load.tga

game.setMapId "MyMod"
```

- **Map thumbnail**: Place `bf1942/levels/MyMap/Menu/thumbnail.dds` inside `MyMap.rfa` (power-of-2, non-mipmapped DDS DXT3).
- **`game.setMapId "<Mod>"`**: Associates the map with your mod filter in the Create Game / server list UI.

### 3.3 HUD Icons, Minimap Icons & Crosshairs

**UI Texture Format Contract (Critical Difference from World Textures):**
- Paths written in `.con` files are relative to **`menu/Texture/`** inside `menu.rfa`.
- `.con` scripts conventionally reference **`.tga`**, even when the actual texture stored in `menu.rfa` is **`.dds`** — Refractor 1 resolves `.tga` → `.dds` transparently.
- **Dimensions:** Every texture edge **must be a power of 2** (`16`, `32`, `64`, `128`, `256`, `512`).
- **Format:** Export UI/HUD `.dds` files as **DXT3 (or DXT5) with 0 mipmaps** (`99%` of vanilla `menu/Texture/*.dds` have no mipmaps — generating mipmaps blurs icons!).

**Verified `.con` HUD Bindings (All Checked Against `BF1942_r.exe` Type Matrices via `bf42_doc.py`):**

| Template Type | Verified Properties | Example / Valid Values |
| :--- | :--- | :--- |
| **`BFSoldier`** | `setSoldierStandingIcon`, `setSoldierCrouchIcon`, `setSoldierProneIcon`, `setMinimapIcon`, `setControlPointIcon`, `setTicketIcon`, `setTeamFlagIcon` | `"Soldier/icon_us_soldier_standing.dds"`, `"flag_us.tga"`, `"conp_us.tga"`, `"flag_ticket_us.tga"` |
| **`Kit`** | `setKitIcon`, `addWeaponIcon`, `setHealthBarIcon`, `setHealthBarFullIcon` | `setKitIcon 0 "kits/Icon_assault_selected.tga"`, `addWeaponIcon "Weapon/Icon_colt.tga"`, `"Ingame/Healthbar_empty_us_64x64.tga"` |
| **`HandFireArms`** | `GUIIndex`, `setHudAmmoType`, `setAmmoBar`, `setAmmoBarFill`, `setAmmoBarSize`, `setAmmoBarPosX/Y`, `setAmmoBarTextPosX/Y`, `setAmmoIcon`, `setScopeIcon`, `setCrossHairType` | `setHudAmmoType`: `ATAmmoBar`, `ATIcon`, `ATIconAndHeatBar`, `ATIconAndReloadBar`, `ATIconAndStrengthBar`. `setCrossHairType`: `CHTNone`, `CHTIcon`, `CHTCrossHair`. |
| **`PlayerControlObject`** | `GUIIndex`, `setVehicleIcon`, `setVehicleIconPos`, `setNumberOfWeaponIcons`, `setPrimaryAmmoIcon`, `setPrimaryAmmoBar`, `setSecondaryAmmoIcon`, `setSecondaryAmmoBar`, `setHasTurretIcon`, `setMinimapIcon`, `setCrossHairType`, `setVehicleCategory`, `setVehicleType`, `setToolTipType` | `setVehicleIcon "Vehicle/Icon_willy.tga"`, `setVehicleIconPos 40/79`, `setPrimaryAmmoBar`: `ABNone`, `ABAmmoBar`, `ABAmmoBarReloadBar`, `ABAmmoBarHeatBar`, `ABIconOnly`, `ABReloadBarOnly`, `ABHeatBarOnly`. |

> **Two Famous Vanilla DICE Typo Gotchas:**
> 1. **`setAmomBarPosX` (deprecated vanilla typo) vs. `setAmmoBarPosX` (valid):** Stock `bf1942/Objects/HandWeapons/Colt/Objects.con` still contains DICE's old typo `setAmomBarPosX`/`Y` (which `BF1942_r.exe` rejects as deprecated/invalid). Always use the corrected **`ObjectTemplate.setAmmoBarPosX` / `setAmmoBarPosY` / `setAmmoBarTextPosX` / `setAmmoBarTextPosY`** in new or cleaned overrides.
> 2. **`Minimap/minimap_icon_destoyer_32x32.tga` (actual asset filename):** DICE shipped the destroyer minimap icon in `menu.rfa` misspelled as **`destoyer`** (missing `r`) — keep that exact spelling when referencing the vanilla file.

**Global HUD Tuning (`Mods/MyMod/Archives/bf1942/Game.rfa` → `Bf1942/Game/Init/Menu.con`):**
Only ship a `Game.rfa` override if you need to adjust global HUD/chat defaults:
```con
Game.setCrossHairRadius 5
Game.setCrossHairSize 5
Game.setCameraBlink 0.75 1.5
Game.setPlayerBlink 1.0 2.0
Game.setSonarRotationSpeed 0.025
Game.setRadioTimeoutTime 25
Game.setRadioFlashTime 7
Game.setPlayerHitFlashTime 2
Game.setNormalChatColor 0.7/0.7/0.7
Game.setAxisChatColor 1/0.7/0.7
Game.setAlliedChatColor 0.7/0.9/1
Game.setAxisRadioColor 1/0.35/0.35
Game.setAlliedRadioColor 0.4/0.6/1
```

---

## #04 — Fast Pack, Test & `BF1942_r.exe` Debug Loop

Never test `.con` changes blindly in retail `BF1942.exe` (which silently CTDs with no error message). Follow this 4-step deterministic loop:

### Step 1 — Pre-Flight Static Check (Seconds, Zero Game Launch)
Before packing anything, validate your authored `.con` files and property names offline:

```powershell
# 1. Verify individual template properties against BF1942_r.exe matrices:
python Scripts/tools/bf42_doc.py check HandFireArms ObjectTemplate.reloadtime
python Scripts/tools/bf42_doc.py const c_PIAltFire

# 2. Run full static + BF2 anti-poisoning validation on a single .con file, base folder, or level:
python Scripts/tools/bf42_tool.py --file path\to\staging\objects\HandWeapons\Colt\Objects.con check
python Scripts/tools/bf42_tool.py --use-local-paths --mod MyMod --level path\to\MyMap check
```

Fix every `[ERROR]` (BF2 contamination, unsupported properties on active type, unknown `c_*` constants, missing child/projectile templates) before packing.

### Step 2 — Fast Unpacked Iteration (`BF1942_r.exe`) & Packing `.rfa`s for Release

**During rapid dev iteration**, you do **not** need to repack `.rfa`s at all if you run `BF1942_r.exe` from a dedicated dev root containing your unpacked `objects/`, `bf1942/game/`, `bf1942/levels/<Map>/`, etc. alongside `Mods/bf1942/Archives/*.rfa` (note: stock `BF1942_r.exe` requires a disc or tiny dummy `.iso` mounted with volume label `BATTLEFIELD_1942_CD1`).

When you are ready to test in **retail `BF1942.exe`** or ship a release, choose one of two deterministic packing options:

- **Option A — `BF1942-Extraction-Readout-Scripts` (Recommended for Automated / Mod Dev):**
  - Uses `RefractorFlatArchive` / `mod_utilities.pack_mod` (pure Python + `python-lzo`, no game launch required).
  - Sets exact internal VFS prefixes cleanly (`bf1942/levels/<MapName>/...` for **all** mods — never `<ModName>/bf1942/levels/...`), avoids the `_001`/`_999` folder-name rename trap, supports delta `_00x.rfa` patches, and automatically compiles `lexiconAll.xml` → `lexiconAll.dat` and `Menu/*.meme.xml` → binary Meme UI files.
- **Option B — Built-In `bf1942_r +makeArchive` (Zero-Python Fallback):**
  ```cmd
  rem Run from your dev root containing "objects\" or "bf1942\levels\MyMap\"
  bf1942_r +makeArchive objects 1 1
  bf1942_r +makeArchive "bf1942\levels\MyMap" 1 1
  del *.lst
  del bf1942\levels\*.lst
  ```
  - **Arguments:** `+makeArchive <relativeFolder> <compress: 0|1> <flat: 1>` (`1 1` produces a standard LZO-compressed `.rfa` and leaves temporary `.lst` files you should delete afterward).
  - **CRITICAL `_001`/`_999` Rename Trap:** `bf1942_r +makeArchive` embeds `<relativeFolder>` as the **internal VFS root prefix** inside the `.rfa`. Always pack a folder named `objects` (or `bf1942\levels\MyMap`) and **then** rename `objects.rfa` → `objects_999.rfa` (or `MyMap.rfa` → `MyMap_001.rfa`).

### Step 3 — Direct Launch, Headless Server Check & Non-Blocking `BF1942_r.exe` Logs

1. Create a tiny dev `Autoexec.con` (or enter in the `~` console) so `BF1942_r.exe` writes all assertions to `Logs/` instead of halting on 50 modal popup dialogs:
   ```con
   console.debugOutputOnlyToFile 1
   debug.doNotDisplayErrorWindow 1
   console.echoErrors 1
   ```
2. Launch straight into your mod and test map, skipping main menus:
   ```cmd
   rem Full client + local host test (catches BOTH server & client .dds/.sm/.ssc/.baf/HUD errors):
   BF1942_r.exe +game MyMod +level El_Alamein +restart 1 +hostServer 1

   rem Re-launch your last played map in one click (verified in Henk's dev setup):
   BF1942_r.exe +game MyMod +restart 1 +hostServer 1

   rem Headless dedicated server check (skips D3D client rendering; fast check for .con/physics/AI/host logic):
   BF1942_r.exe +dedicated 1 +hostServer 1 +restart 1 +game MyMod +level El_Alamein
   ```
   - Add `+gamePlayMode GPM_CQ` (or `GPM_COOP`, `GPM_CTF`, `GPM_TDM`, `GPM_OBJECTIVE`) to force a specific mode.
   - Add `+overlayPath "C:\Temp\bf42_dev_profile"` to isolate `Settings/` and `Logs/` without touching your normal player profile (`+overlayPath` only redirects `Settings/` and `Logs/`, **not** `Archives/`).
   - *(Remember: `+dedicated 1` skips client-only rendering/audio/HUD checks — always do a full-client `BF1942_r.exe` pass before release.)*
3. Inspect the generated log under `Mods/MyMod/Logs/` (or `<BF1942_Install>/Logs/`):
   - **`Unknown property '<prop>' on '<Type>'`** → Verify with `bf42_doc.py check <Type> <prop>`.
   - **`Template '<name>' not found`** → Check auto-discovered filename (`Objects.con`), missing `run`, or `setRandomGeometries N` (`Foo1..FooN`).
   - **`Geometry '<name>' not found`** → Verify `Geometries.con` and `.sm`/`.rs` paths inside `standardMesh.rfa`.
   - **`Invalid material <id>`** → Material ID not defined in `materialManagerdefine.con`.
   - **High-value in-game console toggles:** `console.showFps 1`, `game.debugDamage 1`, `standardMesh.drawCollisionLods 1`, `sound.drawSoundObjects 1`, `objectgrid.listObjectsOutsideMinMax`.

### Step 4 — Multiplayer & Release Checklist (`contentCrc32.con` + Linux Case Sensitivity)

Before sharing your mod or hosting a pure multiplayer server:

1. **Generate `contentCrc32.con` (pure-server checksums):**
   ```cmd
   BF1942.exe +getContentCRC 1 +hostServer 1 +restart 1 +level MyMap +gamePlayMode GPM_CQ +game MyMod
   ```
   Run once per map/mode or ship the generated `Mods/MyMod/contentCrc32.con` so pure servers can validate client archives.
2. **Linux Dedicated Server (`bf1942_lnxded`) Case-Sensitivity Check:**
   - Keep `Mods/MyMod/` folder names and `game.addModPath` paths in **exact matching case** (including `Mods/bf1942/`, never `Mods/BF1942/` if deploying on Linux).
   - Keep archive filenames (`objects.rfa`, `menu.rfa`, `texture.rfa`, `standardMesh.rfa`, `sound.rfa`) and `run` targets consistently cased — Windows silently hides mismatches that fail to load on Linux servers.
3. **Final Smoke Test in Retail `BF1942.exe`:** Always confirm your packed mod boots and spawns cleanly in retail `BF1942.exe` after passing `BF1942_r.exe` with zero unexpected errors.
