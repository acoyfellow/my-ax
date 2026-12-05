const encoder = new TextEncoder();
const decoder = new TextDecoder();
const HEX_DIGITS = "0123456789abcdef";
const ZERO_OID = "0".repeat(40);
const OBJECT_TYPE_CODES = { commit: 1, tree: 2, blob: 3, tag: 4 };
const DEFAULT_MESSAGE = "Spore workspace snapshot";
const DEFAULT_AUTHOR = "Spore";
const DEFAULT_EMAIL = "spore@spore.local";
const CAPABILITIES = "report-status side-band-64k ofs-delta agent=spore-git/1.0 symref=HEAD:refs/heads/main";

export const PKT_FLUSH = "0000";

export function pktLine(data) {
  if (typeof data === "string") {
    const byteLength = encoder.encode(data).length;
    return hex4(byteLength + 4) + data;
  }
  const bytes = toBytes(data);
  const out = new Uint8Array(bytes.length + 4);
  out.set(encoder.encode(hex4(bytes.length + 4)), 0);
  out.set(bytes, 4);
  return out;
}

export function bytesToHex(bytes) {
  const source = toBytes(bytes);
  let out = "";
  for (let i = 0; i < source.length; i++) {
    out += HEX_DIGITS[source[i] >>> 4] + HEX_DIGITS[source[i] & 0x0f];
  }
  return out;
}

export function hexToBytes(hex) {
  const text = String(hex || "");
  if (text.length % 2 !== 0) {throw new Error("hex string must have an even length");}
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) {
    const high = HEX_DIGITS.indexOf(text[i * 2].toLowerCase());
    const low = HEX_DIGITS.indexOf(text[i * 2 + 1].toLowerCase());
    if (high < 0 || low < 0) {throw new Error(`invalid hex character at offset ${i * 2}`);}
    out[i] = (high << 4) | low;
  }
  return out;
}

export async function sha1Bytes(data) {
  const digest = await crypto.subtle.digest("SHA-1", toBytes(data));
  return new Uint8Array(digest);
}

export async function zlibDeflate(bytes) {
  return streamThrough(toBytes(bytes), new CompressionStream("deflate"));
}

export async function zlibInflate(bytes) {
  return streamThrough(toBytes(bytes), new DecompressionStream("deflate"));
}

const DEFLATE_LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const DEFLATE_LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DEFLATE_DISTANCE_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12_289, 16_385, 24_577];
const DEFLATE_DISTANCE_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const DEFLATE_CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const OBJECT_TYPE_NAMES = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" };
const PACK_OBJECT_OFS_DELTA = 6;
const PACK_OBJECT_REF_DELTA = 7;
const PACK_TRAILER_BYTES = 20;
const ZERO_BYTE = 0x00;
const SPACE_BYTE = 0x20;

let fixedLiteralTable = null;
let fixedDistanceTable = null;

export async function inflateZlibChunk(bytes, startOffset = 0) {
  const source = toBytes(bytes);
  const start = Math.max(0, Math.trunc(Number(startOffset) || 0));
  if (start + 2 > source.length) {throw new Error("zlib stream is truncated");}
  const cmf = source[start];
  const flg = source[start + 1];
  if ((cmf & 0x0f) !== 8) {throw new Error("zlib header does not declare a deflate stream");}
  if ((cmf * 256 + flg) % 31 !== 0) {throw new Error("zlib header checksum is invalid");}
  if ((flg & 0x20) !== 0) {throw new Error("zlib preset dictionaries are not supported");}
  const state = { source, pos: start + 2, bitbuf: 0, bitcnt: 0 };
  const inflated = inflateDeflateStream(state);
  const adlerOffset = state.pos;
  if (adlerOffset + 4 > source.length) {throw new Error("zlib stream is missing the adler32 trailer");}
  const expected =
    ((source[adlerOffset] << 24) |
      (source[adlerOffset + 1] << 16) |
      (source[adlerOffset + 2] << 8) |
      source[adlerOffset + 3]) >>>
    0;
  if (expected !== adler32(inflated)) {throw new Error("zlib adler32 checksum does not match");}
  return { inflated, bytesConsumed: adlerOffset + 4 - start };
}

