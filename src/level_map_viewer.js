"use strict";

const crypto = require("crypto");
const path = require("path");
const { encodePng, decodeImageToPng } = require("./asset_decoder");

const KNOWN_GAMEMODE_DIRS = [
    "Conquest",
    "CTF",
    "TDM",
    "Coop",
    "SinglePlayer",
    "ObjectiveMode"
];

// High-contrast, colorblind-friendly palette for BF1942 Materialmap IDs (0..15 + fallback hash)
const MATERIAL_PALETTE = [
    [64, 64, 72],     // 0: default/generic
    [36, 132, 224],   // 1: water
    [226, 200, 118],  // 2: sand / beach
    [82, 168, 76],    // 3: grass / meadow
    [136, 102, 68],   // 4: dirt / soil
    [164, 148, 122],  // 5: gravel / dry earth
    [112, 74, 44],    // 6: mud
    [134, 138, 148],  // 7: rock / cliff
    [228, 236, 246],  // 8: snow / ice
    [176, 124, 72],   // 9: wood / bridge
    [192, 96, 80],    // 10: brick / masonry
    [168, 172, 180],  // 11: concrete
    [98, 118, 142],   // 12: metal
    [198, 152, 64],   // 13: dry grass / wheat
    [68, 116, 62],    // 14: forest / bush
    [54, 58, 66]      // 15: paved road / asphalt
];

function getMaterialRgb(matId) {
    const id = Math.max(0, Math.min(255, Number(matId) || 0));
    if (id < MATERIAL_PALETTE.length) return MATERIAL_PALETTE[id];
    // Deterministic HSL-like spread for custom mod material IDs >= 16
    const h = (id * 137.508) % 360;
    const s = 0.62;
    const l = 0.54;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0; let g = 0; let b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return [
        Math.round((r + m) * 255),
        Math.round((g + m) * 255),
        Math.round((b + m) * 255)
    ];
}

function rgbToHex(rgb) {
    return "#" + rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("");
}

function escapeHtml(s) {
    return String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function parseVec3Token(tok) {
    if (!tok) return null;
    const parts = String(tok).trim().split("/");
    if (parts.length !== 3) return null;
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    const z = Number(parts[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return [x, y, z];
}

/**
 * Parse Init/Terrain.con parameters (worldSize, yScale, waterLevel, materialSize, seaFloorLevel, lodDistance).
 */
function parseTerrainCon(text) {
    const out = {
        worldSize: 2048,
        yScale: 0.6,
        waterLevel: 0,
        seaFloorLevel: 0,
        materialSize: 512,
        lodDistance: 0,
        texBaseName: "",
        heightmapRef: "",
        materialmapRef: ""
    };
    if (!text || typeof text !== "string") return out;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || /^rem\b/i.test(line)) continue;
        let m;
        if ((m = /^(?:GeometryTemplate|Console)\.worldSize\s+([-\d.]+)/i.exec(line))) {
            const v = Number(m[1]);
            if (Number.isFinite(v) && v > 0) out.worldSize = v;
        } else if ((m = /^GeometryTemplate\.yScale\s+([-\d.]+)/i.exec(line))) {
            const v = Number(m[1]);
            if (Number.isFinite(v) && v > 0) out.yScale = v;
        } else if ((m = /^GeometryTemplate\.waterLevel\s+([-\d.]+)/i.exec(line))) {
            const v = Number(m[1]);
            if (Number.isFinite(v)) out.waterLevel = v;
        } else if ((m = /^GeometryTemplate\.seaFloorLevel\s+([-\d.]+)/i.exec(line))) {
            const v = Number(m[1]);
            if (Number.isFinite(v)) out.seaFloorLevel = v;
        } else if ((m = /^GeometryTemplate\.materialSize\s+(\d+)/i.exec(line))) {
            const v = parseInt(m[1], 10);
            if (Number.isFinite(v) && v > 0) out.materialSize = v;
        } else if ((m = /^GeometryTemplate\.lodDistance\s+([-\d.]+)/i.exec(line))) {
            const v = Number(m[1]);
            if (Number.isFinite(v)) out.lodDistance = v;
        } else if ((m = /^GeometryTemplate\.texBaseName\s+(\S+)/i.exec(line))) {
            out.texBaseName = m[1];
        } else if ((m = /^GeometryTemplate\.file\s+(\S+)/i.exec(line))) {
            out.heightmapRef = m[1];
        } else if ((m = /^GeometryTemplate\.materialMap\s+(\S+)/i.exec(line))) {
            out.materialmapRef = m[1];
        }
    }
    return out;
}

/**
 * Parse Init.con level metadata: active combat area, view distance, teams, kits, assaultTeam, before-spawn cameras.
 */
function parseLevelInitMeta(text) {
    const out = {
        combatArea: null,
        viewDistance: null,
        assaultTeam: null,
        envmap: "",
        teams: {
            1: { skin: "", kits: [], cameraPos: null, cameraRot: null },
            2: { skin: "", kits: [], cameraPos: null, cameraRot: null }
        },
        runs: []
    };
    if (!text || typeof text !== "string") return out;
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || /^rem\b/i.test(line)) continue;
        let m;
        if ((m = /^game\.setActiveCombatArea\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/i.exec(line))) {
            const x = Number(m[1]); const z = Number(m[2]); const w = Number(m[3]); const h = Number(m[4]);
            if ([x, z, w, h].every(Number.isFinite)) {
                out.combatArea = { x, z, w, h };
            }
        } else if ((m = /^game\.setViewDistance\s+([-\d.]+)/i.exec(line))) {
            const v = Number(m[1]);
            if (Number.isFinite(v)) out.viewDistance = v;
        } else if ((m = /^game\.assaultTeam\s+(\d+)/i.exec(line))) {
            out.assaultTeam = parseInt(m[1], 10);
        } else if ((m = /^ShaderManager\.setTextureParam\s+envmap\s+(\S+)/i.exec(line))) {
            out.envmap = m[1];
        } else if ((m = /^game\.setTeamSkin\s+([12])\s+(\S+)/i.exec(line))) {
            out.teams[m[1]].skin = m[2];
        } else if ((m = /^game\.setKit\s+([12])\s+(\d+)\s+(\S+)/i.exec(line))) {
            out.teams[m[1]].kits.push({ slot: parseInt(m[2], 10), name: m[3] });
        } else if ((m = /^game\.setBeforeSpawnCameraPosition\s+([12])\s+(\S+)/i.exec(line))) {
            const v = parseVec3Token(m[2]);
            if (v) out.teams[m[1]].cameraPos = v;
        } else if ((m = /^game\.setBeforeSpawnCameraRotation\s+([12])\s+(\S+)/i.exec(line))) {
            const v = parseVec3Token(m[2]);
            if (v) out.teams[m[1]].cameraRot = v;
        } else if ((m = /^run\s+(\S+)/i.exec(line))) {
            out.runs.push(m[1]);
        }
    }
    out.teams[1].kits.sort((a, b) => a.slot - b.slot);
    out.teams[2].kits.sort((a, b) => a.slot - b.slot);
    return out;
}

/**
 * Parse Object.create placement blocks (ControlPoints.con, ObjectSpawns.con, SoldierSpawns.con, StaticObjects.con).
 */
function parseObjectPlacements(text, fileLoc = null) {
    const items = [];
    if (!text || typeof text !== "string") return items;
    const lines = text.split(/\r?\n/);
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || /^rem\b/i.test(line)) continue;
        let m;
        if ((m = /^Object\.create\s+(\S+)/i.exec(line))) {
            if (cur && cur.pos) items.push(cur);
            cur = {
                template: m[1],
                line: i + 1,
                pos: null,
                rot: [0, 0, 0],
                team: null,
                fileLoc
            };
        } else if (cur && (m = /^Object\.absolutePosition\s+(\S+)/i.exec(line))) {
            const v = parseVec3Token(m[1]);
            if (v) cur.pos = v;
        } else if (cur && (m = /^Object\.rotation\s+(\S+)/i.exec(line))) {
            const v = parseVec3Token(m[1]);
            if (v) cur.rot = v;
        } else if (cur && (m = /^Object\.(?:set)?team\s+(\d+)/i.exec(line))) {
            cur.team = parseInt(m[1], 10);
        }
    }
    if (cur && cur.pos) items.push(cur);
    return items;
}

/**
 * Parse ControlPointTemplates.con, ObjectSpawnTemplates.con, and SoldierSpawnTemplates.con
 * into structured template metadata maps keyed by lowercased template name.
 */
