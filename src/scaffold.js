"use strict";

const fs = require("fs");
const path = require("path");

const LEVEL_MARKERS = new Set([
    "heightmap.raw",
    "staticobjects.con",
    "conquest.con",
    "objectivemode.con",
    "coop.con",
    "materialmap.raw"
]);

const MOD_OBJECTS_SUBDIRS = new Set([
    "vehicles",
    "handweapons",
    "buildings",
    "effects",
    "soldiers",
    "items",
    "stationary_weapons"
]);

/**
 * Validate a BF1942 object/template name (used for both folder and template identifiers).
 */
function validateTemplateName(name) {
    if (!name || typeof name !== "string") {
        return "Name is required.";
    }
    const trimmed = name.trim();
    if (!trimmed) {
        return "Name cannot be empty.";
    }
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(trimmed)) {
        return "Use letters, digits, underscores, or hyphens (must start with a letter or underscore, no spaces).";
    }
    const upper = trimmed.toUpperCase();
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(upper)) {
        return `'${trimmed}' is a reserved Windows device name.`;
    }
    return null;
}

/**
 * Validate a BF1942 mod name (adds reserved base-mod guard over validateTemplateName).
 */
function validateModName(name) {
    const baseErr = validateTemplateName(name);
    if (baseErr) {
        return baseErr;
    }
    if (name.trim().toLowerCase() === "bf1942") {
        return "Cannot name a custom mod 'bf1942' (reserved for the vanilla base game).";
    }
    return null;
}

/**
 * Guard against auto-writing a new mod skeleton into Windows Program Files
 * or directly inside the vanilla Mods/bf1942 directory.
 */
function isProtectedInstallPath(dirPath) {
    if (!dirPath || typeof dirPath !== "string") {
        return null;
    }
    const norm = path.resolve(dirPath).replace(/\\/g, "/").toLowerCase();
    if (/^[a-z]:\/program files(?: \(x86\))?(?:\/|$)/i.test(norm)) {
        return "Avoid scaffolding directly inside Windows Program Files (UAC/write-protected). Choose a writable dev workspace folder instead.";
    }
    if (/(?:^|\/)mods\/bf1942(?:\/|$)/i.test(norm)) {
        return "Avoid scaffolding inside the vanilla Mods/bf1942 folder. Choose a dedicated dev workspace folder instead.";
    }
    return null;
}

/**
 * Case-insensitive entry lookup in a directory. Returns the actual entry name or null.
 */
function findEntryCI(dir, targetName) {
    if (!dir || !fs.existsSync(dir)) {
        return null;
    }
    const wanted = targetName.toLowerCase();
    try {
        const entries = fs.readdirSync(dir);
        for (const e of entries) {
            if (e.toLowerCase() === wanted) {
                return e;
            }
        }
    } catch (_err) {
        return null;
    }
    return null;
}

/**
 * Check if a directory looks like a BF1942 level root (contains Init.con + at least one level marker).
 */
function isLevelRootDir(dir) {
    const initEntry = findEntryCI(dir, "Init.con");
    if (!initEntry) {
        return false;
    }
    try {
        const entries = fs.readdirSync(dir);
        for (const e of entries) {
            if (LEVEL_MARKERS.has(e.toLowerCase())) {
                return true;
            }
        }
        const initSubdir = findEntryCI(dir, "Init");
        if (initSubdir) {
            const initSubPath = path.join(dir, initSubdir);
            if (fs.statSync(initSubPath).isDirectory() && findEntryCI(initSubPath, "Terrain.con")) {
                return true;
            }
        }
    } catch (_err) {
        return false;
    }
    return false;
}

/**
 * Check if a directory looks like a Mod's root Objects/ directory.
 */
function isModObjectsDir(dir) {
    if (path.basename(dir).toLowerCase() !== "objects") {
        return false;
    }
    try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const e of entries) {
            if (e.isDirectory() && MOD_OBJECTS_SUBDIRS.has(e.name.toLowerCase())) {
                return true;
            }
        }
    } catch (_err) {
        return false;
    }
    return false;
}

const STANDARD_NON_OBJECT_LEVEL_DIRS = new Set([
    "init",
    "sounds",
    "sound",
    "menu",
    "conquest",
    "coop",
    "ctf",
    "tdm",
    "objectivemode",
    "singleplayer",
    "ai",
    "gametypes"
]);

/**
 * Resolve a relative path under rootDir case-insensitively segment by segment.
 */
function resolvePathCI(rootDir, relPosix) {
    const parts = relPosix.split("/").filter(Boolean);
    let cur = rootDir;
    for (const part of parts) {
        const hit = findEntryCI(cur, part);
        cur = path.join(cur, hit || part);
    }
    return cur;
}

/**
 * Extract active (non-commented) `run` targets from a .con script.
 */
function extractInitRunTargets(text) {
    const targets = [];
    let inBlock = false;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (inBlock) {
            if (/^endrem\b/i.test(line)) inBlock = false;
            continue;
        }
        if (!line || /^rem\b/i.test(line)) continue;
        if (/^beginrem\b/i.test(line)) {
            inBlock = true;
            continue;
        }
        const m = /^run\s+("[^"]+"|\S+)/i.exec(line);
        if (m) {
            const target = m[1].replace(/^"|"$/g, "").replace(/\\/g, "/").replace(/^\/+/, "");
            if (target) {
                targets.push(target);
            }
        }
    }
    return targets;
}

/**
 * Infer whether an existing hub script uses community `<Name>/run` or DICE `<Name>/<Name>` loaders.
 */
function inferLoaderStyleFromHub(hubPath) {
    const hubBase = path.basename(hubPath).toLowerCase();
    if (fs.existsSync(hubPath)) {
        try {
            const runs = extractInitRunTargets(fs.readFileSync(hubPath, "utf8"));
            let runStyleCount = 0;
            let diceStyleCount = 0;
            for (const r of runs) {
                const noExt = r.replace(/\.con$/i, "");
                const segs = noExt.split("/").filter(Boolean);
                if (segs.length >= 2) {
                    const last = segs[segs.length - 1].toLowerCase();
                    const prev = segs[segs.length - 2].toLowerCase();
                    if (last === "run") runStyleCount++;
                    else if (last === prev) diceStyleCount++;
                }
            }
            if (runStyleCount > diceStyleCount) return "run";
            if (diceStyleCount > runStyleCount) return "dice";
        } catch (_err) {
            // Fall back to filename heuristic
        }
    }
    return hubBase === "run.con" ? "run" : "dice";
}

/**
 * Detect how a level's Init.con wires custom objects dynamically (instead of assuming only
 * `objects/objects` or `objects/run`). Supports custom hub names like `run objects/my_loader`
 * or `run custom_objects/loader`, and infers the `<Name>/<Name>.con` vs `<Name>/run.con` style.
 */
