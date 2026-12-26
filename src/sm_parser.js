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

    const facesStartOffset = off;
    const indices = new Uint32Array(numFaces * 3);
    const matIds = new Uint16Array(numFaces);
    for (let i = 0; i < numFaces; i++) {
        indices[i * 3] = buf.readUInt16LE(off);
        indices[i * 3 + 1] = buf.readUInt16LE(off + 2);
        indices[i * 3 + 2] = buf.readUInt16LE(off + 4);
        matIds[i] = buf.readUInt16LE(off + 6);
        off += 8;
    }

    // Parse trailing collision BSP block header (immediately follows faces table):
    //   u32 totalFaceListCount, u32 numBspNodes, u32 bspNumFaces,
    //   followed by bspNumFaces * 32-byte faceNormal records:
    //     3x f32 normal (12B), u32 pad (4B), 3x u32 vertexIndices (12B), u32 materialID (4B @ +28)
    let bspFaceNormalsStartOffset = -1;
    let bspNumFaces = 0;
    if (off + 12 <= endOffset) {
        const candidateNumFaces = buf.readUInt32LE(off + 8);
        const normalsStart = off + 12;
        if (candidateNumFaces === numFaces && normalsStart + candidateNumFaces * 32 <= endOffset) {
            bspFaceNormalsStartOffset = normalsStart;
            bspNumFaces = candidateNumFaces;
        }
    }

    return {
        numVertices: numVerts,
        numTriangles: numFaces,
        facesStartOffset,
        bspFaceNormalsStartOffset,
        bspNumFaces,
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
                specular: [0, 0, 0],
                specularPower: 12.5,
                transparent: false,
                twosided: false,
                lighting: true,
                lightingSpecular: false,
                envmap: false,
                depthWrite: true,
                blendSrc: "",
                blendDest: "",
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
        } else if ((m = /^materialSpecular\s+([\d.+-]+)\s+([\d.+-]+)\s+([\d.+-]+)/i.exec(line))) {
            current.specular = [
                Math.max(0, Math.min(1, parseFloat(m[1]) || 0)),
                Math.max(0, Math.min(1, parseFloat(m[2]) || 0)),
                Math.max(0, Math.min(1, parseFloat(m[3]) || 0))
            ];
        } else if ((m = /^materialSpecularPower\s+([\d.+-]+)/i.exec(line))) {
            current.specularPower = Math.max(0.1, parseFloat(m[1]) || 12.5);
        } else if ((m = /^transparent\s+(true|false|1|0)/i.exec(line))) {
            current.transparent = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^twosided\s+(true|false|1|0)/i.exec(line))) {
            current.twosided = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^lighting\s+(true|false|1|0)/i.exec(line))) {
            current.lighting = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^lightingSpecular\s+(true|false|1|0)/i.exec(line))) {
            current.lightingSpecular = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^envmap\s+(true|false|1|0)/i.exec(line))) {
            current.envmap = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^depthWrite\s+(true|false|1|0)/i.exec(line))) {
            current.depthWrite = (m[1].toLowerCase() === "true" || m[1] === "1");
        } else if ((m = /^blendSrc\s+([a-zA-Z]+)/i.exec(line))) {
            current.blendSrc = m[1].toLowerCase();
        } else if ((m = /^blendDest\s+([a-zA-Z]+)/i.exec(line))) {
            current.blendDest = m[1].toLowerCase();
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

/**
 * Surgically patch uint16 collision face Material IDs inside a StandardMesh (.sm) binary Buffer
 * WITHOUT altering vertex positions, triangle indices, file size, or the trailing collision BSP tree.
 *
 * `edits` is an array of either:
 *   - `{ colIdx, faceIdx, matId }` (single face paint)
 *   - `{ colIdx, fromMatId, toMatId }` (bulk remap all faces with fromMatId in colIdx, or all COLs if colIdx < 0)
 */
function patchSmCollisionMatIds(buffer, edits) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 36) {
        return { ok: false, error: "Invalid .sm buffer." };
    }
    const parsed = parseStandardMesh(buffer);
    if (!parsed.ok) {
        return { ok: false, error: parsed.error || "Failed to parse .sm before patching." };
    }
    const cols = parsed.collisionMeshes || [];
    if (cols.length === 0) {
        return { ok: false, error: "This .sm file has no collision meshes." };
    }

    const out = Buffer.from(buffer);
    let patchedFaces = 0;
    let patchedBspRecords = 0;

    const writeFaceMatId = (col, faceIdx, newId) => {
        const bytePos = col.facesStartOffset + faceIdx * 8 + 6;
        if (bytePos + 2 > out.length) return false;
        out.writeUInt16LE(newId, bytePos);
        patchedFaces++;
        // Also mirror the updated materialID into the BSP faceNormal record (uint32LE @ +28)
        // after verifying its vertex indices match faces[faceIdx] so BF1942's in-game BSP queries see it!
        if (col.bspFaceNormalsStartOffset >= 0 && faceIdx < col.bspNumFaces) {
            const recOff = col.bspFaceNormalsStartOffset + faceIdx * 32;
            if (recOff + 32 <= out.length) {
                const fv0 = out.readUInt16LE(col.facesStartOffset + faceIdx * 8);
                const fv1 = out.readUInt16LE(col.facesStartOffset + faceIdx * 8 + 2);
                const fv2 = out.readUInt16LE(col.facesStartOffset + faceIdx * 8 + 4);
                const bv0 = out.readUInt32LE(recOff + 16);
                const bv1 = out.readUInt32LE(recOff + 20);
                const bv2 = out.readUInt32LE(recOff + 24);
                if (bv0 === fv0 && bv1 === fv1 && bv2 === fv2) {
                    out.writeUInt32LE(newId, recOff + 28);
                    patchedBspRecords++;
                }
            }
        }
        return true;
    };

    for (const ed of (edits || [])) {
        if (!ed || typeof ed !== "object") continue;
        if (Number.isInteger(ed.faceIdx) && Number.isInteger(ed.colIdx)) {
            const col = cols[ed.colIdx];
            if (!col || typeof col.facesStartOffset !== "number") continue;
            if (ed.faceIdx < 0 || ed.faceIdx >= col.numTriangles) continue;
            const newId = Math.max(0, Math.min(65535, Math.round(Number(ed.matId) || 0)));
            writeFaceMatId(col, ed.faceIdx, newId);
        } else if (Number.isFinite(Number(ed.fromMatId)) && Number.isFinite(Number(ed.toMatId))) {
            const fromId = Math.max(0, Math.min(65535, Math.round(Number(ed.fromMatId))));
            const toId = Math.max(0, Math.min(65535, Math.round(Number(ed.toMatId))));
            const targetCols = (Number.isInteger(ed.colIdx) && ed.colIdx >= 0 && ed.colIdx < cols.length)
                ? [cols[ed.colIdx]]
                : cols;
            for (const col of targetCols) {
                if (!col || typeof col.facesStartOffset !== "number") continue;
                for (let f = 0; f < col.numTriangles; f++) {
                    const bytePos = col.facesStartOffset + f * 8 + 6;
                    if (bytePos + 2 <= out.length && out.readUInt16LE(bytePos) === fromId) {
                        writeFaceMatId(col, f, toId);
                    }
                }
            }
        }
    }

    if (out.length !== buffer.length) {
        return { ok: false, error: "Internal length mismatch during .sm patch." };
    }
    const verify = parseStandardMesh(out);
    if (!verify.ok || (verify.collisionMeshes || []).length !== cols.length) {
        return { ok: false, error: "Post-patch .sm round-trip verification failed." };
    }
    return { ok: true, buffer: out, patchedFaces, patchedBspRecords };
}

