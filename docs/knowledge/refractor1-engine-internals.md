# Refractor 1 (`BF1942`) Engine Internals — Verified Binary Findings

> **Provenance:** **`[EXE]`** + **`[DBG]`** — Disassembled and runtime-verified directly against retail `BF1942.exe` v1.61b and debug `BF1942_r.exe` (highest authority; overrides MDT prose).
> **Purpose:** Concise, verified low-level reference grounded directly in disassembly and runtime testing of **Battlefield 1942 v1.61b** (`BF1942_r.exe` modding/debug binary and retail `BF1942.exe`).
> Everything recorded here is used to back deterministic rules in [`Scripts/tools/bf42_tool.py`](../../Scripts/tools/bf42_tool.py), [`Scripts/tools/extract_engine_cmds.py`](../../Scripts/tools/extract_engine_cmds.py), [`data/mdt-docs.json`](../../data/mdt-docs.json), and the VS Code extension (`src/extension.js`, `src/vfs_integration.js`).
> For high-level `.con` scripting and modding fundamentals, see [`bf1942-basics.md`](bf1942-basics.md).

---

## 1. Binaries & Key Reference Addresses (v1.61b)

| Binary | Role | Key Verified Addresses |
| :--- | :--- | :--- |
| **`BF1942_r.exe`** | Official DICE debug/modding executable (retains `.cpp` paths, asserts, verbose logs, `-Od`-style codegen) | `0x00630F79` (`ConsoleObjectNameSetter`), `0x00C56608` (active class name global), `0x00A9BF00..0x00AD1000` (CRT static initializer table), `0x005EAA8D` (`ObjectTemplateManager::create`), `0x006293CC` (`GeometryTemplate::create`), `0x006FB4E9` (`TextureManager::loadTexture`), `0x00700BA0` (`TextureHandlerBink`) |
| **`BF1942.exe`** | Retail shipping executable (`-O2`-optimized, asserts/debug logs stripped) | `0x005ACBD0` (`ConsoleObjectNameSetter`), `0x009AB638` (active class name global), `0x00839000..0x008A5000` (CRT static initializer table) |

---

## 2. Console Command Registration Mechanism

At startup, Refractor 1 registers every console class and method inside its CRT static initializer table:

1. **Class Registration (`ConsoleObjectNameSetter`):**
   - Signature: `void __thiscall SetClassName(void* this, char* className, uint flags)`
   - Called **118 times** in both `BF1942_r.exe` (`0x00630F79`) and retail `BF1942.exe` (`0x005ACBD0`), covering **74** unique console class names.
   - Stores original-cased class name (`+0`), lower-first class name (`DAT_00C56608` / `DAT_009AB638`), and flags (`+8`).
2. **Method Registration (`MethodDescriptor` Constructors):**
   - Each command calls a `MethodDescriptor` constructor (directly or through an MSVC `E9` incremental-link jump thunk).
   - Verified C++ object layout (`this` pointer):
     - `+0x08`: active class name pointer (loaded from `DAT_00C56608` / `DAT_009AB638`)
     - `+0x0C`: method name C-string (may include sub-object prefix, e.g. `geometry.applySway`, `light.direction`)
     - `+0x10`: registration flags
     - `+0x14`: `minArgs` (required argument count)
     - `+0x18`: `maxArgs` (total argument count including optional args)
     - `+0x4C`: return type C-string (`void`, `int`, `float`, `bool`, `std::string`, `Vec3`, etc.)
     - `+0x50 + 4*i`: argument `i` type C-string
     - `+0x78 + 4*i`: resolved type-ID handle for argument `i`
3. **Debug vs. Retail Command Parity (Constructor-Decoded):**
   - **`BF1942_r.exe`:** `1,893` unique `(class, method)` constructors decoded.
   - **Retail `BF1942.exe`:** `1,896` unique `(class, method)` constructors decoded (`1,899` union across both binaries).
   - **Nearly 100% parity:** DICE left dev/editor classes (`ObjectEditor`, `WPart`, `Portal`, `Debug`, `AIBotManager`, etc.) compiled into retail `BF1942.exe` too; `Shadow.showBoundingVolumes` is the primary genuinely debug-only command stripped from retail.
   - **Why `allCMD.html` missed 228 real commands:** community runtime dumps skipped subsystems not instantiated at dump time (`AI`, `AIBotManager`, `AIStrategicArea`, `aiStrategy`, `AITemplatePlugIn`, `weaponTemplate`, `kitTemplate`, `objectiveManager`, `Object.geometry`, and 60 `Game.*` commands). [`Scripts/tools/extract_engine_cmds.py`](../../Scripts/tools/extract_engine_cmds.py) deterministically decodes both binaries so [`data/mdt-docs.json`](../../data/mdt-docs.json) merges all 228 retail-verified commands strictly additively without altering any existing MDT baseline entries.

