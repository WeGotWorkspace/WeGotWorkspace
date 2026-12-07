/**
 * Bytes of a vCard file to text without losing characters. UTF-8 (with or without BOM) and UTF-16
 * are read as they are; bytes that are not valid UTF-8 are read as windows-1252 (what an old Apple
 * or Outlook export is), and the caller is told so it can say it in the report. `File.text()` would
 * silently replace every bad byte with U+FFFD, which is a data loss.
 */
export type DecodedSource = {
  text: string;
  charset: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";
};

export function decodeVcardBytes(bytes: Uint8Array): DecodedSource {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes), charset: "utf-16le" };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder("utf-16be").decode(bytes), charset: "utf-16be" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), charset: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), charset: "windows-1252" };
  }
}

export async function readVcardSource(input: {
  text?: string;
  file?: Blob;
}): Promise<DecodedSource> {
  if (input.text !== undefined) return { text: input.text, charset: "utf-8" };
  return decodeVcardBytes(new Uint8Array(await input.file!.arrayBuffer()));
}
