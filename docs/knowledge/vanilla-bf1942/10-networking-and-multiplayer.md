# Vanilla Battlefield 1942 — Networking, Replication & Multiplayer Architecture

> **Provenance:** **`[RFA]`** + **`[EXE]`** — Audited across all `66` vanilla `Network.con` files (`214` `NetworkableInfo` records), `reference/constants.txt`, and `data/mdt-docs.json`.
> **Scope & Provenance:** Archive-verified reference for Refractor 1's ghosting, prediction, and host/client script architecture, audited across all `66` `Network.con` files (`214` `NetworkableInfo` definitions) in vanilla `Mods/bf1942/Archives/Objects.rfa`, `XPack2`, `El_Alamein.rfa`, `reference/constants.txt`, and `data/mdt-docs.json`.
>
> **Related references:** [BF1942 Basics](../bf1942-basics.md) · [Objects & Archetypes](./02-objects-and-archetypes.md) · [Levels & Game Modes](./04-levels-and-gamemodes.md) · [Engine Limits & Debugging](./11-engine-limits-and-debugging.md) · [Master Index](../INDEX.md)

---

## 1. Host-Authoritative Ghosting Model

Battlefield 1942 uses a **strictly server-authoritative ghost replication model**:
1. **Templates (`ObjectTemplate.create`) must be defined identically on both host and clients** at level/mod load time. Every template gets a deterministic template ID; mismatches between server and client templates cause invisible objects, wrong meshes, or immediate disconnects (`Data differs from server`).
2. **Dynamic object instances (`Object.create` of networked entities) are created on the host only**, and replicated to clients as **network ghosts** according to their `NetworkableInfo` descriptor.
3. **Client-side prediction** interpolates ghost movement between server snapshots using the template's `PredictionMode` (`PMLinear`, `PMNone`, or `PMUsePhysics`).

---

## 2. `NetworkableInfo` API Reference (Vanilla Census)

Across vanilla `Objects.rfa` (`66` files, `214` `NetworkableInfo` blocks), only **7 commands** are used in production (plus `deleteInfo` and `enableSpringFix` in the MDT engine registry):

| Command | Vanilla Count | Values & Behavior |
|---|---:|---|
| `NetworkableInfo.createNewInfo <Name>` | `214` | Allocates a named replication descriptor referenced by `ObjectTemplate.setNetworkableInfo` (or `networkableInfo`) |
| `NetworkableInfo.setPredictionMode <Mode>` | `213` | `PMLinear` (`198`), `PMNone` (`13`), `PMUsePhysics` (`2`) — see §2.1 |
| `NetworkableInfo.setBasePriority <Val>` | `12` | `c_NIGhostAlways` (`-1`, `3` in `Objects.rfa` + `ControlPointInfo`/`ObjectiveInfo`) or `0` (`9` passenger sub-PCOs) — see §2.2 |
| `NetworkableInfo.setHasOrientation <0\|1>` | `5` | Replicates full orientation (`NetSoldierInfo`, `KitInfo`, `FlagBodyInfo`, `FreeCameraInfo`, `AA_Allies_BodyInfo`) |
| `NetworkableInfo.setIsControlledBy <0\|1>` | `3` | Control ownership flag (`0` on `NetSoldierInfo`, `FreeCameraInfo`, `AA_Allies_BodyInfo`) |
| `NetworkableInfo.setForceNetworkableId <0\|1>` | `1` | Forces deterministic networkable ID (`HandFireArmsInfo`) |
| `NetworkableInfo.setIsUnique <0\|1>` | `1` | Marks descriptor as unique (`SpringInfo` in `Vehicles/Common/Network.con`) |

### 2.1 Prediction Modes (`setPredictionMode`)
| Mode | Vanilla Usage | When to Use |
|---|---|---|
| **`PMLinear`** | `198` (`93%`) | Default for all moving/rotating objects: `PlayerControlObject` hulls, `RotationalBundle` turrets/steering, `Engine`, `Wing`, `Spring`, `Projectile`, `BFSoldier` |
| **`PMNone`** | `13` | Non-interpolated discrete state objects: `FireArms` (`TankFireArmInfo`, `PlaneFireArmInfo`), `HandFireArmsInfo`, `ControlPointInfo`, `ObjectiveInfo` (`DestroyTargetObjective` / `TimerObjective`) |
| **`PMUsePhysics`** | `2` | Heavy naval turrets/cannons (`PrinceOWTurretInfo`, `PrinceOWCannonInfo`) where local physics integration replaces linear interpolation |