export function applyGitDelta(baseBytes, deltaBytes) {
  const base = toBytes(baseBytes);
  const delta = toBytes(deltaBytes);
  let offset = 0;
  const readByte = () => {
    if (offset >= delta.length) {throw new Error("git delta stream is truncated");}
    return delta[offset++];
  };
  const readVarint = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = readByte();
      value += (byte & 0x7f) * scale;
      scale *= 128;
      if ((byte & 0x80) === 0) {return value;}
    }
  };
  const baseSize = readVarint();
  const resultSize = readVarint();
  if (baseSize !== base.length) {throw new Error(`git delta base size ${baseSize} does not match ${base.length}`);}
  const out = new Uint8Array(resultSize);
  let outOffset = 0;
  while (offset < delta.length) {
    const opcode = readByte();
    if ((opcode & 0x80) !== 0) {
      let copyOffset = 0;
      let copySize = 0;
      if (opcode & 0x01) {copyOffset += readByte();}
      if (opcode & 0x02) {copyOffset += readByte() << 8;}
      if (opcode & 0x04) {copyOffset += readByte() << 16;}
      if (opcode & 0x08) {copyOffset = (copyOffset + (readByte() << 24)) >>> 0;}
      if (opcode & 0x10) {copySize += readByte();}
      if (opcode & 0x20) {copySize += readByte() << 8;}
      if (opcode & 0x40) {copySize += readByte() << 16;}
      if (copySize === 0) {copySize = 0x10000;}
      if (copyOffset + copySize > base.length) {throw new Error("git delta copy range exceeds the base object");}
      if (outOffset + copySize > resultSize) {throw new Error("git delta copy overflows the declared result size");}
      out.set(base.subarray(copyOffset, copyOffset + copySize), outOffset);
      outOffset += copySize;
      continue;
    }
    if (opcode === 0) {throw new Error("git delta opcode 0 is reserved");}
    if (offset + opcode > delta.length) {throw new Error("git delta insert is truncated");}
    if (outOffset + opcode > resultSize) {throw new Error("git delta insert overflows the declared result size");}
    out.set(delta.subarray(offset, offset + opcode), outOffset);
    offset += opcode;
    outOffset += opcode;
  }
  if (outOffset !== resultSize) {throw new Error(`git delta produced ${outOffset} bytes, expected ${resultSize}`);}
  return out;
}

export async function unpackPackfile(packBytes, existingObjectsMap = new Map()) {
  const pack = toBytes(packBytes);
  const header = readPackHeader(pack);
  if (!header) {throw new Error("packfile header is invalid");}
  if (header.version !== 2 && header.version !== 3) {throw new Error(`unsupported packfile version: ${header.version}`);}
  const objects = new Map();
  const byOffset = new Map();
  const seeded = createObjectLookup(existingObjectsMap);
  let offset = 12;
  for (let index = 0; index < header.count; index++) {
    const objectOffset = offset;
    if (offset >= pack.length) {throw new Error("packfile is truncated inside an object header");}
    let byte = pack[offset++];
    const typeCode = (byte >>> 4) & 0x07;
    let size = byte & 0x0f;
    let scale = 16;
    while ((byte & 0x80) !== 0) {
      if (offset >= pack.length) {throw new Error("packfile is truncated inside an object size");}
      byte = pack[offset++];
      size += (byte & 0x7f) * scale;
      scale *= 128;
    }
    let baseOffset = -1;
    let baseOid = "";
    if (typeCode === PACK_OBJECT_OFS_DELTA) {
      if (offset >= pack.length) {throw new Error("packfile is truncated inside an ofs-delta base offset");}
      let distanceByte = pack[offset++];
      let distance = distanceByte & 0x7f;
      while ((distanceByte & 0x80) !== 0) {
        if (offset >= pack.length) {throw new Error("packfile is truncated inside an ofs-delta base offset");}
        distanceByte = pack[offset++];
        distance = (distance + 1) * 128 + (distanceByte & 0x7f);
      }
      baseOffset = objectOffset - distance;
    } else if (typeCode === PACK_OBJECT_REF_DELTA) {
      if (offset + 20 > pack.length) {throw new Error("packfile is truncated inside a ref-delta base oid");}
      baseOid = bytesToHex(pack.subarray(offset, offset + 20));
      offset += 20;
    }
    const chunk = await inflateZlibChunk(pack, offset);
    offset += chunk.bytesConsumed;
    if (chunk.inflated.length !== size) {
      throw new Error(`packfile object ${index} inflated to ${chunk.inflated.length} bytes, expected ${size}`);
    }
    let type = OBJECT_TYPE_NAMES[typeCode] || "";
    let content = chunk.inflated;
    if (typeCode === PACK_OBJECT_OFS_DELTA) {
      const base = byOffset.get(baseOffset);
      if (!base) {throw new Error(`ofs-delta base object at offset ${baseOffset} is missing`);}
      content = applyGitDelta(base.content, chunk.inflated);
      type = base.type;
    } else if (typeCode === PACK_OBJECT_REF_DELTA) {
      const base = objects.get(baseOid) || seeded(baseOid);
      if (!base) {throw new Error(`ref-delta base object ${baseOid} is missing`);}
      content = applyGitDelta(base.content, chunk.inflated);
      type = base.type;
    } else if (!type) {
      throw new Error(`unsupported packfile object type code: ${typeCode}`);
    }
    const object = await hashGitObject(type, content);
    objects.set(object.hash, object);
    byOffset.set(objectOffset, object);
  }
  const trailerOffset = pack.length - PACK_TRAILER_BYTES;
  if (offset > trailerOffset) {throw new Error("packfile objects overflow the trailer");}
  if (offset === trailerOffset) {
    const expected = bytesToHex(await sha1Bytes(pack.subarray(0, trailerOffset)));
    const actual = bytesToHex(pack.subarray(trailerOffset));
    if (expected !== actual) {throw new Error("packfile trailer checksum does not match");}
  }
  return objects;
}