/**
 * Surgically update properties inside a named `subshader "<name>" { ... }` block of a BF1942 `.rs`
 * shader script while preserving formatting, comments, and all other subshaders untouched.
 */
function patchRsSubshaderText(rsText, subshaderName, updates) {
    if (typeof rsText !== "string" || !subshaderName || !updates || typeof updates !== "object") {
        return { ok: false, error: "Invalid .rs patch arguments." };
    }
    const eol = rsText.includes("\r\n") ? "\r\n" : "\n";
    const lines = rsText.split(/\r?\n/);
    const want = String(subshaderName).toLowerCase();

    let startLine = -1;
    let endLine = -1;
    let depth = 0;
    for (let i = 0; i < lines.length; i++) {
        const clean = lines[i].replace(/\/\/.*$/, "").trim();
        if (startLine < 0) {
            const mSub = /^(?:subshader|shader)\s+"([^"]+)"/i.exec(clean);
            if (mSub && mSub[1].toLowerCase() === want) {
                startLine = i;
                depth = (clean.match(/\{/g) || []).length - (clean.match(/\}/g) || []).length;
                if (depth <= 0 && clean.includes("}")) {
                    endLine = i;
                    break;
                }
            }
        } else {
            depth += (clean.match(/\{/g) || []).length;
            depth -= (clean.match(/\}/g) || []).length;
            if (depth <= 0 && clean.includes("}")) {
                endLine = i;
                break;
            }
        }
    }
    if (startLine < 0 || endLine < 0) {
        return { ok: false, error: `Subshader "${subshaderName}" not found in .rs file.` };
    }

    // Detect indentation inside block
    let indent = "\t";
    for (let i = startLine + 1; i < endLine; i++) {
        const mInd = /^(\s+)\S/.exec(lines[i]);
        if (mInd) { indent = mInd[1]; break; }
    }

    const fmtF = (n) => {
        const v = Math.max(0, Math.min(1, Number(n) || 0));
        return Number(v.toFixed(4)).toString();
    };
    const desired = [];
    if (typeof updates.texture === "string" && updates.texture.trim()) {
        desired.push({ key: "texture", re: /^(\s*)texture\s+/i, line: `${indent}texture "${updates.texture.trim()}";` });
    }
    if (Array.isArray(updates.diffuse) && updates.diffuse.length === 3) {
        const dStr = `${fmtF(updates.diffuse[0])} ${fmtF(updates.diffuse[1])} ${fmtF(updates.diffuse[2])}`;
        desired.push({ key: "materialdiffuse", re: /^(\s*)materialDiffuse\s+/i, line: `${indent}materialDiffuse ${dStr};` });
    }
    if (typeof updates.lighting === "boolean") {
        desired.push({ key: "lighting", re: /^(\s*)lighting\s+/i, line: `${indent}lighting ${updates.lighting ? "true" : "false"};` });
    }
    if (typeof updates.transparent === "boolean") {
        desired.push({ key: "transparent", re: /^(\s*)transparent\s+/i, line: `${indent}transparent ${updates.transparent ? "true" : "false"};` });
    }
    if (typeof updates.twosided === "boolean") {
        desired.push({ key: "twosided", re: /^(\s*)twosided\s+/i, line: `${indent}twosided ${updates.twosided ? "true" : "false"};` });
    }
    if (typeof updates.envmap === "boolean") {
        desired.push({ key: "envmap", re: /^(\s*)envmap\s+/i, line: `${indent}envmap ${updates.envmap ? "true" : "false"};` });
    }
    if (typeof updates.depthWrite === "boolean") {
        desired.push({ key: "depthwrite", re: /^(\s*)depthWrite\s+/i, line: `${indent}depthWrite ${updates.depthWrite ? "true" : "false"};` });
    }
    if (typeof updates.alphaTestRef === "number") {
        if (updates.alphaTestRef > 0) {
            desired.push({ key: "alphatestref", re: /^(\s*)alphaTestRef\s+/i, line: `${indent}alphaTestRef ${fmtF(updates.alphaTestRef)};` });
        } else {
            desired.push({ key: "alphatestref", re: /^(\s*)alphaTestRef\s+/i, remove: true });
        }
    }

    const replaced = new Set();
    const outBody = [];
    for (let i = startLine + 1; i < endLine; i++) {
        const ln = lines[i];
        let handled = false;
        for (const d of desired) {
            if (!replaced.has(d.key) && d.re.test(ln)) {
                replaced.add(d.key);
                if (!d.remove) {
                    const mInd = /^(\s*)/.exec(ln);
                    const curInd = (mInd && mInd[1]) ? mInd[1] : indent;
                    outBody.push(curInd + d.line.trimStart());
                }
                handled = true;
                break;
            }
        }
        if (!handled) outBody.push(ln);
    }
    for (const d of desired) {
        if (!replaced.has(d.key) && !d.remove) {
            outBody.push(d.line);
        }
    }

    const resultLines = [
        ...lines.slice(0, startLine + 1),
        ...outBody,
        ...lines.slice(endLine)
    ];
    return { ok: true, text: resultLines.join(eol) };
}

