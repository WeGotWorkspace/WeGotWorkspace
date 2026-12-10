import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./helpers/live-test";
import {
  connectPhone,
  closePhoneTab,
  phoneChromeInFront,
  PHONE_SERIAL,
  phoneFacts,
  phoneHealth,
  phoneTotalCpu,
  type PhoneHealth,
} from "./helpers/meet-android-phone";

/**
 * WebCodecs on a phone over USB (#2640), outside the product: a standalone
 * probe page (`e2e/probes/webcodecs-probe.html`) served on its own port and
 * opened in the phone's Chrome over CDP. It answers a question the frames
 * carrier cannot ask yet, because it has no H.264 path: would hardware H.264
 * make a phone a usable speaker or viewer where software VP8/VP9 is too heavy?
 *
 * 1. Support: `isConfigSupported` for H.264 (Baseline, Main, High), VP8 and VP9,
 *    encode and decode, prefer-hardware / prefer-software / no-preference, and
 *    the `powerEfficient` answer of `mediaCapabilities` for WebRTC.
 * 2. Encode (speaker): 960x540 at 30 fps plus 320x180 at 15 fps at once, at
 *    1.2 Mbps and 150 kbps, per codec. Encode time p50/p90, fps, kbps, PSNR of
 *    the main rung against its source, and one decoded frame as a PNG.
 * 3. Decode (viewer): 4, 6 and 8 decoders of a 640x360 30 fps clip, each drawn
 *    to its own canvas. Decoded and drawn fps per stream.
 *
 * The phone's CPU (busy share of all cores, /proc/stat) and heat (thermal
 * status, AP and skin °C) come over adb around and during each phase.
 *
 * Manual: `WGW_PHONE_PROBE=1`, a phone over USB with Chrome's DevTools
 * forwarded to `127.0.0.1:9222` (`adb forward tcp:9222
 * localabstract:chrome_devtools_remote`). Results go to
 * `WGW_MEET_MEASURE_OUT` (probe.json, probe.md, quality-*.png).
 * `WGW_PROBE_ENCODE_S` (default 120), `WGW_PROBE_DECODE_S` (default 40),
 * `WGW_PROBE_COOL_S` pause between phases (default 45), `WGW_PROBE_ONLY`
 * (`support`, `encode` or `decode`), `WGW_PROBE_DECODE_STEPS` (`codec:hw,…`).
 * Keep the phone's screen on and Chrome in front: a tab in the background is
 * throttled, and Android may kill it.
 */

const PROBE = process.env.WGW_PHONE_PROBE === "1";
const PORT = Number(process.env.WGW_PROBE_PORT ?? 5741);
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "webcodecs-probe");
const ENCODE_S = Number(process.env.WGW_PROBE_ENCODE_S ?? 120);
const DECODE_S = Number(process.env.WGW_PROBE_DECODE_S ?? 40);
const COOL_S = Number(process.env.WGW_PROBE_COOL_S ?? 45);
const ONLY = process.env.WGW_PROBE_ONLY ?? "";
/** Decode steps to run, as `codec:hw` (e.g. `vp8:no-preference`); all when unset. */
const DECODE_STEPS = (process.env.WGW_PROBE_DECODE_STEPS ?? "").split(",").filter(Boolean);

test.skip(!PROBE, "manual phone probe: set WGW_PHONE_PROBE=1");

type Sampled<T> = {
  result: T;
  busyPct: number;
  before: PhoneHealth;
  after: PhoneHealth;
  peakThermal: number | null;
  peakApC: number | null;
  peakSkinC: number | null;
  minBigCoreKHz: number | null;
  /** False when Chrome was not the app in front at some sample: the step is not valid. */
  chromeInFront: boolean;
};

const adb = (args: string[]) =>
  execFileSync("adb", [...(PHONE_SERIAL ? ["-s", PHONE_SERIAL] : []), ...args], {
    encoding: "utf8",
  });

