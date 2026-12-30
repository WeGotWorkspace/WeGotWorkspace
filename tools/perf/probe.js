// Perf harness browser probe (#3276), added as an init script before any page code runs.
// Collects long tasks, event timings, FCP/LCP/CLS, and, when window.__PERF_RENDERS is set first,
// React commits and component renders through a stub DevTools hook (works on production React).
(() => {
  const S = (window.__perf = {
    longtasks: [],
    events: [],
    lcp: 0,
    fcp: 0,
    cls: 0,
    commits: 0,
    rendered: 0,
    mounted: 0,
    byName: new Map(),
  });
  const obs = (type, fn, extra = {}) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(fn)).observe({ type, buffered: true, ...extra });
    } catch {}
  };
  obs("longtask", (e) => S.longtasks.push([e.startTime, e.duration]));
  obs("event", (e) => {
    if (e.interactionId) S.events.push([e.startTime, e.duration, e.name, e.interactionId]);
  }, { durationThreshold: 16 });
  obs("largest-contentful-paint", (e) => (S.lcp = e.startTime));
  obs("paint", (e) => e.name === "first-contentful-paint" && (S.fcp = e.startTime));
  obs("layout-shift", (e) => !e.hadRecentInput && (S.cls += e.value));

  S.take = () => {
    const out = {
      longtasks: S.longtasks.splice(0),
      events: S.events.splice(0),
      commits: S.commits,
      rendered: S.rendered,
      mounted: S.mounted,
      top: [...S.byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60),
      lcp: S.lcp,
      fcp: S.fcp,
      cls: S.cls,
      now: performance.now(),
    };
    S.commits = 0;
    S.rendered = 0;
    S.mounted = 0;
    S.byName = new Map();
    return out;
  };

  if (!window.__PERF_RENDERS) return;
  // Fiber tags of components that run user code: Function 0, Class 1, ForwardRef 11, Memo 14, SimpleMemo 15.
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  const PerformedWork = 1;
  const prevByRoot = new WeakMap();
  const nameOf = (f) => {
    let t = f.type;
    if (t && (f.tag === 14 || f.tag === 11) && t.type) t = t.type;
    if (t && f.tag === 11 && t.render) t = t.render;
    return (t && (t.displayName || t.name)) || "?";
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(renderer) {
      const id = this.renderers.size + 1;
      this.renderers.set(id, renderer);
      return id;
    },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      S.commits += 1;
      const prev = prevByRoot.get(root) || new WeakSet();
      const next = new WeakSet();
      const stack = [root.current];
      while (stack.length) {
        const f = stack.pop();
        next.add(f);
        if (COMPONENT.has(f.tag) && !prev.has(f) && (f.flags & PerformedWork) !== 0) {
          S.rendered += 1;
          if (f.alternate === null) S.mounted += 1;
          const n = nameOf(f);
          S.byName.set(n, (S.byName.get(n) || 0) + 1);
        }
        if (f.sibling) stack.push(f.sibling);
        if (f.child) stack.push(f.child);
      }
      prevByRoot.set(root, next);
    },
  };
})();
