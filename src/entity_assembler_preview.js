"use strict";

const { buildUnified3dHtml } = require("./viewer_3d");

// --- Pure Refractor 1 (Left-Handed Y-Up) 4x4 Column-Major Transform Math ---

function mat4IdentityBf() {
    return [
        1, 0, 0, 0,
        0, 1, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1
    ];
}

function mat4MulColMajor(a, b) {
    const out = new Array(16);
    for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
            out[col * 4 + row] =
                a[row] * b[col * 4] +
                a[4 + row] * b[col * 4 + 1] +
                a[8 + row] * b[col * 4 + 2] +
                a[12 + row] * b[col * 4 + 3];
        }
    }
    return out;
}

/**
 * Build a local Refractor 1 (Direct3D left-handed Y-up) 4x4 column-major transform matrix
 * from ObjectTemplate.setPosition (x/y/z) and ObjectTemplate.setRotation (yaw/pitch/roll deg).
 * Intrinsic rotation order: R_y(yaw) * R_x(pitch) * R_z(roll).
 */
function mat4LocalBf(pos, rotDeg) {
    const tx = Number(pos && pos[0]) || 0;
    const ty = Number(pos && pos[1]) || 0;
    const tz = Number(pos && pos[2]) || 0;
    const deg2rad = Math.PI / 180;
    const yaw = (Number(rotDeg && rotDeg[0]) || 0) * deg2rad;
    const pitch = (Number(rotDeg && rotDeg[1]) || 0) * deg2rad;
    const roll = (Number(rotDeg && rotDeg[2]) || 0) * deg2rad;

    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);

    // Left-handed clockwise rotations around +Y (yaw), +X (pitch), +Z (roll)
    const rY = [
        cy, 0, -sy, 0,
        0, 1, 0, 0,
        sy, 0, cy, 0,
        0, 0, 0, 1
    ];
    const rX = [
        1, 0, 0, 0,
        0, cp, sp, 0,
        0, -sp, cp, 0,
        0, 0, 0, 1
    ];
    const rZ = [
        cr, -sr, 0, 0,
        sr, cr, 0, 0,
        0, 0, 1, 0,
        0, 0, 0, 1
    ];

    const rot = mat4MulColMajor(mat4MulColMajor(rY, rX), rZ);
    rot[12] = tx;
    rot[13] = ty;
    rot[14] = tz;
    return rot;
}

/**
 * Convert a BF1942 left-handed column-major 4x4 matrix into WebGL right-handed space
 * via Z-reflection similarity transform: M_gl = S_z * M_bf * S_z, where S_z = diag(1, 1, -1, 1).
 */
function bfMatrixToWebGl(mBf) {
    const out = mBf.slice(0, 16);
    out[2] = -out[2];
    out[6] = -out[6];
    out[8] = -out[8];
    out[9] = -out[9];
    out[14] = -out[14];
    return out;
}

function transformPointBf(mBf, pt) {
    const x = pt[0], y = pt[1], z = pt[2];
    return [
        mBf[0] * x + mBf[4] * y + mBf[8] * z + mBf[12],
        mBf[1] * x + mBf[5] * y + mBf[9] * z + mBf[13],
        mBf[2] * x + mBf[6] * y + mBf[10] * z + mBf[14]
    ];
}

function fmtBfNum(n) {
    const v = Number(n) || 0;
    if (Math.abs(v) < 1e-6) return "0";
    return Number(v.toFixed(4)).toString();
}

function fmtBfVec3(v) {
    return `${fmtBfNum(v[0])}/${fmtBfNum(v[1])}/${fmtBfNum(v[2])}`;
}

/**
 * Surgically update `ObjectTemplate.setPosition` and `ObjectTemplate.setRotation` right after the
 * Nth `ObjectTemplate.addTemplate <childName>` inside `<parentName>`'s ObjectTemplate blocks.
 * Preserves all surrounding lines, comments, and formatting.
 * Returns `{ ok, text, matched, seenCount }` so callers can scan across split files (e.g. Objects.con + Physics.con).
 */
