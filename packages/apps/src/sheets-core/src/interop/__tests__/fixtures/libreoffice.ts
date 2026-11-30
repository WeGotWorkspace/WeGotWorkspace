import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Whether LibreOffice (`soffice`) is on this machine; the round-trip test needs it. */
export function hasSoffice(): boolean {
  try {
    execFileSync("soffice", ["--version"], { stdio: "pipe", timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * LibreOffice opens the bytes, recalculates every formula, and writes one CSV per sheet
 * (spike 11's filter: UTF-8, `,`, formulas as values, all sheets). Sheet name → CSV text.
 */
export function recalculatedCsv(bytes: Uint8Array, ext: string): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "sheets-lo-"));
  const profile = mkdtempSync(join(tmpdir(), "sheets-lo-profile-"));
  try {
    const file = join(dir, `book.${ext}`);
    writeFileSync(file, bytes);
    const out = join(dir, "out");
    execFileSync(
      "soffice",
      [
        `-env:UserInstallation=file://${profile}`,
        "--headless",
        "--norestore",
        "--convert-to",
        "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1",
        "--outdir",
        out,
        file,
      ],
      { stdio: "pipe", timeout: 120_000 },
    );
    const result: Record<string, string> = {};
    for (const name of readdirSync(out))
      result[name.replace(/^book-/, "").replace(/\.csv$/, "")] = readFileSync(
        join(out, name),
        "utf8",
      );
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
}
