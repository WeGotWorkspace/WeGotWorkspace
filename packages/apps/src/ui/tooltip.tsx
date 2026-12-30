"use client";

import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { Slot } from "@radix-ui/react-slot";

import { cn } from "@/lib/utils";
import { bridgePortalThemeFromOpenTrigger } from "@/ui/portal-theme-vars";
import "@/ui/tooltip.css";

/*
 * Lazy tooltip. A closed Radix tooltip still mounts its Popper, Presence and contexts for
 * every trigger, and lists re-render many triggers. Here a trigger renders as the bare
 * element until the first pointer enter, pointer down or focus. Only then the Radix root
 * mounts, in the place of `TooltipContent`, with a hidden Radix trigger (the bridge) that
 * hands its handlers, `data-state` and `aria-describedby` to the real element. The real
 * element never remounts, so focus and hover stay where they are. The event that woke
 * the tooltip is replayed to Radix, so the delay and keyboard behaviour stay the same.
 */

type RootProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Root>;

type HandlerName =
  "onPointerMove" | "onPointerLeave" | "onPointerDown" | "onFocus" | "onBlur" | "onClick";
type AnyHandler = React.EventHandler<React.SyntheticEvent<HTMLElement>>;
type BridgedHandlers = Partial<Record<HandlerName, AnyHandler>>;
type QueuedEvent = { name: HandlerName; event: React.SyntheticEvent<HTMLElement> };

type TriggerAttrs = { state: string; describedBy: string | undefined };
const CLOSED_ATTRS: TriggerAttrs = { state: "closed", describedBy: undefined };

type LazyTooltipContext = {
  active: boolean;
  rootProps: RootProps;
  attrs: TriggerAttrs;
  /** Flips in `activate`, ahead of the render that commits `active`. */
  activeRef: React.MutableRefObject<boolean>;
  /** The open tooltip content, for re-bridging the theme once the trigger has its attributes. */
  contentRef: React.MutableRefObject<HTMLElement | null>;
  activate: (queued: QueuedEvent) => void;
  /** Called with each event on the real trigger once the tooltip is active. */
  forward: (queued: QueuedEvent) => void;
  triggerRef: React.MutableRefObject<HTMLElement | null>;
  /** Writes the bridged attributes onto the real trigger, as its next render would. */
  applyAttrsRef: React.MutableRefObject<((attrs: TriggerAttrs) => void) | null>;
  connectBridge: (bridge: Bridge | null) => void;
};

type Bridge = {
  handlers: BridgedHandlers;
  ref: React.Ref<HTMLElement> | undefined;
  attrs: TriggerAttrs;
};

const MAX_QUEUED = 4;

const LazyTooltipCtx = React.createContext<LazyTooltipContext | null>(null);
/** True below a `TooltipProvider`; a tooltip without one brings its own once it mounts. */
const HasProviderCtx = React.createContext(false);

function setRef<T>(ref: React.Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as React.MutableRefObject<T | null>).current = value;
}

function sameAttrs(a: TriggerAttrs, b: TriggerAttrs) {
  return a.state === b.state && a.describedBy === b.describedBy;
}

function TooltipProvider(props: React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Provider>) {
  return (
    <HasProviderCtx.Provider value>
      <TooltipPrimitive.Provider {...props} />
    </HasProviderCtx.Provider>
  );
}