function inspectLevelWiring(levelRoot) {
    const initFileName = findEntryCI(levelRoot, "Init.con");
    const initPath = initFileName ? path.join(levelRoot, initFileName) : null;
    let initText = "";
    if (initPath) {
        try {
            initText = fs.readFileSync(initPath, "utf8");
        } catch (_err) {
            initText = "";
        }
    }

    const defaultObjectsDirName = findEntryCI(levelRoot, "Objects");
    let objectsDir = path.join(levelRoot, defaultObjectsDirName || "Objects");

    const runTargets = extractInitRunTargets(initText);
    let matchedTarget = null;

    // 1. Prefer any `run objects/<anything>` declared in Init.con
    for (const t of runTargets) {
        const segs = t.split("/").filter(Boolean);
        if (segs.length >= 2 && segs[0].toLowerCase() === "objects") {
            matchedTarget = t;
            break;
        }
    }

    // 2. Otherwise check any custom non-standard `run <customDir>/<hub>` pointing to an existing .con
    if (!matchedTarget) {
        for (const t of runTargets) {
            const segs = t.split("/").filter(Boolean);
            if (segs.length >= 2 && !STANDARD_NON_OBJECT_LEVEL_DIRS.has(segs[0].toLowerCase())) {
                const withExt = /\.con$/i.test(t) ? t : `${t}.con`;
                const candidate = resolvePathCI(levelRoot, withExt);
                if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
                    matchedTarget = t;
                    break;
                }
            }
        }
    }

    let hubPath;
    let initWired = false;
    let loaderStyle = "dice";

    if (matchedTarget) {
        const withExt = /\.con$/i.test(matchedTarget) ? matchedTarget : `${matchedTarget}.con`;
        hubPath = resolvePathCI(levelRoot, withExt);
        objectsDir = path.dirname(hubPath);
        initWired = true;
        loaderStyle = inferLoaderStyleFromHub(hubPath);
    } else {
        const existingRunHub = findEntryCI(objectsDir, "run.con");
        const existingObjHub = findEntryCI(objectsDir, "objects.con");
        const hubFileName = (existingRunHub && !existingObjHub)
            ? existingRunHub
            : (existingObjHub || "objects.con");
        hubPath = path.join(objectsDir, hubFileName);
        loaderStyle = inferLoaderStyleFromHub(hubPath);
    }

    return {
        objectsDir,
        loaderStyle,
        hubPath,
        hubExists: fs.existsSync(hubPath),
        initPath,
        initWired
    };
}

/**
 * Walk upward from an open file or folder path (up to 5 levels) to auto-detect
 * whether the user is inside a BF1942 Level, a Mod Objects tree, or a standalone folder.
 */
function detectBfContext(startPath) {
    if (!startPath) {
        return { kind: "standalone", currentDir: null };
    }
    let startDir = startPath;
    try {
        if (fs.existsSync(startPath) && fs.statSync(startPath).isFile()) {
            startDir = path.dirname(startPath);
        }
    } catch (_err) {
        startDir = path.dirname(startPath);
    }

    let modCandidate = null;
    let cur = startDir;
    for (let depth = 0; depth < 6 && cur; depth++) {
        if (isLevelRootDir(cur)) {
            const wiring = inspectLevelWiring(cur);
            return {
                kind: "level",
                rootDir: cur,
                levelName: path.basename(cur),
                currentDir: startDir,
                ...wiring
            };
        }
        if (!modCandidate && isModObjectsDir(cur)) {
            modCandidate = {
                kind: "mod",
                rootDir: path.dirname(cur),
                objectsDir: cur,
                currentDir: startDir
            };
        }
        const parent = path.dirname(cur);
        if (parent === cur) {
            break;
        }
        cur = parent;
    }

    if (modCandidate) {
        return modCandidate;
    }
    return { kind: "standalone", currentDir: startDir };
}

/**
 * Suggest the default parent directory where the new blueprint folder should be created.
 */
function resolveDefaultParentDir(context, blueprintKind, vehicleSubtype) {
    if (blueprintKind === "sound") {
        // Sound scripts belong in the open object's Sounds/ folder (or currentDir)
        if (context.currentDir) {
            if (path.basename(context.currentDir).toLowerCase() === "sounds") {
                return context.currentDir;
            }
            const existingSounds = findEntryCI(context.currentDir, "Sounds");
            if (existingSounds) {
                return path.join(context.currentDir, existingSounds);
            }
            return path.join(context.currentDir, "Sounds");
        }
        return null;
    }

    if (context.kind === "level") {
        return context.objectsDir;
    }

    if (context.kind === "mod" && context.objectsDir) {
        const subMap = {
            vehicle: vehicleSubtype === "air"
                ? path.join("Vehicles", "Air")
                : vehicleSubtype === "sea"
                    ? path.join("Vehicles", "Sea")
                    : path.join("Vehicles", "Land"),
            static: path.join("Buildings", "Common"),
            weapon: "HandWeapons",
            effect: "Effects"
        };
        const rel = subMap[blueprintKind];
        if (rel) {
            const candidate = path.join(context.objectsDir, rel);
            if (fs.existsSync(candidate)) {
                return candidate;
            }
        }
        return context.currentDir || context.objectsDir;
    }

    return context.currentDir || null;
}

// ---------------------------------------------------------------------------
// Verified Refractor 1 File Content Generators
// ---------------------------------------------------------------------------

function makeSscFiles(soundName, relPrefix) {
    const prefix = relPrefix ? `${relPrefix}/` : "";
    const rootContent = [
        "#templateLevel HIGH",
        "",
        `\t#include High/${soundName}.ssc`,
        "",
        "#templateLevel MEDIUM",
        "",
        `\t#include Mid/${soundName}.ssc`,
        "",
        "#templateLevel LOW",
        "",
        `\t#include Low/${soundName}.ssc`,
        ""
    ].join("\n");

    const makeTier = (tierLabel, minDist, maxDist, priority) => [
        "newPatch",
        "",
        `### ${soundName} (${tierLabel}) ###`,
        `load @ROOT/Sound/@RTD/${soundName}.wav`,
        "loop",
        `minDistance ${minDist}`,
        "relativePosition 0/0/0",
        `priority ${priority}`,
        "volume 1",
        "",
        "*** Distance Volume ***",
        "beginEffect",
        "\tcontrolDestination Volume",
        "\tcontrolSource Distance",
        "\tenvelope Ramp",
        `\tparam ${minDist}`,
        `\tparam ${maxDist}`,
        "\tparam 1",
        "\tparam -1",
        "endEffect",
        ""
    ].join("\n");

    return [
        { relPath: `${prefix}${soundName}.ssc`, content: rootContent },
        { relPath: `${prefix}High/${soundName}.ssc`, content: makeTier("High", 10, 120, 8) },
        { relPath: `${prefix}Mid/${soundName}.ssc`, content: makeTier("Mid", 8, 90, 6) },
        { relPath: `${prefix}Low/${soundName}.ssc`, content: makeTier("Low", 6, 60, 4) }
    ];
}