---

## 3. Template Creation & Active Cursor Failure (`DUPLICATE_TEMPLATE_CREATE`)

Verified in `BF1942_r.exe` at **`ObjectTemplateManager::create` (`0x005EAA8D`, `Engine\WorldObjTemplBase\ObjectTemplateManager.cpp`)**:

```text
1. Check templateMap.contains(templateName)   [0x005EAAA2]
   (Case-insensitive name lookup; does NOT care whether the type matches.)
2. If ALREADY EXISTS:
   a. Log warning: "------------- objecttemplate:<name> found. create fails. <file>"
   b. Call setActiveObjectTemplate(NULL)      [0x005EAB5E: PUSH 0x0; CALL [ESI_vtable+0x48]]
   c. Return NULL
3. If NEW:
   a. Allocate template, insert into map, call setActiveObjectTemplate(newTemplate)
   b. Return newTemplate
```

- **Practical Consequence:** Calling `ObjectTemplate.create <Type> <Name>` for a name that already exists **does not overwrite the template and drops the active cursor to `NULL`**. Every subsequent `ObjectTemplate.*` property line until the next valid `.create` or `.active` is silently discarded.
- **`GeometryTemplate::create` (`0x006293CC`, `Engine\Geom\Module.cpp`):** performs the same duplicate rejection (`"------------- GeometryTemplate:<name> found. create fails."`).
- **Level-Load Execution Order (`Init.con` → `objects/`, verified in `BF1942_r.exe` `BFMainNewRend\game.cpp` + live debugger test):**
  ```text
  1. 0x0042EBE9  bf1942/Game/GlobalSpawnGroups.con
  2. 0x0042ECBB  game_init                -> executes level Init.con FIRST (including `run objects/objects`)
  3. 0x0042EF50  Animations/AnimationStates.con
  4. 0x0042EFF3  game_loadAllConFiles     -> loads all `.con` files under `objects/` (`Objects.rfa`) AFTER Init.con
  5. 0x0042F048  game_preCacheObjects
  6. 0x0042F228  game_loadStaticObjects   -> StaticObjects.con
  7. 0x0042F350  game_loadMaterialAndScoreSettings -> MaterialManagerSettings.con + ScoreManagerSettings*.con
  ```
  - **Why level `Init.con` can pre-empt `Objects.rfa` using `.create`:** Because `Init.con` runs **before** `game_loadAllConFiles("objects/")`, a level script executed from `Init.con` (e.g., vanilla `Battle_of_Britain/Objects/Willy/Objects.con` adding `WillyHorn`, or `GC_Lok/Objects/bacta/Objects.con`) **claims the template name first**. When `Objects.rfa` runs afterward, the *mod/vanilla* `ObjectTemplate.create` is the one that fails with `"found. create fails."` and gets skipped for that map.
  - **Consequence for `ObjectTemplate.active`:** Inside `Init.con`, mod templates from `Objects.rfa` do **not exist yet**, so `ObjectTemplate.active <ModTemplate>` cannot be used during `Init.con`; `.active` overrides only work in scripts executed **after** `game_loadAllConFiles` (e.g., `cullRadius.con`, `StaticObjects.con`, gamemode `Conquest.con` / `ObjectSpawns.con`), whereas same-phase or post-`objects/` duplicate `.create` always fails and drops its block.
  - **Per-map isolation:** On map change, templates are cleared and `Init.con` → `objects/` executes fresh for the next level, so a level's `Init.con` pre-emption does not leak into subsequent maps.
  - **Live console verification:** Confirmed in `BF1942_r.exe` via 0-arg property getters (`ObjectTemplate.active <Name>` followed by `ObjectTemplate.criticalDamage`, `ObjectTemplate.listTemplates`, `ObjectTemplate.getPosition 0`).
- **Fix in `.con` scripts:** Inside the same layer or post-`objects/` scripts, always use `ObjectTemplate.active <Name>` / `GeometryTemplate.setActive <Name>` to modify an already-created template. Inside level `Init.con`, pre-empting with `.create` works by design (as DICE did in `Battle_of_Britain`), though it logs `create fails.` in `BF1942_r.exe` when `Objects.rfa` loads afterward and must stay in sync with mod updates.

---

## 4. Textures, `TextureManager.alternativePath`, and Loose `.bik` Videos

### `TextureManager.alternativePath` / `setAlternativePath` / `addAlternativePath`
Verified in `BF1942_r.exe`:
- All three methods execute the **exact same `push_back` implementation** — `setAlternativePath` does **not** clear or overwrite previously registered paths; it appends to the same search list.
- Alternative paths are **only accepted while the level's `Init.con` is executing**; once locked afterward, additional calls are silently ignored.
- Empty or missing map-specific `bf1942/levels/<Map>/Textures` alternative paths are harmless (`INFO`), whereas missing referenced textures remain real issues.

