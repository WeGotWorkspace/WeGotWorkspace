import { readFileSync } from "node:fs";

/** A spike 11 fixture file (input bytes for the importer, not source text). */
export function loadFixture(name: string): ArrayBuffer {
  const buf = readFileSync(new URL(`./${name}`, import.meta.url));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}
