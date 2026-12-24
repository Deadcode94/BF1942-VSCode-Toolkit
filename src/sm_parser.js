"use strict";

/**
 * Clean-room pure-JS binary parser for Battlefield 1942 (Refractor 1) StandardMesh (.sm)
 * files (versions 9 and 10) and companion .rs shader material files.
 *
 * Output coordinates stay in Y-up space (Refractor 1 native Y-up) ready for WebGL rendering.
 */

function readAscii(buf, offset, length) {
    if (length <= 0 || offset + length > buf.length) return "";
    let s = "";
    for (let i = 0; i < length; i++) {
        const ch = buf[offset + i];
        if (ch === 0) break;
        s += String.fromCharCode(ch);
    }
    return s;
}

function parseCollisionSection(buf, startOffset, sectionSize) {
    const endOffset = Math.min(buf.length, startOffset + sectionSize);
    if (endOffset - startOffset < 16) return null;

    // Magic bytes: FA C2 97 EB (0xEB97C2FA LE), version = 5
    const b0 = buf[startOffset];
    const b1 = buf[startOffset + 1];
    const b2 = buf[startOffset + 2];
    const b3 = buf[startOffset + 3];
    if (b0 !== 0xFA || b1 !== 0xC2 || b2 !== 0x97 || b3 !== 0xEB) {
        return null;
    }
    let off = startOffset + 4;
    const colVer = buf.readUInt32LE(off);
    off += 4;
    if (colVer !== 5) return null;

    const numVerts = buf.readUInt32LE(off);
    off += 4;
    if (numVerts > 500000 || off + numVerts * 16 > endOffset) return null;

    const positions = new Float32Array(numVerts * 3);
    for (let i = 0; i < numVerts; i++) {
        positions[i * 3] = buf.readFloatLE(off);
        positions[i * 3 + 1] = buf.readFloatLE(off + 4);
        positions[i * 3 + 2] = buf.readFloatLE(off + 8);
        off += 16; // 3x float32 + 4 trailing alignment/flag bytes
    }

    if (off + 4 > endOffset) return null;
    const numFaces = buf.readUInt32LE(off);
    off += 4;
    if (numFaces > 1000000 || off + numFaces * 8 > endOffset) return null;

    const indices = new Uint32Array(numFaces * 3);
    const matIds = new Uint16Array(numFaces);
    for (let i = 0; i < numFaces; i++) {
        indices[i * 3] = buf.readUInt16LE(off);
        indices[i * 3 + 1] = buf.readUInt16LE(off + 2);
        indices[i * 3 + 2] = buf.readUInt16LE(off + 4);
        matIds[i] = buf.readUInt16LE(off + 6);
        off += 8;
    }

    return {
        numVertices: numVerts,
        numTriangles: numFaces,
        positions: Array.from(positions),
        indices: Array.from(indices),
        matIds: Array.from(matIds)
    };
}

