// Spike only. The save path of docs-collab, rebuilt on the virtual clock, and a
// mock of the Sabre sidecar contract (C7: If-Match must name the stored sidecar,
// else 412). Two policies:
//   "every-author"  today: a peer saves its own edits (use-docs-collab-save.ts)
//   "single-saver"  one elected peer saves every change; others only fall back
import { Y } from "./sim.mjs";

export const SAVE_DELAY_MS = 2000;     // docs-collab-save-queue.ts
export const SAVE_MAX_WAIT_MS = 3000;
export const SAVE_RETRY_MAX_MS = 30000;
/** single-saver: a non-saver saves its own edits itself when no `saved` covered them in this long. */
export const FALLBACK_MS = 12000;

export class SabreMock {
  constructor(sim, { latency = [40, 160] } = {}) {
    this.sim = sim;
    this.latency = latency;
    this.state = null; // Uint8Array, full Yjs state as the sidecar stores it
    this.etag = 0;
    this.count = { put: 0, put412: 0, put200: 0, get: 0, lost: 0 };
    this.log = [];
  }
  half() { return this.sim.uniform(...this.latency) / 2; }
  seed(doc) { this.state = Y.encodeStateAsUpdate(doc); this.etag = 1; }
  /** opts.dropRequest: never arrives. opts.dropReply: applied, the answer is lost. */
  put(from, state, ifMatch, cb, opts = {}) {
    this.count.put++;
    this.sim.after(this.half(), () => {
      if (opts.dropRequest?.()) { this.count.lost++; return; }
      let ok = ifMatch === this.etag;
      if (ok) { this.state = state; this.etag++; this.count.put200++; } else this.count.put412++;
      this.log.push({ at: this.sim.now, from, ok });
      const etag = this.etag;
      this.sim.after(this.half(), () => { if (!opts.dropReply?.()) cb(ok ? null : 412, etag); });
    });
  }
  get(cb, opts = {}) {
    this.count.get++;
    this.sim.after(this.half(), () => {
      const state = this.state, etag = this.etag;
      this.sim.after(this.half(), () => { if (!opts.dropReply?.()) cb(state, etag); });
    });
  }
  doc() { const d = new Y.Doc(); if (this.state) Y.applyUpdate(d, this.state); return d; }
}

const svKey = (doc) => Buffer.from(Y.encodeStateVector(doc)).toString("base64");
const covers = (svMap, clientID, clock) => (svMap.get(clientID) ?? 0) >= clock;

/** single-saver-slow: while other peers hold the text too, the saver waits this long. */
export const SLOW_SAVE_DELAY_MS = 5000;
export const SLOW_SAVE_MAX_WAIT_MS = 10000;
/** single-saver: the saver merges again after a 412 up to this many times before it reports a conflict. */
export const SAVER_REMERGES = 3;

export class Peer {
  constructor(sim, mesh, server, id, policyName, seedState) {
    const policy = policyName.startsWith("single-saver") ? "single-saver" : policyName;
    Object.assign(this, { sim, mesh, server, id, policy, slow: policyName === "single-saver-slow" });
    this.remerges = 0;
    this.doc = new Y.Doc();
    Y.applyUpdate(this.doc, seedState, "server");
    this.text = this.doc.getText("t");
    this.alive = true;
    this.online = true;          // reaches the server and the mesh
    this.etag = server.etag;     // rememberSidecarEtag after the join load
    this.lastSavedSig = svKey(this.doc);
    this.savedSV = Y.decodeStateVector(Y.encodeStateVector(this.doc)); // newest SV known on the server
    this.dirty = false; this.pending = false;
    this.timer = null; this.firstArmedAt = null;
    this.inFlight = false; this.retryMs = 0; this.nextAttemptAt = 0;
    this.remergeAttempted = false;
    this.conflictReports = 0;
    this.fallbackTimer = null;
    this.stats = { saves: 0, fallbackSaves: 0 };
    this.doc.on("update", (update, origin) => this.onDocUpdate(update, origin));
    mesh.add(this);
  }