### 2.2 Ghost Priority (`setBasePriority`) & Culling Interaction
- **`c_NIGhostAlways` (`-1` in `reference/constants.txt`):** Forces the server to replicate the object to **every client regardless of distance or view frustum**. Required for global gameplay state objects:
  - `ControlPointInfo` (flags must always update on the minimap/spawn screen)
  - `ObjectiveInfo` (`ObjectiveMode` targets and timers)
  - `FlagBodyInfo` (CTF flags), `KitInfo` (dropped kits), `SpyProjectileInfo` (artillery spotting projectiles)
- **`0` (Lowest Priority):** Used on static passenger seat sub-PCOs (`HanomagPassengerInfo`, `M3A1PassengerInfo`, `LcvpPassengerInfo`, `DaihatsuPassengerInfo`, `C47PassengerInfo`, `WaterBuffaloPassengerInfo`) that inherit position from their parent vehicle and need minimal bandwidth.
- **Distance / Ghost Culling (`cullRadiusScale`):** Visual culling (`ObjectTemplate.cullRadiusScale`) and network ghosting distance are separate, but large setpieces (like megastructures, elevators, or distant triggers) typically pair `cullRadiusScale 5` (or `0` for infinite draw radius on small board-game/scoreboard objects in `Mods/soccer`) with `c_NIGhostAlways` if clients must track state map-wide.

### 2.3 Canonical Shared `Network.con` Templates (Reusable Without Defining New Ones)
Vanilla `Objects.rfa` pre-registers global descriptors that any custom mod can reuse directly:
```con
rem Objects/HandWeapons/Common/Network.con
NetworkableInfo.createNewInfo ProjectileInfo
NetworkableInfo.setPredictionMode PMLinear

NetworkableInfo.createNewInfo HandFireArmsInfo
NetworkableInfo.setPredictionMode PMNone
NetworkableInfo.setForceNetworkableId 1

NetworkableInfo.createNewInfo SpyProjectileInfo
NetworkableInfo.setPredictionMode PMLinear
NetworkableInfo.setBasePriority c_NIGhostAlways

rem Objects/Vehicles/Common/Network.con
NetworkableInfo.createNewInfo TankFireArmInfo
NetworkableInfo.setPredictionMode PMNone

NetworkableInfo.createNewInfo PlaneFireArmInfo
NetworkableInfo.setPredictionMode PMNone

NetworkableInfo.createNewInfo SpringInfo
NetworkableInfo.setIsUnique 1
```

---

## 3. Which Template Types Require `setNetworkableInfo`?

Empirical census across all of vanilla `Objects.rfa`:

| `ObjectTemplate` Type | Vanilla Count Using `NetworkableInfo` | Must Have `NetworkableInfo`? |
|---|---:|---|
| `RotationalBundle` | `143` | **Yes** whenever controlled by player input (`c_PIYaw`, `c_PIMouseLookX/Y`, `c_PIPitch`, `c_PIThrottle`) so remote clients see turrets/wheels/doors turn |
| `PlayerControlObject` | `122` | **Always** (root vehicle, sub-PCO turret/passenger seat, destructible door/prop, or stateful logic PCO) |
| `Wing` | `110` | **Yes** on player-steered flaps/rudders/elevators |
| `FireArms` | `59` | **Always** (`TankFireArmInfo`, `PlaneFireArmInfo`, or custom `PMNone` info) so firing, reload, and muzzle FX replicate |
| `Spring` | `53` | **Yes** on active vehicle suspension wheels (`SpringInfo` or per-vehicle spring info) |
| `Engine` | `49` | **Yes** so throttle RPM, propeller speed, and engine `.ssc` sound pitch sync to clients |
| `Kit` | `45` | **Always** (`KitInfo`, `c_NIGhostAlways`) |
| `HandFireArms` | `24` | **Always** (`HandFireArmsInfo`) |
| `Projectile` | `6` | **Yes** for long-lived/physics/networked projectiles (mines, grenades, thrown vehicles, guided rockets); optional for short-TTL bullets |
| `Flag` | `6` | **Always** (`FlagBodyInfo`, `c_NIGhostAlways`) |
| `Bundle` / `FloatingBundle` | `4` / `2` | Only if dynamically state-changing / buoyancy-controlled (`Sub7C` dive floaters) |
| `ControlPoint` / `*Objective` | *(level-side)* | **Always** (`ControlPointInfo` / `ObjectiveInfo`, `PMNone`, `c_NIGhostAlways`) |

