# Battlefield 1942 (Refractor 1) — Server-Side Modding (SSM)

> **Provenance:** Curated from community SSM field tutorials (`docs-web/SSM_Tutorials_bfmods/`), cross-checked against retail `BF1942.exe` `[EXE]` command tables (`data/mdt-docs.json`) and empirical archive mechanics `[RFA]`. All `.con` commands below are verified present in retail `BF1942.exe`.

---

## 1. Mental Model & Delivery Architecture

**Server-Side Modding (SSM)** modifies **only the server's `.rfa` archives** so unmodded clients running stock vanilla BF1942 (or an unmodified base mod) can connect with **zero downloads**.

### Archive Packaging & Injection Points
- **Prefer `<map>_001.rfa` delta patches:** Keep only the modified files inside `bf1942/levels/<MapName>/...` and build `<MapName>_001.rfa` (uncompressed or LZO). Because Refractor 1 mounts `_001`..`_NNN` on top of `<MapName>.rfa`, your server patch stays tiny and easy to roll back.
- **Exception — adding a brand-new gamemode:** Adding a new top-level gamemode script (e.g. adding `CTF.con` to a Conquest-only map) is not discovered by the server manager if it exists *only* inside `<MapName>_001.rfa`; the gamemode `.con` entry must exist in the base `<MapName>.rfa` (subsequent tweaks can live in `_001.rfa`).
- **Universal per-map hook — bottom of `<Gamemode>/ObjectSpawnTemplates.con`:** Because level `Init.con` runs *before* `Objects.rfa` (see [refractor1-engine-internals.md](../refractor1-engine-internals.md)), `ObjectTemplate.active <ModTemplate>` calls inside `Init.con` target templates that do not exist yet. Appending `ObjectTemplate.active` blocks to the end of `Conquest/ObjectSpawnTemplates.con` (or the active gamemode's `ObjectSpawnTemplates.con`) runs **after** `Objects.rfa` is loaded, allowing server-side edits to any existing vehicle, weapon, soldier, or `SupplyDepot`.
- **Cross-map RAM persistence warning:** `ObjectTemplate.active` mutates global template objects in server memory. Changes made on Map A persist into Map B during the same server session unless Map B resets those properties back to stock defaults (or you apply server-wide changes cleanly in server `Objects.rfa` / `Game.rfa`).

---

## 2. Client-Sync Boundary Matrix

Because the connecting client still runs stock `.rfa` files, every change falls into one of three tiers:

| Category | Status in SSM | Notes & Engine Behavior |
|---|---|---|
| **Existing `ObjectSpawner` swaps & timers** (`setObjectTemplate`, `MinSpawnDelay`, `MaxSpawnDelay`, `SpawnDelayAtStart`, `TimeToLive`, `Distance`, `DamageWhenLost`, `teamOnVehicle`, `holdObject`) | **Safe** | Repurpose existing spawner template names in `ObjectSpawnTemplates.con`. Do **not** invent new networked spawner template names or delete existing ones expected by clients. |
| **ControlPoints, Tickets & Scoring** (`areaValue`, `radius`, `Game.setNumberOfTickets`, `Game.setTicketLostPerMin`, `ScoreManager.*`) | **Safe** | Server-authoritative. In Conquest, once a team's controlled CPs sum to `areaValue >= 100`, the opposing team loses tickets at `setTicketLostPerMin`. |
| **Soldier Kits & Skins** (`game.setTeamSkin`, `game.setKit` in `Init.con`) | **Safe** | Any existing stock/mod kit or soldier template works. Kits can also be spawned on the ground via an `ObjectSpawner` (cleaner than invisible armory boxes). |
| **`MaterialManager` damage & server-only Material IDs** (`MaterialManager.material`, `materialAttGroup`, `materialDefGroup`, `materialDamage`, `damageMod`, projectile `ObjectTemplate.material`/`material2`) | **Safe** | Hit damage is evaluated on the server. You can define brand-new server-side Material IDs and assign them to a specific projectile to tune one weapon without affecting others sharing its original material. |
| **`Materialmap.raw` (Out-Of-Bounds & surface material IDs)** | **Safe (Server-Authoritative!)** | Packing a modified `Materialmap.raw` into `<MapName>_001.rfa` changes OOB zones for unmodded clients (e.g. removing OOB areas, or painting a tiny OOB patch under a repair pad so campers start taking damage after ~7 s while vehicles remain undamaged). The client's minimap visual does not change. |
| **`ObjectTemplate.addTemplate` of non-networked children** | **Safe (Non-Networked Only)** | Works for children that do **not** define `setNetworkableInfo` (e.g. `SupplyDepot`, `FloatingBundle` floaters, non-networked `Engine` templates). Adding a child with `setNetworkableInfo` breaks client network state. |
| **Static objects added server-side** (`Object.create` in `StaticObjects.con` or `ObjectSpawns.con`) | **Invisible to Clients (Collision/Damage Only)** | Unmodded clients will not render newly added static objects, though server-side collision/damage (such as barbed wire `stebarbwire2_m1` or `SupplyDepot` volumes) still applies. |
| **New custom assets** (`.sm`, `.tm`, `.dds`, `.tga`, `.rs`, `.wav`, `.ssc`, `.rcm`) | **Forbidden** | Clients do not have the files → missing visuals, crashes, or content-check kicks. |
| **`Heightmap.raw` changes** | **Forbidden** | Client and server terrain geometry diverge → players float above ground or sink beneath the terrain. |
| **New networked `ObjectTemplate.create` / `NetworkableInfo.createNewInfo`** | **Forbidden** | Unmodded clients lack matching network template IDs → desync or CTD on join/spawn. |

---

## 3. Verified Client-vs-Server Desync Matrix (Weapons & Vehicles)

Empirically observed behavior when modifying existing templates on the server only via `ObjectTemplate.active`:

| Property | Server-Side Only Result |
|---|---|
| `ObjectTemplate.magSize` / `numOfMag` | **No effect** on ammo capacity; setting either to **`0` causes sporadic server/client crashes**. |
| `ObjectTemplate.reloadtime` | Increasing has **no effect**. **Decreasing works** — the server allows firing sooner while the client reload animation is still playing (holding trigger interrupts the animation and fires). |
| `ObjectTemplate.roundOfFire` | **Increasing works**. **Decreasing** triggers a client/server desync bug that grants extra "free" bullets. |
| `ObjectTemplate.zoomFov` | Visual zoom remains stock on the client while server mouse sensitivity changes → **jerky aim desync**. Avoid in SSM. |
| `ObjectTemplate.heatAddWhenFire` | Setting near `0` (e.g. `0.001`) disables server overheat. Client HUD heat bar and firing audio still stop when the client thinks it overheated, while the server continues firing and dealing damage. |
| `ObjectTemplate.magType 1` | **Cleanly disables a weapon** (medic-pack mag type): clients hear shots, zero damage is dealt. |
| `ObjectTemplate.setInputFire c_PIMouseLook` | **Hard-disables a weapon trigger** (neither original nor new key fires). For grenades, also add `ObjectTemplate.velocityDependentOnHeat 0` and `ObjectTemplate.heatAddWhenFire 0` to disable right-click throws. |
| `ObjectTemplate.teamOnVehicle 1` | **Locks spawned vehicles** on that `ObjectSpawner` to the owning team (prevents enemy base theft). Use separate spawners for locked main-base vehicles vs. unlocked flag vehicles. |
| `ObjectTemplate.setAcceleration 0/0/0` (on all engines) | **Immobilizes a vehicle** while keeping turrets/seats usable. For airborne/floating vehicles, also set `ObjectTemplate.holdObject 1` on the spawner. Adding `ObjectTemplate.setEngineType c_ETRocket` plays engine sound without a driver. |
| `ObjectTemplate.speedMod` | Adjusting `speedMod` (e.g. `0.1`–`0.5` instead of `0`, which turns vehicles into ramming weapons) tunes collision impact damage server-side. |
| `ObjectTemplate.setParachuteDrag` / `setParachuteSpeed` | Setting `setParachuteDrag 1000`–`3000` and `setParachuteSpeed 15` on team soldier templates (e.g. `USSoldier`, `GermanSoldier`) effectively disables parachutes server-side. |

---

## 4. Core Reusable SSM Patterns

### A. Anti-Basecamp / Anti-Wallhack Damage Volume (Borrowing an Unused `SupplyDepot`)
Repurpose an unused stock `SupplyDepot` template via `ObjectTemplate.active` with negative health-per-second (`setHealth -1 <negativeRate> 0`) and spawn it in `ObjectSpawns.con`:

```con
rem *** In <Gamemode>/ObjectSpawnTemplates.con ***
ObjectTemplate.active hanomagVehicleSupplyDepot
ObjectTemplate.radius 150
ObjectTemplate.team 1
ObjectTemplate.setHealth -1 -2 0
ObjectTemplate.addVehicleType Sherman -1 -4 0
ObjectTemplate.workOnVehicles 1
ObjectTemplate.workOnSoldiers 1

rem *** In <Gamemode>/ObjectSpawns.con ***
Object.create hanomagVehicleSupplyDepot
Object.absolutePosition 500.0/40.0/500.0
Object.rotation 0/0/0
```
- `ObjectTemplate.team 0` affects **both** teams (useful for small `radius 2`..`10` anti-wallhack kill zones with `-20` to `-90` HP/s).
- Alternative anti-wallhack trap: placing `stebarbwire2_m1` inside glitch pockets in `StaticObjects.con` (invisible to clients, deals barbed-wire contact damage).

### B. Adding Repair / Healing / Amphibious / Boost Capabilities via Non-Networked `addTemplate`
Attach existing **non-networked** templates to a vehicle in `ObjectSpawnTemplates.con`:

```con
rem *** Mobile vehicle repair / heal support ***
ObjectTemplate.active Willy
ObjectTemplate.addTemplate hanomagVehicleSupplyDepot

rem *** Right-click boost (repurpose a non-networked Engine template) ***
ObjectTemplate.active KatyushaRocket_Engine
ObjectTemplate.setAutomaticReset 1
ObjectTemplate.setInputToRoll c_PIAltFire
ObjectTemplate.setEngineType c_ETPlane
ObjectTemplate.setMaxSpeed 0/0/100000
ObjectTemplate.setAcceleration 0/0/100000
ObjectTemplate.setTorque 50.0
ObjectTemplate.setDifferential 30.0
```
- **Caveat:** Mutating a shared engine template (like `KatyushaRocket_Engine`) also alters the original vehicle/projectile that uses it; only borrow templates unused on the target map.
- Similarly, adding 4 `FloatingBundle` floaters + a non-networked water engine and rudders makes a land vehicle amphibious server-side.

### C. Per-Map Scoring & Conquest Ticket Control
- **Tickets (`Conquest.con`):**
  ```con
  Game.setNumberOfTickets 1 100
  Game.setNumberOfTickets 2 100
  Game.setTicketLostPerMin 1 8
  Game.setTicketLostPerMin 2 8
  ```
- **Scoring (`ScoreManager` defaults):**
  - Conquest: `ScoreManager.kill 1`, `death 0`, `capture 10`, `attack 2`, `defence 5`, `TK -2`.
  - CTF: `ScoreManager.kill 1`, `death 0`, `capture 10`, `attack 0`, `defence 3`, `TK -2` (raising `attack` in CTF awards points on flag touch as well).

### D. Adding Missing Hangar Repair Points
In `ObjectSpawns.con`, spawn existing repair-point objects directly without editing `ObjectSpawnTemplates.con`:
```con
Object.create AirplaneRepairpoint
Object.absolutePosition 400.0/82.0/250.0
Object.rotation 0/0/0
```
*(Team-specific variants: `Airplane1Repairpoint` for Team 1, `Airplane2Repairpoint` for Team 2.)*

---

## 5. True SSM Testing Methodology

> **Critical Rule:** Testing via singleplayer or a local listen-server (`BF1942.exe +game <Mod> +map <Map> +restart 1 +hostServer 1`) **hides almost every SSM desync and client crash**, because client and server read the exact same modified `.rfa` files.

To verify an SSM reliably before deploying to a live server:
1. Keep **two separate installs** (or a clean stock BF1942 client directory and a separate dedicated-server directory):
   - **Clean Client:** Stock unmodified BF1942 / base mod `.rfa` files (never place SSM patches here).
   - **SSM Server:** Separate copy containing `BF1942_w32ded.exe` + your server-side `_001.rfa` patches.
2. Launch `BF1942_w32ded.exe` from the SSM server folder (hosting the target map).
3. Launch the **clean stock client** and connect directly to your LAN / `127.0.0.1` IP.
4. Verify:
   - Clean join with **no "Data differs from server"** kick and **no CTD** on spawn.
   - Zero rubber-banding, weapon desync, invisible blocking, or floating/sinking terrain.
   - Map-change test (load a second map afterwards to confirm `ObjectTemplate.active` mutations do not leak unwanted changes into subsequent maps).
