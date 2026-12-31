"use strict";

/**
 * Clean-room MIT pure-JavaScript Refractor Flat Archive (.rfa v1.0 / v1.1) reader/writer
 * and LZO1X-1 block decompressor/compressor for Battlefield 1942 (Refractor 1).
 *
 * Zero external dependencies: uses only built-in Node.js modules (`fs`, `path`, `crypto`).
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const RFA_HEADER_SIZE_V10 = 156; // 0x9C bytes before first file entry in RFA v1.0
const RFA_V11_SIGNATURE = "Refractor2 FlatArchive";
const RFA_V11_PREFIX_SIZE = 28; // "Refractor2 FlatArchive 1.1  "
const RFA_BLOCK_SIZE = 32768; // 0x8000 (32 KiB) standard Refractor 1 LZO block size
const MAX_RFA_INDEX_CACHE = 96;

const SM_COL_MAGIC = Buffer.from([0xfa, 0xc2, 0x97, 0xeb, 0x05, 0x00, 0x00, 0x00]);

const JUNK_DIR_NAMES = new Set([".git", ".vscode", "__pycache__", ".cache", "node_modules"]);
const JUNK_FILE_NAMES = new Set(["thumbs.db", ".ds_store", "desktop.ini"]);
const JUNK_EXTENSIONS = [".bak", ".tmp", ".lst", ".pid", ".bf42tmp", ".original"];

const UNPACKED_MOD_SIBLING_DIRS = [
    "bf1942",
    "animations",
    "standardmesh",
    "texture",
    "sound",
    "menu",
    "mods",
    "ai",
    "treemesh"
];

const CANONICAL_MOD_ARCHIVE_DIRS = new Set([
    "ai",
    "animations",
    "font",
    "menu",
    "movies",
    "music",
    "objects",
    "shaders",
    "sound",
    "standardmesh",
    "texture",
    "treemesh",
    "water"
]);

const RE_RFA_PATCH_STEM = /^(.*?)(?:_(\d{1,4}))?$/;

class RfaError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "RfaError";
        this.code = code || "RFA_RUNTIME_ERROR";
    }
}

// ============================================================================
// 1. Clean-Room LZO1X-1 Decompressor & Compressor
// ============================================================================

/**
 * Decompress a raw LZO1X bitstream into `targetBuf` (if provided) or a freshly allocated Buffer.
 *
 * Implements the public LZO1X bitstream specification (M1/M2/M3/M4 match encodings,
 * multi-255 zero-byte length extensions, overlapping byte-by-byte RLE copies, and
 * the 3-byte `11 00 00` M4-offset-0 EOF marker).
 *
 * @param {Buffer|Uint8Array} src Compressed LZO1X block bytes
 * @param {number} [expectedOutLen=0] Expected uncompressed byte count (0 = grow dynamically)
 * @param {Buffer} [targetBuf] Optional pre-allocated destination slice of length `expectedOutLen`
 * @returns {Buffer} Decompressed bytes
 */
function lzo1xDecompress(src, expectedOutLen = 0, targetBuf = null) {
    const srcLen = src ? src.length : 0;
    if (expectedOutLen === 0 && targetBuf && targetBuf.length === 0) {
        return targetBuf;
    }
    if (srcLen < 3) {
        if (srcLen === 0 && expectedOutLen === 0) return Buffer.alloc(0);
        throw new RfaError("RFA_CORRUPT_LZO", `Truncated LZO1X block (${srcLen} bytes).`);
    }

    const fixedTarget = Boolean(targetBuf && expectedOutLen > 0 && targetBuf.length === expectedOutLen);
    let dst = fixedTarget
        ? targetBuf
        : Buffer.allocUnsafe(expectedOutLen > 0 ? expectedOutLen : Math.max(256, srcLen * 4));

    function ensureCap(needed) {
        if (needed <= dst.length) return;
        if (fixedTarget) {
            throw new RfaError(
                "RFA_CORRUPT_LZO",
                `LZO1X block output overflow (needed ${needed} bytes, expected ${expectedOutLen}).`
            );
        }
        let nextCap = dst.length;
        while (nextCap < needed) nextCap *= 2;
        const grown = Buffer.allocUnsafe(nextCap);
        dst.copy(grown, 0, 0);
        dst = grown;
    }

    let ip = 0;
    let op = 0;
    let t = 0;

    // State machine mode before entering loop:
    //   0 = outer loop (read t = src[ip++]; t < 16 is >=4-byte literal run, t >= 16 is match)
    //   1 = first_literal_run (read t = src[ip++]; t < 16 is special 3-byte M2+0x800 match, t >= 16 is match)
    //   2 = match_next (read t = src[ip++]; t < 16 is 2-byte M1 match, t >= 16 is match)
    //   3 = match (t already loaded!)
    let state = 0;

    if (src[0] > 17) {
        t = src[ip++] - 17;
        if (ip + t > srcLen) {
            throw new RfaError("RFA_CORRUPT_LZO", "LZO1X initial literal run exceeds input buffer.");
        }
        ensureCap(op + t);
        for (let i = 0; i < t; i++) {
            dst[op++] = src[ip++];
        }
        state = t < 4 ? 2 : 1;
    }

    let eofReached = false;

    while (!eofReached) {
        if (state === 0) {
            if (ip >= srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Unexpected end of LZO1X stream in outer loop.");
            }
            t = src[ip++];
            if (t >= 16) {
                state = 3;
                continue;
            }
            // Literal run of >= 4 bytes
            let litLen = t;
            if (litLen === 0) {
                while (ip < srcLen && src[ip] === 0) {
                    litLen += 255;
                    ip++;
                }
                if (ip >= srcLen) {
                    throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X extended literal length.");
                }
                litLen += 15 + src[ip++];
            }
            litLen += 3;
            if (ip + litLen > srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "LZO1X literal run exceeds input buffer.");
            }
            ensureCap(op + litLen);
            if (litLen >= 16 && Buffer.isBuffer(src)) {
                src.copy(dst, op, ip, ip + litLen);
                ip += litLen;
                op += litLen;
            } else {
                for (let i = 0; i < litLen; i++) {
                    dst[op++] = src[ip++];
                }
            }
            state = 1;
            continue;
        }

        if (state === 1) {
            if (ip >= srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Unexpected end of LZO1X stream after literal run.");
            }
            t = src[ip++];
            if (t >= 16) {
                state = 3;
                continue;
            }
            // Special 3-byte match at offset 0x0801..0x0c00 immediately after a >=4-byte literal run
            if (ip >= srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X post-literal match.");
            }
            let mPos = op - (1 + 0x0800) - (t >> 2) - (src[ip++] << 2);
            if (mPos < 0) {
                throw new RfaError("RFA_CORRUPT_LZO", `LZO1X lookbehind underflow (${mPos}).`);
            }
            ensureCap(op + 3);
            dst[op++] = dst[mPos++];
            dst[op++] = dst[mPos++];
            dst[op++] = dst[mPos++];
            const next = t & 3;
            if (next === 0) {
                state = 0;
            } else {
                if (ip + next > srcLen) {
                    throw new RfaError("RFA_CORRUPT_LZO", "LZO1X trailing literals exceed input buffer.");
                }
                ensureCap(op + next);
                for (let i = 0; i < next; i++) dst[op++] = src[ip++];
                state = 2;
            }
            continue;
        }

        if (state === 2) {
            if (ip >= srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Unexpected end of LZO1X stream before match.");
            }
            t = src[ip++];
            state = 3;
        }

        // state === 3: decode match opcode `t`
        let mPos = 0;
        let mLen = 0;
        let next = 0;

        if (t >= 64) {
            // M2 match: length 3..8, distance 1..2048
            if (ip >= srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X M2 match.");
            }
            mPos = op - 1 - ((t >> 2) & 7) - (src[ip++] << 3);
            mLen = (t >> 5) + 1;
            next = t & 3;
        } else if (t >= 32) {
            // M3 match: length 3..33+, distance 1..16384
            mLen = t & 31;
            if (mLen === 0) {
                while (ip < srcLen && src[ip] === 0) {
                    mLen += 255;
                    ip++;
                }
                if (ip >= srcLen) {
                    throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X extended M3 match length.");
                }
                mLen += 31 + src[ip++];
            }
            mLen += 2;
            if (ip + 2 > srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X M3 offset.");
            }
            const v = src[ip] | (src[ip + 1] << 8);
            ip += 2;
            mPos = op - 1 - (v >> 2);
            next = v & 3;
        } else if (t >= 16) {
            // M4 match: length 3..9+, distance 16385..49151, or EOF sentinel when offset == 0
            let mOff = (t & 8) << 11;
            mLen = t & 7;
            if (mLen === 0) {
                while (ip < srcLen && src[ip] === 0) {
                    mLen += 255;
                    ip++;
                }
                if (ip >= srcLen) {
                    throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X extended M4 match length.");
                }
                mLen += 7 + src[ip++];
            }
            if (ip + 2 > srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X M4 offset.");
            }
            const v = src[ip] | (src[ip + 1] << 8);
            ip += 2;
            mOff += (v >> 2);
            if (mOff === 0) {
                eofReached = true;
                break;
            }
            mPos = op - 0x4000 - mOff;
            mLen += 2;
            next = v & 3;
        } else {
            // M1 short match (only valid in MATCH_NEXT): length 2, distance 1..1024
            if (ip >= srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "Truncated LZO1X M1 match.");
            }
            mPos = op - 1 - (t >> 2) - (src[ip++] << 2);
            mLen = 2;
            next = t & 3;
        }

        if (mPos < 0) {
            throw new RfaError("RFA_CORRUPT_LZO", `LZO1X match lookbehind underflow (${mPos} at op=${op}).`);
        }
        ensureCap(op + mLen);
        // Must copy forward byte-by-byte when mPos + mLen > op (overlapping RLE match)
        if (op - mPos >= mLen && mLen >= 16) {
            dst.copy(dst, op, mPos, mPos + mLen);
            op += mLen;
        } else {
            for (let i = 0; i < mLen; i++) {
                dst[op++] = dst[mPos++];
            }
        }

        if (next === 0) {
            state = 0;
        } else {
            if (ip + next > srcLen) {
                throw new RfaError("RFA_CORRUPT_LZO", "LZO1X trailing literals exceed input buffer.");
            }
            ensureCap(op + next);
            for (let i = 0; i < next; i++) {
                dst[op++] = src[ip++];
            }
            state = 2;
        }
    }

    if (expectedOutLen > 0 && op !== expectedOutLen) {
        throw new RfaError(
            "RFA_SIZE_MISMATCH",
            `Decompressed LZO1X size mismatch: got ${op} bytes, expected ${expectedOutLen}.`
        );
    }
    return fixedTarget ? dst : dst.subarray(0, op);
}