function makeVehicleFiles(name, subtype, addons) {
    const isOverride = subtype === "override";
    const files = [];

    const categoryMap = {
        land: "VCLand",
        tank: "VCLand",
        air: "VCAir",
        sea: "VCSea",
        override: "VCLand"
    };
    const engineTypeMap = {
        land: "c_ETCar",
        tank: "c_ETTank",
        air: "c_ETPlane",
        sea: "c_ETShip",
        override: "c_ETCar"
    };
    const vehicleCategory = categoryMap[subtype] || "VCLand";
    const engineType = engineTypeMap[subtype] || "c_ETCar";

    if (isOverride) {
        const objLines = [
            `rem *** Level Override for ${name} ***`,
            "rem Run this script AFTER Objects.rfa loads (e.g. from Conquest.con or cullRadius.con, not Init.con).",
            `ObjectTemplate.active ${name}`,
            "ObjectTemplate.hitpoints 120",
            "ObjectTemplate.maxhitpoints 120",
            ""
        ];
        files.push({ relPath: "Objects.con", content: objLines.join("\n") });
    } else {
        const mass = subtype === "tank" ? 15000 : subtype === "air" ? 2500 : subtype === "sea" ? 8000 : 1500;
        const hp = subtype === "tank" ? 150 : subtype === "sea" ? 200 : 100;

        const objLines = [
            `rem *** ${name} ***`,
            `ObjectTemplate.create PlayerControlObject ${name}`,
            `ObjectTemplate.setNetworkableInfo ${name}BodyInfo`,
            "ObjectTemplate.saveInSeparateFile 1",
            "ObjectTemplate.hasMobilePhysics 1",
            "ObjectTemplate.hasDynamicShadow 1",
            "ObjectTemplate.drag 1.2",
            `ObjectTemplate.mass ${mass}`,
            "ObjectTemplate.hasCollisionPhysics 1",
            "ObjectTemplate.hasResponsePhysics 1",
            "ObjectTemplate.hasArmor 1",
            `ObjectTemplate.hitpoints ${hp}`,
            `ObjectTemplate.maxhitpoints ${hp}`,
            "ObjectTemplate.material 45",
            "ObjectTemplate.criticalDamage 12",
            "ObjectTemplate.hpLostWhileCriticalDamage 1.5",
            "ObjectTemplate.explosionForceMod 10"
        ];
        if (addons.effects) {
            objLines.push(`ObjectTemplate.addArmorEffect 0 e_ScrapMetal_${name} 0/0/0`);
        }
        objLines.push(
            "rem -------------------------------------",
            `ObjectTemplate.addTemplate lod${name}`,
            "rem -------------------------------------",
            "ObjectTemplate.setSoldierExitLocation -1.5/0/0 0/0/0",
            `ObjectTemplate.setPrimaryAmmoBar ${addons.weapons ? "ABAmmoBar" : "ABNone"}`,
            `ObjectTemplate.setCrossHairType ${addons.weapons ? "CHTCrossHair" : "CHTNone"}`,
            `ObjectTemplate.setVehicleCategory ${vehicleCategory}`,
            "",
            `rem *** lod${name} ***`,
            `ObjectTemplate.create LodObject lod${name}`,
            "ObjectTemplate.hasMobilePhysics 1",
            "ObjectTemplate.hasCollisionPhysics 1",
            "ObjectTemplate.hasResponsePhysics 1",
            "rem -------------------------------------",
            `ObjectTemplate.addTemplate ${name}Complex`,
            `ObjectTemplate.addTemplate ${name}Simple`,
            `ObjectTemplate.addTemplate ${name}Wreck`,
            "rem -------------------------------------",
            `ObjectTemplate.lodSelector ${name}LodSelector`,
            "",
            `rem *** ${name}Complex ***`,
            `ObjectTemplate.create Bundle ${name}Complex`,
            `ObjectTemplate.geometry ${name}_Hull_M1`,
            "ObjectTemplate.hasMobilePhysics 1",
            "ObjectTemplate.hasCollisionPhysics 1",
            "ObjectTemplate.hasResponsePhysics 1",
            "rem -------------------------------------",
            `ObjectTemplate.addTemplate ${name}Camera`,
            "ObjectTemplate.setPosition 0/1.2/-0.3",
            `ObjectTemplate.addTemplate ${name}Seat`,
            "ObjectTemplate.setPosition 0/0.8/-0.3",
            `ObjectTemplate.addTemplate ${name}Entry`,
            "ObjectTemplate.setPosition 0/0.5/0",
            `ObjectTemplate.addTemplate ${name}Engine`,
            "ObjectTemplate.setPosition 0/0/0"
        );
        if (addons.weapons) {
            objLines.push(`ObjectTemplate.addTemplate ${name}Gun`);
            objLines.push("ObjectTemplate.setPosition 0/1.4/0.6");
        }
        if (subtype === "air") {
            objLines.push(`ObjectTemplate.addTemplate ${name}BodyWing`);
            objLines.push("ObjectTemplate.setPosition 0/0/0");
        }
        if (subtype === "sea") {
            objLines.push(`ObjectTemplate.addTemplate ${name}FloaterFront`);
            objLines.push("ObjectTemplate.setPosition 0/0/2.5");
            objLines.push(`ObjectTemplate.addTemplate ${name}FloaterRear`);
            objLines.push("ObjectTemplate.setPosition 0/0/-2.5");
        }
        objLines.push(
            "rem -------------------------------------",
            "",
            `rem *** ${name}Simple ***`,
            `ObjectTemplate.create SimpleObject ${name}Simple`,
            `ObjectTemplate.geometry ${name}_Hull_L1`,
            "",
            `rem *** ${name}Wreck ***`,
            `ObjectTemplate.create SimpleObject ${name}Wreck`,
            `ObjectTemplate.geometry ${name}_Wreck_M1`,
            "",
            `rem *** ${name}LodSelector ***`,
            `LodSelectorTemplate.create DistCompareSelector2 ${name}LodSelector`,
            "LodSelectorTemplate.hasDestroyedLod 1",
            "LodSelectorTemplate.addLodDistance 200",
            "",
            `rem *** ${name}Camera ***`,
            `ObjectTemplate.create Camera ${name}Camera`,
            "ObjectTemplate.setMinRotation -110/-40/0",
            "ObjectTemplate.setMaxRotation 110/10/0",
            "ObjectTemplate.setPivotPosition 0/0.25/0.3",
            "ObjectTemplate.setMaxSpeed 90/90/0",
            "ObjectTemplate.setAcceleration 5000/5000/0",
            "ObjectTemplate.setInputToYaw c_PIMouseLookX",
            "ObjectTemplate.setInputToPitch c_PIMouseLookY",
            "",
            `rem *** ${name}Seat ***`,
            `ObjectTemplate.create SeatObject ${name}Seat`,
            "ObjectTemplate.seatFlags c_SeatShowFullBodySoldier",
            "",
            `rem *** ${name}Entry ***`,
            `ObjectTemplate.create EntryPoint ${name}Entry`,
            "ObjectTemplate.setEntryRadius 2.5",
            ""
        );
        files.push({ relPath: "Objects.con", content: objLines.join("\n") });

        // Geometries.con
        const geomLines = [
            `GeometryTemplate.create StandardMesh ${name}_Hull_M1`,
            `GeometryTemplate.file ${name}_Hull_M1`,
            "GeometryTemplate.hasDynamicShadow 1",
            "GeometryTemplate.setLodDistance 0 0",
            "GeometryTemplate.setLodDistance 1 50",
            "GeometryTemplate.setLodDistance 2 120",
            "",
            `GeometryTemplate.create StandardMesh ${name}_Hull_L1`,
            `GeometryTemplate.file ${name}_Hull_L1`,
            "",
            `GeometryTemplate.create StandardMesh ${name}_Wreck_M1`,
            `GeometryTemplate.file ${name}_Wreck_M1`,
            ""
        ];
        if (subtype === "land" || subtype === "tank") {
            geomLines.push(
                `GeometryTemplate.create StandardMesh ${name}_Wheel_M1`,
                `GeometryTemplate.file ${name}_Wheel_M1`,
                "GeometryTemplate.hasDynamicShadow 1",
                ""
            );
        }
        files.push({ relPath: "Geometries.con", content: geomLines.join("\n") });

        // Physics.con
        const physLines = [
            `rem *** ${name}Engine ***`,
            `ObjectTemplate.create Engine ${name}Engine`,
            `ObjectTemplate.setNetworkableInfo ${name}EngineInfo`,
            "ObjectTemplate.setAttachToListener 1"
        ];
        if (addons.sounds) {
            physLines.push(`ObjectTemplate.loadSoundScript Sounds/${name}Engine.ssc`);
        }
        physLines.push(
            "ObjectTemplate.hasMobilePhysics 1",
            "ObjectTemplate.hasCollisionPhysics 1",
            "ObjectTemplate.hasResponsePhysics 1",
            "ObjectTemplate.setMinRotation 0/0/-5000",
            "ObjectTemplate.setMaxRotation 0/0/5000",
            "ObjectTemplate.setMaxSpeed 0/0/5000",
            "ObjectTemplate.setAcceleration 0/0/5000",
            "ObjectTemplate.setInputToRoll c_PIThrottle",
            "ObjectTemplate.setAutomaticReset 1",
            `ObjectTemplate.setEngineType ${engineType}`,
            "ObjectTemplate.setTorque 10",
            "ObjectTemplate.setDifferential 5",
            "ObjectTemplate.setNumberOfGears 5",
            "ObjectTemplate.setGearUp 0.95",
            "ObjectTemplate.setGearDown 0.4"
        );
        if (subtype === "land" || subtype === "tank") {
            physLines.push(
                "rem -------------------------------------",
                `ObjectTemplate.addTemplate ${name}SteeringFL`,
                "ObjectTemplate.setPosition -0.8/-0.4/1.3",
                `ObjectTemplate.addTemplate ${name}SteeringFR`,
                "ObjectTemplate.setPosition 0.8/-0.4/1.3",
                `ObjectTemplate.addTemplate ${name}WheelRL`,
                "ObjectTemplate.setPosition -0.8/-0.4/-1.3",
                `ObjectTemplate.addTemplate ${name}WheelRR`,
                "ObjectTemplate.setPosition 0.8/-0.4/-1.3",
                "rem -------------------------------------",
                "",
                `rem *** ${name}SteeringFL ***`,
                `ObjectTemplate.create RotationalBundle ${name}SteeringFL`,
                `ObjectTemplate.setNetworkableInfo ${name}SteeringInfo`,
                "ObjectTemplate.hasMobilePhysics 1",
                `ObjectTemplate.addTemplate ${name}WheelFL`,
                "ObjectTemplate.setMinRotation -30/0/0",
                "ObjectTemplate.setMaxRotation 30/0/0",
                "ObjectTemplate.setMaxSpeed 90/0/0",
                "ObjectTemplate.setAcceleration 90/0/0",
                "ObjectTemplate.setInputToYaw c_PIYaw",
                "ObjectTemplate.setAutomaticReset 1",
                "",
                `rem *** ${name}SteeringFR ***`,
                `ObjectTemplate.create RotationalBundle ${name}SteeringFR`,
                `ObjectTemplate.setNetworkableInfo ${name}SteeringInfo`,
                "ObjectTemplate.hasMobilePhysics 1",
                `ObjectTemplate.addTemplate ${name}WheelFR`,
                "ObjectTemplate.setMinRotation -30/0/0",
                "ObjectTemplate.setMaxRotation 30/0/0",
                "ObjectTemplate.setMaxSpeed 90/0/0",
                "ObjectTemplate.setAcceleration 90/0/0",
                "ObjectTemplate.setInputToYaw c_PIYaw",
                "ObjectTemplate.setAutomaticReset 1",
                "",
                `rem *** ${name}WheelFL ***`,
                `ObjectTemplate.create Spring ${name}WheelFL`,
                `ObjectTemplate.setNetworkableInfo ${name}SpringInfo`,
                `ObjectTemplate.geometry ${name}_Wheel_M1`,
                "ObjectTemplate.hasMobilePhysics 1",
                "ObjectTemplate.hasCollisionPhysics 1",
                "ObjectTemplate.hasResponsePhysics 1",
                "ObjectTemplate.Grip c_PGFRollGrip",
                "ObjectTemplate.setStrength 24",
                "ObjectTemplate.setDamping 12",
                "",
                `rem *** ${name}WheelFR ***`,
                `ObjectTemplate.create Spring ${name}WheelFR`,
                `ObjectTemplate.setNetworkableInfo ${name}SpringInfo`,
                `ObjectTemplate.geometry ${name}_Wheel_M1`,
                "ObjectTemplate.hasMobilePhysics 1",
                "ObjectTemplate.hasCollisionPhysics 1",
                "ObjectTemplate.hasResponsePhysics 1",
                "ObjectTemplate.Grip c_PGFRollGrip",
                "ObjectTemplate.setStrength 24",
                "ObjectTemplate.setDamping 12",
                "",
                `rem *** ${name}WheelRL ***`,
                `ObjectTemplate.create Spring ${name}WheelRL`,
                `ObjectTemplate.setNetworkableInfo ${name}SpringInfo`,
                `ObjectTemplate.geometry ${name}_Wheel_M1`,
                "ObjectTemplate.hasMobilePhysics 1",
                "ObjectTemplate.hasCollisionPhysics 1",
                "ObjectTemplate.hasResponsePhysics 1",
                "ObjectTemplate.Grip c_PGFEngineGrip",
                "ObjectTemplate.setStrength 24",
                "ObjectTemplate.setDamping 12",
                "",
                `rem *** ${name}WheelRR ***`,
                `ObjectTemplate.create Spring ${name}WheelRR`,
                `ObjectTemplate.setNetworkableInfo ${name}SpringInfo`,
                `ObjectTemplate.geometry ${name}_Wheel_M1`,
                "ObjectTemplate.hasMobilePhysics 1",
                "ObjectTemplate.hasCollisionPhysics 1",
                "ObjectTemplate.hasResponsePhysics 1",
                "ObjectTemplate.Grip c_PGFEngineGrip",
                "ObjectTemplate.setStrength 24",
                "ObjectTemplate.setDamping 12"
            );
        } else if (subtype === "air") {
            physLines.push(
                "",
                `rem *** ${name}BodyWing ***`,
                `ObjectTemplate.create Wing ${name}BodyWing`,
                "ObjectTemplate.setAutomaticReset 1",
                "ObjectTemplate.setPositionOffset 0/0/0",
                "ObjectTemplate.setWingLift 2.5",
                "ObjectTemplate.setFlapLift 0"
            );
        } else if (subtype === "sea") {
            physLines.push(
                "",
                `rem *** ${name}FloaterFront ***`,
                `ObjectTemplate.create FloatingBundle ${name}FloaterFront`,
                "ObjectTemplate.setHullHeight 1.5",
                "ObjectTemplate.setFloatMaxLift 6",
                "ObjectTemplate.setFloatMinLift 6",
                "ObjectTemplate.setSinkingSpeedMod 1",
                "",
                `rem *** ${name}FloaterRear ***`,
                `ObjectTemplate.create FloatingBundle ${name}FloaterRear`,
                "ObjectTemplate.setHullHeight 1.5",
                "ObjectTemplate.setFloatMaxLift 6",
                "ObjectTemplate.setFloatMinLift 6",
                "ObjectTemplate.setSinkingSpeedMod 1"
            );
        }
        physLines.push("");
        files.push({ relPath: "Physics.con", content: physLines.join("\n") });

        // Network.con
        const netLines = [
            `NetworkableInfo.createNewInfo ${name}BodyInfo`,
            "NetworkableInfo.setPredictionMode PMLinear",
            "",
            `NetworkableInfo.createNewInfo ${name}EngineInfo`,
            "NetworkableInfo.setPredictionMode PMLinear",
            ""
        ];
        if (subtype === "land" || subtype === "tank") {
            netLines.push(
                `NetworkableInfo.createNewInfo ${name}SteeringInfo`,
                "NetworkableInfo.setPredictionMode PMLinear",
                "",
                `NetworkableInfo.createNewInfo ${name}SpringInfo`,
                "NetworkableInfo.setPredictionMode PMLinear",
                ""
            );
        }
        if (addons.weapons) {
            netLines.push(
                `NetworkableInfo.createNewInfo ${name}GunInfo`,
                "NetworkableInfo.setPredictionMode PMLinear",
                ""
            );
        }
        files.push({ relPath: "Network.con", content: netLines.join("\n") });
    }

    if (addons.weapons) {
        const wpnLines = [
            `rem *** ${name}Gun ***`,
            `ObjectTemplate.create FireArms ${name}Gun`,
            `ObjectTemplate.setNetworkableInfo ${isOverride ? "TankFireArmInfo" : `${name}GunInfo`}`,
            `ObjectTemplate.projectileTemplate ${name}Projectile`,
            "ObjectTemplate.projectilePosition 0/0/0",
            "ObjectTemplate.magSize 50",
            "ObjectTemplate.numOfMag 4",
            "ObjectTemplate.velocity 250",
            "ObjectTemplate.autoReload 1",
            "ObjectTemplate.reloadtime 3",
            "ObjectTemplate.roundOfFire 6",
            "",
            `rem *** ${name}Projectile ***`,
            `ObjectTemplate.create Projectile ${name}Projectile`,
            "ObjectTemplate.createNotInGrid 1",
            "ObjectTemplate.geometry projectile_m1",
            "ObjectTemplate.hasMobilePhysics 1",
            "ObjectTemplate.hasCollisionPhysics 1",
            "ObjectTemplate.hasResponsePhysics 1",
            "ObjectTemplate.timeToLive CRD_NONE/5/0/0",
            "ObjectTemplate.damageType 1",
            "ObjectTemplate.material 236",
            "ObjectTemplate.material2 206",
            "ObjectTemplate.hasCollisionEffect 1",
            ""
        ];
        files.push({ relPath: "Weapons.con", content: wpnLines.join("\n") });
    }

    if (addons.effects) {
        files.push(...makeEffectFiles(`e_ScrapMetal_${name}`, false));
    }

    if (addons.sounds) {
        files.push(...makeSscFiles(`${name}Engine`, "Sounds"));
    }

    if (addons.ai) {
        files.push({
            relPath: "AI/Objects.con",
            content: [
                `rem *** AI Plugins for ${name} ***`,
                `aiTemplatePlugIn.create Mobile ${name}Mobile`,
                "aiTemplatePlugIn.vehicleNumber 0",
                "aiTemplatePlugIn.maxSpeed 25.0",
                "aiTemplatePlugIn.turnRadius 5.0",
                "aiTemplatePlugIn.coverSearchRadius 50.0",
                "",
                `aiTemplatePlugIn.create Physical ${name}Physical`,
                "aiTemplatePlugIn.setStrType LightArmour",
                "",
                `aiTemplatePlugIn.create Unit ${name}Unit`,
                "aiTemplatePlugIn.setStrategicStrength 0 1",
                "aiTemplatePlugIn.setStrategicStrength 1 0",
                "aiTemplatePlugIn.equipmentType 5",
                "",
                `aiTemplate.create ${name}AI`,
                "aiTemplate.addType ITUnit",
                "aiTemplate.addType ITMobile",
                `aiTemplate.addPlugIn ${name}Mobile`,
                `aiTemplate.addPlugIn ${name}Physical`,
                `aiTemplate.addPlugIn ${name}Unit`,
                ""
            ].join("\n")
        });
    }

    return files;
}