function Tooltip({
  children,
  open,
  defaultOpen,
  onOpenChange,
  delayDuration,
  disableHoverableContent,
}: RootProps) {
  const [active, setActive] = React.useState(open === true || defaultOpen === true);
  const [attrs, setAttrs] = React.useState<TriggerAttrs>(CLOSED_ATTRS);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const applyAttrsRef = React.useRef<((attrs: TriggerAttrs) => void) | null>(null);
  const bridgeRef = React.useRef<Bridge | null>(null);
  const appliedRef = React.useRef<{ ref: Bridge["ref"]; node: HTMLElement | null }>({
    ref: undefined,
    node: null,
  });
  const queueRef = React.useRef<QueuedEvent[]>([]);
  // Events the last connect replayed. StrictMode unmounts and remounts the bridge in the
  // same commit; the remount needs them again, since focus does not fire a second time.
  const replayedRef = React.useRef<QueuedEvent[]>([]);
  const activeRef = React.useRef(open === true || defaultOpen === true);
  const contentRef = React.useRef<HTMLElement | null>(null);

  if (open === true && !active) setActive(true);

  const activate = React.useCallback((queued: QueuedEvent) => {
    queueRef.current = [queued];
    activeRef.current = true;
    setActive(true);
  }, []);

  const forward = React.useCallback((queued: QueuedEvent) => {
    replayedRef.current = [];
    const bridge = bridgeRef.current;
    if (bridge) {
      bridge.handlers[queued.name]?.(queued.event);
      return;
    }
    // No Radix root yet (it mounts on the next commit, or this tooltip has no content right
    // now): keep only the current interaction. A leave or blur ends it with nothing to show.
    if (queued.name === "onPointerLeave" || queued.name === "onBlur") queueRef.current = [];
    else queueRef.current = [...queueRef.current.slice(-(MAX_QUEUED - 1)), queued];
  }, []);

  const connectBridge = React.useCallback((bridge: Bridge | null) => {
    const previous = bridgeRef.current;
    bridgeRef.current = bridge;
    if (!bridge && replayedRef.current.length) {
      // The replayed move set Radix's `hasPointerMoveOpenedRef`, and the unmount cleared its
      // open timer. Reset it with a leave, or the replay on reconnect would be ignored.
      const move = replayedRef.current.find((q) => q.name === "onPointerMove");
      if (move) previous?.handlers.onPointerLeave?.(move.event);
      queueRef.current = replayedRef.current;
      replayedRef.current = [];
    }
    const applied = appliedRef.current;
    const node = bridge ? triggerRef.current : null;
    if (applied.ref !== bridge?.ref || applied.node !== node) {
      setRef(applied.ref, null);
      if (bridge) setRef(bridge.ref, node);
      appliedRef.current = { ref: bridge?.ref, node };
    }
    if (!bridge) return;
    const queued = queueRef.current;
    queueRef.current = [];
    for (const { name, event } of queued) bridge.handlers[name]?.(event);
    if (queued.length) {
      replayedRef.current = queued;
      setTimeout(() => {
        if (replayedRef.current === queued) replayedRef.current = [];
      }, 0);
    }
    applyAttrsRef.current?.(bridge.attrs);
    // The content ref can run before this layout effect; look the trigger up again now.
    if (contentRef.current) {
      bridgePortalThemeFromOpenTrigger(contentRef.current, { paintSurface: false });
    }
    setAttrs((prev) => (sameAttrs(prev, bridge.attrs) ? prev : bridge.attrs));
  }, []);

  const value = React.useMemo<LazyTooltipContext>(
    () => ({
      active,
      rootProps: { open, defaultOpen, onOpenChange, delayDuration, disableHoverableContent },
      attrs,
      activeRef,
      contentRef,
      activate,
      forward,
      triggerRef,
      applyAttrsRef,
      connectBridge,
    }),
    [
      active,
      open,
      defaultOpen,
      onOpenChange,
      delayDuration,
      disableHoverableContent,
      attrs,
      activate,
      forward,
      connectBridge,
    ],
  );

  return <LazyTooltipCtx.Provider value={value}>{children}</LazyTooltipCtx.Provider>;
}

function concatDescribedBy(own: string | undefined, tooltip: string | undefined) {
  return [own, tooltip].filter(Boolean).join(" ") || undefined;
}

/** Events that wake a closed tooltip; the others only matter once it is awake. */
const WAKE_EVENTS = new Set(["onPointerEnter", "onPointerMove", "onPointerDown", "onFocus"]);
const BRIDGED_EVENTS: HandlerName[] = [
  "onPointerMove",
  "onPointerLeave",
  "onPointerDown",
  "onFocus",
  "onBlur",
  "onClick",
];
const TRIGGER_EVENTS = ["onPointerEnter", ...BRIDGED_EVENTS] as const;

type TriggerProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>;

