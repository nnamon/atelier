import { promisify } from "node:util";
import * as zlib from "node:zlib";

/**
 * Zip files are packed and unpacked here, and not by a library, to do it in another thread and one file at a time: a
 * large one would hold up everybody else.
 */
const inflate = promisify<Uint8Array, zlib.ZlibOptions, Buffer>(zlib.inflateRaw);
const deflate = promisify<Uint8Array, Buffer>(zlib.deflateRaw);

const MAX_ENTRIES = 2000;
const MAX_BYTES = 200 * 1024 * 1024;
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|\._)/;
const DAMAGED = "The zip file is incomplete or damaged";

const ENTRY = 0x02014b50;
const CONTENT = 0x04034b50;
const END = "PK\x05\x06";
/** In place of a number of 32 bits, says that it is somewhere else with 64. */
const ELSEWHERE = 0xffffffff;
const UTF8 = 0x0800;

export interface ZipEntry {
  path: string;
  bytes: () => Promise<Uint8Array>;
}

const u64 = (zip: Buffer, at: number) => Number(zip.readBigUInt64LE(at));

const utf8 = new TextDecoder("utf-8", { fatal: true });
/** The upper half of the characters that zip files were made for. Windows still uses them. */
const DOS =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

/** A file ought to say which of the two it uses. On a Mac it doesn't. */
function nameOf(bytes: Buffer): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return bytes.toString("latin1").replace(/[\x80-\xff]/g, (char) => DOS[char.charCodeAt(0) - 128]!);
  }
}

export function readZip(bytes: Uint8Array): ZipEntry[] {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    return entriesOf(zip);
  } catch (err) {
    throw err instanceof RangeError ? new Error(DAMAGED) : err;
  }
}

function entriesOf(zip: Buffer): ZipEntry[] {
  // A comment may follow, with anything in it.
  const isEnd = (at: number) => at + 22 <= zip.length && at + 22 + zip.readUInt16LE(at + 20) <= zip.length;
  let end = zip.lastIndexOf(END);
  while (end > 0 && !isEnd(end)) end = zip.lastIndexOf(END, end - 1);
  if (end < 0) throw new Error(DAMAGED);
  let count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (at === ELSEWHERE || count === 0xffff) {
    const wideEnd = u64(zip, end - 12);
    count = u64(zip, wideEnd + 32);
    at = u64(zip, wideEnd + 48);
  }

  const entries: ZipEntry[] = [];
  let total = 0;
  for (; count > 0; count--) {
    if (zip.readUInt32LE(at) !== ENTRY) throw new Error(DAMAGED);
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    const extraEnd = nameEnd + zip.readUInt16LE(at + 30);
    const path = nameOf(zip.subarray(at + 46, nameEnd));

    let [packedSize, size, start] = [zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt32LE(at + 42)];
    for (let extra = nameEnd; extra < extraEnd; extra += 4 + zip.readUInt16LE(extra + 2)) {
      if (zip.readUInt16LE(extra) !== 1) continue;
      let field = extra + 4;
      const wide = (value: number) => (value === ELSEWHERE ? u64(zip, (field += 8) - 8) : value);
      size = wide(size);
      packedSize = wide(packedSize);
      start = wide(start);
    }
    at = extraEnd + zip.readUInt16LE(at + 32);

    if (path.endsWith("/") || JUNK.test(path)) continue;
    total += size;
    if (entries.length === MAX_ENTRIES) throw new Error(`Zip has more than ${MAX_ENTRIES} files`);
    if (total > MAX_BYTES) throw new Error("Zip unpacks to more than 200 MB");
    entries.push({
      path,
      async bytes() {
        if (flags & 1) throw new Error("Encrypted zip entries are not supported");
        if (method !== 0 && method !== 8) throw new Error("Unsupported zip compression method (only Store and Deflate are supported)");
        if (zip.readUInt32LE(start) !== CONTENT) throw new Error(DAMAGED);
        const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
        const packed = zip.subarray(from, from + packedSize);
        const content = method === 0 ? packed : await inflate(packed, { maxOutputLength: Math.max(size, 1) }).catch(() => null);
        if (!content || Bun.hash.crc32(content) !== crc) throw new Error(DAMAGED);
        return content;
      },
    });
  }
  return entries;
}

export async function writeZip(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  const now = new Date();
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const packed = await Promise.all(
    Object.entries(files).map(async ([path, bytes]) => {
      const small = await deflate(bytes);
      const isSmaller = small.byteLength < bytes.byteLength;
      const [name, content] = [Buffer.from(path), isSmaller ? small : bytes];
      // Stands both before the content and in the list at the end.
      const about = Buffer.alloc(26);
      about.writeUInt16LE(20, 0);
      about.writeUInt16LE(UTF8, 2);
      about.writeUInt16LE(isSmaller ? 8 : 0, 4);
      about.writeUInt16LE(time, 6);
      about.writeUInt16LE(date, 8);
      about.writeUInt32LE(Bun.hash.crc32(bytes), 10);
      about.writeUInt32LE(content.byteLength, 14);
      about.writeUInt32LE(bytes.byteLength, 18);
      about.writeUInt16LE(name.byteLength, 22);
      return { name, content, about };
    })
  );

  const [parts, list]: [Uint8Array[], Uint8Array[]] = [[], []];
  let offset = 0;
  for (const { name, content, about } of packed) {
    const [before, listed] = [Buffer.alloc(4), Buffer.alloc(46)];
    before.writeUInt32LE(CONTENT);
    listed.writeUInt32LE(ENTRY);
    // Says that this comes from a Unix system, where names are UTF-8, and everybody may read the file.
    listed.writeUInt16LE((3 << 8) | 20, 4);
    about.copy(listed, 6);
    listed.writeUInt32LE(0o100644 * 0x10000, 38);
    listed.writeUInt32LE(offset, 42);
    parts.push(before, about, name, content);
    list.push(listed, name);
    offset += 30 + name.byteLength + content.byteLength;
  }
  const end = Buffer.alloc(22);
  end.write(END);
  end.writeUInt16LE(packed.length, 8);
  end.writeUInt16LE(packed.length, 10);
  end.writeUInt32LE(list.reduce((sum, part) => sum + part.byteLength, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...list, end]);
}
