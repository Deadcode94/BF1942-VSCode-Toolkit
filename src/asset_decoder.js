"use strict";

const zlib = require("zlib");

// --- Pure Node.js PNG encoder (zero external dependencies) ---

const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        tbl[n] = c >>> 0;
    }
    return tbl;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "ascii");
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace

    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const dstOff = y * (stride + 1);
        raw[dstOff] = 0; // filter: None
        const srcOff = y * stride;
        raw.set(rgba.subarray(srcOff, srcOff + stride), dstOff + 1);
    }
    const idat = zlib.deflateSync(raw, { level: 3 });
    return Buffer.concat([
        sig,
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", idat),
        pngChunk("IEND", Buffer.alloc(0))
    ]);
}

function downsampleRgba(width, height, rgba, maxDim) {
    if (!maxDim || (width <= maxDim && height <= maxDim)) {
        return { width, height, rgba };
    }
    const scale = maxDim / Math.max(width, height);
    const nw = Math.max(1, Math.round(width * scale));
    const nh = Math.max(1, Math.round(height * scale));
    const out = new Uint8Array(nw * nh * 4);
    const xRatio = width / nw;
    const yRatio = height / nh;

    for (let ny = 0; ny < nh; ny++) {
        const y0 = Math.floor(ny * yRatio);
        const y1 = Math.min(height, Math.max(y0 + 1, Math.floor((ny + 1) * yRatio)));
        for (let nx = 0; nx < nw; nx++) {
            const x0 = Math.floor(nx * xRatio);
            const x1 = Math.min(width, Math.max(x0 + 1, Math.floor((nx + 1) * xRatio)));
            let r = 0, g = 0, b = 0, a = 0, cnt = 0;
            for (let y = y0; y < y1; y++) {
                let rowOff = (y * width + x0) * 4;
                for (let x = x0; x < x1; x++) {
                    r += rgba[rowOff];
                    g += rgba[rowOff + 1];
                    b += rgba[rowOff + 2];
                    a += rgba[rowOff + 3];
                    rowOff += 4;
                    cnt++;
                }
            }
            const dst = (ny * nw + nx) * 4;
            out[dst] = Math.round(r / cnt);
            out[dst + 1] = Math.round(g / cnt);
            out[dst + 2] = Math.round(b / cnt);
            out[dst + 3] = Math.round(a / cnt);
        }
    }
    return { width: nw, height: nh, rgba: out };
}

function detectRgbaHasAlpha(rgba) {
    for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] < 255) return true;
    }
    return false;
}

// --- DDS Decoder (DXT1 / DXT3 / DXT5 + uncompressed RGB/RGBA/Luminance) ---

function rgb565ToRgb888(c, out, idx) {
    const r = (c >> 11) & 31;
    const g = (c >> 5) & 63;
    const b = c & 31;
    out[idx] = (r << 3) | (r >> 2);
    out[idx + 1] = (g << 2) | (g >> 4);
    out[idx + 2] = (b << 3) | (b >> 2);
}

function decodeDxtColorBlock(buf, off, allowTransparent, colors) {
    const c0 = buf.readUInt16LE(off);
    const c1 = buf.readUInt16LE(off + 2);
    rgb565ToRgb888(c0, colors, 0);
    colors[3] = 255;
    rgb565ToRgb888(c1, colors, 4);
    colors[7] = 255;

    if (!allowTransparent || c0 > c1) {
        colors[8] = Math.round((2 * colors[0] + colors[4]) / 3);
        colors[9] = Math.round((2 * colors[1] + colors[5]) / 3);
        colors[10] = Math.round((2 * colors[2] + colors[6]) / 3);
        colors[11] = 255;
        colors[12] = Math.round((colors[0] + 2 * colors[4]) / 3);
        colors[13] = Math.round((colors[1] + 2 * colors[5]) / 3);
        colors[14] = Math.round((colors[2] + 2 * colors[6]) / 3);
        colors[15] = 255;
    } else {
        colors[8] = (colors[0] + colors[4]) >> 1;
        colors[9] = (colors[1] + colors[5]) >> 1;
        colors[10] = (colors[2] + colors[6]) >> 1;
        colors[11] = 255;
        colors[12] = 0;
        colors[13] = 0;
        colors[14] = 0;
        colors[15] = 0;
    }
    return buf.readUInt32LE(off + 4);
}