export function extractFilesFromCommit(objectsMap, commitOid) {
  const lookup = createObjectLookup(objectsMap);
  const oid = String(commitOid || "").trim().toLowerCase();
  if (!isOid(oid)) {throw new Error(`invalid commit oid: ${commitOid}`);}
  const commit = lookup(oid);
  if (!commit) {throw new Error(`commit object ${oid} is not present`);}
  if (commit.type !== "commit") {throw new Error(`object ${oid} is a ${commit.type}, not a commit`);}
  const treeOid = readCommitTreeOid(decoder.decode(toBytes(commit.content)));
  if (!treeOid) {throw new Error(`commit ${oid} has no tree entry`);}
  const files = {};
  walkGitTree(lookup, treeOid, "", files);
  return files;
}

export async function hashGitObject(type, contentBytes) {
  const name = String(type);
  const content = toBytes(contentBytes);
  const header = encoder.encode(`${name} ${content.length}\u0000`);
  const hashBytes = await sha1Bytes(concatBytes([header, content]));
  return { type: name, content, hash: bytesToHex(hashBytes), hashBytes };
}

export async function buildWorkspaceGitObjects(fileMap, opts = {}) {
  const entries = normalizeFileMap(fileMap);
  const root = createTreeNode();
  for (const entry of entries) {
    insertFile(root, entry.path, entry.content, entry.mode);
  }
  const objects = [];
  const treeOid = await buildTreeObject(root, objects);
  const commit = await buildCommitObject(treeOid, opts);
  objects.push(commit);
  return { headOid: commit.hash, treeOid, commitOid: commit.hash, objects };
}

export async function buildPackfile(objects) {
  const list = Array.isArray(objects) ? objects : [];
  const parts = [encoder.encode("PACK"), uint32(2), uint32(list.length)];
  for (const object of list) {
    const typeCode = OBJECT_TYPE_CODES[object.type];
    if (!typeCode) {throw new Error(`unsupported git object type: ${object.type}`);}
    const content = toBytes(object.content);
    parts.push(encodeObjectHeader(typeCode, content.length), await zlibDeflate(content));
  }
  const body = concatBytes(parts);
  const trailer = await sha1Bytes(body);
  return concatBytes([body, trailer]);
}