> **Never attach `NetworkableInfo` to:** Static `SimpleObject` props, `Camera`, `EntryPoint`, `SeatObject`, `EffectBundle`, `Emitter`, `Particle`, `SpriteParticle`, `SupplyDepot`, or `LodObject`.

---

## 4. Server vs. Client Script Split (`if v_arg1 == host`)

Verified verbatim from `El_Alamein.rfa` → `Conquest.con`:

```con
Game.setNumberOfTickets 1 100
Game.setNumberOfTickets 2 100
Game.setTicketLostPerMin 1 15
Game.setTicketLostPerMin 2 15

run Conquest/SpawnpointManagerSettings
run Conquest/SoldierSpawnTemplates
run Conquest/SoldierSpawns
run Conquest/ObjectSpawnTemplates
run Conquest/ControlPointTemplates

if v_arg1 == host
    run Conquest/ObjectSpawns
    run Conquest/ControlPoints
endIf
```

| Script Category | Executes On | Reason |
|---|---|---|
| `Init.con`, `Init/SkyAndSun.con`, `Init/Terrain.con`, `StaticObjects.con` | **Both Host & Client** | Terrain, sky, lighting, static meshes, and team kits are loaded locally on both sides |
| `*SpawnTemplates.con`, `ControlPointTemplates.con`, `ObjectiveSpawnerTemplates.con`, custom `Objects/*.con` | **Both Host & Client** | Both sides must register identical `ObjectTemplate` blueprints before spawning begins |
| `SoldierSpawns.con` | **Both Host & Client** | Spawn points are static template placements used by both client spawn UI and server |
| **`ObjectSpawns.con`, `ControlPoints.con`, `ObjectiveSpawners.con`** | **Host Only (`if v_arg1 == host`)** | Host instantiates `ObjectSpawner`s and `ControlPoint`s and replicates spawned PCOs/flags to clients as network ghosts |
| **`AI/*.con` (`StrategicAreas`, `SinglePlayer*.con`)** | **Host Only (`if v_arg1 == host`)** | Bot AI executes exclusively on the server (see [05-ai-and-pathfinding.md](./05-ai-and-pathfinding.md)) |

### Classic Host/Client Pitfalls
1. **Putting `Object.create` for a networked PCO or `ControlPoint` outside `if v_arg1 == host`:** Clients create a second, un-networked local phantom copy right on top of the server's ghost, causing overlapping vehicles, un-killable phantom doors, or double explosions.
2. **Putting `ObjectTemplate.create` inside `if v_arg1 == host`:** Works when testing solo locally (where your client *is* the host), then **crashes or turns invisible for remote clients** on a dedicated server because clients never registered the template!
3. **Static `Object.create` of a `PlayerControlObject` in `StaticObjects.con`:** Never spawn a PCO directly in `StaticObjects.con`; always spawn PCOs via an `ObjectSpawner` inside `if v_arg1 == host` (`ObjectSpawns.con`) so the server owns its HP, wreck state, and respawn timer.

---

## 5. Multi-Crew PCOs, Barrel Sync & Server Configuration