function decodeDxtSurface(buf, dataOff, width, height, fourCC) {
    const rgba = new Uint8Array(width * height * 4);
    const bxCount = Math.max(1, Math.ceil(width / 4));
    const byCount = Math.max(1, Math.ceil(height / 4));
    const blockBytes = fourCC === "DXT1" ? 8 : 16;
    const colors = new Uint8Array(16);
    const alphas = new Uint8Array(8);

    let off = dataOff;
    for (let by = 0; by < byCount; by++) {
        for (let bx = 0; bx < bxCount; bx++) {
            if (off + blockBytes > buf.length) return rgba;
            let colorOff = off;
            let dxt3AlphaLo = 0;
            let dxt3AlphaHi = 0;
            let dxt5BitsLo = 0;
            let dxt5BitsHi = 0;

            if (fourCC === "DXT3") {
                dxt3AlphaLo = buf.readUInt32LE(off);
                dxt3AlphaHi = buf.readUInt32LE(off + 4);
                colorOff = off + 8;
            } else if (fourCC === "DXT5") {
                const a0 = buf[off];
                const a1 = buf[off + 1];
                alphas[0] = a0;
                alphas[1] = a1;
                if (a0 > a1) {
                    alphas[2] = Math.round((6 * a0 + 1 * a1) / 7);
                    alphas[3] = Math.round((5 * a0 + 2 * a1) / 7);
                    alphas[4] = Math.round((4 * a0 + 3 * a1) / 7);
                    alphas[5] = Math.round((3 * a0 + 4 * a1) / 7);
                    alphas[6] = Math.round((2 * a0 + 5 * a1) / 7);
                    alphas[7] = Math.round((1 * a0 + 6 * a1) / 7);
                } else {
                    alphas[2] = Math.round((4 * a0 + 1 * a1) / 5);
                    alphas[3] = Math.round((3 * a0 + 2 * a1) / 5);
                    alphas[4] = Math.round((2 * a0 + 3 * a1) / 5);
                    alphas[5] = Math.round((1 * a0 + 4 * a1) / 5);
                    alphas[6] = 0;
                    alphas[7] = 255;
                }
                // 48-bit index field: 24 bits low, 24 bits high
                dxt5BitsLo = buf[off + 2] | (buf[off + 3] << 8) | (buf[off + 4] << 16);
                dxt5BitsHi = buf[off + 5] | (buf[off + 6] << 8) | (buf[off + 7] << 16);
                colorOff = off + 8;
            }

            const code = decodeDxtColorBlock(buf, colorOff, fourCC === "DXT1", colors);
            for (let py = 0; py < 4; py++) {
                const y = by * 4 + py;
                if (y >= height) continue;
                for (let px = 0; px < 4; px++) {
                    const x = bx * 4 + px;
                    if (x >= width) continue;
                    const pIdx = py * 4 + px;
                    const ci = ((code >>> (pIdx * 2)) & 3) * 4;
                    const dst = (y * width + x) * 4;
                    rgba[dst] = colors[ci];
                    rgba[dst + 1] = colors[ci + 1];
                    rgba[dst + 2] = colors[ci + 2];
                    if (fourCC === "DXT1") {
                        rgba[dst + 3] = colors[ci + 3];
                    } else if (fourCC === "DXT3") {
                        const a4 = pIdx < 8
                            ? ((dxt3AlphaLo >>> (pIdx * 4)) & 0xf)
                            : ((dxt3AlphaHi >>> ((pIdx - 8) * 4)) & 0xf);
                        rgba[dst + 3] = (a4 << 4) | a4;
                    } else {
                        const ai = pIdx < 8
                            ? ((dxt5BitsLo >>> (pIdx * 3)) & 7)
                            : ((dxt5BitsHi >>> ((pIdx - 8) * 3)) & 7);
                        rgba[dst + 3] = alphas[ai];
                    }
                }
            }
            off += blockBytes;
        }
    }
    return rgba;
}

function maskInfo(mask) {
    if (!mask) return { shift: 0, max: 0 };
    let shift = 0;
    let m = mask >>> 0;
    while ((m & 1) === 0 && shift < 32) {
        m >>>= 1;
        shift++;
    }
    return { shift, max: m };
}