// Reusable 16K-slot hash dictionary for LZO1X-1 block compression (avoids GC churn)
const _lzoHashTable = new Int32Array(16384);

function _emitLiterals(src, anchor, litLen, out, op, prevLowBitsPos) {
    if (litLen <= 0) return op;
    if (litLen <= 3) {
        if (anchor === 0) {
            out[op++] = 17 + litLen;
        } else {
            out[prevLowBitsPos] |= litLen;
        }
    } else if (anchor === 0 && litLen <= 238) {
        out[op++] = 17 + litLen;
    } else if (litLen <= 18) {
        out[op++] = litLen - 3;
    } else {
        let rem = litLen - 18;
        out[op++] = 0;
        while (rem > 255) {
            out[op++] = 0;
            rem -= 255;
        }
        out[op++] = rem;
    }
    for (let i = 0; i < litLen; i++) {
        out[op++] = src[anchor + i];
    }
    return op;
}

/**
 * Compress an uncompressed Buffer/Uint8Array into a standard LZO1X-1 bitstream.
 *
 * Compatible with `BF1942.exe`, `BF1942_r.exe`, `python-lzo`, and `lzo1xDecompress`.
 *
 * @param {Buffer|Uint8Array} src Uncompressed input bytes
 * @returns {Buffer} Compressed LZO1X-1 bytes (always terminated by `11 00 00`)
 */
function lzo1xCompress(src) {
    const inLen = src ? src.length : 0;
    if (inLen === 0) {
        return Buffer.from([0x11, 0x00, 0x00]);
    }

    // Worst-case LZO1X expansion upper bound: inLen + inLen/16 + 64 + 3
    const maxOut = inLen + (inLen >>> 4) + 67;
    const out = Buffer.allocUnsafe(maxOut);
    let op = 0;

    if (inLen < 13) {
        op = _emitLiterals(src, 0, inLen, out, op, -1);
        out[op++] = 0x11;
        out[op++] = 0x00;
        out[op++] = 0x00;
        return Buffer.from(out.subarray(0, op));
    }

    const dict = _lzoHashTable;
    dict.fill(0);

    const ipEnd = inLen - 5; // keep 5 trailing bytes safe for 4-byte reads
    let anchor = 0;
    let ip = 4;
    let prevLowBitsPos = -1;

    // Seed initial position 0 into hash table
    const v0 = (src[0] | (src[1] << 8) | (src[2] << 16) | (src[3] << 24)) >>> 0;
    dict[((v0 * 0x1824429d) >>> 18) & 0x3fff] = 0;

    while (ip < ipEnd) {
        const v = (src[ip] | (src[ip + 1] << 8) | (src[ip + 2] << 16) | (src[ip + 3] << 24)) >>> 0;
        const h1 = ((v * 0x1824429d) >>> 18) & 0x3fff;
        let mPos = dict[h1];
        let dist = ip - mPos;

        let matched = false;
        let is3ByteM2 = false;

        if (dist > 0 && dist <= 0xbfff) {
            if (
                src[mPos] === src[ip] &&
                src[mPos + 1] === src[ip + 1] &&
                src[mPos + 2] === src[ip + 2]
            ) {
                if (src[mPos + 3] === src[ip + 3]) {
                    matched = true;
                } else if (dist <= 0x0800) {
                    matched = true;
                    is3ByteM2 = true;
                }
            }
        }

        if (!matched) {
            const h2 = (h1 ^ 0x07ff) & 0x3fff;
            const mPos2 = dict[h2];
            const dist2 = ip - mPos2;
            if (
                dist2 > 0 &&
                dist2 <= 0xbfff &&
                src[mPos2] === src[ip] &&
                src[mPos2 + 1] === src[ip + 1] &&
                src[mPos2 + 2] === src[ip + 2] &&
                src[mPos2 + 3] === src[ip + 3]
            ) {
                mPos = mPos2;
                dist = dist2;
                matched = true;
            }
            dict[h2] = dict[h1];
            dict[h1] = ip;
        } else {
            dict[h1] = ip;
        }

        if (!matched) {
            // Adaptive step acceleration on long incompressible runs
            ip += 1 + ((ip - anchor) >>> 5);
            continue;
        }

        // Flush pending literals [anchor .. ip)
        const litLen = ip - anchor;
        op = _emitLiterals(src, anchor, litLen, out, op, prevLowBitsPos);

        // Measure full match length
        let mLen = is3ByteM2 ? 3 : 4;
        if (!is3ByteM2) {
            const maxLen = inLen - ip;
            while (mLen < maxLen && src[mPos + mLen] === src[ip + mLen]) {
                mLen++;
            }
        }

        // Encode match (always M2, M3, or M4 so opcode byte is >= 16)
        if (mLen <= 8 && dist <= 0x0800) {
            // M2: 3..8 bytes, distance 1..2048
            const d0 = dist - 1;
            prevLowBitsPos = op;
            out[op++] = ((mLen - 1) << 5) | ((d0 & 7) << 2);
            out[op++] = (d0 >>> 3) & 0xff;
        } else if (dist <= 0x4000) {
            // M3: 3..N bytes, distance 1..16384
            const d0 = dist - 1;
            if (mLen <= 33) {
                out[op++] = 0x20 | (mLen - 2);
            } else {
                let rem = mLen - 33;
                out[op++] = 0x20;
                while (rem > 255) {
                    out[op++] = 0;
                    rem -= 255;
                }
                out[op++] = rem;
            }
            prevLowBitsPos = op;
            out[op++] = (d0 << 2) & 0xfc;
            out[op++] = (d0 >>> 6) & 0xff;
        } else {
            // M4: 3..N bytes, distance 16385..49151
            const d0 = dist - 0x4000;
            const hi = (d0 & 0x4000) >>> 11; // 0 or 8
            const lo = d0 & 0x3fff;
            if (mLen <= 9) {
                out[op++] = 0x10 | hi | (mLen - 2);
            } else {
                let rem = mLen - 9;
                out[op++] = 0x10 | hi;
                while (rem > 255) {
                    out[op++] = 0;
                    rem -= 255;
                }
                out[op++] = rem;
            }
            prevLowBitsPos = op;
            out[op++] = (lo << 2) & 0xfc;
            out[op++] = (lo >>> 6) & 0xff;
        }

        ip += mLen;
        anchor = ip;
    }

    // Flush remaining trailing literals + EOF sentinel
    const tailLen = inLen - anchor;
    op = _emitLiterals(src, anchor, tailLen, out, op, prevLowBitsPos);
    out[op++] = 0x11;
    out[op++] = 0x00;
    out[op++] = 0x00;

    return Buffer.from(out.subarray(0, op));
}

// ============================================================================
// 2. RFA v1.0 / v1.1 Archive Reader & LRU Header Index Cache
// ============================================================================

const _rfaIndexCache = new Map();