/** Run `work` while sampling the phone every 10 s: busy share over the whole run, peak heat. */
async function sampled<T>(work: () => Promise<T>): Promise<Sampled<T>> {
  const before = phoneHealth();
  const cpu0 = phoneTotalCpu();
  const peaks: PhoneHealth[] = [before];
  let chromeInFront = phoneChromeInFront();
  const timer = setInterval(() => {
    try {
      peaks.push(phoneHealth());
      if (!phoneChromeInFront()) chromeInFront = false;
    } catch {
      // adb hiccup: skip this sample.
    }
  }, 10_000);
  try {
    const result = await work();
    const cpu1 = phoneTotalCpu();
    const after = phoneHealth();
    peaks.push(after);
    const max = (pick: (h: PhoneHealth) => number | null) => {
      const values = peaks.map(pick).filter((v): v is number => v !== null);
      return values.length ? Math.max(...values) : null;
    };
    const big = peaks.map((h) => h.maxFreqKHz?.[1] ?? null).filter((v): v is number => v !== null);
    return {
      result,
      busyPct:
        Math.round((1000 * (cpu1.busyMs - cpu0.busyMs)) / Math.max(1, cpu1.allMs - cpu0.allMs)) /
        10,
      before,
      after,
      peakThermal: max((h) => h.thermal),
      peakApC: max((h) => h.apC),
      peakSkinC: max((h) => h.skinC),
      minBigCoreKHz: big.length ? Math.min(...big) : null,
      chromeInFront: chromeInFront && phoneChromeInFront(),
    };
  } finally {
    clearInterval(timer);
  }
}

test("WebCodecs on the phone: support, two-rung encode, parallel decode", async ({ browser }) => {
  test.setTimeout(3 * 3_600_000);
  fs.mkdirSync(OUT, { recursive: true });
  const html = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "probes", "webcodecs-probe.html"),
  );
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  adb(["reverse", `tcp:${PORT}`, `tcp:${PORT}`]);
  const phone = await connectPhone(browser);
  const context = phone.contexts()[0];
  if (!context) throw new Error("the phone's Chrome has no browser context");
  const page = await context.newPage();
  const report: Record<string, unknown> = {
    facts: phoneFacts(),
    startedAt: new Date().toISOString(),
  };
  const save = () =>
    fs.writeFileSync(path.join(OUT, "probe.json"), JSON.stringify(report, null, 2));
  const cool = async () => {
    if (COOL_S > 0) await page.waitForTimeout(COOL_S * 1000);
  };
  try {
    await page.goto(`http://localhost:${PORT}/webcodecs-probe.html`);
    await expect(page.locator("#status")).toHaveText("ready");
    // Keep the screen on and the tab in front: a hidden tab is throttled.
    await page.bringToFront();

    report.support = await page.evaluate(() =>
      (window as unknown as { probe: { support: () => Promise<unknown> } }).probe.support(),
    );
    save();
    console.log(`support: ${JSON.stringify(report.support)}`);

    const encode: Array<Sampled<Record<string, unknown>>> = [];
    if (!ONLY || ONLY === "encode") {
      for (const [key, hw] of [
        ["h264b", "prefer-hardware"],
        ["vp8", "no-preference"],
        ["vp9", "no-preference"],
      ] as const) {
        const run = await sampled(() =>
          page.evaluate(
            ({ key, hw, seconds }) =>
              (
                window as unknown as {
                  probe: {
                    encodeRun: (
                      k: string,
                      s: number,
                      h: string,
                    ) => Promise<Record<string, unknown>>;
                  };
                }
              ).probe.encodeRun(key, seconds, hw),
            { key, hw, seconds: ENCODE_S },
          ),
        );
        const png = run.result.png as string | null;
        if (png) {
          fs.writeFileSync(
            path.join(OUT, `quality-${key}.png`),
            Buffer.from(png.split(",")[1] as string, "base64"),
          );
        }
        delete run.result.png;
        encode.push(run);
        if (key === "h264b" && run.result.supported === false) {
          // No hardware H.264 encoder: measure the software one too.
          await cool();
          const soft = await sampled(() =>
            page.evaluate(
              ({ seconds }) =>
                (
                  window as unknown as {
                    probe: {
                      encodeRun: (
                        k: string,
                        s: number,
                        h: string,
                      ) => Promise<Record<string, unknown>>;
                    };
                  }
                ).probe.encodeRun("h264b", seconds, "prefer-software"),
              { seconds: ENCODE_S },
            ),
          );
          delete soft.result.png;
          encode.push(soft);
        }
        report.encode = encode;
        save();
        console.log(`encode ${key}: ${JSON.stringify(run)}`);
        await cool();
      }
    }

    const decode: Array<Sampled<Record<string, unknown>>> = [];
    if (!ONLY || ONLY === "decode") {
      for (const [key, hw] of [
        ["h264b", "no-preference"],
        ["vp8", "no-preference"],
        ["vp9", "no-preference"],
        ["vp9", "prefer-software"],
      ] as const) {
        if (DECODE_STEPS.length && !DECODE_STEPS.includes(`${key}:${hw}`)) continue;
        for (const streams of [4, 6, 8]) {
          const run = await sampled(() =>
            page.evaluate(
              ({ key, streams, seconds, hw }) =>
                (
                  window as unknown as {
                    probe: {
                      decodeRun: (
                        k: string,
                        n: number,
                        s: number,
                        h: string,
                      ) => Promise<Record<string, unknown>>;
                    };
                  }
                ).probe.decodeRun(key, streams, seconds, hw),
              { key, streams, seconds: DECODE_S, hw },
            ),
          );
          delete run.result.perStream;
          decode.push(run);
          report.decode = decode;
          save();
          console.log(`decode ${key} ${hw} x${streams}: ${JSON.stringify(run)}`);
          await cool();
        }
      }
    }
    fs.writeFileSync(path.join(OUT, "probe.md"), markdown(report));
  } finally {
    await closePhoneTab(page);
    await phone.close().catch(() => {});
    try {
      adb(["reverse", "--remove", `tcp:${PORT}`]);
    } catch {
      // Already gone.
    }
    server.close();
  }
});

