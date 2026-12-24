import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

export type CardOffset = { x: number; y: number };

/**
 * A floating card the person can move by its heading. The card keeps its CSS position; this
 * adds a `transform` offset, kept inside the viewport (also after a window resize) and held
 * for as long as the card stays mounted. Not persisted.
 *
 * `ref` goes on the card, `handleProps` on the heading (not on a button inside it).
 */
export function useDraggableCard() {
  const ref = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState<CardOffset>({ x: 0, y: 0 });
  const offsetRef = useRef(offset);
  const drag = useRef<{ pointer: number; x: number; y: number; from: CardOffset } | null>(null);

  const place = useCallback((next: CardOffset) => {
    const el = ref.current;
    if (el) {
      // Where the card would sit with no offset, then how far it may travel from there.
      const box = el.getBoundingClientRect();
      const baseLeft = box.left - offsetRef.current.x;
      const baseTop = box.top - offsetRef.current.y;
      const view = document.documentElement;
      next = {
        x: Math.min(Math.max(next.x, -baseLeft), view.clientWidth - baseLeft - box.width),
        y: Math.min(Math.max(next.y, -baseTop), view.clientHeight - baseTop - box.height),
      };
    }
    offsetRef.current = next;
    setOffset((now) => (now.x === next.x && now.y === next.y ? now : next));
  }, []);

  useEffect(() => {
    const onResize = () => place(offsetRef.current);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [place]);

  const handleProps = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        pointer: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        from: offsetRef.current,
      };
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || d.pointer !== event.pointerId) return;
      place({ x: d.from.x + event.clientX - d.x, y: d.from.y + event.clientY - d.y });
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      if (drag.current?.pointer === event.pointerId) drag.current = null;
    },
    onPointerCancel: () => {
      drag.current = null;
    },
    style: { touchAction: "none", cursor: "grab" } as const,
  };

  return {
    ref,
    style: { transform: `translate(${offset.x}px, ${offset.y}px)` },
    handleProps,
    offset,
  };
}