export async function handleGitInfoRefs(options = {}) {
  const service = String(options.service || "git-upload-pack");
  const entries = normalizeFileMap(options.fileMap);
  let headOid = ZERO_OID;
  if (entries.length > 0) {
    const snapshot = await buildWorkspaceGitObjects(options.fileMap, options);
    headOid = snapshot.headOid;
  }
  const payload =
    pktLine(`# service=${service}\n`) +
    PKT_FLUSH +
    pktLine(`${headOid} refs/heads/main\u0000${CAPABILITIES}\n`) +
    PKT_FLUSH;
  return new Response(payload, {
    status: 200,
    headers: {
      "content-type": `application/x-${service}-advertisement`,
      "cache-control": "no-store",
    },
  });
}

function encodeSideBandPack(pack) {
  const parts = [];
  const maxChunk = 65_500;
  for (let offset = 0; offset < pack.length; offset += maxChunk) {
    const slice = pack.subarray(offset, Math.min(pack.length, offset + maxChunk));
    const header = encoder.encode(hex4(slice.length + 5));
    const frame = new Uint8Array(4 + 1 + slice.length);
    frame.set(header, 0);
    frame[4] = 1;
    frame.set(slice, 5);
    parts.push(frame);
  }
  parts.push(encoder.encode(PKT_FLUSH));
  return concatBytes(parts);
}

export async function handleGitUploadPack(options = {}) {
  const snapshot = await buildWorkspaceGitObjects(options.fileMap, options);
  const pack = await buildPackfile(snapshot.objects);
  const reqText = options.requestBody ? decoder.decode(toBytes(options.requestBody)) : "";
  const useSideBand = reqText.includes("side-band-64k") || reqText.includes("side-band");
  const payload = useSideBand ? encodeSideBandPack(pack) : pack;
  const body = concatBytes([encoder.encode(pktLine("NAK\n")), payload]);
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/x-git-upload-pack-result",
      "cache-control": "no-store",
    },
  });
}

export function parsePktLines(input) {
  const bytes = toBytes(input);
  const lines = [];
  let offset = 0;
  let flushed = false;
  while (offset + 4 <= bytes.length) {
    const length = parsePktLength(decoder.decode(bytes.subarray(offset, offset + 4)));
    if (length === 0) {
      offset += 4;
      flushed = true;
      continue;
    }
    if (length === null || length < 4 || offset + length > bytes.length) {break;}
    const data = bytes.subarray(offset + 4, offset + length);
    lines.push({ length, data, text: decoder.decode(data) });
    offset += length;
  }
  return { lines, flushed, offset, bytesRead: offset };
}

export async function handleGitReceivePack(options = {}) {
  const bytes = toBytes(options.bodyBytes || new Uint8Array(0));
  const parsed = parsePktLines(bytes);
  const refUpdates = [];
  for (const line of parsed.lines) {
    const update = parseRefUpdate(line.text);
    if (update) {refUpdates.push(update);}
  }
  const packOffset = findPackOffset(bytes, parsed.offset);
  const packBytes = packOffset >= 0 ? bytes.subarray(packOffset) : new Uint8Array(0);
  const packHeader = packOffset >= 0 ? readPackHeader(packBytes) : null;
  const trailingBytes = parsed.offset < bytes.length;
  const packValid = packOffset >= 0 ? packHeader !== null && packHeader.version === 2 : !trailingBytes;
  let ok = refUpdates.length > 0 && packValid;
  let pushedFiles = null;
  let unpackError = "";
  const liveUpdate = refUpdates.find((update) => update.newOid !== "0".repeat(40));
  if (packValid && packBytes.length >= 32 && liveUpdate) {
    try {
      const seed = new Map();
      if (options.existingFileMap) {
        const existing = await buildWorkspaceGitObjects(options.existingFileMap);
        for (const object of existing.objects) {seed.set(object.hash, object);}
      }
      const objects = await unpackPackfile(packBytes, seed);
      const lookup = new Map(seed);
      for (const [oid, object] of objects) {lookup.set(oid, object);}
      pushedFiles = extractFilesFromCommit(lookup, liveUpdate.newOid);
    } catch (error) {
      ok = false;
      unpackError = String(error && error.message ? error.message : error).replaceAll(/[\r\n]+/g, " ");
    }
  }
  const refs = refUpdates.length > 0 ? refUpdates.map((update) => update.ref) : ["refs/heads/main"];
  let responseText = pktLine(unpackError ? `unpack ${unpackError}\n` : "unpack ok\n");
  for (const ref of refs) {responseText += pktLine(unpackError ? `ng ${ref} unpack failed\n` : `ok ${ref}\n`);}
  responseText += PKT_FLUSH;
  const useSideBand = parsed.lines.some(
    (line) => line.text.includes("side-band-64k") || line.text.includes("side-band")
  );
  const rawResponseBytes = encoder.encode(responseText);
  const responseBytes = useSideBand ? encodeSideBandPack(rawResponseBytes) : rawResponseBytes;
  return {
    ok,
    refUpdates,
    packOffset,
    packBytes,
    packHeader,
    packValid,
    pushedFiles,
    responseText,
    responseBytes,
  };
}