function markdown(report: Record<string, unknown>): string {
  const lines: string[] = [];
  const support = report.support as {
    rows: Array<{ codec: string; hw: string; encode: unknown; decode: unknown }>;
    mediaCapabilities: Array<Record<string, unknown>>;
  };
  lines.push("| codec | hw | encode | decode |", "|---|---|---|---|");
  for (const row of support.rows) {
    lines.push(`| ${row.codec} | ${row.hw} | ${String(row.encode)} | ${String(row.decode)} |`);
  }
  lines.push(
    "",
    "| codec | encode supported / power efficient | decode supported / power efficient |",
    "|---|---|---|",
  );
  for (const row of support.mediaCapabilities) {
    lines.push(
      `| ${String(row.codec)} | ${String(row.encodeSupported)} / ${String(row.encodePowerEfficient)} | ${String(row.decodeSupported)} / ${String(row.decodePowerEfficient)} |`,
    );
  }
  const encode = (report.encode ?? []) as Array<Sampled<Record<string, unknown>>>;
  if (encode.length) {
    lines.push(
      "",
      "| codec | hw | main fps / kbps / p50 / p90 ms / dropped | small fps / kbps / p50 / p90 ms | PSNR dB | busy % | thermal before→peak | AP °C peak | skin °C peak | big core min kHz |",
      "|---|---|---|---|---|---|---|---|---|---|",
    );
    for (const run of encode) {
      const r = run.result;
      const lane = (name: string) => {
        const l = r[name] as Record<string, unknown> | undefined;
        return l
          ? `${String(l.fps)} / ${String(l.kbps)} / ${String(l.encodeP50Ms)} / ${String(l.encodeP90Ms)}${name === "main" ? ` / ${String(l.dropped)}` : ""}`
          : "unsupported";
      };
      lines.push(
        `| ${String(r.codec)} | ${String(r.hw)} | ${lane("main")} | ${lane("small")} | ${String(r.psnr)} | ${run.busyPct} | ${String(run.before.thermal)}→${String(run.peakThermal)} | ${String(run.peakApC)} | ${String(run.peakSkinC)} | ${String(run.minBigCoreKHz)} |`,
      );
    }
  }
  const decode = (report.decode ?? []) as Array<Sampled<Record<string, unknown>>>;
  if (decode.length) {
    lines.push(
      "",
      "| codec | decode hw | streams | failed streams | drawn fps min / median | decoded fps median | page fps | busy % | thermal before→peak | AP °C peak | big core min kHz |",
      "|---|---|---|---|---|---|---|---|---|---|---|",
    );
    for (const run of decode) {
      const r = run.result;
      lines.push(
        `| ${String(r.codec)} | ${String(r.hw)} | ${String(r.streams)} | ${String(r.failedStreams)} | ${String(r.drawnFpsMin)} / ${String(r.drawnFpsMedian)} | ${String(r.decodedFpsMedian)} | ${String(r.pageFps)} | ${run.busyPct} | ${String(run.before.thermal)}→${String(run.peakThermal)} | ${String(run.peakApC)} | ${String(run.minBigCoreKHz)} |`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
