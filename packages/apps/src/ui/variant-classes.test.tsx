import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge, badgeVariants } from "@/ui/badge";
import { Label } from "@/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/ui/sheet";

/**
 * Pins the exact class strings of the variant-driven primitives, so the
 * variant helper behind them can change without changing the rendered UI.
 */

describe("badgeVariants", () => {
  it("returns the class string for every variant", () => {
    expect({
      omitted: badgeVariants(),
      undefined: badgeVariants({ variant: undefined }),
      null: badgeVariants({ variant: null }),
      default: badgeVariants({ variant: "default" }),
      secondary: badgeVariants({ variant: "secondary" }),
      destructive: badgeVariants({ variant: "destructive" }),
      outline: badgeVariants({ variant: "outline" }),
    }).toMatchInlineSnapshot(`
      {
        "default": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80",
        "destructive": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-destructive text-destructive-foreground shadow hover:bg-destructive/80",
        "null": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
        "omitted": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80",
        "outline": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 text-foreground",
        "secondary": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80",
        "undefined": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80",
      }
    `);
  });
});

describe("Badge", () => {
  it("renders the variant classes merged with className", () => {
    const variants = [undefined, "default", "secondary", "destructive", "outline"] as const;
    const rendered = variants.map((variant) => {
      render(
        <Badge data-testid={`badge-${variant ?? "omitted"}`} variant={variant} className="ml-2">
          x
        </Badge>,
      );
      return [variant ?? "omitted", screen.getByTestId(`badge-${variant ?? "omitted"}`).className];
    });
    expect(Object.fromEntries(rendered)).toMatchInlineSnapshot(`
      {
        "default": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80 ml-2",
        "destructive": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-destructive text-destructive-foreground shadow hover:bg-destructive/80 ml-2",
        "omitted": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-primary text-primary-foreground shadow hover:bg-primary/80 ml-2",
        "outline": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 text-foreground ml-2",
        "secondary": "badge inline-flex items-center rounded-[length:var(--control-radius-pill)] border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80 ml-2",
      }
    `);
  });
});

describe("Label", () => {
  it("renders the label classes with and without className", () => {
    render(<Label>Plain</Label>);
    render(<Label className="text-muted-foreground">Merged</Label>);
    expect({
      plain: screen.getByText("Plain").className,
      merged: screen.getByText("Merged").className,
    }).toMatchInlineSnapshot(`
      {
        "merged": "text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 text-muted-foreground",
        "plain": "text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
      }
    `);
  });
});

describe("SheetContent", () => {
  it("renders the side classes for every side", () => {
    const sides = [undefined, "top", "bottom", "left", "right"] as const;
    const rendered = sides.map((side) => {
      const { unmount } = render(
        <Sheet open>
          <SheetContent side={side} className="p-4">
            <SheetTitle>Title</SheetTitle>
            <SheetDescription>Description</SheetDescription>
          </SheetContent>
        </Sheet>,
      );
      const className = screen.getByRole("dialog").className;
      unmount();
      return [side ?? "omitted", className];
    });
    expect(Object.fromEntries(rendered)).toMatchInlineSnapshot(`
      {
        "bottom": "ui-modal-surface fixed z-50 gap-4 bg-background shadow-lg transition duration-[var(--panel-overlay-duration)] ease-[var(--panel-overlay-ease)] data-[state=open]:animate-in data-[state=closed]:animate-out inset-x-0 bottom-0 border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom p-4",
        "left": "ui-modal-surface fixed z-50 gap-4 bg-background shadow-lg transition duration-[var(--panel-overlay-duration)] ease-[var(--panel-overlay-ease)] data-[state=open]:animate-in data-[state=closed]:animate-out inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-sm p-4",
        "omitted": "ui-modal-surface fixed z-50 gap-4 bg-background shadow-lg transition duration-[var(--panel-overlay-duration)] ease-[var(--panel-overlay-ease)] data-[state=open]:animate-in data-[state=closed]:animate-out inset-y-0 right-0 h-full w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm p-4",
        "right": "ui-modal-surface fixed z-50 gap-4 bg-background shadow-lg transition duration-[var(--panel-overlay-duration)] ease-[var(--panel-overlay-ease)] data-[state=open]:animate-in data-[state=closed]:animate-out inset-y-0 right-0 h-full w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm p-4",
        "top": "ui-modal-surface fixed z-50 gap-4 bg-background shadow-lg transition duration-[var(--panel-overlay-duration)] ease-[var(--panel-overlay-ease)] data-[state=open]:animate-in data-[state=closed]:animate-out inset-x-0 top-0 border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top p-4",
      }
    `);
  });
});