function hex4(value) {
  return value.toString(16).padStart(4, "0");
}

function createObjectLookup(objectsMap) {
  if (objectsMap instanceof Map) {
    return (oid) => objectsMap.get(oid) || objectsMap.get(String(oid).toLowerCase()) || null;
  }
  if (objectsMap && typeof objectsMap === "object") {
    return (oid) => objectsMap[oid] || objectsMap[String(oid).toLowerCase()] || null;
  }
  return () => null;
}

function readCommitTreeOid(text) {
  for (const line of String(text).split("\n")) {
    if (line.length === 0) {break;}
    if (line.startsWith("tree ")) {
      const oid = line.slice(5).trim().toLowerCase();
      return isOid(oid) ? oid : "";
    }
  }
  return "";
}

function walkGitTree(lookup, treeOid, prefix, files) {
  const tree = lookup(treeOid);
  if (!tree) {throw new Error(`tree object ${treeOid} is not present`);}
  if (tree.type !== "tree") {throw new Error(`object ${treeOid} is a ${tree.type}, not a tree`);}
  const content = toBytes(tree.content);
  let offset = 0;
  while (offset < content.length) {
    const space = content.indexOf(SPACE_BYTE, offset);
    if (space < 0) {throw new Error(`tree ${treeOid} has a malformed entry header`);}
    const nul = content.indexOf(ZERO_BYTE, space);
    if (nul < 0 || nul + 21 > content.length) {throw new Error(`tree ${treeOid} has a malformed entry body`);}
    const mode = decoder.decode(content.subarray(offset, space));
    const name = decoder.decode(content.subarray(space + 1, nul));
    const entryOid = bytesToHex(content.subarray(nul + 1, nul + 21));
    offset = nul + 21;
    if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\u0000")) {
      throw new Error(`tree ${treeOid} has an unsafe entry name: ${name}`);
    }
    const path = prefix ? `${prefix}/${name}` : name;
    if (mode === "40000" || mode === "040000") {
      walkGitTree(lookup, entryOid, path, files);
      continue;
    }
    if (mode === "160000") {continue;}
    const blob = lookup(entryOid);
    if (!blob) {throw new Error(`blob object ${entryOid} is not present`);}
    files[path] = toBytes(blob.content).slice();
  }
}

function inflateDeflateStream(state) {
  const writer = createInflateWriter(Math.max(1024, Math.min(state.source.length * 8, 1 << 22)));
  for (;;) {
    const isFinal = readBits(state, 1);
    const blockType = readBits(state, 2);
    if (blockType === 0) {inflateStoredBlock(state, writer);}
    else if (blockType === 1) {inflateHuffmanBlock(state, fixedLiteralHuffman(), fixedDistanceHuffman(), writer);}
    else if (blockType === 2) {inflateDynamicBlock(state, writer);}
    else {throw new Error("deflate block type 3 is reserved");}
    if (isFinal === 1) {break;}
  }
  state.bitbuf = 0;
  state.bitcnt = 0;
  return writer.finish();
}

function createInflateWriter(initialCapacity) {
  let buffer = new Uint8Array(initialCapacity);
  let length = 0;
  const reserve = (extra) => {
    if (length + extra <= buffer.length) {return;}
    let capacity = buffer.length > 0 ? buffer.length : 1024;
    while (capacity < length + extra) {capacity *= 2;}
    const grown = new Uint8Array(capacity);
    grown.set(buffer.subarray(0, length));
    buffer = grown;
  };
  return {
    push(byte) {
      reserve(1);
      buffer[length++] = byte;
    },
    copy(distance, count) {
      if (distance <= 0 || distance > length) {throw new Error("deflate back-reference is out of range");}
      reserve(count);
      let source = length - distance;
      for (let i = 0; i < count; i++) {buffer[length++] = buffer[source++];}
    },
    finish() {
      return buffer.slice(0, length);
    },
  };
}