function makeStaticFiles(name, addons) {
    const files = [
        {
            relPath: "Objects.con",
            content: [
                `rem *** ${name} ***`,
                `ObjectTemplate.create SimpleObject ${name}`,
                `ObjectTemplate.geometry ${name}_M1`,
                "ObjectTemplate.hasCollisionPhysics 1",
                "ObjectTemplate.hasResponsePhysics 1",
                "ObjectTemplate.hasDynamicShadow 1",
                ""
            ].join("\n")
        },
        {
            relPath: "Geometries.con",
            content: [
                `GeometryTemplate.create StandardMesh ${name}_M1`,
                `GeometryTemplate.file ${name}_M1`,
                "GeometryTemplate.hasDynamicShadow 1",
                "GeometryTemplate.setLodDistance 0 0",
                "GeometryTemplate.setLodDistance 1 60",
                "GeometryTemplate.setLodDistance 2 150",
                ""
            ].join("\n")
        }
    ];
    if (addons.ai) {
        files.push({
            relPath: "AI/Objects.con",
            content: [
                `aiTemplatePlugIn.create Cover ${name}Cover`,
                "aiTemplatePlugIn.coverValue 2.0",
                "",
                `aiTemplate.create ${name}AI`,
                "aiTemplate.addType ITCover",
                `aiTemplate.addPlugIn ${name}Cover`,
                ""
            ].join("\n")
        });
    }
    return files;
}