### 5.1 Multi-Crew Seat IDs (`addPcoPosId` & `setPcoId`)
- Multi-crew vehicles with sub-PCOs (e.g., `Fletcher`, `Hatsuzuki`, `B17`, `Pirates` `BlueBrig`) assign `ObjectTemplate.addPcoPosId <id>` (`0`, `1`, `6`, ...) on the root PCO and each sub-PCO to bind crew seats to the vehicle HUD occupancy dots and deterministic network seat slots.
- Omitting `addPcoPosId 0` on multi-PCO ships can cause seat-switching desync or missing HUD icons (documented explicitly in `Pirates` `isle_of_woe.rfa`'s `BlueBrig` hotfix).

### 5.2 Sequential vs. Simultaneous Multi-Barrel Firing (`setAsynchronyFire`)
- When a `FireArms` defines multiple `ObjectTemplate.addFireArmsPosition` offsets:
  - `ObjectTemplate.setAsynchronyFire 1` (`B17BombRack`, `KatyushaFireArmsBundle`, `TorpedTubBundle`, `FlakPanzerGunBarrel`, `Sherman_T34CalliopeBundle`) fires **one barrel per cycle in sequence** (rockets, bombs, alternating AA barrels).
  - `ObjectTemplate.setAsynchronyFire 0` (default; explicit on `Wasserfall`, `Goblin`, `Pirates` `Blunderbuss`/`DucksFoot_Pistol`) fires **all registered `addFireArmsPosition` barrels simultaneously** on a single click.

### 5.3 Dedicated Server & Pure-Server Content Check (`Settings/`)
- **`Settings/ServerSettings.con`:** Controls `game.serverDedicated`, `game.serverMaxPlayers`, `game.serverSoldierFriendlyFire`, `game.serverVehicleFriendlyFire`, `game.serverTicketRatio`, `game.serverSpawnTime`, `game.serverPure` (content integrity check).
- **`contentCrc32.con`:** Pure servers compare archive/file CRC hashes between server and client; mismatched `.con` files kick clients with *"Data differs from server"*. Keep server and client `.rfa` builds identical, and note that **Linux dedicated servers (`bf1942_lnxded`) enforce strict filesystem case sensitivity** on loose files and mod paths (see [11-engine-limits-and-debugging.md](./11-engine-limits-and-debugging.md)).

---

## 6. "Works Locally, Breaks in Multiplayer" Troubleshooting Checklist

| Symptom in Multiplayer | Root Cause | Fix |
|---|---|---|
| Turret, steering wheel, crank gate, or wing rotates for driver/local host only; frozen for other players | Missing `setNetworkableInfo` on the `RotationalBundle` / `Wing` / `Engine` | Create `NetworkableInfo` (`PMLinear`) in `Network.con` and assign via `ObjectTemplate.setNetworkableInfo` |
| Vehicle/door spawns duplicated or un-killable phantom on clients | `Object.create` ran outside `if v_arg1 == host` or PCO placed directly in `StaticObjects.con` | Move instance into `ObjectSpawns.con` via `ObjectSpawner` inside `if v_arg1 == host` |
| Client crashes or sees invisible custom object when joining dedicated server | `ObjectTemplate.create` placed inside `if v_arg1 == host` or only in server archive | Define all `ObjectTemplate`s unconditionally on both host and client |
| Flag, objective, or distant state PCO stops updating when player looks away / moves far | Default distance-based ghost culling | Add `NetworkableInfo.setBasePriority c_NIGhostAlways` to its `NetworkableInfo` |
| Custom handweapon fails to fire or desyncs ammo on clients | Missing `HandFireArmsInfo` or wrong `AmmoType`/`magSize` sync | Always attach `ObjectTemplate.networkableInfo HandFireArmsInfo` (`PMNone`, `setForceNetworkableId 1`) |
| Thrown/spawned physics projectile (`PowderKeg`, `Build_Shield`, `Throw` vehicle) jitters or vanishes for clients | Long-lived `Projectile` missing `NetworkableInfo` | Attach `ObjectTemplate.networkableInfo ProjectileInfo` (`PMLinear`) |
| `SupplyDepot` / `addArmorEffect` state machine triggers on server but visual effect misses clients | `addArmorEffect` template or wreck LOD only registered on host, or `cullRadiusScale` too small | Register all effect/wreck templates on both sides and raise `cullRadiusScale` (`5`, or `0` for small persistent display props) |