const TooltipTrigger = React.forwardRef<HTMLButtonElement, TriggerProps>(
  ({ asChild, "aria-describedby": ownDescribedBy, ...props }, forwardedRef) => {
    const ctx = React.useContext(LazyTooltipCtx);
    const triggerRef = ctx?.triggerRef;
    const composedRef = React.useCallback(
      (node: HTMLButtonElement | null) => {
        if (triggerRef) triggerRef.current = node;
        setRef(forwardedRef, node);
      },
      [triggerRef, forwardedRef],
    );
    const Comp = asChild ? Slot : "button";
    if (!ctx) return <Comp {...props} aria-describedby={ownDescribedBy} ref={forwardedRef} />;

    // Slot lets the child's own attribute win, as the Radix trigger did; keep that rule
    // when the bridged attributes are written before the next render.
    const child = asChild && React.isValidElement(props.children) ? props.children : null;
    const childProps = (child?.props ?? {}) as Record<string, unknown>;
    ctx.applyAttrsRef.current = (attrs) => {
      const node = ctx.triggerRef.current;
      if (!node) return;
      if (childProps["data-state"] === undefined) node.setAttribute("data-state", attrs.state);
      if (childProps["aria-describedby"] === undefined) {
        const describedBy = concatDescribedBy(ownDescribedBy, attrs.describedBy);
        if (describedBy) node.setAttribute("aria-describedby", describedBy);
        else node.removeAttribute("aria-describedby");
      }
    };

    const handlers: Record<string, AnyHandler> = {};
    for (const name of TRIGGER_EVENTS) {
      const own = props[name] as AnyHandler | undefined;
      // Radix opens on pointer move; a pointer enter is replayed as the first move.
      const replay: HandlerName = name === "onPointerEnter" ? "onPointerMove" : name;
      handlers[name] = (event) => {
        own?.(event);
        if (ctx.active || ctx.activeRef.current) ctx.forward({ name: replay, event });
        else if (WAKE_EVENTS.has(name)) ctx.activate({ name: replay, event });
      };
    }

    return (
      <Comp
        data-state={ctx.attrs.state}
        {...props}
        {...handlers}
        aria-describedby={concatDescribedBy(ownDescribedBy, ctx.attrs.describedBy)}
        ref={composedRef}
      />
    );
  },
);
TooltipTrigger.displayName = "TooltipTrigger";

/** Stands in for the real trigger inside the Radix root: renders nothing, forwards props. */
const TooltipTriggerBridge = React.forwardRef<HTMLElement, Record<string, unknown>>(
  (props, ref) => {
    const connect = React.useContext(LazyTooltipCtx)?.connectBridge;
    const bridge: Bridge = {
      handlers: Object.fromEntries(
        BRIDGED_EVENTS.map((name) => [name, props[name] as AnyHandler | undefined]),
      ),
      ref,
      attrs: {
        state: String(props["data-state"] ?? "closed"),
        describedBy: props["aria-describedby"] as string | undefined,
      },
    };
    // Every commit: Radix makes new handlers and attributes on each render.
    React.useLayoutEffect(() => connect?.(bridge));
    React.useLayoutEffect(() => () => connect?.(null), [connect]);
    return null;
  },
);
TooltipTriggerBridge.displayName = "TooltipTriggerBridge";

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 4, ...props }, ref) => {
  const ctx = React.useContext(LazyTooltipCtx);
  const hasProvider = React.useContext(HasProviderCtx);
  const assignContentRef = React.useCallback(
    (node: React.ElementRef<typeof TooltipPrimitive.Content> | null) => {
      if (ctx) ctx.contentRef.current = node;
      if (node) bridgePortalThemeFromOpenTrigger(node, { paintSurface: false });
      setRef(ref, node);
    },
    [ref, ctx?.contentRef],
  );

  if (!ctx?.active) return null;

  const root = (
    <TooltipPrimitive.Root {...ctx.rootProps}>
      <TooltipPrimitive.Trigger asChild>
        <TooltipTriggerBridge />
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          ref={assignContentRef}
          sideOffset={sideOffset}
          className={cn("tooltip-ui", className)}
          {...props}
        />
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
  return hasProvider ? root : <TooltipPrimitive.Provider>{root}</TooltipPrimitive.Provider>;
});
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