function makeWeaponFiles(name, addons) {
    const objLines = [
        `rem *** ${name} ***`,
        `ObjectTemplate.create HandFireArms ${name}`,
        "ObjectTemplate.hasDynamicShadow 1",
        "ObjectTemplate.networkableInfo HandFireArmsInfo",
        "ObjectTemplate.itemIndex 3",
        `ObjectTemplate.geometry ${name}_M1`
    ];
    if (addons.sounds) {
        objLines.push(`ObjectTemplate.loadSoundScript Sounds/${name}.ssc`);
    }
    objLines.push(
        `ObjectTemplate.projectileTemplate ${name}Projectile`,
        "ObjectTemplate.projectilePosition 0/0/0",
        "ObjectTemplate.magSize 30",
        "ObjectTemplate.numOfMag 5",
        "ObjectTemplate.reloadtime 3",
        "ObjectTemplate.roundOfFire 8",
        "ObjectTemplate.velocity 400",
        "ObjectTemplate.setCrossHairType CHTCrossHair",
        "ObjectTemplate.setHasRecoilForce 1",
        "ObjectTemplate.setRecoilForceUp CRD_UNIFORM/0.3/0.5/0",
        "",
        `rem *** ${name}Projectile ***`,
        `ObjectTemplate.create Projectile ${name}Projectile`,
        "ObjectTemplate.createNotInGrid 1",
        "ObjectTemplate.geometry projectile_m1",
        "ObjectTemplate.hasMobilePhysics 1",
        "ObjectTemplate.hasCollisionPhysics 1",
        "ObjectTemplate.hasResponsePhysics 1",
        "ObjectTemplate.timeToLive CRD_NONE/3/0/0",
        "ObjectTemplate.damageType 1",
        "ObjectTemplate.material 236",
        "ObjectTemplate.material2 206",
        "ObjectTemplate.hasCollisionEffect 1",
        ""
    );

    const files = [
        { relPath: "Objects.con", content: objLines.join("\n") },
        {
            relPath: "Geometries.con",
            content: [
                `GeometryTemplate.create StandardMesh ${name}_M1`,
                `GeometryTemplate.file ${name}_M1`,
                "GeometryTemplate.hasDynamicShadow 1",
                ""
            ].join("\n")
        }
    ];
    if (addons.sounds) {
        files.push(...makeSscFiles(name, "Sounds"));
    }
    if (addons.ai) {
        files.push({
            relPath: "AI/Objects.con",
            content: [
                `aiTemplatePlugIn.create Armament ${name}Arms`,
                "aiTemplatePlugIn.setIsAntiAircraft 0",
                "",
                `aiTemplate.create ${name}AI`,
                `aiTemplate.addPlugIn ${name}Arms`,
                ""
            ].join("\n")
        });
    }
    return files;
}