function parseLodBlock(buf, startOffset) {
    let off = startOffset;
    if (off + 4 > buf.length) return null;
    const numMaterials = buf.readUInt32LE(off);
    off += 4;
    if (numMaterials > 512) return null;

    const headers = [];
    for (let m = 0; m < numMaterials; m++) {
        if (off + 4 > buf.length) return null;
        const nameLen = buf.readUInt32LE(off);
        off += 4;
        if (nameLen > 1024 || off + nameLen + 36 > buf.length) return null;
        const name = readAscii(buf, off, nameLen);
        off += nameLen;
        off += 12; // 12 reserved bytes
        const renderType = buf.readUInt32LE(off); off += 4;
        const vertexFormat = buf.readUInt32LE(off); off += 4;
        const vertexByteSize = buf.readUInt32LE(off); off += 4;
        const numVertices = buf.readUInt32LE(off); off += 4;
        const numFaceValues = buf.readUInt32LE(off); off += 4;
        const materialSettings = buf.readUInt32LE(off); off += 4;

        headers.push({
            name,
            renderType,
            vertexFormat,
            vertexByteSize,
            numVertices,
            numFaceValues,
            materialSettings
        });
    }

    const materials = [];
    let totalVertices = 0;
    let totalTriangles = 0;

    for (const h of headers) {
        const stride = h.vertexByteSize >= 12 ? h.vertexByteSize : 32;
        const vertBytes = h.numVertices * stride;
        const idxBytes = h.numFaceValues * 2;
        if (off + vertBytes + idxBytes > buf.length) return null;

        const positions = new Float32Array(h.numVertices * 3);
        const normals = new Float32Array(h.numVertices * 3);
        const uvs = new Float32Array(h.numVertices * 2);

        const hasNormals = stride >= 24;
        const hasUvs = stride >= 32;

        for (let v = 0; v < h.numVertices; v++) {
            const vOff = off + v * stride;
            positions[v * 3] = buf.readFloatLE(vOff);
            positions[v * 3 + 1] = buf.readFloatLE(vOff + 4);
            positions[v * 3 + 2] = buf.readFloatLE(vOff + 8);
            if (hasNormals) {
                normals[v * 3] = buf.readFloatLE(vOff + 12);
                normals[v * 3 + 1] = buf.readFloatLE(vOff + 16);
                normals[v * 3 + 2] = buf.readFloatLE(vOff + 20);
            } else {
                normals[v * 3 + 1] = 1;
            }
            if (hasUvs) {
                uvs[v * 2] = buf.readFloatLE(vOff + 24);
                uvs[v * 2 + 1] = buf.readFloatLE(vOff + 28);
            }
        }
        off += vertBytes;

        const rawIdx = new Uint16Array(h.numFaceValues);
        for (let i = 0; i < h.numFaceValues; i++) {
            rawIdx[i] = buf.readUInt16LE(off + i * 2);
        }
        off += idxBytes;

        // Convert TriangleStrip (renderType 5) or TriangleList (renderType 4) to clean triangle indices
        const triList = [];
        if (h.renderType === 5) {
            for (let i = 0; i + 2 < rawIdx.length; i++) {
                const a = rawIdx[i];
                const b = rawIdx[i + 1];
                const c = rawIdx[i + 2];
                if (a === b || b === c || a === c) continue;
                if ((i & 1) === 0) {
                    triList.push(a, b, c);
                } else {
                    triList.push(a, c, b);
                }
            }
        } else {
            for (let i = 0; i + 2 < rawIdx.length; i += 3) {
                const a = rawIdx[i];
                const b = rawIdx[i + 1];
                const c = rawIdx[i + 2];
                if (a === b || b === c || a === c) continue;
                triList.push(a, b, c);
            }
        }

        const triCount = Math.floor(triList.length / 3);
        totalVertices += h.numVertices;
        totalTriangles += triCount;

        materials.push({
            name: h.name,
            renderType: h.renderType,
            vertexByteSize: stride,
            materialSettings: h.materialSettings,
            numVertices: h.numVertices,
            numTriangles: triCount,
            positions: Array.from(positions),
            normals: Array.from(normals),
            uvs: Array.from(uvs),
            indices: triList
        });
    }

    return {
        nextOffset: off,
        totalVertices,
        totalTriangles,
        materials
    };
}

/**
 * Parse a BF1942 StandardMesh (.sm) binary Buffer.
 */