function decodeUncompressedDdsSurface(buf, dataOff, width, height, bpp, rMask, gMask, bMask, aMask, hasAlphaFlag) {
    const rgba = new Uint8Array(width * height * 4);
    const bytesPerPixel = Math.max(1, bpp >> 3);
    const rm = maskInfo(rMask);
    const gm = maskInfo(gMask);
    const bm = maskInfo(bMask);
    const am = maskInfo(aMask);
    const isGray = rm.max > 0 && gm.max === 0 && bm.max === 0;

    let off = dataOff;
    for (let i = 0; i < width * height; i++) {
        if (off + bytesPerPixel > buf.length) break;
        let pix = 0;
        if (bytesPerPixel === 4) pix = buf.readUInt32LE(off);
        else if (bytesPerPixel === 3) pix = buf[off] | (buf[off + 1] << 8) | (buf[off + 2] << 16);
        else if (bytesPerPixel === 2) pix = buf.readUInt16LE(off);
        else pix = buf[off];
        off += bytesPerPixel;

        const r = rm.max ? Math.round((((pix >>> rm.shift) & rm.max) * 255) / rm.max) : 0;
        const g = isGray ? r : (gm.max ? Math.round((((pix >>> gm.shift) & gm.max) * 255) / gm.max) : 0);
        const b = isGray ? r : (bm.max ? Math.round((((pix >>> bm.shift) & bm.max) * 255) / bm.max) : 0);
        const a = (hasAlphaFlag && am.max) ? Math.round((((pix >>> am.shift) & am.max) * 255) / am.max) : 255;

        const dst = i * 4;
        rgba[dst] = r;
        rgba[dst + 1] = g;
        rgba[dst + 2] = b;
        rgba[dst + 3] = a;
    }
    return rgba;
}

function decodeDds(buf, options = {}) {
    if (!buf || buf.length < 128 || buf.toString("ascii", 0, 4) !== "DDS ") {
        return { ok: false, error: "Invalid DDS header" };
    }
    const origHeight = buf.readUInt32LE(12);
    const origWidth = buf.readUInt32LE(16);
    const mipCount = Math.max(1, buf.readUInt32LE(28));
    const pfFlags = buf.readUInt32LE(80);
    const fourCC = buf.toString("ascii", 84, 88).replace(/\0/g, "");
    const rgbBits = buf.readUInt32LE(88);
    const rMask = buf.readUInt32LE(92);
    const gMask = buf.readUInt32LE(96);
    const bMask = buf.readUInt32LE(100);
    const aMask = buf.readUInt32LE(104);

    if (!origWidth || !origHeight || origWidth > 8192 || origHeight > 8192) {
        return { ok: false, error: `Unsupported DDS dimensions: ${origWidth}x${origHeight}` };
    }

    const isFourCC = Boolean(pfFlags & 0x4) && (fourCC === "DXT1" || fourCC === "DXT3" || fourCC === "DXT5");
    const isRgb = Boolean(pfFlags & 0x40) || Boolean(pfFlags & 0x20000);
    if (!isFourCC && !isRgb) {
        return { ok: false, error: `Unsupported DDS pixel format (flags=0x${pfFlags.toString(16)}, fourCC='${fourCC}')` };
    }

    const surfaceSize = (w, h) => {
        if (isFourCC) {
            return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * (fourCC === "DXT1" ? 8 : 16);
        }
        return w * h * Math.max(1, rgbBits >> 3);
    };

    // Fast mipmap pick for hover thumbnails: jump directly to smallest mip >= maxDim
    let targetW = origWidth;
    let targetH = origHeight;
    let dataOff = 128;
    const maxDim = options.maxDim || 0;
    if (maxDim > 0 && mipCount > 1) {
        let w = origWidth;
        let h = origHeight;
        let off = 128;
        for (let m = 0; m < mipCount; m++) {
            const sz = surfaceSize(w, h);
            if (off + sz > buf.length) break;
            targetW = w;
            targetH = h;
            dataOff = off;
            const nextW = Math.max(1, w >> 1);
            const nextH = Math.max(1, h >> 1);
            if (Math.max(nextW, nextH) < maxDim) break;
            off += sz;
            w = nextW;
            h = nextH;
        }
    }

    const rgba = isFourCC
        ? decodeDxtSurface(buf, dataOff, targetW, targetH, fourCC)
        : decodeUncompressedDdsSurface(buf, dataOff, targetW, targetH, rgbBits, rMask, gMask, bMask, aMask, Boolean(pfFlags & 0x1));

    const format = isFourCC
        ? fourCC
        : (Boolean(pfFlags & 0x20000) ? `L${rgbBits}` : (Boolean(pfFlags & 0x1) ? `RGBA${rgbBits}` : `RGB${rgbBits}`));

    return {
        ok: true,
        width: targetW,
        height: targetH,
        origWidth,
        origHeight,
        mipCount,
        format,
        rgba
    };
}