function makeEffectFiles(name, includeSounds) {
    const baseName = name.replace(/^e_/i, "");
    const bundleName = /^e_/i.test(name) ? name : `e_${name}`;
    const emitterName = `Em_${baseName}`;
    const particleName = `Fx_${baseName}`;

    const lines = [
        `rem *** ${bundleName} ***`,
        `ObjectTemplate.create EffectBundle ${bundleName}`,
        "ObjectTemplate.saveInSeparateFile 1",
        "ObjectTemplate.timeToLive CRD_NONE/2/0/0"
    ];
    if (includeSounds) {
        lines.push(`ObjectTemplate.loadSoundScript Sounds/${baseName}.ssc`);
    }
    lines.push(
        "rem -------------------------------------",
        `ObjectTemplate.addTemplate ${emitterName}`,
        "ObjectTemplate.setPosition 0/0/0",
        "rem -------------------------------------",
        "",
        `rem *** ${emitterName} ***`,
        `ObjectTemplate.create Emitter ${emitterName}`,
        `ObjectTemplate.template ${particleName}`,
        "ObjectTemplate.looping 0",
        "ObjectTemplate.startAtCreation 1",
        "ObjectTemplate.addEmitterSpeed 1",
        "ObjectTemplate.emitterSpeedScale 1",
        "ObjectTemplate.lodDistance 400",
        "ObjectTemplate.timeToLive CRD_NONE/1/0/0",
        "ObjectTemplate.intensity CRD_NONE/15/0/0",
        "ObjectTemplate.positionalSpeedInUp CRD_UNIFORM/1/0/0",
        "ObjectTemplate.startRotation CRD_NONE/1/0/0",
        "",
        `rem *** ${particleName} ***`,
        `ObjectTemplate.create SpriteParticle ${particleName}`,
        "ObjectTemplate.timeToLive CRD_NONE/1/0/0",
        "ObjectTemplate.size CRD_NONE/0.5/0/0",
        "ObjectTemplate.gravityModifier CRD_NONE/0/0/0",
        "ObjectTemplate.sizeOverTime 0/0.2|100/1.5",
        "ObjectTemplate.texture e_smoke_I",
        "ObjectTemplate.initRotation CRD_UNIFORM/0/180/1",
        "ObjectTemplate.srcBlendMode BMSourceAlpha",
        "ObjectTemplate.destBlendMode BMInvSourceAlpha",
        "ObjectTemplate.rotationSpeed CRD_UNIFORM/0/40/1",
        "ObjectTemplate.colorRGBAOverTime 0/255/255/255/255|100/255/255/255/0",
        ""
    );

    const files = [{ relPath: "Effects.con", content: lines.join("\n") }];
    if (includeSounds) {
        files.push(...makeSscFiles(baseName, "Sounds"));
    }
    return files;
}