  // --- mesh ---------------------------------------------------------------------------------
  linked() { return this.mesh.neighbours(this.id).filter((p) => this.mesh.peers.get(p)?.alive); }
  isSaver() {
    if (this.policy !== "single-saver") return true;
    // Lowest id among this peer and the peers it has an open channel to.
    return this.linked().every((p) => this.id < p);
  }
  onLinkUp(other) {
    // Yjs sync step 1 on a new channel.
    this.mesh.send(this.id, other, { t: "sv", sv: Y.encodeStateVector(this.doc) });
    if (this.policy === "single-saver") this.mesh.send(this.id, other, this.savedMsg());
    this.reconsider();
  }
  onLinkDown() { this.reconsider(); }
  onMessage(from, msg) {
    if (!this.alive) return;
    if (msg.t === "sv") {
      const diff = Y.encodeStateAsUpdate(this.doc, msg.sv);
      this.mesh.send(this.id, from, { t: "upd", u: diff }, diff.byteLength);
    } else if (msg.t === "upd") {
      Y.applyUpdate(this.doc, msg.u, "remote");
    } else if (msg.t === "saved") {
      // A peer's save landed: its etag is the newest we know, its SV is on the server.
      if (msg.etag > this.etag) this.etag = msg.etag;
      const sv = Y.decodeStateVector(msg.sv);
      for (const [c, k] of sv) if ((this.savedSV.get(c) ?? 0) < k) this.savedSV.set(c, k);
      this.checkCovered();
    }
  }
  savedMsg() { return { t: "saved", etag: this.etag, sv: Y.encodeStateVector(this.savedSV) }; }

  // --- edits ----------------------------------------------------------------------------------
  type(chars) {
    if (!this.alive) return;
    const pos = Math.floor(this.sim.random() * (this.text.length + 1));
    this.text.insert(pos, chars);
  }
  onDocUpdate(update, origin) {
    if (!this.alive) return;
    const local = origin !== "remote" && origin !== "server";
    if (local) {
      for (const p of this.linked()) this.mesh.send(this.id, p, { t: "upd", u: update }, update.byteLength);
    }
    if (this.policy === "every-author") {
      if (local) { this.dirty = true; this.scheduleSave(); }
      return;
    }
    // single-saver: the saver saves whatever changed; everyone guards its own edits.
    if (origin !== "server") this.dirty = true;
    if (this.isSaver()) this.scheduleSave();
    if (local) this.armFallback();
  }

  // --- election (single-saver) ----------------------------------------------------------------
  reconsider() {
    if (this.policy !== "single-saver" || !this.alive) return;
    // A new saver saves what the server does not have yet.
    if (this.isSaver() && !this.coveredAll()) { this.dirty = true; this.scheduleSave(); }
  }
  coveredAll() {
    const sv = Y.decodeStateVector(Y.encodeStateVector(this.doc));
    for (const [c, k] of sv) if (!covers(this.savedSV, c, k)) return false;
    return true;
  }
  ownCovered() {
    return covers(this.savedSV, this.doc.clientID, Y.getState(this.doc.store, this.doc.clientID));
  }
  armFallback() {
    if (this.fallbackTimer) return;
    // The newest own edit now must be on the server within FALLBACK_MS.
    const clock = Y.getState(this.doc.store, this.doc.clientID);
    this.fallbackTimer = this.sim.after(FALLBACK_MS, () => {
      this.fallbackTimer = null;
      if (!this.alive) return;
      if (!covers(this.savedSV, this.doc.clientID, clock)) {
        // Nobody saved my edits in time: save them myself, as today.
        this.stats.fallbackSaves++;
        this.dirty = true;
        this.scheduleSave(true);
      }
      if (!this.ownCovered()) this.armFallback();
    });
  }
  checkCovered() {
    if (this.fallbackTimer && this.ownCovered()) { this.sim.cancel(this.fallbackTimer); this.fallbackTimer = null; }
  }
  fallbackCount() { return this.stats.fallbackSaves; }