// --- TGA Decoder (uncompressed & RLE, 8/16/24/32-bit) ---

function decodeTga(buf) {
    if (!buf || buf.length < 18) return { ok: false, error: "Invalid TGA header" };
    const idLen = buf[0];
    const colorMapType = buf[1];
    const imageType = buf[2];
    const colorMapLen = buf.readUInt16LE(5);
    const colorMapBits = buf[7];
    const width = buf.readUInt16LE(12);
    const height = buf.readUInt16LE(14);
    const bpp = buf[16];
    const desc = buf[17];

    if (!width || !height || width > 8192 || height > 8192) {
        return { ok: false, error: `Unsupported TGA dimensions: ${width}x${height}` };
    }
    if (imageType !== 2 && imageType !== 3 && imageType !== 10 && imageType !== 11) {
        return { ok: false, error: `Unsupported TGA imageType=${imageType}` };
    }

    const bytesPerPixel = Math.max(1, bpp >> 3);
    const colorMapSize = colorMapType ? colorMapLen * Math.ceil(colorMapBits / 8) : 0;
    let off = 18 + idLen + colorMapSize;
    const totalPixels = width * height;
    const rawPixels = new Uint8Array(totalPixels * 4);

    const readPixel = (dst) => {
        if (off + bytesPerPixel > buf.length) return false;
        if (bytesPerPixel === 4) {
            rawPixels[dst] = buf[off + 2];
            rawPixels[dst + 1] = buf[off + 1];
            rawPixels[dst + 2] = buf[off];
            rawPixels[dst + 3] = buf[off + 3];
        } else if (bytesPerPixel === 3) {
            rawPixels[dst] = buf[off + 2];
            rawPixels[dst + 1] = buf[off + 1];
            rawPixels[dst + 2] = buf[off];
            rawPixels[dst + 3] = 255;
        } else if (bytesPerPixel === 2) {
            const v = buf.readUInt16LE(off);
            const r = (v >> 10) & 31;
            const g = (v >> 5) & 31;
            const b = v & 31;
            rawPixels[dst] = (r << 3) | (r >> 2);
            rawPixels[dst + 1] = (g << 3) | (g >> 2);
            rawPixels[dst + 2] = (b << 3) | (b >> 2);
            rawPixels[dst + 3] = (v & 0x8000) ? 255 : 0;
        } else {
            const g = buf[off];
            rawPixels[dst] = g;
            rawPixels[dst + 1] = g;
            rawPixels[dst + 2] = g;
            rawPixels[dst + 3] = 255;
        }
        off += bytesPerPixel;
        return true;
    };

    if (imageType === 2 || imageType === 3) {
        for (let i = 0; i < totalPixels; i++) {
            if (!readPixel(i * 4)) break;
        }
    } else {
        // RLE-compressed (type 10 or 11)
        let i = 0;
        while (i < totalPixels && off < buf.length) {
            const hdr = buf[off++];
            const count = (hdr & 0x7f) + 1;
            if (hdr & 0x80) {
                const startDst = i * 4;
                if (!readPixel(startDst)) break;
                const r = rawPixels[startDst], g = rawPixels[startDst + 1], b = rawPixels[startDst + 2], a = rawPixels[startDst + 3];
                i++;
                for (let k = 1; k < count && i < totalPixels; k++, i++) {
                    const d = i * 4;
                    rawPixels[d] = r;
                    rawPixels[d + 1] = g;
                    rawPixels[d + 2] = b;
                    rawPixels[d + 3] = a;
                }
            } else {
                for (let k = 0; k < count && i < totalPixels; k++, i++) {
                    if (!readPixel(i * 4)) break;
                }
            }
        }
    }

    // Origin bit 5: 0 = bottom-left (flip vertically), 1 = top-left
    const topOrigin = Boolean(desc & 0x20);
    let rgba = rawPixels;
    if (!topOrigin) {
        rgba = new Uint8Array(totalPixels * 4);
        const stride = width * 4;
        for (let y = 0; y < height; y++) {
            const srcRow = (height - 1 - y) * stride;
            rgba.set(rawPixels.subarray(srcRow, srcRow + stride), y * stride);
        }
    }

    const rleLabel = (imageType === 10 || imageType === 11) ? " RLE" : "";
    return {
        ok: true,
        width,
        height,
        origWidth: width,
        origHeight: height,
        mipCount: 1,
        format: `TGA ${bpp}-bit${rleLabel}`,
        rgba
    };
}

