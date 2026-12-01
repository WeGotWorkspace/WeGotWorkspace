import { useRef, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { CHAT_INLINE_LINK_ATTR } from "@/chat-ui/src/chat-link-preview-inline";
import { chatPreviewDisplayUrl } from "@/chat-ui/src/chat-link-preview-url";

type Target = { url: string; left: number; top: number; width: number; height: number };

const SELECTOR = `[${CHAT_INLINE_LINK_ATTR}]`;

function linkElement(target: EventTarget | null, descend: boolean): Element | null {
  if (!(target instanceof Element)) return null;
  const link = target.closest(SELECTOR);
  // A focused <a> wraps the decoration span; a hovered <p> or editor root is not a link.
  return link ?? (descend ? target.querySelector(SELECTOR) : null);
}

/**
 * The full URL of a previewed inline link, on hover and on keyboard focus. The links live in
 * a read-only editor, so one tooltip listens on the body and anchors to the link's first line.
 */
export function ChatInlineLinkTooltip({ children }: { children: ReactNode }) {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const [target, setTarget] = useState<Target | null>(null);

  const show = (eventTarget: EventTarget | null, descend: boolean) => {
    const element = linkElement(eventTarget, descend);
    const scope = scopeRef.current;
    const url = element?.getAttribute(CHAT_INLINE_LINK_ATTR);
    if (!element || !scope || !url) {
      setTarget(null);
      return;
    }
    const line = element.getClientRects()[0] ?? element.getBoundingClientRect();
    const origin = scope.getBoundingClientRect();
    setTarget({
      url,
      left: line.left - origin.left,
      top: line.top - origin.top,
      width: line.width,
      height: line.height,
    });
  };
  const hide = () => setTarget(null);

  return (
    <div
      ref={scopeRef}
      className="chat-inline-link-scope"
      onPointerOver={(event) => show(event.target, false)}
      onPointerLeave={hide}
      onFocus={(event) => show(event.target, true)}
      onBlur={hide}
    >
      {children}
      {/* Mounted only while a link is hovered or focused: no tooltip per message at rest. */}
      {target ? (
        <Tooltip open>
          <TooltipTrigger asChild>
            <span
              aria-hidden
              className="chat-inline-link-anchor"
              style={{
                left: target.left,
                top: target.top,
                width: target.width,
                height: target.height,
              }}
            />
          </TooltipTrigger>
          <TooltipContent side="top" className="chat-inline-link-tooltip">
            {chatPreviewDisplayUrl(target.url)}
            <ArrowUpRight aria-hidden />
          </TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
