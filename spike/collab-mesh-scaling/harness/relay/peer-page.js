// Spike only. One bare peer page (question 3). Talks to the real PHP signaling
// routes itself (same origin through the preview proxy) and, in relay mode, carries
// offers and answers hop by hop over open data channels, signed with a browser key.
(() => {
  const S = (window.spike = {
    cfg: null, me: null, roster: new Map(), pcs: new Map(), dcs: new Map(),
    since: 0, sig: null, pollMs: Infinity, pollTimer: null, fastLeft: 0,
    counts: { join: 0, poll: 0, send: 0, leave: 0 }, log: [], opened: new Map(),
    linksOf: new Map(), relayDrop: 0, signTimes: [], verifyTimes: [], key: null, pub: null, thumb: null,
    pendingAnswers: new Map(), seenRosterAt: new Map(), fallbacks: 0, relayed: 0,
  });
  const now = () => performance.now();
  const api = (p) => `/api/v1/rooms/${S.cfg.room}${p}`;
  const headers = () => ({ Authorization: `Bearer ${S.cfg.token}`, "Content-Type": "application/json" });
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  // --- browser key: one non-extractable ECDSA P-256 key per browser, kept in IndexedDB -----
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open("spike-keys", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("k");
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  }
  async function idbGet(db, k) { return new Promise((res) => { const q = db.transaction("k").objectStore("k").get(k); q.onsuccess = () => res(q.result); }); }
  async function idbPut(db, k, v) { return new Promise((res) => { const t = db.transaction("k", "readwrite"); t.objectStore("k").put(v, k); t.oncomplete = () => res(); }); }
  S.loadKey = async () => {
    const t0 = now();
    const db = await idb();
    let pair = await idbGet(db, "browser");
    let created = false;
    if (!pair) {
      pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      await idbPut(db, "browser", pair);
      created = true;
    }
    S.key = pair;
    S.pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    S.thumb = b64(await crypto.subtle.digest("SHA-256", S.pub));
    return { ms: now() - t0, created, extractable: pair.privateKey.extractable };
  };
  const enc = new TextEncoder();
  const signedBytes = (m) => enc.encode(JSON.stringify([S.cfg.room, m.from, m.to, m.type, m.payload.sdp]));
  async function sign(m) {
    const t0 = now();
    const s = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, S.key.privateKey, signedBytes(m));
    S.signTimes.push(now() - t0);
    return { ...m, sig: b64(s), pub: b64(S.pub) };
  }
  // The receiver checks the key against the thumbprint the ticket binds (here: the roster's `spk`), then the signature.
  async function verify(m) {
    const t0 = now();
    const pub = unb64(m.pub);
    const thumb = b64(await crypto.subtle.digest("SHA-256", pub));
    const expected = S.thumbs?.get(m.from);
    let ok = expected ? thumb === expected : false;
    if (ok) {
      const key = await crypto.subtle.importKey("raw", pub, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, unb64(m.sig), signedBytes(m));
    }
    S.verifyTimes.push(now() - t0);
    return ok;
  }

  // --- PHP signaling ---------------------------------------------------------------------------
  S.join = async () => {
    S.counts.join++;
    const r = await fetch(api("/participants"), { method: "POST", headers: headers(), body: JSON.stringify({ room: S.cfg.room, name: S.cfg.name }) });
    const j = await r.json();
    S.me = j.peerId;
    for (const p of j.peers) S.roster.set(p.id, p);
    return j;
  };
  S.leave = async () => {
    S.counts.leave++;
    clearTimeout(S.pollTimer); S.pollMs = Infinity; S.fastLeft = 0; S.left = true;
    for (const pc of S.pcs.values()) pc.close();
    await fetch(api(`/participants/${S.me}`), { method: "DELETE", headers: headers(), body: JSON.stringify({ room: S.cfg.room }) }).catch(() => {});
  };
  async function phpSend(to, type, payload) {
    S.counts.send++;
    await fetch(api("/events"), { method: "POST", headers: headers(), body: JSON.stringify({ room: S.cfg.room, peerId: S.me, to, type, payload }) });
    window.spikeRing?.(to); // the push doorbell rings the receiver's browser
  }
  async function pollOnce() {
    if (S.left) return;
    S.counts.poll++;
    const q = new URLSearchParams({ peerId: S.me, since: String(S.since) });
    if (S.sig) q.set("sig", S.sig);
    const r = await fetch(`${api("/events")}?${q}`, { headers: headers() });
    if (r.status === 204) return;
    const j = await r.json();
    if (j.rosterSig) S.sig = j.rosterSig;
    if (j.peers) {
      const ids = new Set(j.peers.map((p) => p.id));
      for (const p of j.peers) if (!S.roster.has(p.id)) { S.roster.set(p.id, p); S.seenRosterAt.set(p.id, now()); onNewRosterPeer(p.id); }
      for (const id of [...S.roster.keys()]) if (!ids.has(id)) S.roster.delete(id);
    }
    for (const m of j.messages ?? []) { S.since = Math.max(S.since, m.id); await onSignal(m.from, m.type, m.payload, "php"); }
  }
  // Today's cadence (poll-cadence.ts): 400 ms while connecting, then 1.2 s while a rostered peer is unlinked; none when stable (push doorbell).
  function unlinkedNeedingPhp() {
    for (const id of S.roster.keys()) {
      if (S.opened.has(id)) continue;
      if (S.cfg.mode === "relay" && hasRoute(id)) continue; // design A: a signaling route is enough
      return true;
    }
    return false;
  }
  function hasRoute(id) {
    if (S.dcs.get(id)?.readyState === "open") return true;
    for (const [n, links] of S.linksOf) if (S.dcs.get(n)?.readyState === "open" && links.includes(id)) return true;
    return false;
  }
  // One poll loop per page: a kick while a poll is in flight only asks for another round.
  S.kickPoll = (fast = 3) => {
    S.fastLeft = Math.max(S.fastLeft, fast);
    if (S.polling) { S.pollAgain = true; return; }
    if (S.pollTimer && S.pollMs <= 400) return;
    clearTimeout(S.pollTimer);
    S.pollTimer = setTimeout(pollLoop, 0);
  };
  async function pollLoop() {
    S.pollTimer = null;
    S.polling = true;
    try { await pollOnce(); } catch {}
    S.polling = false;
    let next = Infinity;
    if (S.pollAgain || S.fastLeft > 0) { S.pollAgain = false; S.fastLeft = Math.max(0, S.fastLeft - 1); next = 400; }
    else if (unlinkedNeedingPhp()) next = 1200;
    S.pollMs = next;
    if (next !== Infinity) S.pollTimer = setTimeout(pollLoop, next);
  }

  // --- WebRTC ------------------------------------------------------------------------------------
  function pcFor(id) {
    let pc = S.pcs.get(id);
    if (pc) return pc;
    pc = new RTCPeerConnection({ iceServers: [] });
    S.pcs.set(id, pc);
    pc.ondatachannel = (e) => wireDc(id, e.channel);
    return pc;
  }
  function wireDc(id, dc) {
    S.dcs.set(id, dc);
    dc.onopen = () => {
      if (!S.opened.has(id)) S.opened.set(id, now());
      broadcastLinks();
      window.spikeOpened?.(id);
    };
    dc.onmessage = (e) => onDcMessage(id, JSON.parse(e.data));
  }
  // Gathering never reports "complete" in the test container: wait until 250 ms passed without
  // a new candidate (or complete), on both paths alike.
  const gathered = (pc) => new Promise((res) => {
    if (pc.iceGatheringState === "complete") return res();
    let t = setTimeout(res, 250);
    pc.addEventListener("icecandidate", (e) => { clearTimeout(t); if (!e.candidate) return res(); t = setTimeout(res, 250); });
    pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && res());
  });
  // Vanilla ICE on both paths: the description carries its candidates, so one message each way.
  S.dial = async (id, via) => {
    const pc = pcFor(id);
    wireDc(id, pc.createDataChannel("mesh"));
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    await route(id, "offer", { type: "offer", sdp: pc.localDescription.sdp }, via);
  };
  async function route(to, type, payload, via) {
    if (via && S.dcs.get(via)?.readyState !== "open") {
      // The route broke (the introducer left): this one goes over the PHP mailbox.
      S.fallbacks++;
      S.kickPoll(5);
      via = null;
    }
    if (!via) return phpSend(to, type, payload);
    let m = { from: S.me, to, type, payload };
    if (S.cfg.sign) m = await sign(m);
    S.relayed++;
    S.dcs.get(via).send(JSON.stringify({ k: "sig", ...m }));
    if (type === "offer") {
      // No answer over the link in time: the offer goes again over PHP (PEER_LINK_ANSWER_WAIT_MS).
      clearTimeout(S.pendingAnswers.get(to));
      S.pendingAnswers.set(to, setTimeout(() => {
        if (S.opened.has(to) || S.pcs.get(to)?.remoteDescription) return;
        S.fallbacks++;
        phpSend(to, "offer", payload);
        S.kickPoll(5);
      }, S.cfg.answerWaitMs));
    }
  }
  async function onSignal(from, type, payload, path, via) {
    if (type === "offer") {
      const pc = pcFor(from);
      if (pc.remoteDescription) {
        // A duplicate: the relayed answer may have been lost, so answer again on the path this copy came.
        if (pc.localDescription?.type === "answer") {
          await route(from, "answer", { type: "answer", sdp: pc.localDescription.sdp }, path === "relay" ? via : null);
          if (path === "php") S.kickPoll(3);
        }
        return;
      }
      await pc.setRemoteDescription(payload);
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      await route(from, "answer", { type: "answer", sdp: pc.localDescription.sdp }, path === "relay" ? via : null);
      if (path === "php") S.kickPoll(3);
    } else if (type === "answer") {
      clearTimeout(S.pendingAnswers.get(from));
      const pc = S.pcs.get(from);
      if (pc && pc.signalingState === "have-local-offer") await pc.setRemoteDescription(payload);
    }
  }
  async function onDcMessage(from, m) {
    if (m.k === "links") { S.linksOf.set(from, m.links); return; }
    if (m.k !== "sig") return;
    if (m.to !== S.me) {
      // Introducer: forward one hop if it holds a channel to the target.
      const dc = S.dcs.get(m.to);
      if (dc?.readyState === "open" && Math.random() >= S.relayDrop) dc.send(JSON.stringify(m));
      return;
    }
    if (S.cfg.sign && !(await verify(m))) { S.log.push(["bad-signature", m.from]); return; }
    await onSignal(m.from, m.type, m.payload, "relay", from);
  }
  function broadcastLinks() {
    const links = [...S.dcs].filter(([, d]) => d.readyState === "open").map(([id]) => id);
    for (const dc of S.dcs.values()) if (dc.readyState === "open") dc.send(JSON.stringify({ k: "links", links }));
  }
  function onNewRosterPeer(id) {
    // An existing peer sees a newcomer. Today: dial over PHP at the fast cadence.
    // Design A: wait for its relayed offer; fall back to PHP when none came in time.
    if (S.cfg.mode !== "relay") { S.kickPoll(3); return; }
    setTimeout(() => { if (!S.pcs.get(id)?.remoteDescription && S.roster.has(id)) { S.fallbacks++; S.kickPoll(5); } }, S.cfg.routeWaitMs);
  }
  S.ring = () => S.kickPoll(1);
  S.stats = () => ({
    me: S.me, counts: S.counts, opened: S.opened.size, fallbacks: S.fallbacks, relayed: S.relayed,
    sign: S.signTimes, verify: S.verifyTimes, pollMs: S.pollMs, log: S.log,
  });
  // Micro-benchmark: sign and verify a description-sized payload.
  S.bench = async (iters, bytes) => {
    const payload = { sdp: "a".repeat(bytes) };
    const m = { from: "x", to: "y", type: "offer", payload };
    S.thumbs = new Map([["x", S.thumb]]);
    const t0 = now(); for (let i = 0; i < iters; i++) await sign({ ...m });
    const signed = await sign({ ...m, from: "x" });
    const t1 = now(); for (let i = 0; i < iters; i++) await verify(signed);
    const t2 = now();
    S.signTimes = []; S.verifyTimes = [];
    return { signMs: (t1 - t0) / iters, verifyMs: (t2 - t1) / iters };
  };
})();