function makeStarterMapFiles(mapName) {
    const lvlPrefix = `bf1942/levels/${mapName}`;
    const envRcm = `${lvlPrefix}/Textures/ENVMAP_G_.rcm`;
    return [
        {
            relPath: `${lvlPrefix}/Init.con`,
            content: [
                `rem *** ${mapName} — Starter Level Init (Refractor 1) ***`,
                `ShaderManager.setTextureParam envmap ${envRcm}`,
                "renderer.vertexFogEnable 1",
                "renderer.fogColorVec 0.71/0.74/0.79",
                "renderer.globalLodPercent 1",
                "renderer.globalAmbientColor 0.14/0.12/0.13",
                "renderer.ambientColor 0.1/0.1/0.1",
                "renderer.diffuseColor 0.4/0.38/0.36",
                "renderer.specularColor 0.3/0.3/0.3",
                "textureManager.alternativePath Texture/Europe",
                "shadow.shadowColor 0.6",
                "Game.setViewDistance 500",
                "Game.spawnPlayers 1",
                "",
                "rem *** Teams & Kits ***",
                "game.setTeamSkin 1 GermanSoldier",
                "game.setKit 1 0 German_Scout",
                "game.setKit 1 1 German_Assault",
                "game.setKit 1 2 German_AT",
                "game.setKit 1 3 German_Medic",
                "game.setKit 1 4 German_Engineer",
                "",
                "game.setTeamSkin 2 USSoldier",
                "game.setKit 2 0 US_Scout",
                "game.setKit 2 1 US_Assault",
                "game.setKit 2 2 US_AT",
                "game.setKit 2 3 US_Medic",
                "game.setKit 2 4 US_Engineer",
                "",
                "rem *** Before-spawn camera ***",
                "game.setBeforeSpawnCameraPosition 512/120/512",
                "",
                "run Init/SkyAndSun",
                "run Init/Terrain",
                "run StaticObjects",
                "run Conquest",
                ""
            ].join("\n")
        },
        {
            relPath: `${lvlPrefix}/Init/SkyAndSun.con`,
            content: [
                `rem *** ${mapName} — Sky & Sun ***`,
                "GeometryTemplate.create StandardMesh SkyBox",
                "GeometryTemplate.file sky_elalamein_m1",
                ""
            ].join("\n")
        },
        {
            relPath: `${lvlPrefix}/Init/Terrain.con`,
            content: [
                `rem *** ${mapName} — Terrain Definition ***`,
                "GeometryTemplate.create PatchTerrain terrainGeometry",
                `GeometryTemplate.file ${lvlPrefix}/Heightmap.raw`,
                "GeometryTemplate.worldSize 1024",
                "GeometryTemplate.yScale 0.6",
                `GeometryTemplate.texBaseName ${lvlPrefix}/Textures/Tx`,
                "GeometryTemplate.texOffsetX 2",
                "GeometryTemplate.texOffsetY 2",
                "GeometryTemplate.detailTexName Texture/Detail",
                "GeometryTemplate.waterLevel 30",
                "GeometryTemplate.seaFloorLevel 0",
                "GeometryTemplate.waveHeight 0.5",
                ""
            ].join("\n")
        },
        {
            relPath: `${lvlPrefix}/StaticObjects.con`,
            content: [
                `rem *** ${mapName} — Static Objects ***`,
                "rem Add Object.create / Object.absolutePosition / Object.rotation entries below.",
                ""
            ].join("\n")
        },
        {
            relPath: `${lvlPrefix}/Conquest.con`,
            content: [
                `rem *** ${mapName} — Conquest Gamemode ***`,
                "game.setNumberOfTickets 1 200",
                "game.setNumberOfTickets 2 200",
                "game.setTicketLostPerMin 1 10",
                "game.setTicketLostPerMin 2 10",
                ""
            ].join("\n")
        },
        {
            relPath: `${lvlPrefix}/Menu/Init.con`,
            content: [
                `rem *** ${mapName} — Level Menu / Briefing ***`,
                "Game.setLocalized 0",
                `game.setAlliedSkirmish "${mapName} — Allied briefing."`,
                `game.setAxisSkirmish "${mapName} — Axis briefing."`,
                ""
            ].join("\n")
        },
        {
            relPath: envRcm,
            content: [
                "[CubeMap]",
                `PositiveX = ${lvlPrefix}/Textures/env_${mapName}_02.dds`,
                `NegativeX = ${lvlPrefix}/Textures/env_${mapName}_04.dds`,
                `PositiveY = ${lvlPrefix}/Textures/env_${mapName}_05.dds`,
                `NegativeY = ${lvlPrefix}/Textures/env_${mapName}_06.dds`,
                `PositiveZ = ${lvlPrefix}/Textures/env_${mapName}_01.dds`,
                `NegativeZ = ${lvlPrefix}/Textures/env_${mapName}_03.dds`,
                ""
            ].join("\n")
        }
    ];
}

/**
 * Generate a clean unpacked BF1942 Mod dev root (compatible with BF1942_r.exe unpacked iteration
 * and BF1942 Toolkit release .rfa packing).
 */
function makeModSkeletonFiles(modName, modOptions = {}) {
    const parentMod = String(modOptions.parentMod || "").trim();
    const version = String(modOptions.version || "0.1").trim() || "0.1";
    const description = String(modOptions.description || `${modName} for Battlefield 1942`).trim();
    const starterMap = String(modOptions.starterMap || "").trim();

    const initLines = [
        `rem *** ${modName} — Battlefield 1942 Mod Configuration ***`,
        `game.CustomGameName ${modName}`,
        `game.addModPath Mods/${modName}/`
    ];
    if (parentMod && parentMod.toLowerCase() !== "bf1942" && parentMod.toLowerCase() !== modName.toLowerCase()) {
        initLines.push(`game.addModPath Mods/${parentMod}/`);
    }
    initLines.push(
        "game.addModPath Mods/bf1942/",
        "",
        `game.setCustomGameVersion ${version}`,
        'game.setCustomGameUrl "http://example.invalid"',
        `game.setCustomGameInfo "${description.replace(/"/g, "'")}"`,
        ""
    );

    const files = [
        {
            relPath: `Mods/${modName}/Init.con`,
            content: initLines.join("\n")
        },
        {
            relPath: "README.md",
            content: [
                `# ${modName} (Battlefield 1942 Mod Dev Workspace)`,
                "",
                "This workspace uses the canonical unpacked **Refractor 1 (`BF1942_r.exe`)** dev layout:",
                "",
                "- `Mods/" + modName + "/Init.con` — Mod manifest & search-path cascade (`Mods/bf1942/` lowercase for Linux dedicated server compatibility).",
                "- `Mods/" + modName + "/Archives/` — Release `.rfa` output target (keep loose dev folders out of `Archives/`).",
                "- `objects/` — Auto-discovered vehicle, weapon, building, and effect scripts (`Geometries.con`, `Objects.con`, `Physics.con`, `Weapons.con`, `Network.con`, `Effects.con`).",
                "- `bf1942/game/` — Optional `Game.rfa` overrides (`damage_system/`, `materialManagerDefine.con`, etc.).",
                "- `bf1942/levels/` — Unpacked custom levels (packed with VFS prefix `bf1942/levels/<MapName>/`).",
                "- `animations/`, `standardmesh/`, `texture/`, `sound/`, `menu/` — Unpacked asset trees.",
                "",
                "## Next Steps in VS Code",
                "1. Open this folder in VS Code — BF1942 Toolkit automatically detects it as an **Unpacked Mod Root**.",
                "2. Run **`BF1942: New...`** to scaffold vehicles, weapons, buildings, effects, or `.ssc` sound sets.",
                "3. Run **`BF1942: Validate Entire Mod`** to check templates, meshes, sounds, and shaders against vanilla `bf1942`.",
                "4. Use **`BF1942: Pack Current Level (.rfa)`** or **`BF1942: Pack Mod (Full Release)`** when ready to test in retail `BF1942.exe`.",
                ""
            ].join("\n")
        }
    ];

    const dirs = [
        `Mods/${modName}/Archives`,
        `Mods/${modName}/Music`,
        `Mods/${modName}/Settings`,
        "objects",
        "bf1942/game",
        "bf1942/levels",
        "animations",
        "standardmesh",
        "texture",
        "sound",
        "menu"
    ];

    if (starterMap) {
        files.push(...makeStarterMapFiles(starterMap));
        dirs.push(`bf1942/levels/${starterMap}/Textures`);
    }

    return { files, dirs };
}