function parseStandardMesh(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 36) {
        return { ok: false, error: "File is too small to be a valid BF1942 StandardMesh (.sm)." };
    }

    let off = 0;
    const version = buffer.readUInt32LE(off);
    off += 4;
    if (version !== 9 && version !== 10) {
        return { ok: false, error: `Unsupported StandardMesh version ${version} (expected 9 or 10).` };
    }
    off += 4; // reserved 4 bytes

    const bbox = [
        buffer.readFloatLE(off),
        buffer.readFloatLE(off + 4),
        buffer.readFloatLE(off + 8),
        buffer.readFloatLE(off + 12),
        buffer.readFloatLE(off + 16),
        buffer.readFloatLE(off + 20)
    ];
    off += 24;

    let qflag = 0;
    if (version === 10) {
        qflag = buffer[off];
        off += 1;
    }

    if (off + 4 > buffer.length) {
        return { ok: false, error: "Truncated StandardMesh before collision count." };
    }
    const numCollisionMeshes = buffer.readUInt32LE(off);
    off += 4;
    if (numCollisionMeshes > 64) {
        return { ok: false, error: `Invalid collision mesh count (${numCollisionMeshes}).` };
    }

    const collisionMeshes = [];
    for (let c = 0; c < numCollisionMeshes; c++) {
        if (off + 4 > buffer.length) break;
        const sectionSize = buffer.readUInt32LE(off);
        off += 4;
        const sectionStart = off;
        if (sectionStart + sectionSize > buffer.length) break;
        const parsedCol = parseCollisionSection(buffer, sectionStart, sectionSize);
        if (parsedCol) {
            collisionMeshes.push(parsedCol);
        }
        off = sectionStart + sectionSize;
    }

    if (off + 4 > buffer.length) {
        return { ok: false, error: "Truncated StandardMesh before LOD count." };
    }
    const numLods = buffer.readUInt32LE(off);
    off += 4;
    if (numLods > 32) {
        return { ok: false, error: `Invalid LOD count (${numLods}).` };
    }

    const lods = [];
    for (let l = 0; l < numLods; l++) {
        const lod = parseLodBlock(buffer, off);
        if (!lod) break;
        lods.push({
            label: `LOD ${l}`,
            totalVertices: lod.totalVertices,
            totalTriangles: lod.totalTriangles,
            materials: lod.materials
        });
        off = lod.nextOffset;
    }

    // Optional trailing shadow LODs
    const shadowLods = [];
    if (off + 8 <= buffer.length) {
        const hasShadow = buffer.readUInt32LE(off);
        off += 4;
        if (hasShadow === 1 && off + 4 <= buffer.length) {
            const numShadow = buffer.readUInt32LE(off);
            off += 4;
            if (numShadow <= 8) {
                for (let s = 0; s < numShadow; s++) {
                    const slod = parseLodBlock(buffer, off);
                    if (!slod) break;
                    shadowLods.push({
                        label: numShadow > 1 ? `Shadow ${s}` : "Shadow",
                        totalVertices: slod.totalVertices,
                        totalTriangles: slod.totalTriangles,
                        materials: slod.materials
                    });
                    off = slod.nextOffset;
                }
            }
        }
    }

    if (lods.length === 0 && collisionMeshes.length === 0) {
        return { ok: false, error: "No renderable LODs or collision meshes found in this .sm file." };
    }

    // Compute accurate bounds from actual LOD0 vertices if header bbox is empty/degenerate
    let minX = bbox[0], minY = bbox[1], minZ = bbox[2];
    let maxX = bbox[3], maxY = bbox[4], maxZ = bbox[5];
    const invalidBbox = !bbox.every(Number.isFinite) || (minX >= maxX && minY >= maxY && minZ >= maxZ);
    if (invalidBbox) {
        minX = Infinity; minY = Infinity; minZ = Infinity;
        maxX = -Infinity; maxY = -Infinity; maxZ = -Infinity;
        const firstMats = lods.length > 0 ? lods[0].materials : [];
        for (const mat of firstMats) {
            for (let i = 0; i < mat.positions.length; i += 3) {
                const x = mat.positions[i], y = mat.positions[i + 1], z = mat.positions[i + 2];
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
                if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
            }
        }
        if (!Number.isFinite(minX)) { minX = -1; minY = -1; minZ = -1; maxX = 1; maxY = 1; maxZ = 1; }
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const radius = Math.max(0.05, Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5);

    return {
        ok: true,
        version,
        qflag,
        boundingBox: [minX, minY, minZ, maxX, maxY, maxZ],
        dimensions: [dx, dy, dz],
        center: [cx, cy, cz],
        radius,
        lods,
        shadowLods,
        collisionMeshes
    };
}

/**
 * Parse a companion BF1942 .rs shader script into a lowercase-keyed material map.
 * Extracts texture path, diffuse color, transparency, twosided, lighting, and alphaTestRef.
 */