function patchConPartTransformText(conText, parentName, childName, targetOccurrenceIdx, newPos, newRot) {
    if (typeof conText !== "string" || !parentName || !childName) {
        return { ok: false, matched: false, seenCount: 0, error: "Invalid arguments." };
    }
    const eol = conText.includes("\r\n") ? "\r\n" : "\n";
    const lines = conText.split(/\r?\n/);
    const wantParent = String(parentName).toLowerCase();
    const wantChild = String(childName).toLowerCase();

    let inBlockRem = false;
    let curTpl = "";
    let seen = 0;
    let matchIdx = -1;

    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        const low = t.toLowerCase();
        if (!t) continue;
        if (low === "beginrem" || low.startsWith("beginrem ")) { inBlockRem = true; continue; }
        if (low === "endrem" || low.startsWith("endrem ")) { inBlockRem = false; continue; }
        if (inBlockRem || low === "rem" || low.startsWith("rem ")) continue;

        let m;
        if ((m = /^ObjectTemplate\.create\s+\S+\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            continue;
        }
        if ((m = /^ObjectTemplate\.active\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            continue;
        }
        if (curTpl === wantParent && (m = /^ObjectTemplate\.addTemplate\s+(\S+)/i.exec(t))) {
            if (m[1].toLowerCase() === wantChild) {
                if (seen === targetOccurrenceIdx) {
                    matchIdx = i;
                    seen++;
                    break;
                }
                seen++;
            }
        }
    }

    if (matchIdx < 0) {
        return { ok: false, matched: false, seenCount: seen, error: `addTemplate ${childName} (#${targetOccurrenceIdx}) not found under ${parentName}.` };
    }

    let posLine = -1;
    let rotLine = -1;
    let insertAfter = matchIdx;
    const mInd = /^(\s*)/.exec(lines[matchIdx]);
    const indent = (mInd && mInd[1]) ? mInd[1] : "";

    for (let j = matchIdx + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        const low = t.toLowerCase();
        if (!t) break;
        if (low === "rem" || low.startsWith("rem ") || low.startsWith("beginrem")) break;
        if (/^ObjectTemplate\.(?:create|active|addTemplate|setActiveTemplate|removeTemplate)\b/i.test(t)) break;
        if (/^ObjectTemplate\.(?:setPosition|position)\s+/i.test(t)) {
            posLine = j;
            insertAfter = j;
        } else if (/^ObjectTemplate\.(?:setRotation|rotation)\s+/i.test(t)) {
            rotLine = j;
            insertAfter = j;
        } else if (!/^ObjectTemplate\./i.test(t)) {
            break;
        }
    }

    const posStr = fmtBfVec3(newPos || [0, 0, 0]);
    const rotStr = fmtBfVec3(newRot || [0, 0, 0]);
    const hasNonZeroPos = (newPos || [0, 0, 0]).some((v) => Math.abs(Number(v) || 0) > 1e-6);
    const hasNonZeroRot = (newRot || [0, 0, 0]).some((v) => Math.abs(Number(v) || 0) > 1e-6);

    const out = lines.slice();
    if (posLine >= 0) {
        out[posLine] = `${indent}ObjectTemplate.setPosition ${posStr}`;
    }
    if (rotLine >= 0) {
        out[rotLine] = `${indent}ObjectTemplate.setRotation ${rotStr}`;
    }
    const toInsert = [];
    if (posLine < 0 && hasNonZeroPos) {
        toInsert.push(`${indent}ObjectTemplate.setPosition ${posStr}`);
    }
    if (rotLine < 0 && hasNonZeroRot) {
        toInsert.push(`${indent}ObjectTemplate.setRotation ${rotStr}`);
    }
    if (toInsert.length > 0) {
        out.splice(insertAfter + 1, 0, ...toInsert);
    }

    return { ok: true, matched: true, seenCount: seen, text: out.join(eol) };
}

/**
 * Surgically update (or insert) `ObjectTemplate.setEntryRadius <val>` inside an EntryPoint template block.
 */
function patchConEntryRadiusText(conText, templateName, newRadius) {
    if (typeof conText !== "string" || !templateName) {
        return { ok: false, error: "Invalid arguments." };
    }
    const eol = conText.includes("\r\n") ? "\r\n" : "\n";
    const lines = conText.split(/\r?\n/);
    const want = String(templateName).toLowerCase();

    let inBlockRem = false;
    let curTpl = "";
    let createLine = -1;
    let radiusLine = -1;

    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        const low = t.toLowerCase();
        if (!t) continue;
        if (low === "beginrem" || low.startsWith("beginrem ")) { inBlockRem = true; continue; }
        if (low === "endrem" || low.startsWith("endrem ")) { inBlockRem = false; continue; }
        if (inBlockRem || low === "rem" || low.startsWith("rem ")) continue;

        let m;
        if ((m = /^ObjectTemplate\.create\s+\S+\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            if (curTpl === want && createLine < 0) createLine = i;
            continue;
        }
        if ((m = /^ObjectTemplate\.active\s+(\S+)/i.exec(t))) {
            curTpl = m[1].toLowerCase();
            if (curTpl === want && createLine < 0) createLine = i;
            continue;
        }
        if (curTpl === want && /^ObjectTemplate\.(?:setEntryRadius|entryRadius)\s+/i.test(t)) {
            radiusLine = i;
        }
    }

    if (createLine < 0 && radiusLine < 0) {
        return { ok: false, error: `EntryPoint template '${templateName}' not found.` };
    }
    const valStr = fmtBfNum(Math.max(0.05, Number(newRadius) || 1.0));
    const out = lines.slice();
    if (radiusLine >= 0) {
        const mInd = /^(\s*)/.exec(out[radiusLine]);
        const ind = (mInd && mInd[1]) ? mInd[1] : "";
        out[radiusLine] = `${ind}ObjectTemplate.setEntryRadius ${valStr}`;
    } else {
        const mInd = /^(\s*)/.exec(out[createLine]);
        const ind = (mInd && mInd[1]) ? mInd[1] : "";
        out.splice(createLine + 1, 0, `${ind}ObjectTemplate.setEntryRadius ${valStr}`);
    }
    return { ok: true, text: out.join(eol) };
}

/**
 * Thin adapter: renders a hierarchical assembled ObjectTemplate inside the unified BF1942 3D Studio.
 */
function buildAssembledEntityHtml(assembly) {
    const parts = Array.isArray(assembly.parts) ? assembly.parts : [];
    const meshCount = Object.keys(assembly.meshes || {}).length;
    const modName = String(assembly.modName || "bf1942");
    return buildUnified3dHtml({
        mode: "assembly",
        rootName: String(assembly.rootName || "Entity"),
        rootType: String(assembly.rootType || "ObjectTemplate"),
        modName,
        subtitle: `Mod: ${modName} · ${parts.length} node(s) · ${meshCount} unique .sm mesh(es)`,
        boundingBox: assembly.boundingBox,
        center: assembly.center,
        radius: assembly.radius,
        meshes: assembly.meshes || {},
        textures: assembly.textures || {},
        collisionMaterials: assembly.collisionMaterials || {},
        envmapOptions: Array.isArray(assembly.envmapOptions) ? assembly.envmapOptions : [],
        defaultEnvmapId: assembly.defaultEnvmapId || "studio",
        initialEnvmap: assembly.initialEnvmap || null,
        parts,
        parentPcos: Array.isArray(assembly.parentPcos) ? assembly.parentPcos : []
    });
}

module.exports = {
    mat4IdentityBf,
    mat4MulColMajor,
    mat4LocalBf,
    bfMatrixToWebGl,
    transformPointBf,
    patchConPartTransformText,
    patchConEntryRadiusText,
    buildAssembledEntityHtml
};