function inflateStoredBlock(state, writer) {
  state.bitbuf = 0;
  state.bitcnt = 0;
  const length = readBits(state, 16);
  const complement = readBits(state, 16);
  if (((length ^ 0xff_ff) & 0xff_ff) !== complement) {throw new Error("deflate stored block length check failed");}
  if (state.pos + length > state.source.length) {throw new Error("deflate stored block is truncated");}
  for (let i = 0; i < length; i++) {writer.push(state.source[state.pos + i]);}
  state.pos += length;
}

function inflateDynamicBlock(state, writer) {
  const literalCount = readBits(state, 5) + 257;
  const distanceCount = readBits(state, 5) + 1;
  const codeLengthCount = readBits(state, 4) + 4;
  const codeLengths = new Uint8Array(19);
  for (let i = 0; i < codeLengthCount; i++) {
    codeLengths[DEFLATE_CODE_LENGTH_ORDER[i]] = readBits(state, 3);
  }
  const codeLengthTable = buildHuffmanTable(codeLengths);
  const lengths = new Uint8Array(literalCount + distanceCount);
  let index = 0;
  while (index < lengths.length) {
    const symbol = decodeHuffman(state, codeLengthTable);
    if (symbol < 16) {
      lengths[index++] = symbol;
      continue;
    }
    if (symbol === 16) {
      if (index === 0) {throw new Error("deflate repeat code has no previous length");}
      const previous = lengths[index - 1];
      const repeat = 3 + readBits(state, 2);
      for (let i = 0; i < repeat && index < lengths.length; i++) {lengths[index++] = previous;}
      continue;
    }
    if (symbol === 17) {
      const repeat = 3 + readBits(state, 3);
      for (let i = 0; i < repeat && index < lengths.length; i++) {lengths[index++] = 0;}
      continue;
    }
    if (symbol === 18) {
      const repeat = 11 + readBits(state, 7);
      for (let i = 0; i < repeat && index < lengths.length; i++) {lengths[index++] = 0;}
      continue;
    }
    throw new Error("deflate code length symbol is out of range");
  }
  const literalTable = buildHuffmanTable(lengths.subarray(0, literalCount));
  const distanceTable = buildHuffmanTable(lengths.subarray(literalCount));
  inflateHuffmanBlock(state, literalTable, distanceTable, writer);
}

function inflateHuffmanBlock(state, literalTable, distanceTable, writer) {
  for (;;) {
    const symbol = decodeHuffman(state, literalTable);
    if (symbol < 256) {
      writer.push(symbol);
      continue;
    }
    if (symbol === 256) {return;}
    const lengthIndex = symbol - 257;
    if (lengthIndex < 0 || lengthIndex >= DEFLATE_LENGTH_BASE.length) {
      throw new Error("deflate length symbol is out of range");
    }
    const copyLength = DEFLATE_LENGTH_BASE[lengthIndex] + readBits(state, DEFLATE_LENGTH_EXTRA[lengthIndex]);
    const distanceSymbol = decodeHuffman(state, distanceTable);
    if (distanceSymbol < 0 || distanceSymbol >= DEFLATE_DISTANCE_BASE.length) {
      throw new Error("deflate distance symbol is out of range");
    }
    const distance = DEFLATE_DISTANCE_BASE[distanceSymbol] + readBits(state, DEFLATE_DISTANCE_EXTRA[distanceSymbol]);
    writer.copy(distance, copyLength);
  }
}

function readBits(state, need) {
  let value = state.bitbuf;
  let count = state.bitcnt;
  while (count < need) {
    if (state.pos >= state.source.length) {throw new Error("unexpected end of deflate stream");}
    value |= state.source[state.pos++] << count;
    count += 8;
  }
  state.bitbuf = value >>> need;
  state.bitcnt = count - need;
  return value & ((1 << need) - 1);
}