function parseRsMaterials(rsText) {
    const map = {};
    if (!rsText || typeof rsText !== "string") return map;

    const lines = rsText.split(/\r?\n/);
    let current = null;
    let braceDepth = 0;

    for (const rawLine of lines) {
        const line = rawLine.replace(/\/\/.*$/, "").trim();
        if (!line) continue;

        const mSub = /^(?:subshader|shader)\s+"([^"]+)"/i.exec(line);
        if (mSub) {
            const name = mSub[1];
            current = {
                name,
                texture: "",
                diffuse: [0.85, 0.85, 0.85],
                transparent: false,
                twosided: false,
                lighting: true,
                alphaTestRef: 0
            };
            map[name.toLowerCase()] = current;
            braceDepth = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
            continue;
        }

        if (!current) continue;
        braceDepth += (line.match(/\{/g) || []).length;
        braceDepth -= (line.match(/\}/g) || []).length;

        let m;
        if ((m = /^texture\s+(?:"([^"]+)"|([^\s;]+))/i.exec(line))) {
            const tVal = (m[1] || m[2] || "").trim();
            if (!current.texture && tVal) current.texture = tVal;
        } else if ((m = /^materialDiffuse\s+([\d.+-]+)\s+([\d.+-]+)\s+([\d.+-]+)/i.exec(line))) {
            current.diffuse = [
                Math.max(0, Math.min(1, parseFloat(m[1]) || 0)),
                Math.max(0, Math.min(1, parseFloat(m[2]) || 0)),
                Math.max(0, Math.min(1, parseFloat(m[3]) || 0))
            ];
        } else if ((m = /^transparent\s+(true|false|1|0)/i.exec(line))) {
            current.transparent = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^twosided\s+(true|false|1|0)/i.exec(line))) {
            current.twosided = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^lighting\s+(true|false|1|0)/i.exec(line))) {
            current.lighting = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^alphaTestRef\s+([\d.+-]+)/i.exec(line))) {
            current.alphaTestRef = Math.max(0, Math.min(1, parseFloat(m[1]) || 0));
        }

        if (braceDepth <= 0 && line.includes("}")) {
            current = null;
            braceDepth = 0;
        }
    }
    return map;
}

/**
 * Parse Bf1942/Game/materialManagerdefine.con into a map of material ID -> { id, name, attGroup, defGroup, damage }.
 * Uses preceding `rem <name>` comments as human-readable labels (standard BF1942 convention).
 */
function parseMaterialManagerDefine(text) {
    const out = {};
    if (!text || typeof text !== "string") return out;

    const lines = text.split(/\r?\n/);
    let pendingLabel = "";
    let sectionLabel = "";
    let current = null;

    for (const raw of lines) {
        const line = raw.trim();
        if (!line) {
            pendingLabel = "";
            continue;
        }
        const mRem = /^rem\s+(.+)$/i.exec(line);
        if (mRem) {
            const rawComment = mRem[1].trim();
            const isSection = /^\*{2,}/.test(rawComment) && /\*{2,}$/.test(rawComment);
            const cleaned = rawComment.replace(/^\*+|\*+$/g, "").replace(/^[-=]+|[-=]+$/g, "").trim();
            if (cleaned) {
                if (isSection) {
                    sectionLabel = cleaned;
                    pendingLabel = cleaned;
                } else {
                    pendingLabel = cleaned;
                }
            }
            continue;
        }

        let m;
        if ((m = /^MaterialManager\.material\s+(\d+)/i.exec(line))) {
            const id = parseInt(m[1], 10);
            if (!Number.isFinite(id)) continue;
            const name = pendingLabel || (sectionLabel ? `${sectionLabel} #${id}` : `Material #${id}`);
            current = { id, name, attGroup: id, defGroup: id, damage: 0 };
            out[String(id)] = current;
            pendingLabel = "";
        } else if (current) {
            if ((m = /^MaterialManager\.materialAttGroup\s+(\d+)/i.exec(line))) {
                current.attGroup = parseInt(m[1], 10);
            } else if ((m = /^MaterialManager\.materialDefGroup\s+(\d+)/i.exec(line))) {
                current.defGroup = parseInt(m[1], 10);
            } else if ((m = /^MaterialManager\.materialDamage\s+([\d.+-]+)/i.exec(line))) {
                current.damage = parseFloat(m[1]) || 0;
            }
        }
    }
    return out;
}

module.exports = {
    parseStandardMesh,
    parseRsMaterials,
    parseMaterialManagerDefine
};
