import { useEffect, useRef } from "react";

export type MailShortcutHandlers = {
  compose: () => void;
  archive: () => void;
  trash: () => void;
  star: () => void;
  reply: () => void;
  replyAll: () => void;
  forward: () => void;
  toggleRead: () => void;
};

/**
 * One-key mail shortcuts: c compose, e archive, # delete, s star, r reply,
 * a reply all, f forward, u mark read or unread. They run on the open or
 * selected conversations and never while typing or inside a dialog.
 */
export function useMailShortcuts(handlers: MailShortcutHandlers, enabled = true) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable) return;
        if (
          typeof target.closest === "function" &&
          target.closest('[role="dialog"], [role="menu"]')
        ) {
          return;
        }
      }
      const run = (action: () => void) => {
        event.preventDefault();
        action();
      };
      const h = ref.current;
      switch (event.key) {
        case "c":
          return run(h.compose);
        case "e":
          return run(h.archive);
        case "#":
          return run(h.trash);
        case "s":
          return run(h.star);
        case "r":
          return run(h.reply);
        case "a":
          return run(h.replyAll);
        case "f":
          return run(h.forward);
        case "u":
          return run(h.toggleRead);
        default:
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
