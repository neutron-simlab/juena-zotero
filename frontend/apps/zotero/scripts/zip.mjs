// A folder as a ZIP file (the .xpi), with Node alone: no `zip` program, which Windows does not
// have. Entries are sorted and dated 1980-01-01, so the same files always give the same archive.

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const DOS_TIME = 0; // 00:00:00
const DOS_DATE = (1 << 5) | 1; // 1980-01-01
const UTF8_NAMES = 0x0800;

/** Every file and folder under `root`, as "a/b.txt" and "a/" (sorted). */
function entriesOf(root, prefix = "") {
  const out = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const path = prefix ? `${prefix}/${name}` : name;
    if (statSync(join(root, path)).isDirectory()) out.push(`${path}/`, ...entriesOf(root, path));
    else out.push(path);
  }
  return out;
}

/** Write `root`'s contents to `outFile` as a ZIP archive (deflated where that is smaller). */
export function zipDirectory(root, outFile) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const path of entriesOf(root)) {
    const name = Buffer.from(path, "utf8");
    const data = path.endsWith("/") ? Buffer.alloc(0) : readFileSync(join(root, path));
    const deflated = data.length ? deflateRawSync(data, { level: 9 }) : data;
    const stored = deflated.length >= data.length;
    const body = stored ? data : deflated;
    const crc = data.length ? crc32(data) : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4); // made by
    entry.writeUInt16LE(20, 6); // version needed
    entry.writeUInt16LE(UTF8_NAMES, 8);
    entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt16LE(DOS_TIME, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(path.endsWith("/") ? 0x10 : 0, 38); // external attributes: a folder
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(outFile, Buffer.concat([...locals, directory, end]));
}