function buildHuffmanTable(lengths) {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i];
    if (length > 15) {throw new Error("deflate huffman code is too long");}
    counts[length]++;
  }
  counts[0] = 0;
  const offsets = new Uint16Array(16);
  for (let length = 1; length < 16; length++) {offsets[length] = offsets[length - 1] + counts[length - 1];}
  const symbols = new Uint16Array(lengths.length);
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol];
    if (length !== 0) {symbols[offsets[length]++] = symbol;}
  }
  return { counts, symbols };
}

function decodeHuffman(state, table) {
  let code = 0;
  let first = 0;
  let index = 0;
  for (let length = 1; length < 16; length++) {
    code += readBits(state, 1);
    const count = table.counts[length];
    if (code - first < count) {return table.symbols[index + (code - first)];}
    index += count;
    first = (first + count) << 1;
    code <<= 1;
  }
  throw new Error("invalid deflate huffman code");
}

function fixedLiteralHuffman() {
  if (!fixedLiteralTable) {
    const lengths = new Uint8Array(288);
    for (let i = 0; i < 144; i++) {lengths[i] = 8;}
    for (let i = 144; i < 256; i++) {lengths[i] = 9;}
    for (let i = 256; i < 280; i++) {lengths[i] = 7;}
    for (let i = 280; i < 288; i++) {lengths[i] = 8;}
    fixedLiteralTable = buildHuffmanTable(lengths);
  }
  return fixedLiteralTable;
}

function fixedDistanceHuffman() {
  if (!fixedDistanceTable) {
    const lengths = new Uint8Array(30);
    lengths.fill(5);
    fixedDistanceTable = buildHuffmanTable(lengths);
  }
  return fixedDistanceTable;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a += bytes[i];
    b += a;
    if ((i & 0x0f_ff) === 0x0f_ff) {
      a %= 65_521;
      b %= 65_521;
    }
  }
  return (((b % 65_521) << 16) | (a % 65_521)) >>> 0;
}

function toBytes(value) {
  if (value instanceof Uint8Array) {return value;}
  if (typeof value === "string") {return encoder.encode(value);}
  if (value instanceof ArrayBuffer) {return new Uint8Array(value);}
  if (ArrayBuffer.isView(value)) {return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);}
  throw new TypeError("expected a string, ArrayBuffer, or Uint8Array");
}