  // --- save path (armSaveTimer + persistToServer + persistCollabSave) --------------------------
  scheduleSave(force = false) {
    if (!this.alive || this.nextAttemptAt === Infinity) return;
    if (!this.dirty && !this.pending) return;
    if (!force && !this.isSaver()) return;
    const now = this.sim.now;
    if (this.timer) this.sim.cancel(this.timer);
    const startedAt = this.timer ? (this.firstArmedAt ?? now) : now;
    this.firstArmedAt = startedAt;
    const slow = this.slow && !force && this.linked().length > 0;
    const [d, w] = slow ? [SLOW_SAVE_DELAY_MS, SLOW_SAVE_MAX_WAIT_MS] : [SAVE_DELAY_MS, SAVE_MAX_WAIT_MS];
    const idle = Math.min(d, Math.max(startedAt + w - now, 0));
    const delay = Math.max(idle, Math.max(this.nextAttemptAt - now, 0));
    this.timer = this.sim.after(delay, () => {
      this.timer = null; this.firstArmedAt = null;
      this.persist(force);
    });
  }
  persist(force) {
    if (!this.alive) return;
    if (this.inFlight) { this.afterSave = true; return; }
    if (!this.online) { this.pending = true; return; }
    if (!force && !this.isSaver()) return;
    const sig = svKey(this.doc);
    if (!(this.dirty || this.pending) || sig === this.lastSavedSig) { this.dirty = false; if (sig === this.lastSavedSig) this.pending = false; return; }
    this.inFlight = true;
    this.stats.saves++;
    const sentSV = Y.decodeStateVector(Y.encodeStateVector(this.doc));
    const send = (cb) => this.server.put(this.id, Y.encodeStateAsUpdate(this.doc), this.etag, cb, this.netOpts?.());
    const done = (ok, etag, sentSig, sv) => {
      this.inFlight = false;
      if (!this.alive) return;
      if (ok) {
        this.etag = etag; this.remergeAttempted = false; this.remerges = 0; this.retryMs = 0; this.nextAttemptAt = 0;
        this.lastSavedSig = sentSig;
        for (const [c, k] of sv) if ((this.savedSV.get(c) ?? 0) < k) this.savedSV.set(c, k);
        this.pending = false;
        this.dirty = svKey(this.doc) !== sentSig; // editedSince: the text moved while saving
        if (this.policy === "single-saver") for (const p of this.linked()) this.mesh.send(this.id, p, { t: "saved", etag, sv: Y.encodeStateVector(sv) });
        this.checkCovered();
      } else {
        this.retryMs = Math.min(Math.max(this.retryMs || SAVE_DELAY_MS, SAVE_DELAY_MS) * 2, SAVE_RETRY_MAX_MS);
        this.nextAttemptAt = this.sim.now + this.retryMs;
        this.pending = true;
      }
      if (this.dirty || this.pending || this.afterSave) { this.afterSave = false; this.scheduleSave(!ok || force); }
    };
    send((err, etag) => {
      if (!err) return done(true, etag, sig, sentSV);
      const mayRemerge = this.policy === "single-saver" ? this.remerges < SAVER_REMERGES : !this.remergeAttempted;
      if (!mayRemerge || !this.alive) {
        this.conflictReports++;
        return done(false);
      }
      this.remergeAttempted = true;
      this.remerges++;
      this.server.get((state, getEtag) => {
        if (!this.alive) { this.inFlight = false; return; }
        this.etag = getEtag;
        Y.applyUpdate(this.doc, state, "server");
        const sig2 = svKey(this.doc);
        const sv2 = Y.decodeStateVector(Y.encodeStateVector(this.doc));
        send((err2, etag2) => {
          if (!err2) return done(true, etag2, sig2, sv2);
          if (this.policy === "single-saver" && this.remerges < SAVER_REMERGES) { this.inFlight = false; this.afterSave = false; return this.persistAgain(force); }
          this.conflictReports++;
          done(false);
        });
      }, this.netOpts?.());
    });
  }

  persistAgain(force) { this.dirty = true; this.persist(force); }

  /** Tab closes cleanly: today's pagehide flush, and in single-saver also for own edits not yet covered. */
  leave() {
    if (this.policy === "every-author" ? this.dirty : !this.coveredAll() && (this.isSaver() || !this.ownCovered())) {
      // A keepalive PUT from pagehide; its answer is never read.
      this.server.put(this.id, Y.encodeStateAsUpdate(this.doc), this.etag, () => {});
    }
    this.crash();
  }
  crash() {
    this.alive = false;
    if (this.timer) this.sim.cancel(this.timer);
    if (this.fallbackTimer) this.sim.cancel(this.fallbackTimer);
    this.mesh.remove(this.id);
  }
}