// --- BMP Decoder (uncompressed 8/24/32-bit BI_RGB) ---

function decodeBmp(buf) {
    if (!buf || buf.length < 54 || buf.toString("ascii", 0, 2) !== "BM") {
        return { ok: false, error: "Invalid BMP header" };
    }
    const pixelOff = buf.readUInt32LE(10);
    const dibSize = buf.readUInt32LE(14);
    const width = buf.readInt32LE(18);
    const rawHeight = buf.readInt32LE(22);
    const bpp = buf.readUInt16LE(28);
    const compression = buf.readUInt32LE(30);
    const topDown = rawHeight < 0;
    const height = Math.abs(rawHeight);

    if (compression !== 0 || (bpp !== 8 && bpp !== 24 && bpp !== 32) || width <= 0 || height <= 0 || width > 8192 || height > 8192) {
        return { ok: false, error: `Unsupported BMP (bpp=${bpp}, comp=${compression}, ${width}x${height})` };
    }

    const paletteOff = 14 + dibSize;
    const rgba = new Uint8Array(width * height * 4);
    const rowBytes = Math.floor((bpp * width + 31) / 32) * 4;

    for (let y = 0; y < height; y++) {
        const srcY = topDown ? y : (height - 1 - y);
        const rowOff = pixelOff + srcY * rowBytes;
        for (let x = 0; x < width; x++) {
            const dst = (y * width + x) * 4;
            if (bpp === 24) {
                const p = rowOff + x * 3;
                if (p + 2 >= buf.length) continue;
                rgba[dst] = buf[p + 2];
                rgba[dst + 1] = buf[p + 1];
                rgba[dst + 2] = buf[p];
                rgba[dst + 3] = 255;
            } else if (bpp === 32) {
                const p = rowOff + x * 4;
                if (p + 3 >= buf.length) continue;
                rgba[dst] = buf[p + 2];
                rgba[dst + 1] = buf[p + 1];
                rgba[dst + 2] = buf[p];
                rgba[dst + 3] = buf[p + 3] || 255;
            } else {
                const idx = buf[rowOff + x];
                const pal = paletteOff + idx * 4;
                rgba[dst] = buf[pal + 2] || 0;
                rgba[dst + 1] = buf[pal + 1] || 0;
                rgba[dst + 2] = buf[pal] || 0;
                rgba[dst + 3] = 255;
            }
        }
    }

    return {
        ok: true,
        width,
        height,
        origWidth: width,
        origHeight: height,
        mipCount: 1,
        format: `BMP ${bpp}-bit`,
        rgba
    };
}

