import { isValidElement, useLayoutEffect, useRef } from "react";

type AnyItem = object;

type Entry<T extends AnyItem> = {
  /** The item last handed out. */
  props: T;
  /** The latest item the handlers call into. */
  latest: T;
  /** One stable function per handler field, calling the latest one. */
  handlers: Map<string, (...args: unknown[]) => unknown>;
};

function sameShallow(a: object, b: object, same: (x: unknown, y: unknown) => boolean): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((key) =>
    same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

/**
 * Equal for drawing: the same value, a style object with the same entries, or an element
 * (an icon such as `<Star />`) of the same type and key whose props are the same.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (isValidElement(a) || isValidElement(b)) {
    if (!isValidElement(a) || !isValidElement(b)) return false;
    return (
      a.type === b.type &&
      a.key === b.key &&
      sameShallow(a.props as object, b.props as object, sameValue)
    );
  }
  if (Array.isArray(a) || Array.isArray(b)) return false;
  if (Object.getPrototypeOf(a) !== Object.prototype) return false;
  if (Object.getPrototypeOf(b) !== Object.prototype) return false;
  return sameShallow(a, b, (x, y) => x === y);
}

/**
 * Items (menu rows, toolbar actions) as objects that stay the same while they draw the same.
 * Apps rebuild their items, with new handlers and new icon elements, on every render; here each
 * handler becomes one stable function that calls the latest one, so a memoised row or button
 * renders again only when what it shows changes.
 */
export function useStableItems<T extends AnyItem>(
  items: readonly T[] | undefined,
  keyOf: (item: T, index: number) => string,
): T[] | undefined {
  const cache = useRef(new Map<string, Entry<T>>());
  if (!items) return undefined;
  const next = new Map<string, Entry<T>>();
  const result = items.map((item, index) => {
    const key = keyOf(item, index);
    const entry: Entry<T> = cache.current.get(key) ?? {
      props: item,
      latest: item,
      handlers: new Map(),
    };
    entry.latest = item;
    const stable = {} as Record<string, unknown>;
    for (const [name, value] of Object.entries(item)) {
      if (typeof value !== "function") {
        stable[name] = value;
        continue;
      }
      let handler = entry.handlers.get(name);
      if (!handler) {
        handler = (...args: unknown[]) => {
          const latest = (entry.latest as Record<string, unknown>)[name];
          return typeof latest === "function" ? latest(...args) : undefined;
        };
        entry.handlers.set(name, handler);
      }
      stable[name] = handler;
    }
    if (!sameShallow(entry.props, stable, sameValue)) entry.props = stable as T;
    next.set(key, entry);
    return entry.props;
  });
  cache.current = next;
  return result;
}

/** The previous array while its items are the same objects in the same order. */
export function useSameArray<A extends readonly unknown[]>(items: A | undefined): A | undefined {
  const last = useRef(items);
  const prev = last.current;
  if (
    items !== prev &&
    !(
      items &&
      prev &&
      items.length === prev.length &&
      items.every((item, index) => item === prev[index])
    )
  ) {
    last.current = items;
  }
  return last.current;
}

/**
 * One function for the component's lifetime that calls the latest `handler`. The latest one
 * is set in a layout effect, so call it from events, not while rendering.
 */
export function useStableHandler<A extends unknown[], R>(
  handler: (...args: A) => R,
): (...args: A) => R {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  const stable = useRef<((...args: A) => R) | null>(null);
  stable.current ??= (...args: A) => latest.current(...args);
  return stable.current;
}
