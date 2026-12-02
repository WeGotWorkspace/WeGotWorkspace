import { docsHomeReturnSearch } from "@/docs-core/src/docs-home-route";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import type { DocsOutlineItem } from "@/docs-core/src/docs-outline";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import { cn } from "@/lib/utils";

import "@/docs-core/src/docs-outline-sidebar.css";

type DocsOutlineSidebarProps = {
  labels: DocsUILabels;
  items: DocsOutlineItem[];
  activeIndex: number | null;
  onSelect: (index: number) => void;
  /** Public share guests cannot navigate to docs home. */
  showBackToHome?: boolean;
  /** Headings only exist in Markdown; plain text files keep just the way back. */
  showOutline?: boolean;
};

const NO_ITEMS: MenuItemProps[] = [];

export function DocsOutlineSidebar({
  labels,
  items,
  activeIndex,
  onSelect,
  showBackToHome = true,
  showOutline = true,
}: DocsOutlineSidebarProps) {
  const navigate = useNavigate();

  const homeItems = useMemo(
    (): MenuItemProps[] => [
      {
        label: labels.sidebarBackToHome,
        icon: <ArrowLeft className="size-4" aria-hidden />,
        onClick: () => void navigate({ to: "/docs", search: docsHomeReturnSearch("/docs") }),
        className: "docs-outline-sidebar__back",
      },
    ],
    [labels.sidebarBackToHome, navigate],
  );

  const menuItems = useMemo((): MenuItemProps[] => {
    if (items.length === 0) {
      return [{ label: labels.outlineEmpty, className: "docs-outline-sidebar__empty" }];
    }

    // Tree look: depth from the shallowest heading. Guide lines and weight show the
    // hierarchy; the lit row (see the marker below) shows where the reader is.
    const minLevel = Math.min(...items.map((item) => item.level));
    return items.map((item, index) => {
      const depth = Math.min(item.level - minLevel, 3);
      return {
        label: item.text,
        selected: activeIndex === index,
        className: cn("docs-outline-sidebar__item", `docs-outline-sidebar__item--depth-${depth}`),
        onClick: () => onSelect(index),
      };
    });
  }, [activeIndex, items, labels.outlineEmpty, onSelect]);

  // The marker: one lit block that slides to the current row. CSS draws and animates it
  // (`docs-outline-sidebar.css`); this only measures where the row is.
  const treeRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const place = (scrollIntoView: boolean) => {
      const row =
        activeIndex == null
          ? null
          : tree.querySelectorAll<HTMLElement>(".sidebar-section__list > li")[activeIndex];
      if (!row) {
        tree.style.setProperty("--outline-marker-on", "0");
        return;
      }
      const first = tree.dataset.measured !== "true";
      tree.style.setProperty("--outline-marker-y", `${row.offsetTop}px`);
      tree.style.setProperty("--outline-marker-h", `${row.offsetHeight}px`);
      tree.style.setProperty("--outline-marker-on", "1");
      // The first placement jumps; later ones slide.
      if (first) requestAnimationFrame(() => (tree.dataset.measured = "true"));
      // Keep the lit row in view in a long outline.
      if (scrollIntoView) row.scrollIntoView({ block: "nearest" });
    };
    place(true);
    // Rows can change size after the first paint (fonts, a narrower sidebar).
    const list = tree.querySelector(".sidebar-section__list");
    if (!list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => place(false));
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeIndex, items]);

  // First section: the way back to the documents. No Settings row here: Docs settings sit
  // on the documents list, one step back.
  const firstItems = showBackToHome ? homeItems : NO_ITEMS;

  return (
    <>
      {firstItems.length > 0 ? (
        <SidebarSection className="docs-outline-sidebar__first" items={firstItems} />
      ) : null}
      {showOutline ? (
        <div ref={treeRef} className="docs-outline-sidebar__tree">
          <SidebarSection title={labels.sidebarOutline} items={menuItems} />
        </div>
      ) : null}
    </>
  );
}
