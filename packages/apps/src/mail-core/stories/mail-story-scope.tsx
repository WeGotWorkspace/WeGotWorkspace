import type { CSSProperties, ReactNode } from "react";
import "@/mail-core/src/mail-workspace.css";

/**
 * Storybook Vitest does not emit `@theme` tokens onto `:root`, so seed the brand hexes
 * and the paper pair on the mail root. Same recipe as the other `*-story-scope.tsx`.
 */
const MAIL_STORY_TOKENS = {
  "--color-we-got-soft": "#fff5e9",
  "--color-we-got-dark": "#003311",
  "--color-we-got-yellow": "#ffc800",
  "--color-we-got-sand": "#ba9689",
  "--workspace-surface": "color-mix(in oklch, var(--color-we-got-soft) 40%, #fff)",
  "--workspace-foreground": "var(--color-we-got-dark)",
} as CSSProperties;

export type MailStoryScopeVariant = "pane" | "column" | "detail";

/** A minimal mail root for a story of one component. */
export function MailStoryScope({
  children,
  variant = "pane",
}: {
  children: ReactNode;
  variant?: MailStoryScopeVariant;
}) {
  if (variant === "column") {
    return (
      <div className="mail-workspace mail-story-scope" style={MAIL_STORY_TOKENS}>
        <div className="h-dvh w-full max-w-md shrink-0 md:w-96">{children}</div>
      </div>
    );
  }
  if (variant === "detail") {
    return (
      <div className="mail-workspace mail-story-scope" style={MAIL_STORY_TOKENS}>
        {children}
      </div>
    );
  }
  return (
    <div className="mail-workspace mail-story-scope" style={MAIL_STORY_TOKENS}>
      <div className="mx-auto max-w-3xl p-6 md:p-10">{children}</div>
    </div>
  );
}