function parseGamemodeTemplates(cpTplText, objTplText, soldierTplText) {
    const cpTpls = new Map();
    const objTpls = new Map();
    const soldierTpls = new Map();

    const scan = (text, onLine) => {
        if (!text || typeof text !== "string") return;
        let curName = "";
        let curRec = null;
        for (const rawLine of text.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || /^rem\b/i.test(line)) continue;
            const mCreate = /^ObjectTemplate\.(?:create\s+\S+|active)\s+(\S+)/i.exec(line);
            if (mCreate) {
                curName = mCreate[1];
                curRec = onLine("__start__", curName, null);
                continue;
            }
            if (curRec) onLine("prop", line, curRec);
        }
    };

    scan(cpTplText, (ev, arg, rec) => {
        if (ev === "__start__") {
            const k = arg.toLowerCase();
            if (!cpTpls.has(k)) {
                cpTpls.set(k, {
                    name: arg,
                    displayName: arg,
                    radius: 15,
                    team: 0,
                    spawnGroupId: null,
                    secondSpawnGroupId: null,
                    objectSpawnerId: null,
                    areaValue: 0,
                    unableToChangeTeam: false
                });
            }
            return cpTpls.get(k);
        }
        let m;
        if ((m = /^ObjectTemplate\.setControlPointName\s+(.+)$/i.exec(arg))) rec.displayName = m[1].trim().replace(/^["']|["']$/g, "");
        else if ((m = /^ObjectTemplate\.(?:set)?radius\s+([-\d.]+)/i.exec(arg))) rec.radius = Number(m[1]) || 15;
        else if ((m = /^ObjectTemplate\.(?:set)?team\s+(\d+)/i.exec(arg))) rec.team = parseInt(m[1], 10);
        else if ((m = /^ObjectTemplate\.(?:set)?spawnGroupId\s+(\d+)/i.exec(arg))) rec.spawnGroupId = parseInt(m[1], 10);
        else if ((m = /^ObjectTemplate\.(?:set)?secondSpawnGroupId\s+(\d+)/i.exec(arg))) rec.secondSpawnGroupId = parseInt(m[1], 10);
        else if ((m = /^ObjectTemplate\.(?:set)?objectSpawnerId\s+(\d+)/i.exec(arg))) rec.objectSpawnerId = parseInt(m[1], 10);
        else if ((m = /^ObjectTemplate\.(?:set)?areaValue\s+([-\d.]+)/i.exec(arg))) rec.areaValue = Number(m[1]) || 0;
        else if ((m = /^ObjectTemplate\.unableToChangeTeam\s+(\d+)/i.exec(arg))) rec.unableToChangeTeam = m[1] !== "0";
        return rec;
    });

    scan(objTplText, (ev, arg, rec) => {
        if (ev === "__start__") {
            const k = arg.toLowerCase();
            if (!objTpls.has(k)) {
                objTpls.set(k, {
                    name: arg,
                    team1Template: "",
                    team2Template: "",
                    minSpawnDelay: null,
                    maxSpawnDelay: null,
                    maxNrOfObjectSpawned: null
                });
            }
            return objTpls.get(k);
        }
        let m;
        if ((m = /^ObjectTemplate\.setObjectTemplate\s+1\s+(\S+)/i.exec(arg))) rec.team1Template = m[1];
        else if ((m = /^ObjectTemplate\.setObjectTemplate\s+2\s+(\S+)/i.exec(arg))) rec.team2Template = m[1];
        else if ((m = /^ObjectTemplate\.minSpawnDelay\s+([-\d.]+)/i.exec(arg))) rec.minSpawnDelay = Number(m[1]);
        else if ((m = /^ObjectTemplate\.maxSpawnDelay\s+([-\d.]+)/i.exec(arg))) rec.maxSpawnDelay = Number(m[1]);
        else if ((m = /^ObjectTemplate\.maxNrOfObjectSpawned\s+(\d+)/i.exec(arg))) rec.maxNrOfObjectSpawned = parseInt(m[1], 10);
        return rec;
    });

    scan(soldierTplText, (ev, arg, rec) => {
        if (ev === "__start__") {
            const k = arg.toLowerCase();
            if (!soldierTpls.has(k)) {
                soldierTpls.set(k, { name: arg, spawnId: null, group: null });
            }
            return soldierTpls.get(k);
        }
        let m;
        if ((m = /^ObjectTemplate\.setSpawnId\s+(\d+)/i.exec(arg))) rec.spawnId = parseInt(m[1], 10);
        else if ((m = /^ObjectTemplate\.setGroup\s+(\d+)/i.exec(arg))) rec.group = parseInt(m[1], 10);
        return rec;
    });

    return { cpTpls, objTpls, soldierTpls };
}

/**
 * Assemble a complete gamemode dataset (control points, vehicle/object spawners, soldier spawns)
 * from the parsed placement and template files.
 */
function buildGamemodeData(modeName, files = {}) {
    const { cpTpls, objTpls, soldierTpls } = parseGamemodeTemplates(
        files.cpTplText,
        files.objTplText,
        files.soldierTplText
    );
    const groupTeamMap = new Map();
    const controlPoints = parseObjectPlacements(files.cpText, files.cpLoc || null).map((p) => {
        const tpl = cpTpls.get(p.template.toLowerCase()) || {};
        const team = (typeof p.team === "number") ? p.team : (typeof tpl.team === "number" ? tpl.team : 0);
        if (tpl.spawnGroupId != null) groupTeamMap.set(tpl.spawnGroupId, team);
        if (tpl.secondSpawnGroupId != null) groupTeamMap.set(tpl.secondSpawnGroupId, team);
        return {
            name: p.template,
            displayName: tpl.displayName || p.template,
            x: p.pos[0],
            y: p.pos[1],
            z: p.pos[2],
            radius: tpl.radius || 15,
            team,
            spawnGroupId: tpl.spawnGroupId ?? null,
            areaValue: tpl.areaValue || 0,
            unableToChangeTeam: Boolean(tpl.unableToChangeTeam),
            line: p.line,
            fileLoc: p.fileLoc
        };
    });

    const objectSpawners = parseObjectPlacements(files.objText, files.objLoc || null).map((p) => {
        const tpl = objTpls.get(p.template.toLowerCase()) || {};
        const team = (typeof p.team === "number")
            ? p.team
            : (tpl.team1Template && !tpl.team2Template ? 1 : (!tpl.team1Template && tpl.team2Template ? 2 : 0));
        return {
            name: p.template,
            x: p.pos[0],
            y: p.pos[1],
            z: p.pos[2],
            yaw: p.rot ? p.rot[0] : 0,
            team,
            team1Template: tpl.team1Template || "",
            team2Template: tpl.team2Template || "",
            minDelay: tpl.minSpawnDelay ?? null,
            maxDelay: tpl.maxSpawnDelay ?? null,
            line: p.line,
            fileLoc: p.fileLoc
        };
    });

    const soldierSpawns = parseObjectPlacements(files.soldierText, files.soldierLoc || null).map((p) => {
        const tpl = soldierTpls.get(p.template.toLowerCase()) || {};
        const group = tpl.group ?? null;
        const team = (typeof p.team === "number")
            ? p.team
            : (group != null && groupTeamMap.has(group) ? groupTeamMap.get(group) : 0);
        return {
            name: p.template,
            x: p.pos[0],
            y: p.pos[1],
            z: p.pos[2],
            yaw: p.rot ? p.rot[0] : 0,
            group,
            team,
            line: p.line,
            fileLoc: p.fileLoc
        };
    });

    return {
        mode: modeName,
        controlPoints,
        objectSpawners,
        soldierSpawns
    };
}

/**
 * Decode a BF1942 Heightmap.raw (16-bit unsigned LE, row 0 = South / Z = 0) into:
 * - North-Up In-Game Orientation shaded relief PNG (with water tint below waterLevel)
 * - North-Up In-Game Orientation grayscale PNG
 * - Elevation min/max in meters (verified formula: rawU16 * yScale / 256)
 * - Compact grid (max 256x256 uint16 LE base64) in raw disk order for instant cursor elevation readout
 */
function decodeHeightmapRaw(buffer, opts = {}) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 8) {
        return { ok: false, error: "Empty or invalid Heightmap.raw buffer." };
    }
    const pixels = Math.floor(buffer.length / 2);
    const grid = Math.round(Math.sqrt(pixels));
    if (grid < 2 || grid * grid * 2 !== buffer.length) {
        return { ok: false, error: `Heightmap.raw byte length (${buffer.length}) is not a square 16-bit grid.` };
    }
    const yScale = (typeof opts.yScale === "number" && opts.yScale > 0) ? opts.yScale : 0.6;
    const waterLevel = (typeof opts.waterLevel === "number") ? opts.waterLevel : 0;
    const worldSize = (typeof opts.worldSize === "number" && opts.worldSize > 0) ? opts.worldSize : 2048;

    let minRaw = 65535;
    let maxRaw = 0;
    const rawGrid = new Uint16Array(grid * grid);
    for (let i = 0; i < grid * grid; i++) {
        const v = buffer.readUInt16LE(i * 2);
        rawGrid[i] = v;
        if (v < minRaw) minRaw = v;
        if (v > maxRaw) maxRaw = v;
    }
    const span = Math.max(1, maxRaw - minRaw);
    const minMeters = (minRaw * yScale) / 256;
    const maxMeters = (maxRaw * yScale) / 256;
    const cellMeters = worldSize / grid;

    // Render North-Up (screen row y = 0 corresponds to raw row grid - 1 = North / Z = worldSize)
    const outDim = Math.min(grid, 512);
    const step = grid / outDim;
    const shadedRgba = new Uint8Array(outDim * outDim * 4);
    const grayRgba = new Uint8Array(outDim * outDim * 4);

    // Light direction from NW-up for intuitive terrain relief
    const lx = -0.58;
    const ly = 0.58;
    const lz = 0.57;

    for (let sy = 0; sy < outDim; sy++) {
        const rawRow = Math.min(grid - 1, Math.max(0, Math.floor((outDim - 1 - sy) * step)));
        for (let sx = 0; sx < outDim; sx++) {
            const rawCol = Math.min(grid - 1, Math.max(0, Math.floor(sx * step)));
            const v = rawGrid[rawRow * grid + rawCol];
            const meters = (v * yScale) / 256;
            const norm = (v - minRaw) / span;
            const gByte = Math.round(norm * 255);
            const dst = (sy * outDim + sx) * 4;
            grayRgba[dst] = gByte;
            grayRgba[dst + 1] = gByte;
            grayRgba[dst + 2] = gByte;
            grayRgba[dst + 3] = 255;

            // Central-difference hillshade in real world meters
            const cL = Math.max(0, rawCol - 1);
            const cR = Math.min(grid - 1, rawCol + 1);
            const rD = Math.max(0, rawRow - 1);
            const rU = Math.min(grid - 1, rawRow + 1);
            const hL = (rawGrid[rawRow * grid + cL] * yScale) / 256;
            const hR = (rawGrid[rawRow * grid + cR] * yScale) / 256;
            const hD = (rawGrid[rD * grid + rawCol] * yScale) / 256;
            const hU = (rawGrid[rU * grid + rawCol] * yScale) / 256;
            const dx = (hR - hL) / Math.max(0.01, (cR - cL) * cellMeters);
            const dz = (hU - hD) / Math.max(0.01, (rU - rD) * cellMeters);
            // Surface normal (-dx, 1, -dz) normalized
            const nx = -dx; const ny = 1.0; const nz = -dz;
            const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
            const shade = Math.max(0.32, Math.min(1.22, 0.45 + 0.75 * Math.max(0, (nx * lx + ny * ly + nz * lz) * invLen)));

            let r; let g; let b;
            if (waterLevel > 0 && meters < waterLevel) {
                const depthT = Math.min(1, (waterLevel - meters) / Math.max(8, waterLevel - minMeters));
                r = 38 * (1 - 0.55 * depthT);
                g = 112 * (1 - 0.45 * depthT);
                b = 188 * (1 - 0.25 * depthT);
            } else {
                // Hypsometric land ramp: low green -> mid ochre -> highland rock -> peak light gray
                if (norm < 0.35) {
                    const t = norm / 0.35;
                    r = 66 + t * 76;
                    g = 122 + t * 34;
                    b = 64 + t * 22;
                } else if (norm < 0.72) {
                    const t = (norm - 0.35) / 0.37;
                    r = 142 + t * 44;
                    g = 156 - t * 26;
                    b = 86 + t * 18;
                } else {
                    const t = (norm - 0.72) / 0.28;
                    r = 186 + t * 50;
                    g = 130 + t * 102;
                    b = 104 + t * 130;
                }
            }
            shadedRgba[dst] = Math.max(0, Math.min(255, Math.round(r * shade)));
            shadedRgba[dst + 1] = Math.max(0, Math.min(255, Math.round(g * shade)));
            shadedRgba[dst + 2] = Math.max(0, Math.min(255, Math.round(b * shade)));
            shadedRgba[dst + 3] = 255;
        }
    }

    // Build compact sample grid (max 256x256 uint16 LE, raw disk order row 0 = South) for live cursor readout
    const sampleDim = Math.min(grid, 256);
    const sampleStep = grid / sampleDim;
    const sampleBuf = Buffer.allocUnsafe(sampleDim * sampleDim * 2);
    for (let r = 0; r < sampleDim; r++) {
        const rr = Math.min(grid - 1, Math.floor(r * sampleStep));
        for (let c = 0; c < sampleDim; c++) {
            const cc = Math.min(grid - 1, Math.floor(c * sampleStep));
            sampleBuf.writeUInt16LE(rawGrid[rr * grid + cc], (r * sampleDim + c) * 2);
        }
    }

    return {
        ok: true,
        grid,
        outDim,
        minRaw,
        maxRaw,
        minMeters: Number(minMeters.toFixed(2)),
        maxMeters: Number(maxMeters.toFixed(2)),
        yScale,
        waterLevel,
        shadedPngBase64: encodePng(outDim, outDim, shadedRgba).toString("base64"),
        grayPngBase64: encodePng(outDim, outDim, grayRgba).toString("base64"),
        sampleDim,
        sampleBase64: sampleBuf.toString("base64"),
        byteLength: buffer.length
    };
}