function concatBytes(parts) {
  let total = 0;
  for (const part of parts) {total += part.length;}
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uint32(value) {
  const n = value >>> 0;
  return Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

function readUint32(bytes, offset) {
  return (
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  );
}

async function streamThrough(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function normalizeFileMap(fileMap) {
  const entries = [];
  if (fileMap instanceof Map) {
    for (const [path, content] of fileMap) {
      entries.push(toFileEntry(path, content));
    }
    return entries;
  }
  if (fileMap && typeof fileMap === "object") {
    for (const path of Object.keys(fileMap)) {
      entries.push(toFileEntry(path, fileMap[path]));
    }
  }
  return entries;
}

function toFileEntry(path, content) {
  const segments = splitPath(path);
  return { path: segments.join("/"), segments, content: toBytes(content), mode: "100644" };
}

function splitPath(path) {
  const segments = [];
  for (const raw of String(path).split("/")) {
    const segment = raw.trim();
    if (!segment || segment === ".") {continue;}
    if (segment === "..") {throw new Error(`invalid workspace path: ${path}`);}
    if (segment.includes("\u0000")) {throw new Error(`invalid workspace path: ${path}`);}
    segments.push(segment);
  }
  if (segments.length === 0) {throw new Error(`empty workspace path: ${path}`);}
  return segments;
}

function createTreeNode() {
  return { files: new Map(), dirs: new Map() };
}

function insertFile(root, path, content, mode) {
  const segments = splitPath(path);
  const name = segments.at(-1);
  let node = root;
  for (const segment of segments.slice(0, -1)) {
    if (!node.dirs.has(segment)) {node.dirs.set(segment, createTreeNode());}
    node = node.dirs.get(segment);
  }
  if (node.dirs.has(name)) {throw new Error(`path is both a file and a directory: ${path}`);}
  node.files.set(name, { content, mode });
}

async function buildTreeObject(node, objects) {
  const entries = [];
  for (const [name, file] of node.files) {
    const blob = await hashGitObject("blob", file.content);
    objects.push(blob);
    entries.push({ mode: file.mode, name, isDir: false, hashBytes: blob.hashBytes });
  }
  for (const [name, child] of node.dirs) {
    const childOid = await buildTreeObject(child, objects);
    entries.push({ mode: "40000", name, isDir: true, hashBytes: hexToBytes(childOid) });
  }
  entries.sort(compareTreeEntries);
  const parts = [];
  for (const entry of entries) {
    parts.push(encoder.encode(`${entry.mode} ${entry.name}\u0000`), entry.hashBytes);
  }
  const tree = await hashGitObject("tree", concatBytes(parts));
  objects.push(tree);
  return tree.hash;
}

function compareTreeEntries(left, right) {
  return compareBytes(
    encoder.encode(left.isDir ? `${left.name}/` : left.name),
    encoder.encode(right.isDir ? `${right.name}/` : right.name),
  );
}

function compareBytes(left, right) {
  const limit = Math.min(left.length, right.length);
  for (let i = 0; i < limit; i++) {
    if (left[i] !== right[i]) {return left[i] - right[i];}
  }
  return left.length - right.length;
}

async function buildCommitObject(treeOid, opts) {
  const identity = resolveIdentity(opts);
  const timestamp = resolveTimestamp(opts);
  const message = resolveMessage(opts);
  const lines = [
    `tree ${treeOid}`,
    `author ${identity} ${timestamp} +0000`,
    `committer ${identity} ${timestamp} +0000`,
    "",
    message.endsWith("\n") ? message : `${message}\n`,
  ];
  return hashGitObject("commit", encoder.encode(lines.join("\n")));
}

function resolveIdentity(opts) {
  const author = String(opts.author || DEFAULT_AUTHOR);
  const email = String(opts.email || DEFAULT_EMAIL);
  return `${author} <${email}>`;
}

function resolveTimestamp(opts) {
  const value = Number(opts.timestamp);
  if (Number.isFinite(value)) {return Math.floor(value);}
  return Math.floor(Date.now() / 1000);
}

function resolveMessage(opts) {
  const message = opts.message === undefined ? DEFAULT_MESSAGE : String(opts.message);
  return message.length > 0 ? message : DEFAULT_MESSAGE;
}

function encodeObjectHeader(typeCode, size) {
  const out = [];
  let remaining = size;
  let byte = (typeCode << 4) | (remaining & 0x0f);
  remaining = Math.floor(remaining / 16);
  while (remaining > 0) {
    out.push(byte | 0x80);
    byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
  }
  out.push(byte);
  return Uint8Array.from(out);
}

function parsePktLength(header) {
  let value = 0;
  for (const char of header.toLowerCase()) {
    const digit = HEX_DIGITS.indexOf(char);
    if (digit < 0) {return null;}
    value = value * 16 + digit;
  }
  return value;
}

function isOid(value) {
  if (typeof value !== "string" || value.length !== 40) {return false;}
  for (const char of value.toLowerCase()) {
    if (HEX_DIGITS.indexOf(char) < 0) {return false;}
  }
  return true;
}

function parseRefUpdate(text) {
  if (typeof text !== "string" || text.length === 0) {return null;}
  const [refspec, ...rest] = text.split("\u0000");
  const tokens = refspec.trim().split(" ").filter((token) => token.length > 0);
  if (tokens.length < 3) {return null;}
  const [oldOid, newOid, ref] = tokens;
  if (!isOid(oldOid) || !isOid(newOid) || !ref.startsWith("refs/")) {return null;}
  return { oldOid, newOid, ref, capabilities: rest.join("\u0000").trim() };
}

function findPackOffset(bytes, start) {
  for (let offset = Math.max(0, start); offset + 4 <= bytes.length; offset++) {
    if (
      bytes[offset] === 0x50 &&
      bytes[offset + 1] === 0x41 &&
      bytes[offset + 2] === 0x43 &&
      bytes[offset + 3] === 0x4b
    ) {
      return offset;
    }
  }
  return -1;
}

function readPackHeader(packBytes) {
  if (packBytes.length < 12) {return null;}
  if (
    packBytes[0] !== 0x50 ||
    packBytes[1] !== 0x41 ||
    packBytes[2] !== 0x43 ||
    packBytes[3] !== 0x4b
  ) {
    return null;
  }
  return { version: readUint32(packBytes, 4), count: readUint32(packBytes, 8) };
}
