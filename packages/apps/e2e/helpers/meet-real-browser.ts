// Real Firefox and real Safari as one person in a call (#2640). Playwright
// drives neither: its Firefox build fails loopback ICE on macOS, and it cannot
// drive Safari at all. So:
//
// - Firefox (the installed app) runs with `--remote-debugging-port` and is
//   driven over WebDriver BiDi, which Firefox serves itself (no geckodriver).
//   A throwaway profile turns on fake devices and autoplay and turns off mDNS
//   host names, so loopback ICE works.
// - Safari runs through `safaridriver` (Develop > Allow Remote Automation).
//   It opens a visible automation window: WebKit reports the page as hidden
//   while the screen is locked or the window is covered, and then throttles
//   its timers, so the screen must be on and the window in front. Safari has
//   no fake devices and WebDriver has no init scripts: init scripts run after
//   each load instead, before the call is joined, and every tab's camera and
//   microphone are synthetic (`syntheticMediaInit`).
//
// `asPage()` gives the existing helpers that only call `page.evaluate` and
// `page.waitForTimeout` (latency probe, freeze watch, tree state, tile
// source) a page to work on.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { login } from "./live-matrix";

export type RealBrowserKind = "firefox" | "safari";

type Script = { fn: string; arg: unknown };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// JSON is valid JS, but `<`, `>`, `/` and the line separators can still end a script
// or a string literal early: escape them so the argument stays one literal.
const UNSAFE: Record<string, string> = {
  "<": "\\u003C",
  ">": "\\u003E",
  "/": "\\u002F",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

function literal(value: unknown): string {
  return JSON.stringify(value ?? null).replace(/[<>/\u2028\u2029]/g, (c) => UNSAFE[c] ?? c);
}

/** `fn` called with `arg`, as an expression. */
function call(fn: string, arg: unknown): string {
  return `(${fn})(${literal(arg)})`;
}

export interface RealBrowser {
  readonly kind: RealBrowserKind;
  /** Runs `fn(arg)` in the page; a promise is awaited; the result must be JSON. */
  evaluate<R, A = unknown>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R>;
  /** Before every later page load (Firefox), or right after it (Safari). */
  addInitScript<A>(fn: (arg: A) => void, arg?: A): Promise<void>;
  goto(url: string): Promise<void>;
  /** Console messages seen so far (Firefox only; Safari's WebDriver has none). */
  readonly console: string[];
  /** A PNG of the page. */
  screenshot(): Promise<Buffer>;
  /** Set a cookie for the page's origin (the page must be on that origin). */
  setCookie(cookie: {
    name: string;
    value: string;
    path: string;
    httpOnly: boolean;
  }): Promise<void>;
  close(): Promise<void>;
}

class FirefoxBidi implements RealBrowser {
  readonly kind = "firefox" as const;
  readonly console: string[] = [];
  private id = 0;
  private readonly waiting = new Map<number, (message: Record<string, unknown>) => void>();
  private context = "";

  private constructor(
    private readonly ws: WebSocket,
    private readonly proc: ChildProcess,
    private readonly profile: string,
  ) {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (message.method === "log.entryAdded") {
        const entry = message.params as { level?: string; text?: string };
        const rtc = String(entry.text).includes("[rtc]");
        if ((entry.level === "info" || entry.level === "debug") && !rtc) return;
        this.console.push(`${entry.level}: ${String(entry.text).slice(0, 400)}`);
        if (this.console.length > 3000) this.console.shift();
      }
      const id = message.id;
      if (typeof id !== "number") return;
      const done = this.waiting.get(id);
      this.waiting.delete(id);
      if (typeof done === "function") done(message);
    });
  }

  static async open(port: number): Promise<FirefoxBidi> {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "wgw-ff-"));
    const prefs: Record<string, unknown> = {
      "media.navigator.streams.fake": true,
      "media.navigator.permission.disabled": true,
      "media.autoplay.default": 0,
      "media.autoplay.block-webaudio": false,
      "media.peerconnection.ice.obfuscate_host_addresses": false,
      // Firefox holds enumerateDevices() until the page has focus; the driven window
      // usually has none on a shared Mac, and the Meet join awaits the device list.
      "media.devices.unfocused.enabled": true,
      "browser.shell.checkDefaultBrowser": false,
      "browser.aboutwelcome.enabled": false,
      "datareporting.policy.dataSubmissionEnabled": false,
      "toolkit.telemetry.reportingpolicy.firstRun": false,
      "remote.prefs.recommended": true,
    };
    fs.writeFileSync(
      path.join(profile, "user.js"),
      Object.entries(prefs)
        .map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`)
        .join("\n"),
    );
    const binary =
      process.env.WGW_FIREFOX_BINARY ?? "/Applications/Firefox.app/Contents/MacOS/firefox";
    const proc = spawn(
      binary,
      ["-profile", profile, "-no-remote", "-new-instance", `--remote-debugging-port=${port}`],
      { stdio: "ignore" },
    );
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await sleep(500);
      const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
      const open = await new Promise<boolean>((resolve) => {
        ws.addEventListener("open", () => resolve(true), { once: true });
        ws.addEventListener("error", () => resolve(false), { once: true });
      });
      if (!open) continue;
      const browser = new FirefoxBidi(ws, proc, profile);
      await browser.send("session.new", { capabilities: {} });
      await browser.send("session.subscribe", { events: ["log.entryAdded"] });
      const tree = (await browser.send("browsingContext.getTree", {})) as {
        result: { contexts: Array<{ context: string }> };
      };
      browser.context = tree.result.contexts[0]?.context ?? "";
      return browser;
    }
    proc.kill();
    throw new Error("Firefox did not open its BiDi socket");
  }

  private send(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (message) =>
        message.type === "error" ? reject(new Error(JSON.stringify(message))) : resolve(message),
      );
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    const reply = (await this.send("script.evaluate", {
      expression: `(async () => JSON.stringify(await ${call(String(fn), arg)}))()`,
      target: { context: this.context },
      awaitPromise: true,
      userActivation: true,
    })) as { result: { type: string; result?: { value?: string }; exceptionDetails?: unknown } };
    if (reply.result.type === "exception") {
      throw new Error(JSON.stringify(reply.result.exceptionDetails).slice(0, 600));
    }
    const value = reply.result.result?.value;
    return (value === undefined ? undefined : JSON.parse(value)) as R;
  }

  async addInitScript<A>(fn: (arg: A) => void, arg?: A): Promise<void> {
    await this.send("script.addPreloadScript", {
      functionDeclaration: `() => { ${call(String(fn), arg)}; }`,
    });
  }

  async screenshot(): Promise<Buffer> {
    const reply = (await this.send("browsingContext.captureScreenshot", {
      context: this.context,
    })) as { result: { data: string } };
    return Buffer.from(reply.result.data, "base64");
  }

  async goto(url: string): Promise<void> {
    await this.send("browsingContext.navigate", { context: this.context, url, wait: "complete" });
  }

  async setCookie(cookie: { name: string; value: string; path: string; httpOnly: boolean }) {
    const origin = await this.evaluate(() => location.hostname);
    await this.send("storage.setCookie", {
      cookie: {
        name: cookie.name,
        value: { type: "string", value: cookie.value },
        domain: origin,
        path: cookie.path,
        httpOnly: cookie.httpOnly,
        secure: false,
        sameSite: "strict",
      },
    });
  }

  async close(): Promise<void> {
    await this.send("session.end", {}).catch(() => {});
    this.ws.close();
    this.proc.kill();
    fs.rmSync(this.profile, { recursive: true, force: true });
  }
}

class SafariDriver implements RealBrowser {
  readonly kind = "safari" as const;
  readonly console: string[] = [];
  private readonly inits: Script[] = [];

  private constructor(
    private readonly port: number,
    private readonly driver: ChildProcess,
    private readonly session: string,
  ) {}

  private static async wd(port: number, method: string, url: string, body?: unknown) {
    const res = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as { value: unknown };
  }

  static async open(port: number): Promise<SafariDriver> {
    const driver = spawn("safaridriver", ["-p", String(port)], { stdio: "ignore" });
    await sleep(1500);
    const created = await SafariDriver.wd(port, "POST", "/session", {
      capabilities: { alwaysMatch: { browserName: "safari" } },
    });
    const session = (created.value as { sessionId?: string } | null)?.sessionId;
    if (!session) {
      driver.kill();
      throw new Error(`no Safari session: ${JSON.stringify(created).slice(0, 300)}`);
    }
    const browser = new SafariDriver(port, driver, session);
    await browser.cmd("POST", "/timeouts", { script: 120_000, pageLoad: 120_000 });
    // WebKit marks a covered window `hidden` and throttles its timers to ~1/s, so the
    // window must be on top: small, top-left, Safari brought to the front once.
    await browser.cmd("POST", "/window/rect", { x: 0, y: 0, width: 900, height: 700 });
    execFileSync("open", ["-a", "Safari"]);
    return browser;
  }

  private cmd(method: string, url: string, body?: unknown) {
    return SafariDriver.wd(this.port, method, `/session/${this.session}${url}`, body);
  }

  async evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R> {
    const script = `const done = arguments[arguments.length - 1];
      Promise.resolve(${call(String(fn), arg)}).then(
        (value) => done({ ok: JSON.stringify(value) }),
        (error) => done({ error: String(error) }),
      );`;
    const reply = await this.cmd("POST", "/execute/async", { script, args: [] });
    const value = reply.value as { ok?: string; error?: string; message?: string } | null;
    if (!value || value.error || value.message) {
      throw new Error(`Safari: ${JSON.stringify(reply.value).slice(0, 600)}`);
    }
    return (value.ok === undefined ? undefined : JSON.parse(value.ok)) as R;
  }

  async screenshot(): Promise<Buffer> {
    const reply = await this.cmd("GET", "/screenshot");
    return Buffer.from(String(reply.value), "base64");
  }

  async addInitScript<A>(fn: (arg: A) => void, arg?: A): Promise<void> {
    this.inits.push({ fn: String(fn), arg });
  }

  async goto(url: string): Promise<void> {
    await this.cmd("POST", "/url", { url });
    for (const init of this.inits) {
      await this.cmd("POST", "/execute/sync", { script: `${call(init.fn, init.arg)};`, args: [] });
    }
  }

  async setCookie(cookie: { name: string; value: string; path: string; httpOnly: boolean }) {
    await this.cmd("POST", "/cookie", { cookie: { ...cookie, secure: false, sameSite: "Strict" } });
  }

  async close(): Promise<void> {
    await this.cmd("DELETE", "").catch(() => {});
    this.driver.kill();
  }
}

/** Open a real browser; `port` is the BiDi or safaridriver port (pick a free one). */
export async function openRealBrowser(kind: RealBrowserKind, port: number): Promise<RealBrowser> {
  return kind === "firefox" ? FirefoxBidi.open(port) : SafariDriver.open(port);
}

/** A stand-in page for helpers that only call `evaluate` and `waitForTimeout`. */
export function asPage(browser: RealBrowser): Page {
  return {
    evaluate: (fn: (arg: unknown) => unknown, arg?: unknown) => browser.evaluate(fn, arg),
    waitForTimeout: (ms: number) => sleep(ms),
  } as unknown as Page;
}

/**
 * Every tab's camera and microphone, for Safari (no fake devices): a moving
 * canvas at 1280×720 and 30 fps and a silent tone. Installed before
 * `latencyInit`, whose speaker override then draws this camera under its
 * barcode.
 */
export function syntheticMediaInit(): void {
  const media = navigator.mediaDevices;
  if (!media || (media as unknown as { __synthetic?: boolean }).__synthetic) return;
  (media as unknown as { __synthetic: boolean }).__synthetic = true;
  media.getUserMedia = async (constraints) => {
    const stream = new MediaStream();
    if (constraints?.video) {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 720;
      const g = canvas.getContext("2d") as CanvasRenderingContext2D;
      let frame = 0;
      setInterval(() => {
        frame += 1;
        g.fillStyle = `hsl(${(frame * 2) % 360} 40% 40%)`;
        g.fillRect(0, 0, 1280, 720);
        g.fillStyle = "#ddd";
        g.fillRect((frame * 8) % 1280, 300, 120, 120);
        g.font = "64px sans-serif";
        g.fillText(String(frame), 900, 650);
      }, 33);
      for (const track of canvas.captureStream(30).getVideoTracks()) stream.addTrack(track);
    }
    if (constraints?.audio) {
      const audio = new AudioContext();
      void audio.resume();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.value = 0;
      const out = audio.createMediaStreamDestination();
      tone.connect(gain).connect(out);
      tone.start();
      for (const track of out.stream.getAudioTracks()) stream.addTrack(track);
    }
    return stream;
  };
}

/**
 * Firefox leaves `getVideoPlaybackQuality().totalVideoFrames` at 0 for a MediaStream
 * video, though it paints every frame (`mozPaintedFrames` counts them). The tile and
 * freeze helpers count frames with `totalVideoFrames`; feed them the painted count.
 */
export function firefoxPaintedFramesInit(): void {
  const proto = HTMLVideoElement.prototype as HTMLVideoElement & { mozPaintedFrames?: number };
  if (!("mozPaintedFrames" in proto)) return;
  const quality = proto.getVideoPlaybackQuality;
  proto.getVideoPlaybackQuality = function (
    this: HTMLVideoElement & { mozPaintedFrames?: number },
  ) {
    const real = quality.call(this);
    if (real.totalVideoFrames > 0 || !this.srcObject) return real;
    return {
      creationTime: real.creationTime,
      droppedVideoFrames: real.droppedVideoFrames,
      corruptedVideoFrames: real.corruptedVideoFrames,
      totalVideoFrames: this.mozPaintedFrames ?? 0,
    } as VideoPlaybackQuality;
  };
}

/**
 * Safari leaves `totalVideoFrames` at 0 for a `VideoTrackGenerator` track, which is how
 * it shows frames. For such a video this reports the frames carrier's own count of
 * frames shown instead (`receiving[sender].shown`, summed), so `tilePlays` and the
 * freeze watch see progress. The sum is right for these specs: one camera is on.
 */
export function safariShownFramesInit(): void {
  const proto = HTMLVideoElement.prototype;
  const quality = proto.getVideoPlaybackQuality;
  proto.getVideoPlaybackQuality = function (this: HTMLVideoElement) {
    const real = quality.call(this);
    if (real.totalVideoFrames > 0 || !this.srcObject) return real;
    const tree = (
      window as unknown as {
        __wgwRelayTree?: {
          state: () => { frames: { receiving: Record<string, { shown: number }> } | null };
        };
      }
    ).__wgwRelayTree;
    const receiving = tree?.state().frames?.receiving ?? {};
    const shown = Object.values(receiving).reduce((sum, r) => sum + (r?.shown ?? 0), 0);
    return {
      creationTime: real.creationTime,
      droppedVideoFrames: real.droppedVideoFrames,
      corruptedVideoFrames: real.corruptedVideoFrames,
      totalVideoFrames: shown,
    } as VideoPlaybackQuality;
  };
}

/** Keep every peer connection on `window.__pcs` (as `openCallTab` does). */
export function tapPeerConnectionsInit(): void {
  const w = window as unknown as { __pcs?: RTCPeerConnection[] };
  if (w.__pcs) return;
  const connections: RTCPeerConnection[] = [];
  w.__pcs = connections;
  const Native = window.RTCPeerConnection;
  const Tapped = function (...args: ConstructorParameters<typeof Native>) {
    const connection = new Native(...args);
    connections.push(connection);
    return connection;
  } as unknown as typeof RTCPeerConnection;
  Tapped.prototype = Native.prototype;
  Object.setPrototypeOf(Tapped, Native);
  window.RTCPeerConnection = Tapped;
}

/**
 * Sign `user` in on the app at `appUrl`: the access token in `localStorage`
 * (as `openUser` does) and the refresh cookie, then open the channel.
 * `localStorage` entries in `extra` are set too (development overrides).
 */
export async function openRealCallTab(
  browser: RealBrowser,
  appUrl: string,
  user: string,
  channelId: string,
  extra: Record<string, string> = {},
): Promise<void> {
  const { accessToken, refreshCookie } = await login(user);
  await browser.goto(`${appUrl}/`);
  await browser.evaluate(
    ({ access, more }) => {
      localStorage.setItem("wgw.api.access_token", access);
      localStorage.setItem("wgw.api.session_kind", "member");
      for (const [key, value] of Object.entries(more)) localStorage.setItem(key, value);
    },
    { access: accessToken, more: extra },
  );
  if (refreshCookie) {
    await browser.setCookie({
      name: "wgw_refresh",
      value: refreshCookie,
      path: "/api/v1/auth",
      httpOnly: true,
    });
  }
  await browser.goto(`${appUrl}/meet/channels/${channelId}`);
}

/** Click the first button whose accessible name is `name` (aria-label or text). */
export async function clickButton(browser: RealBrowser, name: string, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const clicked = await browser.evaluate((wanted) => {
      const button = [...document.querySelectorAll("button")].find(
        (node) =>
          (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() === wanted &&
          !node.disabled,
      );
      button?.click();
      return !!button;
    }, name);
    if (clicked) return;
    await sleep(500);
  }
  throw new Error(`no button "${name}"`);
}

/** Wait for a button named `name` to exist. */
export async function waitForButton(browser: RealBrowser, name: string, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = await browser.evaluate(
      (wanted) =>
        [...document.querySelectorAll("button")].some(
          (node) => (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() === wanted,
        ),
      name,
    );
    if (found) return;
    await sleep(500);
  }
  throw new Error(`no button "${name}" after ${timeoutMs} ms`);
}

/** Pin `name`'s tile (the pin button exists in the DOM; a script click needs no hover). */
export async function pinTileReal(browser: RealBrowser, name: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await clickButton(browser, `Pin ${name}`, 15_000).catch(() => {});
    try {
      await waitForButton(browser, `Unpin ${name}`, 5_000);
      return;
    } catch {
      // The grid moved; try again.
    }
  }
  throw new Error(`could not pin ${name}`);
}
