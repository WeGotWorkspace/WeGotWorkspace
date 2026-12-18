/**
 * One DTLS certificate per mesh, so every connection of this browser in a room
 * presents the same fingerprint (#2546). The join sends that fingerprint (`fp`);
 * the server stores it on the peer row and returns it on the roster, where a
 * receiver checks a forwarded offer or answer against it. A certificate is never
 * stored or reused across rooms, so `fp` cannot follow a person between rooms.
 */

/** How WebRTC writes a SHA-256 fingerprint in `a=fingerprint`, as the server stores it. */
const FP_PATTERN = /^sha-256 [0-9A-F]{2}(?::[0-9A-F]{2}){31}$/;

/** Generation never holds up a join longer than this; without a certificate the join goes on. */
export const MESH_CERTIFICATE_TIMEOUT_MS = 2_000;

/** Asked lifetime (browsers may cap it); a presence tab can stay open for weeks. */
export const MESH_CERTIFICATE_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

/** A certificate this close to expiry is no longer handed to new connections. */
export const MESH_CERTIFICATE_EXPIRY_MARGIN_MS = 60 * 60 * 1000;

export type MeshCertificatePorts = {
  generate?: () => Promise<RTCCertificate>;
  createPeerConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
};

/** `sha-256 AB:CD:…` from an algorithm and a value, or null for any other shape. */
export function formatCertFingerprint(algorithm: string, value: string): string | null {
  if (algorithm.toLowerCase() !== "sha-256") return null;
  const fp = `sha-256 ${value.trim().toUpperCase()}`;
  return FP_PATTERN.test(fp) ? fp : null;
}

function defaultGenerate(): Promise<RTCCertificate> | null {
  const ctor = globalThis.RTCPeerConnection as typeof RTCPeerConnection | undefined;
  if (typeof ctor?.generateCertificate !== "function") return null;
  return ctor.generateCertificate({
    name: "ECDSA",
    namedCurve: "P-256",
    expires: MESH_CERTIFICATE_LIFETIME_MS,
  } as EcKeyGenParams);
}

/** The fingerprint from the certificate, or from a throwaway offer where `getFingerprints` is missing. */
async function fingerprintOf(
  certificate: RTCCertificate,
  createPeerConnection: (config: RTCConfiguration) => RTCPeerConnection,
): Promise<string | null> {
  const listed = certificate.getFingerprints?.() ?? [];
  for (const entry of listed) {
    const fp = formatCertFingerprint(entry.algorithm ?? "", entry.value ?? "");
    if (fp) return fp;
  }
  const pc = createPeerConnection({ certificates: [certificate] });
  try {
    pc.createDataChannel("fp");
    const offer = await pc.createOffer();
    for (const match of (offer.sdp ?? "").matchAll(/^a=fingerprint:(\S+) (\S+)\s*$/gim)) {
      const fp = formatCertFingerprint(match[1]!, match[2]!);
      if (fp) return fp;
    }
    return null;
  } finally {
    pc.close();
  }
}

/**
 * Generates the mesh's certificate once and hands it to every connection.
 * Browsers that cannot generate one get none: their join carries no `fp` and
 * their connections use a certificate of their own, exactly as before.
 */
export class MeshCertificate {
  private pending: Promise<{ certificate: RTCCertificate; fp: string } | null> | null = null;

  private ready: { certificate: RTCCertificate; fp: string } | null = null;

  constructor(private readonly ports: MeshCertificatePorts & { now?: () => number } = {}) {}

  /** Start generating now, so the join (after the network probe) rarely waits for it. */
  prepare(): void {
    this.pending ??= this.create();
  }

  /** The fingerprint to send on the join, generating the certificate on first use. */
  async fingerprint(): Promise<string | undefined> {
    this.pending ??= this.create();
    return (await this.pending)?.fp;
  }

  /**
   * The fingerprint while new connections use it: undefined before `fingerprint()` produced
   * one and once the certificate is about to expire (then this tab neither forwards nor is
   * forwarded to, since its connections no longer present the roster `fp`).
   */
  current(): string | undefined {
    return this.certificates() ? this.ready?.fp : undefined;
  }

  /**
   * For `RTCConfiguration.certificates`; empty until `fingerprint()` produced one, and
   * again once it is about to expire (a connection with an expired one fails to build).
   * A connection then uses a certificate of its own; a forwarded signal for it fails the
   * fingerprint check and goes over PHP.
   */
  certificates(): RTCCertificate[] | undefined {
    if (!this.ready) return undefined;
    const now = this.ports.now?.() ?? Date.now();
    const expires = this.ready.certificate.expires;
    if (typeof expires === "number" && expires - MESH_CERTIFICATE_EXPIRY_MARGIN_MS <= now) {
      return undefined;
    }
    return [this.ready.certificate];
  }

  private async create(): Promise<{ certificate: RTCCertificate; fp: string } | null> {
    const createPeerConnection =
      this.ports.createPeerConnection ?? ((config) => new RTCPeerConnection(config));
    const work = (async () => {
      const generated = this.ports.generate ? this.ports.generate() : defaultGenerate();
      if (!generated) return null;
      const certificate = await generated;
      const fp = await fingerprintOf(certificate, createPeerConnection);
      return fp ? { certificate, fp } : null;
    })().catch(() => null);
    const schedule = this.ports.setTimeout ?? setTimeout.bind(globalThis);
    const cancel = this.ports.clearTimeout ?? clearTimeout.bind(globalThis);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = schedule(() => resolve(null), MESH_CERTIFICATE_TIMEOUT_MS);
    });
    const result = await Promise.race([work, timeout]);
    if (timer !== undefined) cancel(timer);
    this.ready = result;
    return result;
  }
}