/**
 * Decode a BF1942 Materialmap.raw (8-bit unsigned, row 0 = South / Z = 0) into:
 * - North-Up In-Game Orientation colorized PNG
 * - Per-material histogram legend (with names from Game.rfa MaterialManager if available)
 * - Compact grid (max 256x256 uint8 base64) in raw disk order for live cursor material readout & legend highlight
 */
function decodeMaterialmapRaw(buffer, materialNamesMap = null) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 4) {
        return { ok: false, error: "Empty or invalid Materialmap.raw buffer." };
    }
    const grid = Math.round(Math.sqrt(buffer.length));
    if (grid < 2 || grid * grid !== buffer.length) {
        return { ok: false, error: `Materialmap.raw byte length (${buffer.length}) is not a square 8-bit grid.` };
    }

    const counts = new Uint32Array(256);
    for (let i = 0; i < buffer.length; i++) {
        counts[buffer[i]]++;
    }

    const outDim = Math.min(grid, 512);
    const step = grid / outDim;
    const rgba = new Uint8Array(outDim * outDim * 4);
    for (let sy = 0; sy < outDim; sy++) {
        const rawRow = Math.min(grid - 1, Math.max(0, Math.floor((outDim - 1 - sy) * step)));
        for (let sx = 0; sx < outDim; sx++) {
            const rawCol = Math.min(grid - 1, Math.max(0, Math.floor(sx * step)));
            const id = buffer[rawRow * grid + rawCol];
            const rgb = getMaterialRgb(id);
            const dst = (sy * outDim + sx) * 4;
            rgba[dst] = rgb[0];
            rgba[dst + 1] = rgb[1];
            rgba[dst + 2] = rgb[2];
            rgba[dst + 3] = 255;
        }
    }

    const legend = [];
    const total = buffer.length;
    for (let id = 0; id < 256; id++) {
        if (counts[id] === 0) continue;
        const rgb = getMaterialRgb(id);
        let name = "";
        if (materialNamesMap instanceof Map && materialNamesMap.has(id)) {
            name = String(materialNamesMap.get(id) || "");
        } else if (materialNamesMap && typeof materialNamesMap === "object" && materialNamesMap[id]) {
            name = String(materialNamesMap[id]);
        }
        legend.push({
            id,
            name: name || `Material #${id}`,
            color: rgbToHex(rgb),
            pixels: counts[id],
            pct: Number(((counts[id] / total) * 100).toFixed(1))
        });
    }
    legend.sort((a, b) => b.pixels - a.pixels);

    const sampleDim = Math.min(grid, 256);
    const sampleStep = grid / sampleDim;
    const sampleBuf = Buffer.allocUnsafe(sampleDim * sampleDim);
    for (let r = 0; r < sampleDim; r++) {
        const rr = Math.min(grid - 1, Math.floor(r * sampleStep));
        for (let c = 0; c < sampleDim; c++) {
            const cc = Math.min(grid - 1, Math.floor(c * sampleStep));
            sampleBuf[r * sampleDim + c] = buffer[rr * grid + cc];
        }
    }

    return {
        ok: true,
        grid,
        outDim,
        legend,
        pngBase64: encodePng(outDim, outDim, rgba).toString("base64"),
        sampleDim,
        sampleBase64: sampleBuf.toString("base64"),
        byteLength: buffer.length
    };
}