### Loose Bink Video Textures (`.bik`)
Verified in `BF1942_r.exe` (`TextureManager::loadTexture` at `0x006FB4E9` and `TextureHandlerBink` at `0x00700BA0`):
- Refractor 1 supports `.bik` Bink videos as animated textures (used in mods such as Interstate '82 and in `game.setLoadPicture` / `.rs` shaders).
- Unlike `.dds`/`.tga` textures inside `.rfa` archives, `.bik` files are loaded directly as **loose files on disk** (not compressed inside `.rfa`).
- Paths pointing under `music/` are rejected for video textures (`BINK_MUSIC_PATH_BLOCKED`).

### Companion Shader Resolution & Menu Paths
- `GeometryTemplate.file <Mesh>` pairs `<Mesh>.sm` with its companion `<Mesh>.rs` shader file when present.
- `game.setLoadPicture` and `game.setServerInfoIcon` evaluate relative paths starting from `Menu/Init.con` (which is why `../../bf1942/levels/<Map>/Menu/...` resolves cleanly to the mod/game root).

---

## 5. Portal Visibility & Indoor Culling (`PortalManager` / `PortalMesh`)

Verified in `BF1942_r.exe` (`Engine\WorldObjTemplPortal\PortalManager.cpp` & `Engine\GeomCollision\PortalMesh.cpp`):
- Refractor 1 uses sector-and-portal visibility culling for enterable interiors (bunkers, hangars, ships, buildings with portal meshes).
- Doorways and windows act as portal polygons separating interior sectors from the exterior world (`' passed (enter) portal #'`, `' passed (exit) portal #'`, `Object is not in portalmap!`).
- When an exterior camera fails the portal visibility test — or an object fails to register in the portal sector map — the renderer culls interior geometry and infantry inside it until the player crosses or looks cleanly through the portal.
- Console debug switches: `Portal.showStats [bool]` and `Portal.debugLevel [int]`.

---

## 6. Verified Runtime & Scripting Quirks

- **`Vec3` scalar shorthand:** Tested live in `BF1942_r.exe` (e.g. `water.deepColor 0.3`). A single float silently populates all three components without crashing — treated as `INFO` (`VEC3_SCALAR_SHORTHAND`) rather than `WARN`/`ERROR`.
- **One-way `set` prefix rules:** While many `ObjectTemplate`/`GeometryTemplate` properties accept both `prop` and `setProp`, some engine commands ONLY register the `set`-prefixed form (e.g. `EffectBundle` `setStartOnEffects` works; bare `startOnEffects` fails with `Unknown object or method!`).
- **Template-type specificity (live-verified):** `triggerRadius` is valid only on `AreaObject`; `setStartOnEffects` is valid only on `EffectBundle`.
- **Removed pre-release commands in shipped vanilla maps:** Vanilla `Init/SkyAndSun.con` files still contain ~28 removed lens-flare commands (`setBackFlareCount`, `setFlareSrcBlend`, `setFlareDestBlend`, `setFlareScale`, `setCoronaScale`, etc.) that are no longer registered in either `BF1942_r.exe` or retail `BF1942.exe` and log `Unknown object or method!` in `BF1942_r.exe`.

---

## 7. Retail Command Handler Audit (No-Ops vs. Active & Parse-Time Behavior)

Every `MethodDescriptor` vtable in retail `BF1942.exe` has four standardized dispatch slots:
- `vtable + 0x44` (slot 17): `bool isAvailable()` — context check (e.g. manager exists or active template supports required `IID`).
- `vtable + 0x48` (slot 18): `void* invoke()` — executes the command handler.
- `vtable + 0x4C` (slot 19): `std::string formatReturnValue()` — serializes return value.
- `vtable + 0x50` (slot 20): `void parseArgs(int argc, const char** argv)` — parses string args via `std::istringstream`.

Scanning all **1,996** retail `BF1942.exe` `MethodDescriptor` vtables:
- **`0`** commands are permanently disabled (`isAvailable()` always returning `false`).
- **Only `7` commands** call literal compiled-out COMDAT-folded empty stubs (`RET` / `RET N` / `return false`) in retail `BF1942.exe`:
  1. `AI.debug -> void` (calls `0x00401FA0` `RET`)
  2. `Cloud.setTexture string -> void` (calls `0x004067C0` `RET 4`)
  3. `Game.getNameTagDistance -> void` (calls `0x00401FA0` `RET`)
  4. `ObjectEditor.addKeyDown unsigned int [ObjectEditor2::Modifier] -> void` (calls `0x005A27A0` `RET 12`)
  5. `ObjectEditor.setLimits float float float -> void` (calls `0x005A27A0` `RET 12`)
  6. `RayTracer.removeIgnoreObject string -> bool` (calls `0x008373A0` `return false`)
  7. `RayTracer.removeIgnoreObjectTemplate string -> bool` (calls `0x008373A0` `return false`)
- **All other `1,989` retail handlers** execute live code (calls, virtual dispatches, or inlined member writes).
- **Deferred template binding (`Bundle::addTemplate` at `0x00566FA0`):** At `.con` parse time, `ObjectTemplate.addTemplate <ChildName>` does **not** look up `<ChildName>` yet — it allocates a 100-byte child entry storing the string name, identity transform, and `templateId = -1`, then updates the global active child cursor (`DAT_009A1C50 = size - 1`). Missing child templates fail later during post-load/spawn resolution, not during `.con` parsing.

---

## 8. Retail VFS & `.rfa` Archive Mounting (`BF1942.exe`)

Verified in retail `BF1942.exe` (`FUN_00449CE0`, `FileManager::mountArchive` `0x00626820`, `FileManager::mountDirectory` `0x00625A60`, `FileManager::open` `0x006251F0`, and `ContentCheck` `0x00487640`):

1. **Startup Mount Sequence (`FUN_00449CE0`):**
   - Calls `FileManager::unmountAllArchives()` (`vtable + 0x60`).
   - Loops through every mod path in `g_ModPathList` (populated by `game.addModPath`, active mod first → parent mod(s) → vanilla `bf1942`) and mounts archives in **exact hard-coded order**:
     1. `shaders.rfa`
     2. `objects.rfa`
     3. `animations.rfa`
     4. `font.rfa`
     5. `treeMesh.rfa`
     6. `texture_001.rfa` → `texture.rfa`
     7. `sound_001.rfa` → `sound.rfa`
     8. `standardMesh_001.rfa` → `standardMesh.rfa`
     9. `ai.rfa`, `aiMeshes.rfa`
     10. `menu_001.rfa`
     11. `Bf1942/game.rfa`
   - In a second pass over every mod path, mounts `menu.rfa` and calls **`FileManager::mountDirectory(modPath + "Bf1942/Levels/", "")`** (`vtable + 0x50`).
2. **Patch Suffix Stripping (`_001`, `_002`, `_003`) in `FileManager::mountArchive` (`0x00626820`):**
   - Strips trailing `_<digit>...` (`rfind("_")` followed by `isdigit`) from the archive's root prefix key so `texture_001.rfa` + `texture.rfa` share bucket `"texture"`, and `Stalingrad_003.rfa` + `Stalingrad.rfa` share bucket `"bf1942/levels/stalingrad"`.
3. **Reverse Directory Mount for Levels (`FileManager::mountDirectory` `0x00625A60`):**
   - Enumerates `.rfa` files in `Bf1942/Levels/` and walks the list **in reverse order**, mounting higher patch numbers (`_003` → `_002` → `_001` → base) first.
   - Because all level `.rfa` files in `Bf1942/Levels/` are mounted globally into the VFS prefix map at startup, a map can resolve files inside *another* level's `.rfa` (cross-level dependency) if that archive is installed.
4. **Lookup Precedence in `FileManager::open` (`0x006251F0`):**
   - For read mode (`mode == 2`), tests the raw path first, then each mod path in order.
   - **Mounted `.rfa` archives take priority OVER loose files on disk!**
   - Inside each prefix bucket, **first-mounted `.rfa` wins** (`vec.begin() .. vec.end()`, which is why `_001`/`_003` are mounted *before* base `.rfa`s).
   - Loose files on disk (`param_1 + 0x14`) are checked **only if no mounted `.rfa` contains the path** AND `useArchivesOnly` (`*(char*)(fileMgr + 0x6C)`) is `0`.
5. **ContentCheck (`0x00487640`):** hashes `Mods/BF1942/Archives/objects.rfa` plus `<activeMod>/Archives/objects.rfa` via `FUN_005C1280` (with seed `0xA14AAC64`).

---

## 9. Retail `.con` Script Parser & Preprocessor Mechanics (`FUN_0059D950`)

Verified directly in retail `BF1942.exe`'s main console parser (`0x0059D950`):

1. **PunkBuster Intercept First:** lines starting with `PB_SV_` or `PB_` (case-insensitive) are intercepted before any `.con` parsing.
2. **Tokenization & Hard Limits:**
   - Splits via `std::istringstream` into up to **13 tokens** (`0xD` string slots).
   - Aliases (`alias`, `unalias`, `listalias`) are expanded first (max alias depth = **1**).
   - All keywords are compared **case-insensitively** (`_stricmp` / `_strnicmp`).
3. **Comments & Execution-Skip Blocks:**
   - `rem` — single-line comment.
   - `beginRem` / `endRem` — nested block comment (max depth = **10**, disallowed at top-level interactive console).
   - **`beginNoExecution` / `endNoExecution`** — real engine block keyword (max depth = **10**, disallowed at top-level console) that parses lines without executing commands.
4. **Control Flow:**
   - `if` / `elseIf` / `else` / `endIf` — boolean expression takes 1–3 tokens (`> 3` → `"Syntax error in boolean expression!"`), disallowed at top-level console.
   - **`while <expr>` / `endWhile`** — supported in `.con` scripts, with a hard **1,000-iteration loop guard** (`"Number of loops in while loop exceeded 1000, breaking!!"`).
   - `return`, `quit`, `exit`.
5. **Variables, Constants & Return Assignment (`-> v_*`):**
   - `var v_name [= value]` — must start with `v_` (case-insensitive); redefinition is an error.
   - `const c_name = value` — must start with `c_` (case-insensitive); redefinition is an error.
   - `<cmd> [args...] -> v_target` — scans arguments for `"->"`, truncates `argc` before `"->"`, requires `v_` prefix, and **auto-declares `v_target`** if it does not exist yet.
6. **`run` vs. `include`:**
   - `run` dispatches to `Console::vtable[+0x20]` and requires authorization flag `(param_3 & 2)` (blocked on restricted consoles); `include` dispatches to `Console::vtable[+0x24]`.
   - Despite the error string mentioning `(filename [arg1 arg2 arg3 arg4])`, the switch table (`case 1..case 9`) actually passes up to **8 positional arguments** (`v_arg1..v_arg8`).

---

## 10. Template Inheritance, Interface Pattern & Context Dispatch Tree

### Architecture: Hybrid C++ Inheritance + COM-Style `queryInterface(IID)` Traits
Refractor 1 does **not** use a pure ECS/trait bag nor pure single inheritance — it combines **both**:

1. **Concrete C++ Inheritance Chain:**
   - Templates inherit concrete state and base constructors (e.g. `PlayerControlObject::ctor` at `0x0054A960` and `EffectBundle::ctor` at `0x00569440` both call `Bundle::ctor` at `0x00567100`).
2. **Multiple Abstract Interface Vtables (COM-style Traits):**
   - Each class inherits multiple abstract `I*` interfaces (e.g. `PlayerControlObject` installs 4 vtable pointers at offsets `+0x00`, `+0x04`, `+0x1E4` (`IBundle`), and `+0x200` (`IPlayerControlObject`)).
3. **Runtime Capability Checking via `queryInterface(IID)` (`vtable + 0x28`):**
   - Each concrete template implements `queryInterface(int iid)` by checking its own `IID` and delegating up its inheritance chain:
     ```cpp
     // PlayerControlObject::queryInterface (0x00548100)
     void* PlayerControlObject::queryInterface(int iid) {
         if (iid == IID_IPlayerControlObject) return this;
         return Bundle::queryInterface(iid);
     }
     // EffectBundle::queryInterface (0x005694E0)
     void* EffectBundle::queryInterface(int iid) {
         if (iid == IID_IEffectBundle) return this;
         return Bundle::queryInterface(iid);
     }
     // Bundle::queryInterface (0x00566570)
     void* Bundle::queryInterface(int iid) {
         if (iid == IID_IBundle || iid == IID_ISimpleObject || iid == IID_IObjectTemplate)
             return this;
         return NULL;
     }
     ```
   - `GeometryTemplate` uses the exact same `queryInterface(IID)` mechanism (`vtable + 0x08` on `GeometryTemplateManager->getActiveGeometryTemplate()`, verified at `0x005C45F0`).

### Exact Console Command Dispatch Decision Tree (`FUN_0059D950` → `FUN_005AC750` → `FUN_005AC6F0`)

When a line like `ObjectTemplate.setTorque 5` or `GeometryTemplate.file myMesh` is executed:

```text
1. Split at first '.' into (className, methodName).
2. Call findMethod(className, methodName)  [FUN_005AC750]:
   a. Exact multimap lookup: lookupExact(className + "." + methodName) [FUN_005AC6F0]
      - Iterates ALL MethodDescriptors registered under that key (std::multimap equal_range).
        (Allows multiple registrations of the same name, e.g. GeometryTemplate.file x4.)
      - On each descriptor, calls desc->isActive() [vtable+0x28 -> isAvailable() vtable+0x44]:
          * For ObjectTemplate.*  -> getActiveObjectTemplateAs(IID) [0x005091C0]
          * For GeometryTemplate.* -> activeGeomTemplate->queryInterface(IID) [0x005C45F0]
          * For global managers   -> (g_Manager != NULL) [0x00707150]
      - Returns the FIRST descriptor whose isActive() == true.
   b. If step (a) returned NULL and methodName starts with "get" (case-insensitive):
      - Strips "get", repeats lookupExact(className + "." + bareName).
      - Succeeds ONLY if matched descriptor is a Property with access mode 1 (R/W) or 3.
   c. If still NULL and methodName starts with "set" (case-insensitive):
      - Strips "set", repeats lookupExact(className + "." + bareName).
      - Succeeds ONLY if matched descriptor is a Property with access mode 1 (R/W) or 2.
   d. NEVER prepends "set" to a bare name -> proves one-way set-prefix equivalence!
3. If findMethod() returns NULL -> error "Unknown object or method!"
   (Notice: calling a real command on the WRONG active template type fails isActive()
    inside the multimap loop and therefore also reports "Unknown object or method!".)
4. Verify authorization flags [vtable+0x14] -> else "Unauthorised method!"
5. Verify property access mode [vtable+0x10] (read-only / write-only / max 1 arg for properties).
6. Verify minArgs [vtable+0x20] and maxArgs [vtable+0x24] -> else "Too few/many arguments".
7. If beginNoExecutionDepth == 0:
   - Parse string arguments [vtable+0x50] -> call invoke() [vtable+0x48] -> format return [vtable+0x4C].
   - If line had `-> v_target`, store return value into `v_target` (auto-creating if absent).
```

---

## 4. `EntryPoint` Geometry & 1:1 Meter World Scale (`BF1942.exe` Proof)

Disassembly of retail `BF1942.exe` confirms both the shape of `EntryPoint.setEntryRadius` and the engine's world unit scale:

- **Storage:** `ObjectTemplate.setEntryRadius <float>` writes the raw float directly to `EntryPointTemplate + 0x1e4` (`VA 0x0051b8f0`) with no hidden scale multiplier.
- **3D Sphere Check (Not a 2D Cylinder):** Interaction checks test the full 3D Euclidean distance from the soldier to the transformed `EntryPoint` world pivot (`Vec3::lengthSquared <= r²` at `VA 0x005462ff` and `Vec3::distance3D <= r` at `VA 0x00546485` / `0x005465b8`).
- **1.0 Engine Unit = 1.0 Meter:** StandardMesh (`.sm`) vertex coordinates, `ObjectTemplate.setPosition`, and `ObjectTemplate.setEntryRadius` all share the exact same **1.0 = 1 meter** metric scale (empirically verified against `Willy`, `Kubelwagen`, `Sherman`, `Spitfire`, and `B17` mesh bounding boxes).

---

## 5. StandardMesh (`.sm`) Collision Layers & BSP Dual-`materialID` Invariant

Each `.sm` collision block (`COL 0`, `COL 1`, ...) encodes **both** a triangle face table and an immediately following binary space partitioning (`sm_bsp`) acceleration tree:

- **Layer Roles:**
  - **`COL 0`** — Projectile / weapon hitmesh (high-detail armor zones mapped to `MaterialManager` IDs in `Game.rfa`).
  - **`COL 1`** — Physics / movement collision hull (simplified convex/low-poly hull for vehicle/soldier world collisions).
- **Dual-`materialID` Binary Layout:**
  1. `faces[numFaces]`: 8-byte face records storing `(v0: u16, v1: u16, v2: u16, materialID: u16)` (`materialID` at byte offset `+6`).
  2. `sm_bsp`: starts with `(totalFaceListCount: u32, numBspNodes: u32, bspNumFaces: u32)`, followed by `bspNumFaces × 32`-byte `faceNormals` records where each record stores `(nx, ny, nz, d, ...)` **and a mirrored `u32 materialID` at byte offset `+28`**, followed by recursive AABB `sm_bsp_node` tree nodes.
- **Safe Editing Rule:**
  - **Remapping `materialID`s in-place** does **not** require rebuilding the BSP tree, **provided BOTH `faces[i].materialID` (`u16`) and `bsp.faceNormals[i].materialID` (`u32` @ `+28`) are updated together**. Updating only `faces[]` leaves projectile raycasts reading the stale `materialID` from `sm_bsp.faceNormals[]`.
  - **Moving, adding, or deleting collision vertices/triangles** invalidates plane equations and AABB bounds and **requires rebuilding the BSP tree** (e.g., via `makeBsp.exe` or an equivalent BSP builder).
- **Damage & FX Resolution:** Material IDs resolve through `Game.rfa` (`Bf1942/Game/damage_system/*.con` and `MaterialManager.defineMaterial` / `setCell` / `setEffectTemplate`).

---

## 6. Command Provenance, Autocomplete Filtering & Validator Alignment

Because the official BF1942 MDT HTML docs (`MDTDOC/Confiles/`) contain several inaccuracies — including ~70 genuine BF1942 commands falsely tagged as Battlefield Vietnam-only (e.g. `Game.EnableFreeCamera`, `ObjectTemplate.torque`), broken/removed pre-release commands, and typos (e.g. `ObjectTemplate.setAmomBarPosX/Y`) — the toolkit enforces a strict **binary-first provenance rule**:

1. **`engine: true` Always Wins Over MDT Prose:**
   - Any command extracted from `BF1942_r.exe` / retail `BF1942.exe` constructors (`Scripts/tools/extract_engine_cmds.py`) carries `"engine": true` in `data/mdt-docs.json` and is **never** hidden from autocomplete, even if MDT prose mentions "Vietnam" or "obsolete".
2. **Hidden From Autocomplete (Still Documented on Hover with Warning Banner):**
   - Only entries where `doc.engine !== true` AND MDT marks them as:
     - **BFV-only:** `132` BFV-only properties, `10` BFV-only `ObjectTemplate` types (e.g. `ClusterProjectile`, `Hook`, `MusicPlayer`, `Turbulence`, `Winch`, `WireLink`), and the `MusicManager` class.
     - **Obsolete / Deprecated / Unimplemented / Typo:** MDT entries flagged `**OBSOLETE!**` / `**DEPRECATED!**` that are absent from both `BF1942.exe` and `BF1942_r.exe` (e.g. `ObjectTemplate.addDevFire`, `ObjectTemplate.setAmomBarPosX/Y`, `water.baseTex`).
   - Hovering any of these in an existing script still displays its documentation alongside an explicit warning banner so modders immediately understand why a legacy/copied line is broken.
3. **Validator Alignment (`Scripts/tools/bf42_tool.py`):**
   - Hidden commands are **actively flagged** when used in `.con` files:
     - BFV-only `ObjectTemplate` types → **`ERROR` (`BFV_ONLY_TYPE`)**.
     - Unregistered / BFV-only / typo properties and class methods → **`WARN` (`UNKNOWN_ENGINE_PROPERTY` / `UNKNOWN_CLASS_METHOD`)**.
     - Known pre-release Battlecraft lens-flare leftovers (`OBSOLETE_VANILLA_FLARE_PROPERTIES`, e.g. `setBackFlareCount`, `setVisibilityAngleDeg`, `setFlareSrcBlend`) that ship in vanilla maps → emitted as **`INFO` (`OBSOLETE_ENGINE_PROPERTY`)** to avoid noise.

---

## 11. Verified Diagnostic & CTD Matrix (`BF1942_r.exe` & Retail `BF1942-henk.exe`)

Every high-severity check in [`Scripts/tools/bf42_tool.py`](../../Scripts/tools/bf42_tool.py) was audited against decompiled engine code so severities reflect actual runtime consequences rather than folklore:

| Condition / Diagnostic | Verified Engine Function (`[EXE]`) | Actual Runtime Effect | Severity |
| :--- | :--- | :--- | :--- |
| **`RS_TEXTURE_PARENT_TRAVERSAL`** (`../` in `.rs` `texture`) | `FUN_0060207d` (`find_last_of('.')`, `BF1942_r.exe`) + `FUN_00624c40` / `FUN_006242b0` (`BF1942-henk.exe`) | **Two distinct live-verified behaviors (`[EXE]` + `[DBG]`):** (1) **With extension + empty-collapsing dir** (e.g. `texture/../foo.dds` or `a/b/../../foo.dds`): `find_last_of('.')` skips past `..`, `FUN_006242b0` collapses `dirname+'/'` to `""`, and `FUN_00624c40` calls `resize(0 - 1)` → **`resize(0xFFFFFFFF)` retail CTD (`ERROR`)**. (2) **Without extension** (e.g. `../texture/o_bunker_conc2_a`, `../../bf1942/levels/.../Sky`): `FUN_0060207d` runs `find_last_of('.')` across the whole path without stopping at `/`, truncating it to `"."` / `"../."` → **always fails to load (`defaultTexture`), no CTD (`WARN`)**. (3) **With extension + non-empty dir** (e.g. `Menu/Texture/../../bf1942/.../InGameMap.dds`, `../../bf1942/levels/.../Sky.dds`): survives both and resolves cleanly. | `ERROR` / `WARN` |
| **`SSC_COMMAND_BEFORE_PATCH`** (command before `newPatch`) | `FUN_00914a50` (`SoundScriptCommand.cpp`, `BF1942_r.exe`) / `FUN_007fe0d0` (`BF1942-henk.exe`) | **Real retail CTD:** logs `"Error: No patch created."` when `soundTemplate == NULL`, then immediately dereferences `*param_2` in the command `switch` (`load`, `stream`, `stereo`, `loop`, `volume`, `pan`, `minDistance`, `priority`, `beginEffect`, `endEffect`, `param`, `paramController`, `dopplerOff`, etc.). Note: lines inside `#beginMap ... #endMap` (`FUN_0090e688`) and `beginSkip ... endSkip` (`FUN_0090ce7b`) are preprocessed before command dispatch and are **not** patch commands. | `ERROR` |
| **`RS_UNBALANCED_BRACES`** (mismatched `{` / `}` in `.rs`) | `FUN_00750b72` → `FUN_007503a3` → `Catch_007048f6` (`ShaderParser.cpp` / `ShaderHandler.cpp`) | **No CTD:** throws C++ exception caught cleanly by `ShaderHandler`, **aborting the remainder of that `.rs` file** and falling back to solid color (`setDefaultShaderSolidColor`) for unparsed materials. | `ERROR` |
| **`BFV_ONLY_TYPE`** / unknown `ObjectTemplate` type | `FUN_005eaa8d` (`ObjectTemplateManager::create`), `FUN_006293cc` (`GeometryTemplate::create`) | **No CTD at parse time:** factory returns `NULL`, sets active cursor to `NULL`, silently drops all subsequent properties until next valid `.create`/`.active`. | `ERROR` |
| **`DUPLICATE_TEMPLATE_CREATE`** (cross-type conflict / same-layer) | `FUN_005eaa8d` (`ObjectTemplateManager::create`) | First-in-wins; duplicate `.create` sets active cursor to `NULL` and drops its block (`ERROR` on type conflict, `WARN` same-layer, `INFO` for `Init.con` pre-emption of `Objects.rfa`). | `ERROR` / `WARN` / `INFO` |
| **`UNRESOLVED_RUN`** (missing `run` / `include` target) | `Console::run` (`0x006246fa` `BF1942_r.exe` / `0x0059c4a5` `BF1942-henk.exe`) | **No CTD:** logs `"Couldn't open console script"` and continues, silently omitting everything defined in the missing script. | `ERROR` |
| **`MISSING_TEMPLATE`** (`Object.create`, `addTemplate`, `ObjectSpawner`, `setKit`) | `FUN_0068a717` (`ObjectTemplateAdm.cpp`), `FUN_005e082f` (`BundleTemplate.cpp`), `FUN_005bf6ab` (`ObjectSpawner.cpp`), `FUN_007f7efe` (`BotSpawner.cpp`) | **No CTD** on `Object.create`, `addTemplate`, or `ObjectSpawner` (all check `NULL` and skip; `addBundleChilds` logs debug error). Can assert/break Coop bots if all team kits are invalid (`!kitTemplates.empty()`), or crash if a hard-required engine template (`MultiPlayerFreeCamera`) is missing. | `ERROR` / `WARN` |
| **`SYNTAX_UNCLOSED_REM`** / **`SYNTAX_UNCLOSED_IF`** | `FUN_006256b0` (`Console.cpp`, per-script frame `param_1[0x23d]` offsets `+0x80`, `+0x88..+0x8e`) | **No CTD, no leak into caller:** `beginRemDepth` and `if` state live on the **per-script execution frame** and pop cleanly at EOF; only swallows trailing lines inside that file. | `WARN` |
| **`SYNTAX_UNEXPECTED_ENDREM`** / **`SYNTAX_UNEXPECTED_ENDIF`** | `0x0059DE73` / `0x0059E8AA` (`BF1942-henk.exe`) | **No CTD:** harmless no-op error message; parser continues on next line. | `INFO` |
| **`RS_INVALID_BLEND_MODE`** | `FUN_006486e2` (`BF1942_r.exe`) | **No CTD:** returns `param_1` unchanged (corrupting alpha blend state without throwing). | `WARN` |
| **`SSC_UNCLOSED_EFFECT`** | `FUN_0091ceae` (`SoundScriptTemplateEffect.cpp`) | **No CTD:** asserts `"no endEffect call to previous beginEffect."` in `BF1942_r.exe`, then overwrites/discards the unclosed effect pointer. | `WARN` |
| **`SSC_INVALID_TRIGGER`** / **`SSC_INVALID_EFFECT_DEST`** / **`SSC_INVALID_ENVELOPE`** | `FUN_009170cf` / `FUN_00917484` / `FUN_009175db` (`BF1942_r.exe`) | **No CTD in retail:** asserts `"Unknown ..."` in `BF1942_r.exe`, then calls the setter with default/unparsed enum. | `WARN` |
| **`SSC_INVALID_STOP`** | `FUN_00913c8b` (`BF1942_r.exe`) | **No CTD, no assert even in `BF1942_r.exe`:** silently skipped. | `WARN` |
| **`UNDEFINED_COL_MATERIAL`** | `FUN_00528623` (`MaterialManager::getMaterial`), `FUN_0052856d` (`getCell`) | **No CTD:** map lookup returns `NULL` (solid collision, 0 damage, no impact FX/sound). | `WARN` |

---

## 12. Related Knowledge

- For Battlecraft 1942 (`bc42.exe`) `.cfg`/`.lst` schemas, RFA creator-lock mechanics, and binary-verified editor bugs, see [`battlecraft-1942-internals.md`](battlecraft-1942-internals.md).