/**
 * Parse a BF1942 `.rcm` cubemap descriptor (`[CubeMap]` INI) into 6 normalized face paths.
 * Returns `{ px, nx, py, ny, pz, nz }` or `null` if no valid faces were found.
 */
function parseRcmCubemap(rcmText) {
    if (!rcmText || typeof rcmText !== "string") return null;
    const faceMap = {
        positivex: "px",
        negativex: "nx",
        positivey: "py",
        negativey: "ny",
        positivez: "pz",
        negativez: "nz"
    };
    const out = { px: "", nx: "", py: "", ny: "", pz: "", nz: "" };
    let found = 0;
    for (const rawLine of rcmText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith(";") || line.startsWith("#") || line.startsWith("//") || line.startsWith("[")) continue;
        const m = /^(Positive|Negative)([XYZ])\s*=\s*("[^"]+"|\S+)/i.exec(line);
        if (!m) continue;
        const key = faceMap[(m[1] + m[2]).toLowerCase()];
        const val = m[3].replace(/^"|"$/g, "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
        if (key && val) {
            if (!out[key]) found++;
            out[key] = val;
        }
    }
    return found > 0 ? out : null;
}

module.exports = {
    parseStandardMesh,
    parseRsMaterials,
    parseRcmCubemap,
    parseMaterialManagerDefine,
    patchSmCollisionMatIds,
    patchRsSubshaderText
};
