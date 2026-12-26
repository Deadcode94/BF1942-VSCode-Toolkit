"use strict";

const path = require("path");
const {
    packFloat32B64,
    packIndicesB64,
    formatBytes,
    buildUnified3dHtml
} = require("./viewer_3d");

/**
 * Thin adapter: renders a single StandardMesh (.sm) inside the unified BF1942 3D Studio.
 * Preserves the legacy `buildMeshPreviewHtml(meshData, rsInfo, payload, rawByteLength)` signature.
 */
function buildMeshPreviewHtml(meshData, rsInfo, payload, rawByteLength) {
    const fileName = path.posix.basename(
        String((payload && (payload.rfaMember || payload.relPath || payload.absPath)) || "mesh.sm").replace(/\\/g, "/")
    );
    const sourceText = payload && payload.rfaPath
        ? `${path.basename(payload.rfaPath)} :: ${payload.rfaMember}`
        : ((payload && (payload.absPath || payload.relPath)) || "");

    const bb = (meshData && Array.isArray(meshData.boundingBox)) ? meshData.boundingBox : [-1, 0, -1, 1, 1, 1];
    const center = (meshData && Array.isArray(meshData.center))
        ? meshData.center
        : [(bb[0] + bb[3]) * 0.5, (bb[1] + bb[4]) * 0.5, (bb[2] + bb[5]) * 0.5];
    const radius = Math.max(0.4, Number(meshData && meshData.radius) || 1.0);
    const smAbsPath = (payload && payload.absPath && !payload.rfaPath) ? payload.absPath : "";
    const rsPayload = (rsInfo && rsInfo.rsPayload) || null;
    const rsAbsPath = (rsPayload && rsPayload.absPath && !rsPayload.rfaPath) ? rsPayload.absPath : "";

    const meshId = "single_mesh";
    const totalCols = (meshData && Array.isArray(meshData.collisionMeshes)) ? meshData.collisionMeshes.length : 0;
    const totalLods = (meshData && Array.isArray(meshData.lods)) ? meshData.lods.length : 0;
    const subtitle = `${sourceText}${rawByteLength ? ` · ${formatBytes(rawByteLength)}` : ""} · ${totalLods} LOD(s), ${totalCols} COL(s)`;

    return buildUnified3dHtml({
        mode: "single",
        rootName: fileName,
        rootType: `StandardMesh v${(meshData && meshData.version) || 10}`,
        subtitle,
        boundingBox: bb,
        center,
        radius,
        meshes: {
            [meshId]: {
                name: fileName,
                meshData,
                rsMaterials: (rsInfo && rsInfo.materials) || {},
                smAbsPath,
                rsAbsPath,
                rsPayload,
                smPayload: payload || null
            }
        },
        textures: (rsInfo && rsInfo.textures) || {},
        collisionMaterials: (rsInfo && rsInfo.collisionMaterials) || {},
        parentPcos: (rsInfo && Array.isArray(rsInfo.parentPcos)) ? rsInfo.parentPcos : [],
        envmapOptions: (rsInfo && Array.isArray(rsInfo.envmapOptions)) ? rsInfo.envmapOptions : [],
        defaultEnvmapId: (rsInfo && rsInfo.defaultEnvmapId) || "studio",
        initialEnvmap: (rsInfo && rsInfo.initialEnvmap) || null,
        sourceActions: {
            canLocate: Boolean(payload && payload.rfaPath),
            canReveal: Boolean(payload && (payload.absPath || payload.rfaPath))
        },
        parts: [
            {
                name: fileName.replace(/\.sm$/i, ""),
                key: meshId,
                type: "StandardMesh",
                depth: 0,
                pos: [0, 0, 0],
                rot: [0, 0, 0],
                worldMatrixGl: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                worldCenterGl: [center[0], center[1], -center[2]],
                partRadius: radius,
                meshId,
                meshName: fileName,
                helperKind: "",
                entryRadius: 0,
                isExtra: false,
                canEditTransform: false,
                canEditEntryRadius: false
            }
        ]
    });
}

module.exports = {
    packFloat32B64,
    packIndicesB64,
    buildMeshPreviewHtml
};