function decodeImageToPng(buf, fileName = "", options = {}) {
    if (!buf || !Buffer.isBuffer(buf) || buf.length < 8) {
        return { ok: false, error: "Empty or invalid image buffer" };
    }
    const lowName = String(fileName || "").toLowerCase();

    // Pass-through native PNG
    if (buf.length >= 24 && buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71) {
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        return {
            ok: true,
            pngBase64: buf.toString("base64"),
            width: w,
            height: h,
            origWidth: w,
            origHeight: h,
            mipCount: 1,
            format: "PNG",
            hasAlpha: true,
            byteLength: buf.length
        };
    }

    let decoded;
    if (buf.toString("ascii", 0, 4) === "DDS " || lowName.endsWith(".dds")) {
        decoded = decodeDds(buf, options);
    } else if (buf.toString("ascii", 0, 2) === "BM" || lowName.endsWith(".bmp")) {
        decoded = decodeBmp(buf);
    } else if (lowName.endsWith(".tga")) {
        decoded = decodeTga(buf);
    } else {
        return { ok: false, error: `Unsupported image format: ${fileName}` };
    }

    if (!decoded.ok) return decoded;

    const hasAlpha = detectRgbaHasAlpha(decoded.rgba);
    const scaled = options.maxDim
        ? downsampleRgba(decoded.width, decoded.height, decoded.rgba, options.maxDim)
        : { width: decoded.width, height: decoded.height, rgba: decoded.rgba };
    const pngBuf = encodePng(scaled.width, scaled.height, scaled.rgba);

    return {
        ok: true,
        pngBase64: pngBuf.toString("base64"),
        width: scaled.width,
        height: scaled.height,
        origWidth: decoded.origWidth,
        origHeight: decoded.origHeight,
        mipCount: decoded.mipCount || 1,
        format: decoded.format,
        hasAlpha,
        byteLength: buf.length
    };
}

// --- WAV Header & Waveform Parser ---

function parseWavInfo(buf, bucketCount = 120) {
    if (!buf || !Buffer.isBuffer(buf) || buf.length < 36 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
        return { ok: false, error: "Invalid RIFF/WAVE header" };
    }
    let audioFormat = 0;
    let channels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let dataOff = -1;
    let dataSize = 0;

    let pos = 12;
    while (pos + 8 <= buf.length) {
        const cid = buf.toString("ascii", pos, pos + 4);
        const csz = buf.readUInt32LE(pos + 4);
        if (cid === "fmt " && pos + 8 + 16 <= buf.length) {
            audioFormat = buf.readUInt16LE(pos + 8);
            channels = buf.readUInt16LE(pos + 10);
            sampleRate = buf.readUInt32LE(pos + 12);
            bitsPerSample = buf.readUInt16LE(pos + 22);
        } else if (cid === "data") {
            dataOff = pos + 8;
            dataSize = Math.min(csz, buf.length - dataOff);
            break;
        }
        pos += 8 + csz + (csz & 1);
    }

    if (!sampleRate || !channels || dataOff < 0) {
        return { ok: false, error: "Incomplete WAV chunks" };
    }

    const bytesPerSample = Math.max(1, bitsPerSample >> 3);
    const frameBytes = bytesPerSample * channels;
    const totalFrames = frameBytes > 0 ? Math.floor(dataSize / frameBytes) : 0;
    const durationSec = sampleRate > 0 ? totalFrames / sampleRate : 0;

    // Extract normalized peak waveform buckets for visual playback bar
    const peaks = [];
    if (audioFormat === 1 && totalFrames > 0 && (bitsPerSample === 8 || bitsPerSample === 16)) {
        const buckets = Math.max(16, Math.min(bucketCount, totalFrames));
        const framesPerBucket = totalFrames / buckets;
        for (let b = 0; b < buckets; b++) {
            const fStart = Math.floor(b * framesPerBucket);
            const fEnd = Math.min(totalFrames, Math.max(fStart + 1, Math.floor((b + 1) * framesPerBucket)));
            const step = Math.max(1, Math.floor((fEnd - fStart) / 64));
            let peak = 0;
            for (let f = fStart; f < fEnd; f += step) {
                const off = dataOff + f * frameBytes;
                if (bitsPerSample === 16) {
                    const v = Math.abs(buf.readInt16LE(off)) / 32768;
                    if (v > peak) peak = v;
                } else {
                    const v = Math.abs(buf[off] - 128) / 128;
                    if (v > peak) peak = v;
                }
            }
            peaks.push(Math.round(peak * 1000) / 1000);
        }
    }

    return {
        ok: true,
        audioFormat,
        formatLabel: audioFormat === 1 ? `PCM ${bitsPerSample}-bit` : `Format #${audioFormat}`,
        channels,
        channelLabel: channels === 1 ? "Mono" : (channels === 2 ? "Stereo" : `${channels}ch`),
        sampleRate,
        bitsPerSample,
        durationSec,
        byteLength: buf.length,
        peaks
    };
}

module.exports = {
    encodePng,
    downsampleRgba,
    decodeDds,
    decodeTga,
    decodeBmp,
    decodeImageToPng,
    parseWavInfo
};