/**
 * Decode IngameMap.dds / thumbnail into PNG base64 for the 2D Tactical Map viewer.
 */
function decodeMinimapImage(buffer, fileName = "IngameMap.dds") {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 16) return null;
    const dec = decodeImageToPng(buffer, fileName, { maxDim: 1024 });
    if (!dec || !dec.ok || !dec.pngBase64) return null;
    return {
        width: dec.width,
        height: dec.height,
        origWidth: dec.origWidth,
        origHeight: dec.origHeight,
        format: dec.format,
        pngBase64: dec.pngBase64
    };
}

/**
 * Build the self-contained, zero-CDN 2D Level Tactical Map & .raw Terrain Studio webview HTML.
 */
function buildLevelMapHtml(data) {
    const nonce = crypto.randomBytes(16).toString("hex");
    const safeJson = JSON.stringify(data || {}).replace(/</g, "\\u003c");
    const levelName = escapeHtml((data && data.levelName) || "BF1942 Level");
    const modName = escapeHtml((data && data.modName) || "bf1942");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<title>BF1942 Level Map — ${levelName}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    overflow: hidden;
    background: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-editor-foreground, #ddd);
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 12px;
    display: flex;
    flex-direction: column;
  }
  .topbar {
    display: flex; flex-direction: column; gap: 6px;
    padding: 8px 12px;
    background: var(--vscode-sideBar-background, #252526);
    border-bottom: 1px solid var(--vscode-panel-border, #333);
    flex-shrink: 0;
  }
  .row {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  }
  .title { font-weight: 600; font-size: 14px; }
  .pill {
    font-size: 11px; padding: 2px 7px; border-radius: 10px;
    background: var(--vscode-badge-background, #3a3d41);
    color: var(--vscode-badge-foreground, #fff);
  }
  .pill.orient-ingame { background: #1e5b3a; color: #dfffe9; }
  .pill.orient-raw { background: #7a4b14; color: #ffebc7; }
  .group {
    display: inline-flex; align-items: center;
    border: 1px solid var(--vscode-panel-border, #444);
    border-radius: 4px; overflow: hidden;
  }
  button {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
    border: none; padding: 4px 8px; font-size: 11.5px; cursor: pointer;
    white-space: nowrap;
  }
  button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground, #4e5257); }
  button:disabled { opacity: 0.4; cursor: default; }
  button.active {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
  }
  button.warn-active {
    background: #8f5714;
    color: #fff;
  }
  .group button + button { border-left: 1px solid var(--vscode-panel-border, #444); }
  .check-lbl {
    display: inline-flex; align-items: center; gap: 4px; cursor: pointer;
    font-size: 11.5px; user-select: none;
  }
  .slider-wrap {
    display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px;
  }
  .slider-wrap input[type="range"] { width: 72px; }
  .spacer { flex: 1; }
  .main {
    flex: 1; display: flex; min-height: 0; overflow: hidden;
  }
  .stage {
    flex: 1; position: relative; overflow: hidden;
    background: #141619;
    cursor: grab; user-select: none; touch-action: none;
  }
  .stage.dragging { cursor: grabbing; }
  canvas#mapCanvas {
    position: absolute; inset: 0; width: 100%; height: 100%; display: block;
  }
  .hud-bottom {
    position: absolute; left: 10px; bottom: 10px; right: 10px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    pointer-events: none;
  }
  .hud-box {
    background: rgba(16, 18, 22, 0.84);
    color: #e8eef5;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 4px;
    padding: 4px 8px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 11.5px;
    backdrop-filter: blur(4px);
  }
  .side {
    width: 280px; flex-shrink: 0;
    border-left: 1px solid var(--vscode-panel-border, #333);
    background: var(--vscode-sideBar-background, #252526);
    display: flex; flex-direction: column; min-height: 0;
  }
  .side-tabs {
    display: flex; border-bottom: 1px solid var(--vscode-panel-border, #333);
  }
  .side-tabs button {
    flex: 1; border-radius: 0; padding: 6px 4px; font-size: 11.5px;
    background: transparent; color: var(--vscode-foreground, #ccc);
    border-bottom: 2px solid transparent;
  }
  .side-tabs button.active {
    background: transparent;
    color: var(--vscode-foreground, #fff);
    border-bottom-color: var(--vscode-focusBorder, #0e639c);
    font-weight: 600;
  }
  .side-body {
    flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 8px;
  }
  .search-inp {
    width: 100%; padding: 4px 7px; font-size: 12px;
    background: var(--vscode-input-background, #3c3c3c);
    color: var(--vscode-input-foreground, #fff);
    border: 1px solid var(--vscode-input-border, #555);
    border-radius: 3px;
  }
  .sec-title {
    font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em;
    opacity: 0.72; margin-top: 4px;
  }
  .list-item {
    display: flex; align-items: center; gap: 7px;
    padding: 5px 7px; border-radius: 4px; cursor: pointer;
    border: 1px solid transparent;
  }
  .list-item:hover { background: var(--vscode-list-hoverBackground, rgba(255,255,255,0.06)); }
  .list-item.selected {
    background: var(--vscode-list-activeSelectionBackground, #094771);
    color: var(--vscode-list-activeSelectionForeground, #fff);
    border-color: var(--vscode-focusBorder, #007fd4);
  }
  .swatch {
    width: 11px; height: 11px; border-radius: 2px; flex-shrink: 0;
    border: 1px solid rgba(255,255,255,0.35);
  }
  .swatch.round { border-radius: 50%; }
  .li-main { flex: 1; min-width: 0; }
  .li-name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .li-sub { font-size: 10.5px; opacity: 0.75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .detail-card {
    padding: 8px; border-radius: 5px;
    background: var(--vscode-editor-background, #1e1e1e);
    border: 1px solid var(--vscode-panel-border, #3a3a3a);
    display: flex; flex-direction: column; gap: 4px;
  }
  .detail-card .kv { font-size: 11.5px; opacity: 0.88; word-break: break-word; }
  .detail-actions { display: flex; gap: 6px; margin-top: 4px; flex-wrap: wrap; }
  .empty-note { opacity: 0.65; font-style: italic; padding: 6px 2px; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="row">
      <span class="title">${levelName}</span>
      <span class="pill">${modName}</span>
      <span class="pill" id="pillWorld"></span>
      <span class="pill" id="pillWater" style="display:none"></span>
      <span class="pill orient-ingame" id="pillOrient" title="BF1942 Heightmap.raw &amp; Materialmap.raw store Row 0 = South (Z=0), whereas IngameMap.dds is North-Up (Z+ top).">In-Game North &uarr; (Z+ Top)</span>
      <div class="spacer"></div>
      <div class="group" id="modeGroup"></div>
    </div>
    <div class="row">
      <div class="group" id="baseLayerGroup">
        <button data-base="minimap" id="btnBaseMinimap">IngameMap</button>
        <button data-base="heightShaded" id="btnBaseHeight">Heightmap</button>
        <button data-base="heightGray" id="btnBaseGray">Height Gray</button>
        <button data-base="material" id="btnBaseMaterial">Materialmap</button>
      </div>
      <div class="slider-wrap" id="overlayWrap" title="Blend Materialmap or Heightmap transparently over IngameMap">
        <span>Overlay:</span>
        <select id="selOverlay" style="background:var(--vscode-dropdown-background,#3c3c3c);color:var(--vscode-dropdown-foreground,#fff);border:1px solid var(--vscode-dropdown-border,#555);border-radius:3px;padding:2px 4px;font-size:11.5px;">
          <option value="none">None</option>
          <option value="material">Materialmap</option>
          <option value="heightShaded">Heightmap</option>
        </select>
        <input type="range" id="rngOverlay" min="0" max="100" value="45">
      </div>
      <button id="btnFlipY" title="Toggle between In-Game North-Up orientation (matches minimap &amp; world Z+ up) and Raw Disk Order (row 0 = South / Z=0, matching raw Photoshop/GIMP import)">&#8597; Flip Vertically</button>
      <button id="btnFit" title="Reset zoom and pan to fit map">Fit</button>
      <div class="spacer"></div>
      <label class="check-lbl"><input type="checkbox" id="chkCP" checked> Flags</label>
      <label class="check-lbl"><input type="checkbox" id="chkRadius" checked> Radii</label>
      <label class="check-lbl"><input type="checkbox" id="chkObj" checked> Spawners</label>
      <label class="check-lbl"><input type="checkbox" id="chkSold"> Soldier Spawns</label>
      <label class="check-lbl"><input type="checkbox" id="chkStatic"> Statics</label>
      <label class="check-lbl"><input type="checkbox" id="chkCombat" checked> Combat Area</label>
    </div>
  </div>

  <div class="main">
    <div class="stage" id="stage" tabindex="0">
      <canvas id="mapCanvas"></canvas>
      <div class="hud-bottom">
        <div class="hud-box" id="hudCursor">Move mouse over map for World X/Z, Elevation Y, and Material ID</div>
        <div class="hud-box" id="hudHint">Scroll: zoom &middot; Drag: pan &middot; Click pin: inspect &middot; Dbl-click pin: open .con</div>
      </div>
    </div>
    <div class="side">
      <div class="side-tabs" id="sideTabs">
        <button data-tab="tactical" class="active">Tactical</button>
        <button data-tab="materials">Materials</button>
        <button data-tab="info">Level Info</button>
      </div>
      <div class="side-body" id="sideBody"></div>
    </div>
  </div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const DATA = ${safeJson};
  const terrain = DATA.terrain || { worldSize: 2048, yScale: 0.6, waterLevel: 0 };
  const worldSize = Number(terrain.worldSize) || 2048;

  const stage = document.getElementById("stage");
  const canvas = document.getElementById("mapCanvas");
  const ctx = canvas.getContext("2d");
  const hudCursor = document.getElementById("hudCursor");
  const pillOrient = document.getElementById("pillOrient");
  const sideBody = document.getElementById("sideBody");

  document.getElementById("pillWorld").textContent = worldSize + "m · yScale " + terrain.yScale;
  if (terrain.waterLevel > 0) {
    const pw = document.getElementById("pillWater");
    pw.style.display = "";
    pw.textContent = "Water " + terrain.waterLevel + "m";
  }

  // Decode compact sample grids for live hover elevation/material readout + material highlight
  function b64ToBytes(b64) {
    if (!b64) return null;
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  const hmSampleBytes = DATA.heightmap && DATA.heightmap.ok ? b64ToBytes(DATA.heightmap.sampleBase64) : null;
  const hmSampleView = hmSampleBytes ? new DataView(hmSampleBytes.buffer) : null;
  const hmSampleDim = (DATA.heightmap && DATA.heightmap.sampleDim) || 0;

  const mmSampleBytes = DATA.materialmap && DATA.materialmap.ok ? b64ToBytes(DATA.materialmap.sampleBase64) : null;
  const mmSampleDim = (DATA.materialmap && DATA.materialmap.sampleDim) || 0;
  const matNameById = new Map();
  const matColorById = new Map();
  if (DATA.materialmap && Array.isArray(DATA.materialmap.legend)) {
    for (const m of DATA.materialmap.legend) {
      matNameById.set(m.id, m.name);
      matColorById.set(m.id, m.color);
    }
  }

  // Load raster layer images (all pre-rendered in North-Up In-Game Orientation!)
  const layerImgs = { minimap: null, heightShaded: null, heightGray: null, material: null };
  function loadImg(key, b64) {
    if (!b64) return;
    const img = new Image();
    img.onload = () => { layerImgs[key] = img; draw(); };
    img.src = "data:image/png;base64," + b64;
  }
  if (DATA.minimap && DATA.minimap.pngBase64) loadImg("minimap", DATA.minimap.pngBase64);
  if (DATA.heightmap && DATA.heightmap.ok) {
    loadImg("heightShaded", DATA.heightmap.shadedPngBase64);
    loadImg("heightGray", DATA.heightmap.grayPngBase64);
  }
  if (DATA.materialmap && DATA.materialmap.ok) loadImg("material", DATA.materialmap.pngBase64);

  // Offscreen canvas for highlighted material mask
  let highlightMatId = null;
  let highlightCanvas = null;
  function rebuildMaterialHighlightCanvas() {
    if (highlightMatId == null || !mmSampleBytes || !mmSampleDim) {
      highlightCanvas = null;
      return;
    }
    const oc = document.createElement("canvas");
    oc.width = mmSampleDim;
    oc.height = mmSampleDim;
    const octx = oc.getContext("2d");
    const imgData = octx.createImageData(mmSampleDim, mmSampleDim);
    const d = imgData.data;
    for (let sy = 0; sy < mmSampleDim; sy++) {
      const rawRow = mmSampleDim - 1 - sy;
      for (let sx = 0; sx < mmSampleDim; sx++) {
        const id = mmSampleBytes[rawRow * mmSampleDim + sx];
        const idx = (sy * mmSampleDim + sx) * 4;
        if (id === highlightMatId) {
          d[idx] = 255; d[idx + 1] = 232; d[idx + 2] = 64; d[idx + 3] = 215;
        } else {
          d[idx] = 0; d[idx + 1] = 0; d[idx + 2] = 0; d[idx + 3] = 135;
        }
      }
    }
    octx.putImageData(imgData, 0, 0);
    highlightCanvas = oc;
  }

  // Disable unavailable base layer buttons
  const hasMinimap = Boolean(DATA.minimap && DATA.minimap.pngBase64);
  const hasHeight = Boolean(DATA.heightmap && DATA.heightmap.ok);
  const hasMaterial = Boolean(DATA.materialmap && DATA.materialmap.ok);
  document.getElementById("btnBaseMinimap").disabled = !hasMinimap;
  document.getElementById("btnBaseHeight").disabled = !hasHeight;
  document.getElementById("btnBaseGray").disabled = !hasHeight;
  document.getElementById("btnBaseMaterial").disabled = !hasMaterial;

  let baseLayer = DATA.initialLayer || (hasMinimap ? "minimap" : (hasHeight ? "heightShaded" : (hasMaterial ? "material" : "minimap")));
  if (baseLayer === "minimap" && !hasMinimap) baseLayer = hasHeight ? "heightShaded" : (hasMaterial ? "material" : "minimap");
  if ((baseLayer === "heightShaded" || baseLayer === "heightGray") && !hasHeight) baseLayer = hasMinimap ? "minimap" : "material";
  if (baseLayer === "material" && !hasMaterial) baseLayer = hasMinimap ? "minimap" : "heightShaded";

  let overlayLayer = "none";
  let overlayAlpha = 0.45;
  let flipY = false; // false = In-Game North-Up (Z+ top); true = Raw Disk Order (Row 0 = South / Z=0 top)
  const gamemodes = Array.isArray(DATA.gamemodes) ? DATA.gamemodes : [];
  let activeModeIdx = 0;
  let sideTab = DATA.initialLayer === "material" ? "materials" : "tactical";
  let searchQuery = "";
  let selectedPin = null;
  let hoveredPin = null;

  // Camera state (map spans [0..MAP_SIZE] in virtual map pixels)
  const MAP_SIZE = 1024;
  let scale = 0.6;
  let panX = 0;
  let panY = 0;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let panStartX = 0;
  let panStartY = 0;
  let movedDuringDrag = false;

  // Gamemode switcher buttons
  const modeGroup = document.getElementById("modeGroup");
  if (gamemodes.length === 0) {
    modeGroup.style.display = "none";
  } else {
    gamemodes.forEach((gm, idx) => {
      const btn = document.createElement("button");
      btn.textContent = gm.mode + " (" + gm.controlPoints.length + " CP)";
      if (idx === 0) btn.classList.add("active");
      btn.addEventListener("click", () => {
        activeModeIdx = idx;
        selectedPin = null;
        for (const b of modeGroup.querySelectorAll("button")) b.classList.remove("active");
        btn.classList.add("active");
        renderSide();
        draw();
      });
      modeGroup.appendChild(btn);
    });
  }

  function syncBaseLayerButtons() {
    for (const b of document.querySelectorAll("#baseLayerGroup button")) {
      b.classList.toggle("active", b.getAttribute("data-base") === baseLayer);
    }
  }
  syncBaseLayerButtons();

  function worldToMap(wx, wz) {
    const mx = (wx / worldSize) * MAP_SIZE;
    const my = flipY
      ? (wz / worldSize) * MAP_SIZE
      : (1 - wz / worldSize) * MAP_SIZE;
    return [mx, my];
  }

  function mapToWorld(mx, my) {
    const wx = (mx / MAP_SIZE) * worldSize;
    const wz = flipY
      ? (my / MAP_SIZE) * worldSize
      : (1 - my / MAP_SIZE) * worldSize;
    return [wx, wz];
  }

  function mapToScreen(mx, my) {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    return [w / 2 + panX + (mx - MAP_SIZE / 2) * scale, h / 2 + panY + (my - MAP_SIZE / 2) * scale];
  }

  function screenToMap(sx, sy) {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    return [(sx - w / 2 - panX) / scale + MAP_SIZE / 2, (sy - h / 2 - panY) / scale + MAP_SIZE / 2];
  }

  function fitMap() {
    const w = Math.max(100, stage.clientWidth - 36);
    const h = Math.max(100, stage.clientHeight - 56);
    scale = Math.min(w / MAP_SIZE, h / MAP_SIZE);
    panX = 0;
    panY = -8;
    draw();
  }

  function centerOnWorld(wx, wz, minScale = 1.1) {
    const [mx, my] = worldToMap(wx, wz);
    if (scale < minScale) scale = minScale;
    panX = -(mx - MAP_SIZE / 2) * scale;
    panY = -(my - MAP_SIZE / 2) * scale;
    draw();
  }

  function getActiveGamemode() {
    return gamemodes[activeModeIdx] || { mode: "", controlPoints: [], objectSpawners: [], soldierSpawns: [] };
  }

  function teamColor(team) {
    if (team === 1) return "#e5534b"; // Axis / Team 1
    if (team === 2) return "#4da3ff"; // Allies / Team 2
    return "#b8c0cc";                 // Neutral
  }

  function getVisiblePins() {
    const gm = getActiveGamemode();
    const pins = [];
    if (document.getElementById("chkStatic").checked && Array.isArray(DATA.staticObjects)) {
      for (const s of DATA.staticObjects) {
        pins.push({ kind: "static", label: s.template, x: s.x, y: s.y, z: s.z, line: s.line, fileLoc: s.fileLoc, raw: s });
      }
    }
    if (document.getElementById("chkSold").checked) {
      for (const s of gm.soldierSpawns) {
        pins.push({ kind: "soldier", label: s.name, x: s.x, y: s.y, z: s.z, team: s.team, yaw: s.yaw, line: s.line, fileLoc: s.fileLoc, raw: s });
      }
    }
    if (document.getElementById("chkObj").checked) {
      for (const o of gm.objectSpawners) {
        pins.push({ kind: "spawner", label: o.name, x: o.x, y: o.y, z: o.z, team: o.team, yaw: o.yaw, line: o.line, fileLoc: o.fileLoc, raw: o });
      }
    }
    if (document.getElementById("chkCP").checked) {
      for (const c of gm.controlPoints) {
        pins.push({ kind: "cp", label: c.displayName || c.name, x: c.x, y: c.y, z: c.z, team: c.team, radius: c.radius, line: c.line, fileLoc: c.fileLoc, raw: c });
      }
    }
    return pins;
  }

  function drawRaster(img, alpha = 1) {
    if (!img) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = scale < 1.8;
    const [x0, y0] = mapToScreen(0, 0);
    const sizePx = MAP_SIZE * scale;
    if (flipY) {
      ctx.translate(x0, y0 + sizePx);
      ctx.scale(1, -1);
      ctx.drawImage(img, 0, 0, sizePx, sizePx);
    } else {
      ctx.drawImage(img, x0, y0, sizePx, sizePx);
    }
    ctx.restore();
  }

  function drawCompass() {
    const cx = stage.clientWidth - 40;
    const cy = 42;
    ctx.save();
    ctx.fillStyle = "rgba(16, 18, 22, 0.78)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const northUp = !flipY;
    const tipY = northUp ? cy - 14 : cy + 14;
    const tailY = northUp ? cy + 10 : cy - 10;
    ctx.fillStyle = northUp ? "#4ade80" : "#f59e0b";
    ctx.beginPath();
    ctx.moveTo(cx, tipY);
    ctx.lineTo(cx - 5, cy);
    ctx.lineTo(cx + 5, cy);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#94a3b8";
    ctx.beginPath();
    ctx.moveTo(cx, tailY);
    ctx.lineTo(cx - 4, cy);
    ctx.lineTo(cx + 4, cy);
    ctx.closePath();
    ctx.fill();

    ctx.font = "bold 10px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = northUp ? "#dfffe9" : "#ffebc7";
    ctx.fillText(northUp ? "N" : "S", cx, cy - 17);
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.fillText(northUp ? "S" : "N", cx, cy + 17);
    ctx.fillText("W", cx - 17, cy);
    ctx.fillText("E", cx + 17, cy);
    ctx.restore();
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Map border & subtle grid backdrop
    const [x0, y0] = mapToScreen(0, 0);
    const sizePx = MAP_SIZE * scale;
    ctx.fillStyle = "#1d2228";
    ctx.fillRect(x0, y0, sizePx, sizePx);

    drawRaster(layerImgs[baseLayer], 1);
    if (overlayLayer !== "none" && layerImgs[overlayLayer] && overlayLayer !== baseLayer) {
      drawRaster(layerImgs[overlayLayer], overlayAlpha);
    }
    if (highlightCanvas) {
      drawRaster(highlightCanvas, 1);
    }

    // Subtle 4x4 sector grid
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const p = (i / 4) * sizePx;
      ctx.beginPath(); ctx.moveTo(x0 + p, y0); ctx.lineTo(x0 + p, y0 + sizePx); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x0, y0 + p); ctx.lineTo(x0 + sizePx, y0 + p); ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
    ctx.strokeRect(x0, y0, sizePx, sizePx);
    ctx.restore();

    // Combat Area
    if (document.getElementById("chkCombat").checked && DATA.initMeta && DATA.initMeta.combatArea) {
      const ca = DATA.initMeta.combatArea;
      const [cx1, cy1] = mapToScreen(...worldToMap(ca.x, ca.z));
      const [cx2, cy2] = mapToScreen(...worldToMap(ca.x + ca.w, ca.z + ca.h));
      ctx.save();
      ctx.strokeStyle = "#f97316";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(Math.min(cx1, cx2), Math.min(cy1, cy2), Math.abs(cx2 - cx1), Math.abs(cy2 - cy1));
      ctx.restore();
    }

    const gm = getActiveGamemode();

    // Static objects (lightweight dots)
    if (document.getElementById("chkStatic").checked && Array.isArray(DATA.staticObjects)) {
      ctx.save();
      ctx.fillStyle = "rgba(255, 232, 160, 0.52)";
      for (const s of DATA.staticObjects) {
        const [sx, sy] = mapToScreen(...worldToMap(s.x, s.z));
        ctx.fillRect(sx - 1.5, sy - 1.5, 3, 3);
      }
      ctx.restore();
    }

    // Soldier spawns
    if (document.getElementById("chkSold").checked) {
      for (const s of gm.soldierSpawns) {
        const [sx, sy] = mapToScreen(...worldToMap(s.x, s.z));
        ctx.save();
        ctx.fillStyle = teamColor(s.team);
        ctx.strokeStyle = "#111";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Vehicle / Object spawners (diamonds)
    if (document.getElementById("chkObj").checked) {
      for (const o of gm.objectSpawners) {
        const [sx, sy] = mapToScreen(...worldToMap(o.x, o.z));
        const isSel = selectedPin && selectedPin.kind === "spawner" && selectedPin.raw === o;
        ctx.save();
        ctx.translate(sx, sy);
        const r = isSel ? 6.5 : 4.5;
        ctx.fillStyle = teamColor(o.team);
        ctx.strokeStyle = isSel ? "#fff" : "#111";
        ctx.lineWidth = isSel ? 2 : 1.1;
        ctx.beginPath();
        ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Control Points + Capture Radii
    if (document.getElementById("chkCP").checked) {
      const showRad = document.getElementById("chkRadius").checked;
      for (const c of gm.controlPoints) {
        const [sx, sy] = mapToScreen(...worldToMap(c.x, c.z));
        const col = teamColor(c.team);
        const isSel = selectedPin && selectedPin.kind === "cp" && selectedPin.raw === c;
        if (showRad && c.radius > 0) {
          const radPx = (c.radius / worldSize) * MAP_SIZE * scale;
          ctx.save();
          ctx.strokeStyle = col;
          ctx.globalAlpha = 0.7;
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(4, radPx), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.fillStyle = col;
        ctx.strokeStyle = isSel ? "#fde047" : "#fff";
        ctx.lineWidth = isSel ? 2.6 : 1.8;
        ctx.beginPath();
        ctx.arc(sx, sy, isSel ? 8.5 : 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.font = "600 11px sans-serif";
        const lbl = c.displayName || c.name;
        const tw = ctx.measureText(lbl).width;
        ctx.fillStyle = "rgba(15, 17, 22, 0.78)";
        ctx.fillRect(sx - tw / 2 - 4, sy - 24, tw + 8, 15);
        ctx.fillStyle = "#f8fafc";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(lbl, sx, sy - 16.5);
        ctx.restore();
      }
    }

    // Hover pin ring
    if (hoveredPin) {
      const [sx, sy] = mapToScreen(...worldToMap(hoveredPin.x, hoveredPin.z));
      ctx.save();
      ctx.strokeStyle = "#fde047";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 11, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    drawCompass();
  }

  function findPinAtScreen(sx, sy) {
    const pins = getVisiblePins();
    let best = null;
    let bestDist = 13;
    for (let i = pins.length - 1; i >= 0; i--) {
      const p = pins[i];
      const [px, py] = mapToScreen(...worldToMap(p.x, p.z));
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestDist) {
        bestDist = d;
        best = p;
      }
    }
    return best;
  }

  function sampleTerrainAtWorld(wx, wz) {
    const out = { yMeters: null, matId: null, matName: "", rawCol: null, rawRow: null };
    if (wx < 0 || wx > worldSize || wz < 0 || wz > worldSize) return out;
    const u = Math.max(0, Math.min(0.99999, wx / worldSize));
    const v = Math.max(0, Math.min(0.99999, wz / worldSize)); // 0 = South (row 0), 1 = North (row N-1)
    if (hmSampleView && hmSampleDim > 0) {
      const c = Math.floor(u * hmSampleDim);
      const r = Math.floor(v * hmSampleDim);
      const rawVal = hmSampleView.getUint16((r * hmSampleDim + c) * 2, true);
      out.yMeters = ((rawVal * terrain.yScale) / 256).toFixed(1);
      out.rawCol = Math.floor(u * (DATA.heightmap.grid || hmSampleDim));
      out.rawRow = Math.floor(v * (DATA.heightmap.grid || hmSampleDim));
    }
    if (mmSampleBytes && mmSampleDim > 0) {
      const c = Math.floor(u * mmSampleDim);
      const r = Math.floor(v * mmSampleDim);
      const id = mmSampleBytes[r * mmSampleDim + c];
      out.matId = id;
      out.matName = matNameById.get(id) || ("Material #" + id);
    }
    return out;
  }

  function openPinInCon(pin) {
    if (!pin || !pin.fileLoc) return;
    vscode.postMessage({
      type: "openLocation",
      loc: Object.assign({}, pin.fileLoc, { line: pin.line || 1 })
    });
  }

  function renderSide() {
    sideBody.innerHTML = "";
    for (const b of document.querySelectorAll("#sideTabs button")) {
      b.classList.toggle("active", b.getAttribute("data-tab") === sideTab);
    }

    if (sideTab === "tactical") {
      if (selectedPin) {
        const card = document.createElement("div");
        card.className = "detail-card";
        const r = selectedPin.raw || {};
        const rows = [];
        rows.push('<div style="font-weight:600;font-size:13px">' + escapeHtml(selectedPin.label) + '</div>');
        rows.push('<div class="kv">Coords: <code>' + selectedPin.x.toFixed(1) + ' / ' + selectedPin.y.toFixed(1) + ' / ' + selectedPin.z.toFixed(1) + '</code></div>');
        if (selectedPin.kind === "cp") {
          rows.push('<div class="kv">Team: ' + (r.team === 1 ? "Team 1 (Axis)" : (r.team === 2 ? "Team 2 (Allies)" : "Neutral")) + ' · Radius: ' + r.radius + 'm</div>');
          if (r.spawnGroupId != null) rows.push('<div class="kv">SpawnGroup: #' + r.spawnGroupId + (r.areaValue ? ' · AreaValue: ' + r.areaValue : '') + '</div>');
        } else if (selectedPin.kind === "spawner") {
          if (r.team1Template) rows.push('<div class="kv">Team 1: <code>' + escapeHtml(r.team1Template) + '</code></div>');
          if (r.team2Template) rows.push('<div class="kv">Team 2: <code>' + escapeHtml(r.team2Template) + '</code></div>');
          if (r.minDelay != null || r.maxDelay != null) rows.push('<div class="kv">Respawn: ' + (r.minDelay ?? "?") + '–' + (r.maxDelay ?? "?") + 's · Yaw: ' + Math.round(r.yaw || 0) + '&deg;</div>');
        } else if (selectedPin.kind === "soldier") {
          rows.push('<div class="kv">SpawnGroup: ' + (r.group != null ? "#" + r.group : "—") + ' · Yaw: ' + Math.round(r.yaw || 0) + '&deg;</div>');
        }
        card.innerHTML = rows.join("");
        const acts = document.createElement("div");
        acts.className = "detail-actions";
        if (selectedPin.fileLoc) {
          const btnOpen = document.createElement("button");
          btnOpen.className = "active";
          btnOpen.textContent = "Open in .con (line " + (selectedPin.line || 1) + ")";
          btnOpen.addEventListener("click", () => openPinInCon(selectedPin));
          acts.appendChild(btnOpen);
        }
        const btnClr = document.createElement("button");
        btnClr.textContent = "Close";
        btnClr.addEventListener("click", () => { selectedPin = null; renderSide(); draw(); });
        acts.appendChild(btnClr);
        card.appendChild(acts);
        sideBody.appendChild(card);
      }

      const inp = document.createElement("input");
      inp.className = "search-inp";
      inp.placeholder = "Filter control points & spawners...";
      inp.value = searchQuery;
      inp.addEventListener("input", () => { searchQuery = inp.value; renderSide(); });
      sideBody.appendChild(inp);

      const q = searchQuery.trim().toLowerCase();
      const gm = getActiveGamemode();
      const cps = gm.controlPoints.filter((c) => !q || (c.displayName + " " + c.name).toLowerCase().includes(q));
      const secCp = document.createElement("div");
      secCp.className = "sec-title";
      secCp.textContent = "Control Points (" + cps.length + ")";
      sideBody.appendChild(secCp);
      if (cps.length === 0) {
        const em = document.createElement("div"); em.className = "empty-note"; em.textContent = "No control points in this gamemode."; sideBody.appendChild(em);
      } else {
        for (const c of cps) {
          const item = document.createElement("div");
          item.className = "list-item" + (selectedPin && selectedPin.raw === c ? " selected" : "");
          item.innerHTML = '<span class="swatch round" style="background:' + teamColor(c.team) + '"></span><div class="li-main"><div class="li-name">' + escapeHtml(c.displayName || c.name) + '</div><div class="li-sub">r=' + c.radius + 'm · ' + Math.round(c.x) + '/' + Math.round(c.z) + '</div></div>';
          item.addEventListener("click", () => {
            selectedPin = { kind: "cp", label: c.displayName || c.name, x: c.x, y: c.y, z: c.z, team: c.team, radius: c.radius, line: c.line, fileLoc: c.fileLoc, raw: c };
            centerOnWorld(c.x, c.z);
            renderSide();
          });
          item.addEventListener("dblclick", () => openPinInCon({ fileLoc: c.fileLoc, line: c.line }));
          sideBody.appendChild(item);
        }
      }

      const spawners = gm.objectSpawners.filter((o) => !q || (o.name + " " + o.team1Template + " " + o.team2Template).toLowerCase().includes(q));
      const secSp = document.createElement("div");
      secSp.className = "sec-title";
      secSp.textContent = "Object Spawners (" + spawners.length + ")";
      sideBody.appendChild(secSp);
      for (const o of spawners.slice(0, 120)) {
        const sub = [o.team1Template ? "T1:" + o.team1Template : "", o.team2Template ? "T2:" + o.team2Template : ""].filter(Boolean).join(" · ") || (Math.round(o.x) + "/" + Math.round(o.z));
        const item = document.createElement("div");
        item.className = "list-item" + (selectedPin && selectedPin.raw === o ? " selected" : "");
        item.innerHTML = '<span class="swatch" style="background:' + teamColor(o.team) + '"></span><div class="li-main"><div class="li-name">' + escapeHtml(o.name) + '</div><div class="li-sub">' + escapeHtml(sub) + '</div></div>';
        item.addEventListener("click", () => {
          selectedPin = { kind: "spawner", label: o.name, x: o.x, y: o.y, z: o.z, team: o.team, yaw: o.yaw, line: o.line, fileLoc: o.fileLoc, raw: o };
          centerOnWorld(o.x, o.z);
          renderSide();
        });
        item.addEventListener("dblclick", () => openPinInCon({ fileLoc: o.fileLoc, line: o.line }));
        sideBody.appendChild(item);
      }
    } else if (sideTab === "materials") {
      if (!DATA.materialmap || !DATA.materialmap.ok) {
        sideBody.innerHTML = '<div class="empty-note">Materialmap.raw not found in this level.</div>';
        return;
      }
      const hdr = document.createElement("div");
      hdr.className = "sec-title";
      hdr.textContent = "Terrain Materials (" + DATA.materialmap.grid + "x" + DATA.materialmap.grid + ") — click to highlight";
      sideBody.appendChild(hdr);
      if (highlightMatId != null) {
        const clr = document.createElement("button");
        clr.textContent = "Clear Highlight (#" + highlightMatId + ")";
        clr.addEventListener("click", () => { highlightMatId = null; rebuildMaterialHighlightCanvas(); renderSide(); draw(); });
        sideBody.appendChild(clr);
      }
      for (const m of DATA.materialmap.legend) {
        const item = document.createElement("div");
        item.className = "list-item" + (highlightMatId === m.id ? " selected" : "");
        item.innerHTML = '<span class="swatch" style="background:' + m.color + '"></span><div class="li-main"><div class="li-name">#' + m.id + ' ' + escapeHtml(m.name) + '</div><div class="li-sub">' + m.pct + '% (' + m.pixels.toLocaleString() + ' cells)</div></div>';
        item.addEventListener("click", () => {
          highlightMatId = (highlightMatId === m.id) ? null : m.id;
          rebuildMaterialHighlightCanvas();
          renderSide();
          draw();
        });
        sideBody.appendChild(item);
      }
    } else {
      const im = DATA.initMeta || {};
      const lines = [];
      lines.push('<div class="detail-card"><div style="font-weight:600">Terrain &amp; Orientation</div>');
      lines.push('<div class="kv">World Size: <code>' + worldSize + ' &times; ' + worldSize + 'm</code></div>');
      lines.push('<div class="kv">yScale: <code>' + terrain.yScale + '</code> · Water: <code>' + terrain.waterLevel + 'm</code></div>');
      if (DATA.heightmap && DATA.heightmap.ok) {
        lines.push('<div class="kv">Heightmap.raw: <code>' + DATA.heightmap.grid + '&times;' + DATA.heightmap.grid + '</code> (' + DATA.heightmap.minMeters + 'm .. ' + DATA.heightmap.maxMeters + 'm)</div>');
      }
      if (DATA.materialmap && DATA.materialmap.ok) {
        lines.push('<div class="kv">Materialmap.raw: <code>' + DATA.materialmap.grid + '&times;' + DATA.materialmap.grid + '</code> (' + DATA.materialmap.legend.length + ' materials)</div>');
      }
      lines.push('<div class="kv" style="margin-top:4px;opacity:0.78">Note: BF1942 stores <code>Heightmap.raw</code> &amp; <code>Materialmap.raw</code> bottom-up (Row 0 = South, Z=0), while <code>IngameMap.dds</code> is top-down (North-Up). Use <b>Flip Vertically</b> to inspect raw disk order.</div></div>');

      lines.push('<div class="detail-card"><div style="font-weight:600">Gamemodes (' + gamemodes.length + ')</div>');
      if (gamemodes.length === 0) {
        lines.push('<div class="kv">No gamemode folders detected.</div>');
      } else {
        for (const gm of gamemodes) {
          lines.push('<div class="kv"><b>' + escapeHtml(gm.mode) + '</b>: ' + gm.controlPoints.length + ' CPs, ' + gm.objectSpawners.length + ' Spawners, ' + gm.soldierSpawns.length + ' Soldier Spawns</div>');
        }
      }
      if (im.viewDistance) lines.push('<div class="kv">View Distance: <code>' + im.viewDistance + 'm</code></div>');
      if (im.combatArea) lines.push('<div class="kv">Combat Area: <code>' + im.combatArea.x + ', ' + im.combatArea.z + ' (' + im.combatArea.w + '&times;' + im.combatArea.h + ')</code></div>');
      if (DATA.staticObjects) lines.push('<div class="kv">Static Objects: <code>' + DATA.staticObjects.length + '</code></div>');
      lines.push('</div>');

      if (im.teams) {
        for (const tid of ["1", "2"]) {
          const t = im.teams[tid];
          if (!t || (!t.skin && (!t.kits || t.kits.length === 0))) continue;
          lines.push('<div class="detail-card"><div style="font-weight:600;color:' + teamColor(Number(tid)) + '">Team ' + tid + (t.skin ? ' — ' + escapeHtml(t.skin) : '') + '</div>');
          if (t.kits && t.kits.length > 0) {
            lines.push('<div class="kv">Kits: ' + t.kits.map((k) => '<code>' + escapeHtml(k.name) + '</code>').join(", ") + '</div>');
          }
          lines.push('</div>');
        }
      }
      sideBody.innerHTML = lines.join("");
    }
  }

  function escapeHtml(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // Event wiring
  document.getElementById("baseLayerGroup").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-base]");
    if (!btn || btn.disabled) return;
    baseLayer = btn.getAttribute("data-base");
    syncBaseLayerButtons();
    draw();
  });
  document.getElementById("selOverlay").addEventListener("change", (e) => {
    overlayLayer = e.target.value;
    draw();
  });
  document.getElementById("rngOverlay").addEventListener("input", (e) => {
    overlayAlpha = Math.max(0, Math.min(1, Number(e.target.value) / 100));
    draw();
  });
  document.getElementById("btnFlipY").addEventListener("click", () => {
    flipY = !flipY;
    const btn = document.getElementById("btnFlipY");
    btn.classList.toggle("warn-active", flipY);
    if (flipY) {
      pillOrient.className = "pill orient-raw";
      pillOrient.innerHTML = "Raw Disk Order (Row 0 = South / Z=0 Top)";
    } else {
      pillOrient.className = "pill orient-ingame";
      pillOrient.innerHTML = "In-Game North &uarr; (Z+ Top)";
    }
    draw();
  });
  document.getElementById("btnFit").addEventListener("click", fitMap);
  for (const id of ["chkCP", "chkRadius", "chkObj", "chkSold", "chkStatic", "chkCombat"]) {
    document.getElementById(id).addEventListener("change", draw);
  }
  document.getElementById("sideTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tab]");
    if (!btn) return;
    sideTab = btn.getAttribute("data-tab");
    renderSide();
  });

  // Plain scroll wheel zoom (no Ctrl needed!) anchored at pointer
  window.addEventListener("wheel", (e) => {
    if (!stage.contains(e.target) && e.target !== stage) return;
    if (e.deltaY === 0) return;
    e.preventDefault();
    const rect = stage.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const oldScale = scale;
    const factor = e.deltaY < 0 ? 1.18 : 0.85;
    const nextScale = Math.max(0.15, Math.min(14, oldScale * factor));
    const cx = sx - rect.width / 2;
    const cy = sy - rect.height / 2;
    const ratio = nextScale / oldScale;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    scale = nextScale;
    draw();
  }, { passive: false });

  stage.addEventListener("mousedown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    stage.focus({ preventScroll: true });
    isDragging = true;
    movedDuringDrag = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    panStartX = panX;
    panStartY = panY;
    stage.classList.add("dragging");
  });

  window.addEventListener("mousemove", (e) => {
    const rect = stage.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    if (isDragging) {
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if (Math.hypot(dx, dy) > 3) movedDuringDrag = true;
      panX = panStartX + dx;
      panY = panStartY + dy;
      draw();
      return;
    }
    if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
      const [mx, my] = screenToMap(sx, sy);
      const [wx, wz] = mapToWorld(mx, my);
      const sample = sampleTerrainAtWorld(wx, wz);
      const parts = ["X: " + wx.toFixed(1), "Z: " + wz.toFixed(1)];
      if (sample.yMeters != null) parts.push("Y: " + sample.yMeters + "m");
      if (sample.matId != null) parts.push("Mat #" + sample.matId + " (" + sample.matName + ")");
      if (sample.rawCol != null) parts.push("Raw[" + sample.rawCol + "," + sample.rawRow + "]");
      const hit = findPinAtScreen(sx, sy);
      if (hit) parts.push("· " + hit.label);
      hudCursor.textContent = parts.join("  |  ");
      if (hit !== hoveredPin) {
        hoveredPin = hit;
        stage.style.cursor = hit ? "pointer" : "grab";
        draw();
      }
    }
  });

  const endDrag = () => {
    if (!isDragging) return;
    isDragging = false;
    stage.classList.remove("dragging");
  };
  window.addEventListener("mouseup", endDrag);
  window.addEventListener("blur", endDrag);

  stage.addEventListener("click", (e) => {
    if (movedDuringDrag) return;
    const rect = stage.getBoundingClientRect();
    const hit = findPinAtScreen(e.clientX - rect.left, e.clientY - rect.top);
    if (hit) {
      selectedPin = hit;
      sideTab = "tactical";
      renderSide();
      draw();
    }
  });

  stage.addEventListener("dblclick", (e) => {
    const rect = stage.getBoundingClientRect();
    const hit = findPinAtScreen(e.clientX - rect.left, e.clientY - rect.top);
    if (hit && hit.fileLoc) {
      openPinInCon(hit);
    } else {
      fitMap();
    }
  });

  window.addEventListener("resize", draw);

  renderSide();
  fitMap();
})();
</script>
</body>
</html>`;
}

module.exports = {
    KNOWN_GAMEMODE_DIRS,
    parseTerrainCon,
    parseLevelInitMeta,
    parseObjectPlacements,
    parseGamemodeTemplates,
    buildGamemodeData,
    decodeHeightmapRaw,
    decodeMaterialmapRaw,
    decodeMinimapImage,
    buildLevelMapHtml
};