/**
 * Build a complete scaffold plan (pure function — writes nothing to disk).
 */
function buildScaffoldPlan(options) {
    const {
        blueprintKind,       // "mod" | "vehicle" | "static" | "weapon" | "effect" | "sound"
        name,
        parentDir,
        vehicleSubtype = "land", // "land" | "tank" | "air" | "sea" | "override"
        addons = {},         // { weapons, sounds, effects, ai }
        modOptions = {},     // { parentMod, version, description, starterMap }
        levelEmbedded = false,
        loaderStyle = "dice", // "dice" (<Name>/<Name>.con) | "run" (<Name>/run.con)
        hubPath = null,
        initWired = true
    } = options;

    const cleanName = name.trim();
    const warnings = [];
    let targetDir;
    let files;
    let dirs = [];
    let primaryRelPath;

    if (blueprintKind === "mod") {
        targetDir = path.join(parentDir, cleanName);
        const modBuilt = makeModSkeletonFiles(cleanName, modOptions);
        files = modBuilt.files;
        dirs = modBuilt.dirs;
        primaryRelPath = `Mods/${cleanName}/Init.con`;
        const protWarn = isProtectedInstallPath(targetDir);
        if (protWarn) {
            warnings.push(protWarn);
        }
        return {
            targetDir,
            primaryFile: path.join(targetDir, primaryRelPath),
            files,
            dirs,
            hubUpdate: null,
            warnings
        };
    }

    if (blueprintKind === "sound") {
        // Sound script sets create <Name>.ssc + High/Mid/Low directly inside parentDir
        targetDir = parentDir;
        files = makeSscFiles(cleanName, "");
        primaryRelPath = `${cleanName}.ssc`;
        return { targetDir, primaryFile: path.join(targetDir, primaryRelPath), files, dirs, hubUpdate: null, warnings };
    }

    targetDir = path.join(parentDir, cleanName);
    if (blueprintKind === "vehicle") {
        files = makeVehicleFiles(cleanName, vehicleSubtype, addons);
        primaryRelPath = "Objects.con";
    } else if (blueprintKind === "static") {
        files = makeStaticFiles(cleanName, addons);
        primaryRelPath = "Objects.con";
    } else if (blueprintKind === "weapon") {
        files = makeWeaponFiles(cleanName, addons);
        primaryRelPath = "Objects.con";
    } else if (blueprintKind === "effect") {
        files = makeEffectFiles(cleanName, Boolean(addons.sounds));
        primaryRelPath = "Effects.con";
    } else {
        throw new Error(`Unknown blueprint kind: ${blueprintKind}`);
    }

    let hubUpdate = null;
    if (levelEmbedded) {
        // Determine top-level .con scripts to invoke from the object loader script
        const rootCons = files
            .map((f) => f.relPath)
            .filter((rp) => !rp.includes("/") && rp.toLowerCase().endsWith(".con"))
            .map((rp) => rp.replace(/\.con$/i, ""));

        const loaderStem = loaderStyle === "run" ? "run" : cleanName;
        const loaderFileName = `${loaderStem}.con`;
        const loaderContent = rootCons.map((stem) => `run ${stem}`).join("\n") + "\n";
        files.unshift({ relPath: loaderFileName, content: loaderContent });

        if (hubPath) {
            const hubDir = path.dirname(hubPath);
            const relFromHub = path.relative(hubDir, path.join(targetDir, loaderStem)).replace(/\\/g, "/");
            if (!relFromHub.startsWith("..")) {
                hubUpdate = {
                    filePath: hubPath,
                    lineToAdd: `run ${relFromHub}`,
                    exists: fs.existsSync(hubPath)
                };
            }
        }
        if (!initWired) {
            const expectedInitCall = loaderStyle === "run" ? "run objects/run" : "run objects/objects";
            warnings.push(`Init.con does not call '${expectedInitCall}' yet — add it to Init.con so BF1942 loads this object.`);
        }
    }

    return {
        targetDir,
        primaryFile: path.join(targetDir, primaryRelPath),
        files,
        dirs,
        hubUpdate,
        warnings
    };
}

/**
 * Safely execute a scaffold plan on disk. Never overwrites existing files.
 */
function applyScaffoldPlan(plan, { wireHub = false } = {}) {
    const conflicts = [];
    for (const f of plan.files) {
        const dest = path.join(plan.targetDir, f.relPath);
        if (fs.existsSync(dest)) {
            conflicts.push(dest);
        }
    }
    if (conflicts.length > 0) {
        return { ok: false, conflicts, createdFiles: [], createdDirs: [], hubUpdated: false };
    }

    const createdDirs = [];
    for (const relDir of (plan.dirs || [])) {
        const destDir = path.join(plan.targetDir, relDir);
        if (!fs.existsSync(destDir)) {
            fs.mkdirSync(destDir, { recursive: true });
            createdDirs.push(destDir);
        }
    }

    const createdFiles = [];
    for (const f of plan.files) {
        const dest = path.join(plan.targetDir, f.relPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, f.content, "utf8");
        createdFiles.push(dest);
    }

    let hubUpdated = false;
    if (wireHub && plan.hubUpdate) {
        const { filePath, lineToAdd } = plan.hubUpdate;
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        if (fs.existsSync(filePath)) {
            const existing = fs.readFileSync(filePath, "utf8");
            const escaped = lineToAdd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const alreadyRe = new RegExp(`^\\s*${escaped}(?:\\.con)?\\s*$`, "im");
            if (!alreadyRe.test(existing)) {
                const sep = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
                fs.writeFileSync(filePath, `${existing}${sep}${lineToAdd}\n`, "utf8");
                hubUpdated = true;
            }
        } else {
            fs.writeFileSync(filePath, `${lineToAdd}\n`, "utf8");
            hubUpdated = true;
        }
    }

    return { ok: true, conflicts: [], createdFiles, createdDirs, hubUpdated };
}

module.exports = {
    validateTemplateName,
    validateModName,
    isProtectedInstallPath,
    detectBfContext,
    resolveDefaultParentDir,
    buildScaffoldPlan,
    applyScaffoldPlan
};