function normalizeRfaMember(pathStr) {
    return String(pathStr || "").replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

function _looksLikeValidDirTable(buf) {
    if (!buf || buf.length < 4) return false;
    const count = buf.readUInt32LE(0);
    if (count === 0) return buf.length <= 16;
    if (count > 200000 || buf.length < 8) return false;
    const firstStrLen = buf.readUInt32LE(4);
    if (firstStrLen === 0 || firstStrLen > 512 || 8 + firstStrLen + 24 > buf.length) return false;
    for (let i = 0; i < Math.min(firstStrLen, 16); i++) {
        const ch = buf[8 + i];
        if (ch < 32 || ch >= 127) return false;
    }
    return true;
}

function _readRfaIndexFromDisk(rfaPath) {
    const resolved = path.resolve(rfaPath);
    let fd;
    try {
        fd = fs.openSync(resolved, "r");
    } catch (err) {
        throw new RfaError("RFA_OPEN_ERROR", `Could not open .rfa archive '${resolved}': ${err.message}`);
    }

    try {
        const st = fs.fstatSync(fd);
        if (st.size < 12) {
            throw new RfaError("RFA_CORRUPT_HEADER", `Archive '${resolved}' is too small (${st.size} bytes).`);
        }

        const hdrLen = Math.min(64, st.size);
        const hdr = Buffer.allocUnsafe(hdrLen);
        fs.readSync(fd, hdr, 0, hdrLen, 0);

        const sig = hdrLen >= RFA_V11_PREFIX_SIZE
            ? hdr.subarray(0, RFA_V11_PREFIX_SIZE).toString("latin1")
            : "";
        const isV11 = sig.startsWith(RFA_V11_SIGNATURE);
        const hdrBase = isV11 ? RFA_V11_PREFIX_SIZE : 0;

        const rawDirOffset = hdr.readUInt32LE(hdrBase);
        const isCompressed = hdr.readUInt32LE(hdrBase + 4);
        if (isCompressed !== 0 && isCompressed !== 1) {
            throw new RfaError(
                "RFA_CORRUPT_HEADER",
                `Unsupported .rfa compression flag (${isCompressed}) in '${resolved}'.`
            );
        }

        // Determine whether v1.1 offsets are relative to file start (0) or after 28-byte signature
        let dataBaseOffset = 0;
        let dirAbsOffset = rawDirOffset;
        if (isV11) {
            let probe0 = null;
            if (rawDirOffset < st.size) {
                probe0 = Buffer.allocUnsafe(Math.min(600, st.size - rawDirOffset));
                fs.readSync(fd, probe0, 0, probe0.length, rawDirOffset);
            }
            if (!_looksLikeValidDirTable(probe0) && (RFA_V11_PREFIX_SIZE + rawDirOffset) < st.size) {
                const altOff = RFA_V11_PREFIX_SIZE + rawDirOffset;
                const probe28 = Buffer.allocUnsafe(Math.min(600, st.size - altOff));
                fs.readSync(fd, probe28, 0, probe28.length, altOff);
                if (_looksLikeValidDirTable(probe28)) {
                    dataBaseOffset = RFA_V11_PREFIX_SIZE;
                    dirAbsOffset = altOff;
                }
            }
        }

        if (dirAbsOffset >= st.size) {
            throw new RfaError(
                "RFA_CORRUPT_HEADER",
                `Invalid directory offset (${dirAbsOffset} >= ${st.size}) in '${resolved}'.`
            );
        }

        const dirLen = st.size - dirAbsOffset;
        const dirBuf = Buffer.allocUnsafe(dirLen);
        fs.readSync(fd, dirBuf, 0, dirLen, dirAbsOffset);

        let pos = 0;
        const entryCount = dirBuf.readUInt32LE(pos);
        pos += 4;

        const entries = new Array(entryCount);
        const byNorm = new Map();
        const firstByNorm = new Map();

        for (let i = 0; i < entryCount; i++) {
            if (pos + 4 > dirLen) {
                throw new RfaError("RFA_CORRUPT_DIRECTORY", `Truncated directory entry #${i} in '${resolved}'.`);
            }
            const strLen = dirBuf.readUInt32LE(pos);
            pos += 4;
            if (strLen > 2048 || pos + strLen + 24 > dirLen) {
                throw new RfaError("RFA_CORRUPT_DIRECTORY", `Invalid member path length (${strLen}) in '${resolved}'.`);
            }
            const memberPath = dirBuf.subarray(pos, pos + strLen).toString("latin1");
            pos += strLen;

            const compressedSize = dirBuf.readUInt32LE(pos);
            const uncompressedSize = dirBuf.readUInt32LE(pos + 4);
            const dataOffset = dirBuf.readUInt32LE(pos + 8);
            pos += 24; // 6 x uint32 (compSz, uncompSz, dataOff, unk1, unk2, unk3)

            const norm = normalizeRfaMember(memberPath);
            const rec = {
                path: memberPath,
                norm,
                size: uncompressedSize,
                compressedSize,
                dataOffset
            };
            entries[i] = rec;
            byNorm.set(norm, rec);
            if (!firstByNorm.has(norm)) {
                firstByNorm.set(norm, rec);
            }
        }

        return {
            rfaPath: resolved,
            stamp: `${st.mtimeMs}:${st.size}`,
            fileSize: st.size,
            isV11,
            isCompressed: isCompressed === 1,
            dataBaseOffset,
            directoryOffset: dirAbsOffset,
            entries,
            byNorm,
            firstByNorm
        };
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Return cached parsed directory metadata for `rfaPath`, re-reading only if mtime/size changed.
 */
function getRfaIndex(rfaPath) {
    const resolved = path.resolve(rfaPath);
    const key = resolved.toLowerCase();
    let st;
    try {
        st = fs.statSync(resolved);
    } catch (err) {
        _rfaIndexCache.delete(key);
        throw new RfaError("RFA_NOT_FOUND", `Archive not found: '${resolved}'`);
    }
    const stamp = `${st.mtimeMs}:${st.size}`;
    const cached = _rfaIndexCache.get(key);
    if (cached && cached.stamp === stamp) {
        _rfaIndexCache.delete(key);
        _rfaIndexCache.set(key, cached);
        return cached;
    }
    const fresh = _readRfaIndexFromDisk(resolved);
    _rfaIndexCache.set(key, fresh);
    while (_rfaIndexCache.size > MAX_RFA_INDEX_CACHE) {
        const oldest = _rfaIndexCache.keys().next().value;
        _rfaIndexCache.delete(oldest);
    }
    return fresh;
}

function invalidateRfaCache(rfaPath = null) {
    if (!rfaPath) {
        _rfaIndexCache.clear();
        return;
    }
    _rfaIndexCache.delete(path.resolve(rfaPath).toLowerCase());
}

/**
 * List entries in a single `.rfa` archive (header-only, no LZO decompression).
 * Returns `[{ path, norm, size }, ...]`.
 */
function listRfaEntries(rfaPath) {
    const idx = getRfaIndex(rfaPath);
    return idx.entries.map((e) => ({
        path: e.path,
        norm: e.norm,
        size: e.size
    }));
}

/**
 * List entries across multiple `.rfa` archives.
 * Returns `{ [resolvedPath]: [{ path, norm, size }, ...] }`.
 */
function listRfaEntriesMulti(rfaPaths) {
    const out = {};
    for (const p of rfaPaths || []) {
        const key = String(p);
        out[key] = listRfaEntries(p);
    }
    return out;
}

function _extractEntryBytesFromFd(fd, idx, entry) {
    if (entry.size === 0) {
        return Buffer.alloc(0);
    }

    const absOffset = idx.dataBaseOffset + entry.dataOffset;
    if (!idx.isCompressed) {
        if (absOffset + entry.size > idx.fileSize) {
            throw new RfaError("RFA_READ_ERROR", `Uncompressed entry '${entry.path}' exceeds archive bounds.`);
        }
        const raw = Buffer.allocUnsafe(entry.size);
        const bytesRead = fs.readSync(fd, raw, 0, entry.size, absOffset);
        if (bytesRead !== entry.size) {
            throw new RfaError("RFA_READ_ERROR", `Short read on '${entry.path}' (${bytesRead}/${entry.size}).`);
        }
        return raw;
    }

    if (entry.compressedSize < 4 || absOffset + entry.compressedSize > idx.fileSize) {
        throw new RfaError("RFA_READ_ERROR", `Compressed entry '${entry.path}' exceeds archive bounds.`);
    }

    const payload = Buffer.allocUnsafe(entry.compressedSize);
    const bytesRead = fs.readSync(fd, payload, 0, entry.compressedSize, absOffset);
    if (bytesRead !== entry.compressedSize) {
        throw new RfaError("RFA_READ_ERROR", `Short read on '${entry.path}' (${bytesRead}/${entry.compressedSize}).`);
    }

    const numBlocks = payload.readUInt32LE(0);
    if (numBlocks === 0) {
        return Buffer.alloc(0);
    }
    const blocksDataBase = 4 + numBlocks * 12;
    if (numBlocks > 200000 || blocksDataBase > payload.length) {
        throw new RfaError("RFA_CORRUPT_BLOCKS", `Invalid block count (${numBlocks}) for '${entry.path}'.`);
    }

    const out = Buffer.allocUnsafe(entry.size);
    let writePos = 0;

    for (let b = 0; b < numBlocks; b++) {
        const tblOff = 4 + b * 12;
        const bComp = payload.readUInt32LE(tblOff);
        const bUncomp = payload.readUInt32LE(tblOff + 4);
        const bRelOff = payload.readUInt32LE(tblOff + 8);
        if (bUncomp === 0) continue;

        const bStart = blocksDataBase + bRelOff;
        const bEnd = bStart + bComp;
        if (bEnd > payload.length) {
            throw new RfaError("RFA_CORRUPT_BLOCKS", `Block #${b} of '${entry.path}' exceeds compressed payload.`);
        }
        if (writePos + bUncomp > out.length) {
            throw new RfaError("RFA_SIZE_MISMATCH", `Block #${b} of '${entry.path}' exceeds uncompressed size.`);
        }
        const compSlice = payload.subarray(bStart, bEnd);
        const dstSlice = out.subarray(writePos, writePos + bUncomp);
        lzo1xDecompress(compSlice, bUncomp, dstSlice);
        writePos += bUncomp;
    }

    if (writePos !== entry.size) {
        throw new RfaError(
            "RFA_SIZE_MISMATCH",
            `Entry '${entry.path}' decompressed to ${writePos} bytes, expected ${entry.size}.`
        );
    }
    return out;
}

const _fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeRfaTextBuffer(buf) {
    if (!buf || buf.length === 0) return "";
    try {
        return _fatalUtf8Decoder.decode(buf);
    } catch (_err) {
        return buf.toString("latin1");
    }
}

/**
 * Extract a single member from `rfaPath` as a raw `Buffer`.
 */
function readRfaFileBytes(rfaPath, internalPath) {
    const idx = getRfaIndex(rfaPath);
    const wanted = normalizeRfaMember(internalPath);
    const entry = idx.firstByNorm.get(wanted) || idx.byNorm.get(wanted);
    if (!entry) {
        throw new RfaError("RFA_ENTRY_NOT_FOUND", `Entry not found: ${internalPath}`);
    }
    const fd = fs.openSync(idx.rfaPath, "r");
    try {
        return _extractEntryBytesFromFd(fd, idx, entry);
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Extract a single member from `rfaPath` decoded as text.
 */
function readRfaFileText(rfaPath, internalPath) {
    return decodeRfaTextBuffer(readRfaFileBytes(rfaPath, internalPath));
}

/**
 * Extract a batch of text files from `rfaPath` using a single file descriptor.
 * Returns `{ [normPath]: decodedText }`.
 */
function readRfaFilesBatch(rfaPath, internalPaths) {
    if (!Array.isArray(internalPaths) || internalPaths.length === 0) return {};
    const idx = getRfaIndex(rfaPath);
    const out = {};
    const fd = fs.openSync(idx.rfaPath, "r");
    try {
        for (const wanted of internalPaths) {
            const norm = normalizeRfaMember(wanted);
            const entry = idx.byNorm.get(norm);
            if (!entry) continue;
            try {
                const raw = _extractEntryBytesFromFd(fd, idx, entry);
                out[norm] = decodeRfaTextBuffer(raw);
            } catch (_err) {
                // Match rfa_bridge.py batch fault tolerance
            }
        }
    } finally {
        fs.closeSync(fd);
    }
    return out;
}

/**
 * Extract text files matching optional `prefix` and `extensions` in one pass.
 * Preserves original member casing in returned keys when `preserveOriginalKeys = true`,
 * or normalized lowercase keys (matching `bf42_tool.py rfa-read-batch`) by default.
 */
function readRfaFilesFiltered(rfaPath, { prefix = "", extensions = [], preserveOriginalKeys = false } = {}) {
    const idx = getRfaIndex(rfaPath);
    const pref = normalizeRfaMember(prefix);
    const exts = (extensions || []).map((e) => {
        const low = String(e || "").toLowerCase();
        return low.startsWith(".") ? low : `.${low}`;
    });
    const wantedEntries = [];
    for (const entry of idx.entries) {
        if (pref && !entry.norm.startsWith(pref)) continue;
        if (exts.length > 0 && !exts.some((ext) => entry.norm.endsWith(ext))) continue;
        wantedEntries.push(entry);
    }
    if (wantedEntries.length === 0) return {};
    const out = {};
    const fd = fs.openSync(idx.rfaPath, "r");
    try {
        for (const entry of wantedEntries) {
            try {
                const raw = _extractEntryBytesFromFd(fd, idx, entry);
                const key = preserveOriginalKeys
                    ? entry.path.replace(/\\/g, "/").replace(/^\/+/, "")
                    : entry.norm;
                out[key] = decodeRfaTextBuffer(raw);
            } catch (_err) {
                // skip unreadable entry
            }
        }
    } finally {
        fs.closeSync(fd);
    }
    return out;
}

/**
 * Extract text files across multiple `.rfa` archives (`{ [rfaPath]: [internalPaths...] }`).
 * Returns `{ [rfaPath]: { [norm]: text } }`.
 */
function readRfaFilesMultiBatch(jobs) {
    const out = {};
    if (!jobs || typeof jobs !== "object") return out;
    for (const [rfaPath, wantedList] of Object.entries(jobs)) {
        try {
            out[rfaPath] = readRfaFilesBatch(rfaPath, wantedList || []);
        } catch (_err) {
            out[rfaPath] = {};
        }
    }
    return out;
}

/**
 * Compute SHA-256 hex digests for specific members across multiple `.rfa` archives.
 * Returns `{ [rfaPath]: { [norm]: sha256Hex } }`.
 */
function hashRfaFilesMulti(jobs) {
    const out = {};
    if (!jobs || typeof jobs !== "object") return out;
    for (const [rfaPath, wantedList] of Object.entries(jobs)) {
        const rfaOut = {};
        out[rfaPath] = rfaOut;
        if (!Array.isArray(wantedList) || wantedList.length === 0) continue;
        let idx;
        try {
            idx = getRfaIndex(rfaPath);
        } catch (_err) {
            continue;
        }
        let fd;
        try {
            fd = fs.openSync(idx.rfaPath, "r");
        } catch (_err) {
            continue;
        }
        try {
            for (const wanted of wantedList) {
                const norm = normalizeRfaMember(wanted);
                const entry = idx.byNorm.get(norm);
                if (!entry) continue;
                try {
                    const raw = _extractEntryBytesFromFd(fd, idx, entry);
                    rfaOut[norm] = crypto.createHash("sha256").update(raw).digest("hex");
                } catch (_err) {
                    // skip corrupt entry
                }
            }
        } finally {
            fs.closeSync(fd);
        }
    }
    return out;
}

// ============================================================================
// 3. Binary Asset Scanners (.sm Collision Materials & .wav Sample Rates)
// ============================================================================

/**
 * Scan StandardMesh v9/v10 collision blocks (`0xeb97c2fa`, colVersion `5`) inside `raw`
 * and return sorted unique `uint16` material IDs per collision mesh (`[[col0_mats], [col1_mats]]`).
 */
function scanSmColMatsBuffer(raw) {
    if (!raw || raw.length < 16) return [];
    const cols = [];
    const nlen = raw.length;
    let pos = 0;
    while (pos < nlen) {
        const hit = raw.indexOf(SM_COL_MAGIC, pos);
        if (hit < 0) break;
        let off = hit + 8;
        if (off + 4 > nlen) break;
        const nv = raw.readUInt32LE(off);
        off += 4 + nv * 16;
        if (nv > 500000 || off + 4 > nlen) {
            pos = hit + 4;
            continue;
        }
        const nf = raw.readUInt32LE(off);
        off += 4;
        if (nf > 1000000 || off + nf * 8 > nlen) {
            pos = hit + 4;
            continue;
        }
        const matSet = new Set();
        for (let fi = 0; fi < nf; fi++) {
            matSet.add(raw.readUInt16LE(off + fi * 8 + 6));
        }
        cols.push(Array.from(matSet).sort((a, b) => a - b));
        pos = off + nf * 8;
    }
    return cols;
}

function scanRfaSmColMatsMulti(jobs) {
    const out = {};
    if (!jobs || typeof jobs !== "object") return out;
    for (const [rfaPath, wantedList] of Object.entries(jobs)) {
        const rfaOut = {};
        out[rfaPath] = rfaOut;
        if (!Array.isArray(wantedList) || wantedList.length === 0) continue;
        let idx;
        try {
            idx = getRfaIndex(rfaPath);
        } catch (_err) {
            continue;
        }
        let fd;
        try {
            fd = fs.openSync(idx.rfaPath, "r");
        } catch (_err) {
            continue;
        }
        try {
            for (const wanted of wantedList) {
                const norm = normalizeRfaMember(wanted);
                const entry = idx.byNorm.get(norm);
                if (!entry) continue;
                try {
                    const raw = _extractEntryBytesFromFd(fd, idx, entry);
                    const cols = scanSmColMatsBuffer(raw);
                    if (cols.length > 0) {
                        rfaOut[norm] = cols;
                    }
                } catch (_err) {
                    // skip corrupt entry
                }
            }
        } finally {
            fs.closeSync(fd);
        }
    }
    return out;
}

/**
 * Parse PCM sample rate (Hz) from RIFF/WAVE `fmt ` chunk bytes, or `null` if not a WAV.
 */
function scanWavSampleRateBuffer(raw) {
    if (!raw || raw.length < 28) return null;
    if (
        raw[0] !== 0x52 || raw[1] !== 0x49 || raw[2] !== 0x46 || raw[3] !== 0x46 || // "RIFF"
        raw[8] !== 0x57 || raw[9] !== 0x41 || raw[10] !== 0x56 || raw[11] !== 0x45   // "WAVE"
    ) {
        return null;
    }
    let off = 12;
    const nlen = raw.length;
    while (off + 8 <= nlen) {
        const isFmt = (
            raw[off] === 0x66 &&
            raw[off + 1] === 0x6d &&
            raw[off + 2] === 0x74 &&
            raw[off + 3] === 0x20
        );
        const csz = raw.readUInt32LE(off + 4);
        if (isFmt && off + 16 <= nlen) {
            return raw.readUInt32LE(off + 12);
        }
        off += 8 + csz + (csz & 1);
    }
    return null;
}

function scanRfaWavSampleRatesMulti(jobs) {
    const out = {};
    if (!jobs || typeof jobs !== "object") return out;
    for (const [rfaPath, wantedList] of Object.entries(jobs)) {
        const rfaOut = {};
        out[rfaPath] = rfaOut;
        if (!Array.isArray(wantedList) || wantedList.length === 0) continue;
        let idx;
        try {
            idx = getRfaIndex(rfaPath);
        } catch (_err) {
            continue;
        }
        let fd;
        try {
            fd = fs.openSync(idx.rfaPath, "r");
        } catch (_err) {
            continue;
        }
        try {
            for (const wanted of wantedList) {
                const norm = normalizeRfaMember(wanted);
                const entry = idx.byNorm.get(norm);
                if (!entry) continue;
                try {
                    // Note: RIFF/WAVE fmt header lives in the first 32 KiB block; full extract is fast & safe
                    const raw = _extractEntryBytesFromFd(fd, idx, entry);
                    const rate = scanWavSampleRateBuffer(raw);
                    if (rate !== null) {
                        rfaOut[norm] = rate;
                    }
                } catch (_err) {
                    // skip corrupt entry
                }
            }
        } finally {
            fs.closeSync(fd);
        }
    }
    return out;
}

// ============================================================================
// 4. RFA v1.0 Atomic Writer (`packRfaFiles` & `packRfaMulti`)
// ============================================================================

function atomicReplaceFile(tmpPath, destPath) {
    try {
        fs.renameSync(tmpPath, destPath);
    } catch (_err) {
        if (fs.existsSync(destPath)) {
            fs.unlinkSync(destPath);
        }
        fs.renameSync(tmpPath, destPath);
    }
}

/**
 * Atomically pack `[[internalVfsPath, diskPathOrBuffer], ...]` into a BF1942 RFA v1.0 archive.
 *
 * @param {string} destRfaPath Destination `.rfa` path
 * @param {Array<[string, string|Buffer]>} filePairs Pairs of `[internalPath, diskPathOrBuffer]`
 * @param {{ compressed?: boolean }} [options]
 * @returns {{ dest_path: string, file_count: number, size: number }}
 */
function packRfaFiles(destRfaPath, filePairs, { compressed = true } = {}) {
    const rawDestStr = String(destRfaPath || "");
    const resolvedDest = path.isAbsolute(rawDestStr) ? path.normalize(rawDestStr) : path.resolve(rawDestStr);
    const parentDir = path.dirname(resolvedDest);
    if (parentDir) {
        fs.mkdirSync(parentDir, { recursive: true });
    }
    const tmpPath = `${resolvedDest}.bf42tmp`;
    let fd = null;

    try {
        fd = fs.openSync(tmpPath, "w");

        // 1. Write 156-byte RFA v1.0 header placeholder (directoryOffset patched at end)
        const header = Buffer.alloc(RFA_HEADER_SIZE_V10, 0);
        header.writeUInt32LE(0, 0); // directoryOffset placeholder
        header.writeUInt32LE(compressed ? 1 : 0, 4);
        const banner = "Refractor Flat Archive Packed with BF1942 Toolkit";
        header.write(banner, 8, Math.min(banner.length, 140), "latin1");
        header.writeUInt32LE((0x48120000 | (Math.floor(Date.now() / 1000) & 0xffff)) >>> 0, 152);
        fs.writeSync(fd, header, 0, RFA_HEADER_SIZE_V10, 0);

        let curOffset = RFA_HEADER_SIZE_V10;
        const dirRecords = [];

        for (const pair of filePairs || []) {
            const cleanInternal = String(pair[0] || "").replace(/\\/g, "/").replace(/^\/+/, "");
            const srcItem = pair[1];
            const raw = Buffer.isBuffer(srcItem) ? srcItem : fs.readFileSync(String(srcItem));
            const uncompSize = raw.length;
            const entryOffset = curOffset;
            let compSize = 0;

            if (!compressed) {
                if (uncompSize > 0) {
                    fs.writeSync(fd, raw, 0, uncompSize, curOffset);
                }
                compSize = uncompSize;
                curOffset += uncompSize;
            } else if (uncompSize === 0) {
                // 0-block compressed entry header (4 zero bytes)
                const zeroBlocks = Buffer.alloc(4, 0);
                fs.writeSync(fd, zeroBlocks, 0, 4, curOffset);
                compSize = 4;
                curOffset += 4;
            } else {
                const numBlocks = Math.ceil(uncompSize / RFA_BLOCK_SIZE);
                const blockHeader = Buffer.allocUnsafe(4 + numBlocks * 12);
                blockHeader.writeUInt32LE(numBlocks, 0);

                const compBlocks = new Array(numBlocks);
                let relDataOff = 0;
                for (let b = 0; b < numBlocks; b++) {
                    const chunkStart = b * RFA_BLOCK_SIZE;
                    const chunkEnd = Math.min(chunkStart + RFA_BLOCK_SIZE, uncompSize);
                    const rawChunk = raw.subarray(chunkStart, chunkEnd);
                    const cChunk = lzo1xCompress(rawChunk);
                    compBlocks[b] = cChunk;

                    const tblOff = 4 + b * 12;
                    blockHeader.writeUInt32LE(cChunk.length, tblOff);
                    blockHeader.writeUInt32LE(rawChunk.length, tblOff + 4);
                    blockHeader.writeUInt32LE(relDataOff, tblOff + 8);
                    relDataOff += cChunk.length;
                }

                fs.writeSync(fd, blockHeader, 0, blockHeader.length, curOffset);
                curOffset += blockHeader.length;
                for (let b = 0; b < numBlocks; b++) {
                    const cb = compBlocks[b];
                    fs.writeSync(fd, cb, 0, cb.length, curOffset);
                    curOffset += cb.length;
                }
                compSize = blockHeader.length + relDataOff;
            }

            dirRecords.push({
                pathBytes: Buffer.from(cleanInternal, "latin1"),
                compSize,
                uncompSize,
                dataOffset: entryOffset
            });
        }

        // 2. Write directory table at `curOffset` + 4-byte zero trailer
        const directoryOffset = curOffset;
        let dirByteLen = 4 + 4; // entryCount + 4-byte trailing 0
        for (const r of dirRecords) {
            dirByteLen += 4 + r.pathBytes.length + 24;
        }
        const dirBuf = Buffer.alloc(dirByteLen, 0);
        let dpos = 0;
        dirBuf.writeUInt32LE(dirRecords.length, dpos);
        dpos += 4;

        for (const r of dirRecords) {
            dirBuf.writeUInt32LE(r.pathBytes.length, dpos);
            dpos += 4;
            r.pathBytes.copy(dirBuf, dpos);
            dpos += r.pathBytes.length;
            dirBuf.writeUInt32LE(r.compSize, dpos);
            dirBuf.writeUInt32LE(r.uncompSize, dpos + 4);
            dirBuf.writeUInt32LE(r.dataOffset, dpos + 8);
            // unk1, unk2, unk3 remain 0
            dpos += 24;
        }
        // Final 4 bytes remain 0 (trailer)
        fs.writeSync(fd, dirBuf, 0, dirBuf.length, curOffset);
        const totalSize = curOffset + dirBuf.length;

        // 3. Patch directoryOffset at byte 0
        const patch4 = Buffer.allocUnsafe(4);
        patch4.writeUInt32LE(directoryOffset, 0);
        fs.writeSync(fd, patch4, 0, 4, 0);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        fd = null;

        atomicReplaceFile(tmpPath, resolvedDest);
        invalidateRfaCache(resolvedDest);

        return {
            dest_path: resolvedDest,
            file_count: dirRecords.length,
            size: totalSize
        };
    } catch (err) {
        if (fd !== null) {
            try { fs.closeSync(fd); } catch (_e) { /* ignore */ }
        }
        try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch (_e) { /* ignore */ }
        if (err instanceof RfaError) throw err;
        throw new RfaError("RFA_PACK_ERROR", `Failed to pack '${resolvedDest}': ${err.message}`);
    }
}

function packRfaMulti(archives) {
    const results = [];
    for (const item of archives || []) {
        const res = packRfaFiles(item.dest_path || item.destPath, item.files || [], {
            compressed: item.compressed !== false
        });
        results.push({
            key: item.key || "",
            dest_path: res.dest_path,
            file_count: res.file_count,
            size: res.size
        });
    }
    return { archives: results };
}

// ============================================================================
// 5. Patch Sorting, Stack Merging, Delta Diffing & Mod Packing
// ============================================================================

function parseRfaPatchKey(rfaPath) {
    const baseName = path.basename(String(rfaPath || ""));
    const stem = baseName.toLowerCase().endsWith(".rfa") ? baseName.slice(0, -4) : baseName;
    const m = RE_RFA_PATCH_STEM.exec(stem);
    if (m && m[2] !== undefined && m[1]) {
        return {
            baseStemLower: m[1].toLowerCase(),
            baseStemOrig: m[1],
            patchOrder: parseInt(m[2], 10),
            fullNameLower: baseName.toLowerCase()
        };
    }
    return {
        baseStemLower: stem.toLowerCase(),
        baseStemOrig: stem,
        patchOrder: -1,
        fullNameLower: baseName.toLowerCase()
    };
}

function sortRfaPaths(paths) {
    return (paths || [])
        .map((p) => String(p))
        .slice()
        .sort((a, b) => {
            const ka = parseRfaPatchKey(a);
            const kb = parseRfaPatchKey(b);
            if (ka.baseStemLower !== kb.baseStemLower) {
                return ka.baseStemLower < kb.baseStemLower ? -1 : 1;
            }
            if (ka.patchOrder !== kb.patchOrder) {
                return ka.patchOrder - kb.patchOrder;
            }
            if (ka.fullNameLower !== kb.fullNameLower) {
                return ka.fullNameLower < kb.fullNameLower ? -1 : 1;
            }
            return 0;
        });
}

function _findEntryCaseInsensitive(parentDir, wantedName, wantDir = null) {
    if (!parentDir || !fs.existsSync(parentDir)) return null;
    const low = String(wantedName || "").toLowerCase();
    try {
        for (const e of fs.readdirSync(parentDir, { withFileTypes: true })) {
            if (e.name.toLowerCase() !== low) continue;
            if (wantDir === true && !e.isDirectory()) continue;
            if (wantDir === false && !e.isFile()) continue;
            return path.join(parentDir, e.name);
        }
    } catch (_err) {
        return null;
    }
    return null;
}

const RE_MOD_PROP = /^game\.(?:set)?(customgamename|customgameversion|customgameinfo|addmodpath)\s+(.+)$/i;

function parseModInit(modDir) {
    const folder = path.basename(modDir);
    let name = folder;
    let version = "";
    let info = "";
    const rawModPaths = [];

    const initFile = _findEntryCaseInsensitive(modDir, "Init.con", false);
    if (initFile) {
        try {
            const text = fs.readFileSync(initFile, "utf8");
            for (const rawLine of text.split(/\r?\n/)) {
                const line = rawLine.trim();
                if (!line || line.toLowerCase().startsWith("rem")) continue;
                const m = RE_MOD_PROP.exec(line);
                if (!m) continue;
                const prop = m[1].toLowerCase();
                const val = m[2].trim().replace(/^"+|"+$/g, "").trim();
                if (prop === "customgamename" && val) name = val;
                else if (prop === "customgameversion") version = val;
                else if (prop === "customgameinfo") info = val;
                else if (prop === "addmodpath" && val) {
                    const parts = val.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
                    if (parts.length >= 2 && parts[0].toLowerCase() === "mods") {
                        rawModPaths.push(parts[1]);
                    } else if (parts.length > 0) {
                        rawModPaths.push(parts[parts.length - 1]);
                    }
                }
            }
        } catch (_err) {
            // ignore unreadable Init.con
        }
    }

    return { folder, name, version, info, mod_paths: rawModPaths };
}

function resolveModCascade(gameDir, modName) {
    if (!modName || String(modName).toLowerCase() === "bf1942") {
        return ["bf1942"];
    }
    const modsDir = _findEntryCaseInsensitive(gameDir, "Mods", true);
    const mdir = modsDir ? _findEntryCaseInsensitive(modsDir, modName, true) : null;
    if (!mdir) return ["bf1942", String(modName)];

    const meta = parseModInit(mdir);
    const rawPaths = meta.mod_paths || [];
    if (rawPaths.length === 0) return ["bf1942", path.basename(mdir)];

    const ordered = [];
    const seen = new Set();
    for (let i = rawPaths.length - 1; i >= 0; i--) {
        const mp = rawPaths[i];
        const key = mp.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            const actual = modsDir ? _findEntryCaseInsensitive(modsDir, mp, true) : null;
            ordered.push(actual ? path.basename(actual) : mp);
        }
    }
    const selfName = path.basename(mdir);
    if (!seen.has(selfName.toLowerCase())) {
        ordered.push(selfName);
    }
    return ordered;
}

function discoverLevelRfas(gameDir, levelName, modName) {
    if (!gameDir || !levelName) return [];
    const modsDir = _findEntryCaseInsensitive(gameDir, "Mods", true);
    if (!modsDir) return [];
    const wanted = String(levelName).toLowerCase();
    const cascade = resolveModCascade(gameDir, modName);

    const found = [];
    for (const mname of cascade) {
        const mdir = _findEntryCaseInsensitive(modsDir, mname, true);
        const arch = mdir ? _findEntryCaseInsensitive(mdir, "Archives", true) : null;
        const bfSub = arch ? _findEntryCaseInsensitive(arch, "bf1942", true) : null;
        const lvlDir = bfSub ? _findEntryCaseInsensitive(bfSub, "levels", true) : null;
        if (!lvlDir) continue;

        const matched = [];
        try {
            for (const e of fs.readdirSync(lvlDir, { withFileTypes: true })) {
                if (!e.isFile() || !e.name.toLowerCase().endsWith(".rfa")) continue;
                const pk = parseRfaPatchKey(e.name);
                if (pk.baseStemLower === wanted) {
                    matched.push(path.resolve(path.join(lvlDir, e.name)));
                }
            }
        } catch (_err) {
            continue;
        }
        found.push(...sortRfaPaths(matched));
    }
    return found;
}

function _extractModNameFromRfaPath(rfaPath) {
    const parts = path.resolve(rfaPath).split(/[\\/]+/);
    for (let i = 0; i < parts.length - 1; i++) {
        if (parts[i].toLowerCase() === "mods") {
            return parts[i + 1];
        }
    }
    return "";
}

/**
 * Merge an ordered stack of `.rfa` archives (lowest priority -> highest priority) in-process.
 * Matches `rfa_bridge.py:merge_rfa_stack_entries` 1:1.
 */
function mergeRfaStackEntries(rfaPaths) {
    const resolved = [];
    for (const p of rfaPaths || []) {
        if (!p) continue;
        const rp = path.resolve(p);
        try {
            if (fs.statSync(rp).isFile()) resolved.push(rp);
        } catch (_err) { /* skip missing */ }
    }
    if (resolved.length === 0) {
        return {
            archives: [],
            total_files: 0,
            patched_files: 0,
            overridden_files: 0,
            entries: []
        };
    }

    const listings = listRfaEntriesMulti(resolved);
    const archivesMeta = [];
    const merged = new Map();

    for (let idx = 0; idx < resolved.length; idx++) {
        const rfaStr = resolved[idx];
        const rfaName = path.basename(rfaStr);
        const modLabel = _extractModNameFromRfaPath(rfaStr);
        const items = listings[rfaStr] || [];
        archivesMeta.push({
            index: idx,
            name: rfaName,
            path: rfaStr,
            mod: modLabel,
            file_count: items.length
        });
        for (const item of items) {
            const norm = item.norm;
            const origPath = item.path;
            const size = Number(item.size) || 0;
            const prev = merged.get(norm);
            if (!prev) {
                merged.set(norm, {
                    path: origPath,
                    norm,
                    size,
                    winner_rfa: rfaName,
                    winner_rfa_path: rfaStr,
                    winner_mod: modLabel,
                    winner_layer_idx: idx,
                    is_patched: idx > 0,
                    overrides: false,
                    layer_count: 1,
                    base_rfa: "",
                    base_rfa_path: "",
                    base_member: "",
                    base_size: 0
                });
            } else {
                merged.set(norm, {
                    path: origPath,
                    norm,
                    size,
                    winner_rfa: rfaName,
                    winner_rfa_path: rfaStr,
                    winner_mod: modLabel,
                    winner_layer_idx: idx,
                    is_patched: true,
                    overrides: true,
                    layer_count: prev.layer_count + 1,
                    base_rfa: prev.winner_rfa,
                    base_rfa_path: prev.winner_rfa_path,
                    base_member: prev.path,
                    base_size: prev.size
                });
            }
        }
    }

    const entries = Array.from(merged.values()).sort((a, b) => (a.norm < b.norm ? -1 : (a.norm > b.norm ? 1 : 0)));
    let patchedFiles = 0;
    let overriddenFiles = 0;
    for (const e of entries) {
        if (e.is_patched) patchedFiles++;
        if (e.overrides) overriddenFiles++;
    }

    return {
        archives: archivesMeta,
        total_files: entries.length,
        patched_files: patchedFiles,
        overridden_files: overriddenFiles,
        entries
    };
}

function isJunkPackPath(relPosix) {
    const parts = String(relPosix || "").replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length === 0) return true;
    for (let i = 0; i < parts.length - 1; i++) {
        if (JUNK_DIR_NAMES.has(parts[i].toLowerCase())) return true;
    }
    const fname = parts[parts.length - 1].toLowerCase();
    if (JUNK_FILE_NAMES.has(fname)) return true;
    for (const ext of JUNK_EXTENSIONS) {
        if (fname.endsWith(ext)) return true;
    }
    return false;
}

function collectPackableFiles(sourceDir, vfsPrefix = "") {
    const src = path.resolve(sourceDir);
    const cleanPrefix = String(vfsPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const prefixLower = cleanPrefix ? `${cleanPrefix.toLowerCase()}/` : "";

    const packed = [];
    const skipped = [];

    function walk(curDir, relDirPosix) {
        let entries = [];
        try {
            entries = fs.readdirSync(curDir, { withFileTypes: true });
        } catch (_err) {
            return;
        }
        const subDirs = [];
        const files = [];
        for (const e of entries) {
            if (e.isDirectory()) {
                if (!JUNK_DIR_NAMES.has(e.name.toLowerCase())) subDirs.push(e.name);
            } else if (e.isFile()) {
                files.push(e.name);
            }
        }
        subDirs.sort();
        files.sort();

        for (const fname of files) {
            const fullPath = path.join(curDir, fname);
            const relPosix = relDirPosix ? `${relDirPosix}/${fname}` : fname;
            if (isJunkPackPath(relPosix)) {
                skipped.push(relPosix);
                continue;
            }
            const internalPath = (cleanPrefix && !relPosix.toLowerCase().startsWith(prefixLower))
                ? `${cleanPrefix}/${relPosix}`
                : relPosix;
            packed.push([internalPath, fullPath]);
        }
        for (const dname of subDirs) {
            const nextRel = relDirPosix ? `${relDirPosix}/${dname}` : dname;
            walk(path.join(curDir, dname), nextRel);
        }
    }

    walk(src, "");
    packed.sort((a, b) => {
        const la = a[0].toLowerCase();
        const lb = b[0].toLowerCase();
        return la < lb ? -1 : (la > lb ? 1 : 0);
    });
    return { packed, skipped };
}

function computeNextPatchName(baseStem, existingRfaPaths) {
    const want = String(baseStem || "").toLowerCase();
    let maxNum = 0;
    for (const p of existingRfaPaths || []) {
        const pk = parseRfaPatchKey(p);
        if (pk.baseStemLower === want && pk.patchOrder > maxNum) {
            maxNum = pk.patchOrder;
        }
    }
    return `${baseStem}_${String(maxNum + 1).padStart(3, "0")}.rfa`;
}

function _sha256DiskFile(filePath) {
    const h = crypto.createHash("sha256");
    const buf = fs.readFileSync(filePath);
    h.update(buf);
    return h.digest("hex");
}

function diffDirAgainstRfas(sourceDir, vfsPrefix, baseRfas) {
    const resolvedSrc = path.resolve(sourceDir);
    const validBase = [];
    for (const p of baseRfas || []) {
        if (!p) continue;
        const rp = path.resolve(p);
        try {
            if (fs.statSync(rp).isFile()) validBase.push(rp);
        } catch (_err) { /* ignore */ }
    }
    const sortedBase = sortRfaPaths(validBase);
    const { packed: diskPairs, skipped: skippedJunk } = collectPackableFiles(resolvedSrc, vfsPrefix);

    const listings = sortedBase.length > 0 ? listRfaEntriesMulti(sortedBase) : {};
    const baseWinner = new Map(); // norm -> { rfaPath, origMember, size }
    for (const rfaP of sortedBase) {
        for (const item of listings[rfaP] || []) {
            baseWinner.set(item.norm, {
                rfaPath: rfaP,
                origMember: item.path,
                size: Number(item.size) || 0
            });
        }
    }

    const added = [];
    const candidates = [];
    const diskNorms = new Set();

    for (const [internalP, diskP] of diskPairs) {
        const norm = internalP.toLowerCase();
        diskNorms.add(norm);
        const bw = baseWinner.get(norm);
        if (!bw) {
            added.push({
                internal_path: internalP,
                disk_path: diskP,
                size: fs.statSync(diskP).size
            });
        } else {
            candidates.push({
                internalP,
                norm,
                diskP,
                baseRfa: bw.rfaPath,
                baseMember: bw.origMember,
                baseSize: bw.size
            });
        }
    }

    const hashJobs = {};
    for (const c of candidates) {
        if (!hashJobs[c.baseRfa]) hashJobs[c.baseRfa] = [];
        hashJobs[c.baseRfa].push(c.norm);
    }
    const baseHashes = Object.keys(hashJobs).length > 0 ? hashRfaFilesMulti(hashJobs) : {};

    const modified = [];
    let unchangedCount = 0;
    for (const c of candidates) {
        const baseSha = baseHashes[c.baseRfa] ? baseHashes[c.baseRfa][c.norm] : undefined;
        const diskSha = _sha256DiskFile(c.diskP);
        if (!baseSha || diskSha !== baseSha) {
            modified.push({
                internal_path: c.internalP,
                disk_path: c.diskP,
                size: fs.statSync(c.diskP).size,
                base_rfa: path.basename(c.baseRfa),
                base_rfa_path: c.baseRfa,
                base_member: c.baseMember,
                base_size: c.baseSize
            });
        } else {
            unchangedCount++;
        }
    }

    const missingEntries = [];
    for (const [norm, bw] of baseWinner.entries()) {
        if (!diskNorms.has(norm)) {
            missingEntries.push(bw);
        }
    }
    missingEntries.sort((a, b) => (a.origMember < b.origMember ? -1 : (a.origMember > b.origMember ? 1 : 0)));

    const missingFromDisk = missingEntries.map((e) => e.origMember);
    const missingFromDiskItems = missingEntries.slice(0, 200).map((e) => ({
        internal_path: e.origMember,
        base_rfa: path.basename(e.rfaPath),
        base_rfa_path: e.rfaPath,
        base_member: e.origMember,
        base_size: e.size
    }));

    // Suggested next patch name
    let baseStem = path.basename(resolvedSrc);
    let siblingRfas = [];
    if (sortedBase.length > 0) {
        const pk = parseRfaPatchKey(sortedBase[0]);
        baseStem = pk.baseStemOrig || pk.baseStemLower;
        const parentDir = path.dirname(sortedBase[0]);
        try {
            siblingRfas = fs.readdirSync(parentDir)
                .filter((n) => n.toLowerCase().endsWith(".rfa"))
                .map((n) => path.join(parentDir, n));
        } catch (_err) {
            siblingRfas = sortedBase;
        }
    }

    return {
        ok: true,
        source_dir: resolvedSrc,
        vfs_prefix: String(vfsPrefix || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
        base_rfas: sortedBase,
        added,
        modified,
        unchanged_count: unchangedCount,
        skipped_junk: skippedJunk,
        missing_from_disk_count: missingFromDisk.length,
        missing_from_disk_sample: missingFromDisk.slice(0, 25),
        missing_from_disk_items: missingFromDiskItems,
        total_disk_files: diskPairs.length,
        total_base_files: baseWinner.size,
        suggested_patch_name: computeNextPatchName(baseStem, siblingRfas.length > 0 ? siblingRfas : sortedBase)
    };
}

function resolveUnpackedModRoot(candidate) {
    if (!candidate) return null;
    const resolved = path.resolve(candidate);
    try {
        if (!fs.statSync(resolved).isDirectory()) return null;
    } catch (_err) {
        return null;
    }

    function isModRoot(dir) {
        if (!_findEntryCaseInsensitive(dir, "objects", true)) return false;
        return UNPACKED_MOD_SIBLING_DIRS.some((sib) => Boolean(_findEntryCaseInsensitive(dir, sib, true)));
    }

    if (isModRoot(resolved)) return resolved;
    const srcSub = _findEntryCaseInsensitive(resolved, "src", true);
    if (srcSub && isModRoot(srcSub)) return path.resolve(srcSub);
    return null;
}

function _detectModNameForRoot(srcRoot, explicitModName = null) {
    const localModsDir = _findEntryCaseInsensitive(srcRoot, "Mods", true);
    let detected = String(explicitModName || "").trim();
    let localModDir = null;

    if (detected && localModsDir) {
        localModDir = _findEntryCaseInsensitive(localModsDir, detected, true);
    }
    if (!detected && localModsDir) {
        try {
            const subDirs = fs.readdirSync(localModsDir, { withFileTypes: true })
                .filter((e) => e.isDirectory() && e.name.toLowerCase() !== "bf1942")
                .map((e) => e.name)
                .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
            if (subDirs.length > 0) {
                detected = subDirs[0];
                localModDir = path.join(localModsDir, detected);
            }
        } catch (_err) { /* ignore */ }
    }
    if (!detected) {
        detected = path.basename(srcRoot).toLowerCase() === "src"
            ? path.basename(path.dirname(srcRoot))
            : path.basename(srcRoot);
    }
    return { detectedMod: detected, localModDir };
}

function discoverModXmlTargets(modRoot, modName = null) {
    const srcRoot = resolveUnpackedModRoot(modRoot) || path.resolve(modRoot);
    const { detectedMod, localModDir } = _detectModNameForRoot(srcRoot, modName);
    const targets = [];

    const menuDir = _findEntryCaseInsensitive(srcRoot, "Menu", true);
    if (menuDir) {
        let xmlFiles = [];
        try {
            xmlFiles = fs.readdirSync(menuDir, { withFileTypes: true })
                .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".meme.xml"))
                .map((e) => path.join(menuDir, e.name))
                .sort((a, b) => path.basename(a).toLowerCase().localeCompare(path.basename(b).toLowerCase()));
        } catch (_err) {
            xmlFiles = [];
        }
        for (const xmlP of xmlFiles) {
            const baseName = path.basename(xmlP);
            const outName = baseName.slice(0, -".meme.xml".length);
            if (!outName) continue;
            const outP = path.join(path.dirname(xmlP), outName);
            let upToDate = false;
            try {
                if (fs.existsSync(outP) && fs.statSync(outP).isFile()) {
                    upToDate = fs.statSync(xmlP).mtimeMs <= fs.statSync(outP).mtimeMs;
                }
            } catch (_err) {
                upToDate = false;
            }
            targets.push({
                kind: "menu",
                name: baseName,
                source: path.resolve(xmlP),
                output: path.resolve(outP),
                up_to_date: upToDate
            });
        }
    }

    let lexXml = localModDir ? _findEntryCaseInsensitive(localModDir, "lexiconAll.xml", false) : null;
    if (!lexXml) lexXml = _findEntryCaseInsensitive(srcRoot, "lexiconAll.xml", false);
    if (lexXml) {
        const outP = lexXml.replace(/\.xml$/i, ".dat");
        let upToDate = false;
        try {
            if (fs.existsSync(outP) && fs.statSync(outP).isFile()) {
                upToDate = fs.statSync(lexXml).mtimeMs <= fs.statSync(outP).mtimeMs;
            }
        } catch (_err) {
            upToDate = false;
        }
        targets.push({
            kind: "lexicon",
            name: path.basename(lexXml),
            source: path.resolve(lexXml),
            output: path.resolve(outP),
            up_to_date: upToDate
        });
    }

    return {
        mod_root: srcRoot,
        mod_name: detectedMod,
        targets,
        total_targets: targets.length,
        stale_count: targets.reduce((acc, t) => acc + (t.up_to_date ? 0 : 1), 0)
    };
}

function _collectManifestFiles(localModDir) {
    const looseManifest = [];
    const hybridRfas = [];
    const base = path.resolve(localModDir);

    function walk(curDir, relParts) {
        let entries = [];
        try {
            entries = fs.readdirSync(curDir, { withFileTypes: true });
        } catch (_err) {
            return;
        }
        const topPart = relParts.length > 0 ? relParts[0].toLowerCase() : "";
        const subDirs = [];
        const files = [];
        for (const e of entries) {
            if (e.isDirectory()) {
                const low = e.name.toLowerCase();
                if (JUNK_DIR_NAMES.has(low)) continue;
                if (relParts.length === 0 && low === "logs") continue;
                subDirs.push(e.name);
            } else if (e.isFile()) {
                files.push(e.name);
            }
        }
        subDirs.sort();
        files.sort();

        for (const fname of files) {
            const fullP = path.join(curDir, fname);
            const relPosix = relParts.concat(fname).join("/");
            if (isJunkPackPath(relPosix)) continue;
            if (topPart === "archives") {
                if (fname.toLowerCase().endsWith(".rfa")) {
                    const relArch = relParts.slice(1).concat(fname).join("/");
                    hybridRfas.push([relArch, fullP]);
                }
                continue;
            }
            if (relParts.length === 0 && fname.toLowerCase() === "lexiconall.xml") {
                continue;
            }
            looseManifest.push([relPosix, fullP]);
        }

        for (const dname of subDirs) {
            walk(path.join(curDir, dname), relParts.concat(dname));
        }
    }

    walk(base, []);
    looseManifest.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
    hybridRfas.sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()));
    return { looseManifest, hybridRfas };
}

function planModPack(modRoot, modName = null) {
    const srcRoot = resolveUnpackedModRoot(modRoot) || path.resolve(modRoot);
    const { detectedMod, localModDir } = _detectModNameForRoot(srcRoot, modName);
    const archives = [];

    let topDirs = [];
    try {
        topDirs = fs.readdirSync(srcRoot, { withFileTypes: true })
            .filter((e) => e.isDirectory() && CANONICAL_MOD_ARCHIVE_DIRS.has(e.name.toLowerCase()))
            .map((e) => path.join(srcRoot, e.name))
            .sort((a, b) => path.basename(a).toLowerCase().localeCompare(path.basename(b).toLowerCase()));
    } catch (_err) {
        topDirs = [];
    }

    for (const d of topDirs) {
        const dirName = path.basename(d);
        const excludeMemeXml = dirName.toLowerCase() === "menu";
        let { packed: pairs, skipped } = collectPackableFiles(d, dirName);
        if (excludeMemeXml) {
            pairs = pairs.filter(([ip]) => !ip.toLowerCase().endsWith(".meme.xml"));
        }
        if (pairs.length === 0 && !excludeMemeXml) continue;
        archives.push({
            key: dirName.toLowerCase(),
            label: dirName,
            kind: "core",
            source_dir: path.resolve(d),
            rel_archive: `${dirName}.rfa`,
            vfs_prefix: dirName,
            exclude_meme_xml: excludeMemeXml,
            file_count: pairs.length,
            skipped_junk_count: skipped.length
        });
    }

    const bfDir = _findEntryCaseInsensitive(srcRoot, "bf1942", true);
    if (bfDir) {
        const gameDir = _findEntryCaseInsensitive(bfDir, "game", true);
        if (gameDir) {
            const { packed: pairs, skipped } = collectPackableFiles(gameDir, "bf1942/game");
            if (pairs.length > 0) {
                archives.push({
                    key: "bf1942/game",
                    label: "bf1942/game",
                    kind: "core",
                    source_dir: path.resolve(gameDir),
                    rel_archive: "bf1942/game.rfa",
                    vfs_prefix: "bf1942/game",
                    exclude_meme_xml: false,
                    file_count: pairs.length,
                    skipped_junk_count: skipped.length
                });
            }
        }

        const levelsDir = _findEntryCaseInsensitive(bfDir, "levels", true);
        if (levelsDir) {
            let levelDirs = [];
            try {
                levelDirs = fs.readdirSync(levelsDir, { withFileTypes: true })
                    .filter((e) => e.isDirectory() && !JUNK_DIR_NAMES.has(e.name.toLowerCase()))
                    .map((e) => path.join(levelsDir, e.name))
                    .sort((a, b) => path.basename(a).toLowerCase().localeCompare(path.basename(b).toLowerCase()));
            } catch (_err) {
                levelDirs = [];
            }
            for (const ld of levelDirs) {
                const lvlName = path.basename(ld);
                const vfsPrefix = `bf1942/levels/${lvlName}`;
                const { packed: pairs, skipped } = collectPackableFiles(ld, vfsPrefix);
                if (pairs.length === 0) continue;
                archives.push({
                    key: vfsPrefix.toLowerCase(),
                    label: lvlName,
                    kind: "level",
                    source_dir: path.resolve(ld),
                    rel_archive: `bf1942/levels/${lvlName}.rfa`,
                    vfs_prefix: vfsPrefix,
                    exclude_meme_xml: false,
                    file_count: pairs.length,
                    skipped_junk_count: skipped.length
                });
            }
        }
    }

    let looseManifest = [];
    let hybridRfas = [];
    if (localModDir) {
        const collected = _collectManifestFiles(localModDir);
        looseManifest = collected.looseManifest;
        hybridRfas = collected.hybridRfas;
    }

    const xmlInfo = discoverModXmlTargets(srcRoot, detectedMod);

    return {
        ok: true,
        mod_root: srcRoot,
        mod_name: detectedMod,
        archives,
        core_archive_count: archives.filter((a) => a.kind === "core").length,
        level_archive_count: archives.filter((a) => a.kind === "level").length,
        manifest_dir: localModDir ? path.resolve(localModDir) : "",
        manifest_file_count: looseManifest.length,
        hybrid_rfas: hybridRfas.map(([relA, p]) => ({
            rel_archive: relA,
            source: path.resolve(p),
            size: fs.statSync(p).size
        })),
        xml_targets: xmlInfo.targets,
        xml_stale_count: xmlInfo.stale_count
    };
}

function _matchesOnlyFilter(arch, wantedSet) {
    const stem = path.basename(arch.rel_archive, path.extname(arch.rel_archive)).toLowerCase();
    return (
        wantedSet.has(arch.key.toLowerCase()) ||
        wantedSet.has(arch.label.toLowerCase()) ||
        wantedSet.has(arch.rel_archive.toLowerCase()) ||
        wantedSet.has(stem)
    );
}

function packModRelease({
    modRoot,
    destModDir,
    modName = null,
    onlyKeys = null,
    includeLevels = true,
    copyManifest = true,
    copyHybridRfas = true,
    compileXml = true,
    onlyChangedXml = true,
    compressed = true,
    compileModXmlFn = null
}) {
    const srcRoot = resolveUnpackedModRoot(modRoot) || path.resolve(modRoot);
    const { detectedMod, localModDir } = _detectModNameForRoot(srcRoot, modName);
    const outMod = path.resolve(destModDir);

    let xmlReport = null;
    if (compileXml && typeof compileModXmlFn === "function") {
        xmlReport = compileModXmlFn(srcRoot, {
            modName: detectedMod,
            onlyChanged: onlyChangedXml
        });
        if (xmlReport && Array.isArray(xmlReport.errors) && xmlReport.errors.length > 0) {
            const first = xmlReport.errors[0];
            throw new RfaError(
                "XML_COMPILE_ERROR",
                `Failed to compile ${first.kind} XML '${first.source}': ${first.error}`
            );
        }
    }

    const plan = planModPack(srcRoot, detectedMod);
    const wantedSet = new Set(
        (onlyKeys || [])
            .map((k) => String(k || "").trim().replace(/\\/g, "/").toLowerCase())
            .filter(Boolean)
    );

    const selectedArchives = [];
    for (const arch of plan.archives) {
        if (wantedSet.size > 0) {
            if (!_matchesOnlyFilter(arch, wantedSet)) continue;
        } else if (!includeLevels && arch.kind === "level") {
            continue;
        }
        selectedArchives.push(arch);
    }

    const packJobs = [];
    const packedRelArchivesLower = new Set();
    const skippedEmpty = [];

    for (const arch of selectedArchives) {
        let { packed: pairs } = collectPackableFiles(arch.source_dir, arch.vfs_prefix);
        if (arch.exclude_meme_xml) {
            pairs = pairs.filter(([ip]) => !ip.toLowerCase().endsWith(".meme.xml"));
        }
        if (pairs.length === 0) {
            skippedEmpty.push(arch.key);
            continue;
        }
        const destRfa = path.join(outMod, "Archives", ...arch.rel_archive.split("/"));
        packJobs.push({
            key: arch.key,
            dest_path: destRfa,
            compressed,
            files: pairs
        });
        packedRelArchivesLower.add(arch.rel_archive.replace(/\\/g, "/").toLowerCase());
    }

    const packedResults = packJobs.length > 0 ? packRfaMulti(packJobs).archives : [];

    const copiedManifest = [];
    const copiedHybrid = [];

    if (localModDir && (copyManifest || copyHybridRfas)) {
        const { looseManifest, hybridRfas } = _collectManifestFiles(localModDir);
        if (copyManifest) {
            for (const [relPosix, srcP] of looseManifest) {
                const dstP = path.join(outMod, ...relPosix.split("/"));
                if (path.resolve(dstP).toLowerCase() === path.resolve(srcP).toLowerCase()) continue;
                fs.mkdirSync(path.dirname(dstP), { recursive: true });
                const tmpP = `${dstP}.bf42tmp`;
                fs.copyFileSync(srcP, tmpP);
                atomicReplaceFile(tmpP, dstP);
                copiedManifest.push(relPosix);
            }
        }
        if (copyHybridRfas) {
            for (const [relArch, srcP] of hybridRfas) {
                if (packedRelArchivesLower.has(relArch.replace(/\\/g, "/").toLowerCase())) continue;
                const dstP = path.join(outMod, "Archives", ...relArch.split("/"));
                if (path.resolve(dstP).toLowerCase() === path.resolve(srcP).toLowerCase()) continue;
                fs.mkdirSync(path.dirname(dstP), { recursive: true });
                const tmpP = `${dstP}.bf42tmp`;
                fs.copyFileSync(srcP, tmpP);
                atomicReplaceFile(tmpP, dstP);
                copiedHybrid.push({
                    rel_archive: relArch,
                    dest_path: path.resolve(dstP),
                    size: fs.statSync(dstP).size
                });
            }
        }
    }

    const totalFilesPacked = packedResults.reduce((acc, r) => acc + (Number(r.file_count) || 0), 0);
    const totalBytes = packedResults.reduce((acc, r) => acc + (Number(r.size) || 0), 0)
        + copiedHybrid.reduce((acc, h) => acc + (Number(h.size) || 0), 0);

    return {
        ok: true,
        mod_root: srcRoot,
        mod_name: detectedMod,
        dest_mod_dir: outMod,
        compressed,
        xml_compile: xmlReport,
        packed_archives: packedResults,
        skipped_empty_archives: skippedEmpty,
        copied_manifest_files: copiedManifest,
        copied_hybrid_rfas: copiedHybrid,
        total_archives: packedResults.length,
        total_files_packed: totalFilesPacked,
        total_bytes: totalBytes
    };
}

// ============================================================================
// 6. Optional JSON-over-stdin CLI Bridge (for Python rfa_bridge.py zero-LZO mode)
// ============================================================================

function handleJsonBridgeRequest(req, xmlCompileJobsFn = null) {
    const op = req && req.op;
    if (op === "probe") {
        return { ready: true, engine: "pure-js-lzo1x" };
    }
    if (op === "list_multi") {
        return listRfaEntriesMulti(req.rfa_paths || []);
    }
    if (op === "read_one") {
        return readRfaFileText(req.rfa_path, req.internal_path);
    }
    if (op === "read_one_b64") {
        return readRfaFileBytes(req.rfa_path, req.internal_path).toString("base64");
    }
    if (op === "read_batch") {
        return readRfaFilesBatch(req.rfa_path, req.internal_paths || []);
    }
    if (op === "read_multi_batch") {
        return readRfaFilesMultiBatch(req.jobs || {});
    }
    if (op === "hash_multi") {
        return hashRfaFilesMulti(req.jobs || {});
    }
    if (op === "scan_sm_col_mats") {
        return scanRfaSmColMatsMulti(req.jobs || {});
    }
    if (op === "scan_wav_sample_rates") {
        return scanRfaWavSampleRatesMulti(req.jobs || {});
    }
    if (op === "pack_files") {
        return packRfaFiles(req.dest_path, req.files || [], {
            compressed: req.compressed !== false
        });
    }
    if (op === "pack_multi") {
        return packRfaMulti(req.archives || []);
    }
    if (op === "compile_xml") {
        if (typeof xmlCompileJobsFn !== "function") {
            throw new RfaError("XML_COMPILER_UNAVAILABLE", "XML compiler module not loaded.");
        }
        return xmlCompileJobsFn(req.jobs || []);
    }
    throw new RfaError("UNKNOWN_OP", `Unknown RFA operation: ${op}`);
}

if (require.main === module) {
    let rawStdin = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { rawStdin += chunk; });
    process.stdin.on("end", () => {
        try {
            const req = JSON.parse(rawStdin);
            let xmlFn = null;
            if (req && req.op === "compile_xml") {
                xmlFn = require("./bf42_xml_compiler").compileXmlJobs;
            }
            const data = handleJsonBridgeRequest(req, xmlFn);
            process.stdout.write(JSON.stringify({ ok: true, data }) + "\n");
        } catch (err) {
            const code = (err && err.code) || "RFA_RUNTIME_ERROR";
            const msg = (err && err.message) || String(err);
            process.stdout.write(JSON.stringify({ ok: false, code, error: msg }) + "\n");
        }
    });
}

module.exports = {
    RFA_HEADER_SIZE_V10,
    RFA_BLOCK_SIZE,
    RfaError,
    lzo1xDecompress,
    lzo1xCompress,
    normalizeRfaMember,
    getRfaIndex,
    invalidateRfaCache,
    listRfaEntries,
    listRfaEntriesMulti,
    decodeRfaTextBuffer,
    readRfaFileBytes,
    readRfaFileText,
    readRfaFilesBatch,
    readRfaFilesFiltered,
    readRfaFilesMultiBatch,
    hashRfaFilesMulti,
    scanSmColMatsBuffer,
    scanRfaSmColMatsMulti,
    scanWavSampleRateBuffer,
    scanRfaWavSampleRatesMulti,
    atomicReplaceFile,
    packRfaFiles,
    packRfaMulti,
    parseRfaPatchKey,
    sortRfaPaths,
    parseModInit,
    resolveModCascade,
    discoverLevelRfas,
    mergeRfaStackEntries,
    isJunkPackPath,
    collectPackableFiles,
    computeNextPatchName,
    diffDirAgainstRfas,
    resolveUnpackedModRoot,
    discoverModXmlTargets,
    planModPack,
    packModRelease,
    handleJsonBridgeRequest
};
