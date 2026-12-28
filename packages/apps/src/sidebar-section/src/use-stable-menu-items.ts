import { useRef } from "react";
import type { MenuItemProps } from "@/menu-item/src/menu-item";

type Entry = {
  /** The props last handed to the row. */
  props: MenuItemProps;
  /** The latest props the handlers call into. */
  latest: MenuItemProps;
  /** One stable function per handler prop, calling the latest one. */
  handlers: Map<string, (...args: unknown[]) => unknown>;
};

function sameStyle(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  return ak.every(
    (key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key],
  );
}

function sameProps(a: MenuItemProps, b: MenuItemProps): boolean {
  const ak = Object.keys(a) as (keyof MenuItemProps)[];
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((key) => (key === "style" ? sameStyle(a[key], b[key]) : a[key] === b[key]));
}

/**
 * Sidebar rows as props that stay the same object while the row looks the same. Apps rebuild
 * their rows (and the click and drop handlers in them) on every render; here each handler
 * becomes one stable function that calls the latest one, so a memoised row renders again only
 * when its label, icon, badge, selection or drop state changes.
 */
export function useStableMenuItems(
  items: readonly MenuItemProps[] | undefined,
  keyOf: (item: MenuItemProps, index: number) => string,
): MenuItemProps[] | undefined {
  const cache = useRef(new Map<string, Entry>());
  if (!items) return undefined;
  const next = new Map<string, Entry>();
  const result = items.map((item, index) => {
    const key = keyOf(item, index);
    const entry: Entry = cache.current.get(key) ?? {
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
    const props = stable as MenuItemProps;
    if (!sameProps(entry.props, props)) entry.props = props;
    next.set(key, entry);
    return entry.props;
  });
  cache.current = next;
  return result;
}
