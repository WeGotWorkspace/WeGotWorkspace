import { useEffect, useState } from "react";
import { Mark } from "@tiptap/core";
import { useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { DocsCollabReviewPopover } from "@/docs-core/src/collab/docs-collab-review";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { textEditorRootAttributes } from "@/text-editor-core/src/text-editor-root-attributes";
import { TooltipProvider } from "@/ui/tooltip";

import { replaceSuggestion } from "./docs-suggestion-card.stories.fixtures";
import { sampleThread } from "@/docs-core/stories/docs-comments-thread-card.stories.fixtures";

import "@/text-editor-core/src/text-editor.css";

const noop = () => {};

/** Stands in for the comment and track-change marks: same data attributes, same lookup. */
const StoryReviewMark = Mark.create({
  name: "storyReviewMark",
  addAttributes() {
    const attr = (name: string, key: string) => ({
      default: null,
      parseHTML: (el: HTMLElement) => el.getAttribute(name),
      renderHTML: (attrs: Record<string, string | null>) =>
        attrs[key] ? { [name]: attrs[key] } : {},
    });
    return {
      commentId: attr("data-comment-id", "commentId"),
      changeId: attr("data-change-id", "changeId"),
    };
  },
  parseHTML() {
    return [{ tag: "span[data-comment-id]" }, { tag: "span[data-change-id]" }];
  },
  renderHTML({ HTMLAttributes }) {
    // Comments carry the real mark class, so the story shows the real highlight.
    return [
      "span",
      HTMLAttributes["data-comment-id"]
        ? { ...HTMLAttributes, class: "comment-mark" }
        : HTMLAttributes,
      0,
    ];
  },
});

const thread = { ...sampleThread, id: "thread-1" };

/** Click a mark, get its popover; click elsewhere, it closes. */
function PopoverHarness({
  initial,
  threadOverride,
}: {
  initial: "none" | "comment" | "suggestion";
  threadOverride?: typeof thread;
}) {
  const activeThread = threadOverride ?? thread;
  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    initial === "comment" ? thread.id : null,
  );
  const [activeChangeId, setActiveChangeId] = useState<string | null>(
    initial === "suggestion" ? replaceSuggestion.changeId : null,
  );
  const editor = useEditor({
    extensions: [StarterKit.configure({ undoRedo: false }), StoryReviewMark],
    content: `<p>This Data Processing Addendum governs <span data-change-id="${replaceSuggestion.changeId}">final</span> processing of Personal Data.</p><p><span data-comment-id="${thread.id}">Capitalized terms</span> used but not defined in this DPA shall have the meanings given in the Agreement.</p>`,
    editorProps: { attributes: textEditorRootAttributes({ editable: true }) },
    immediatelyRender: false,
  });

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const comment = target.closest("[data-comment-id]")?.getAttribute("data-comment-id");
      const change = target.closest("[data-change-id]")?.getAttribute("data-change-id");
      setActiveThreadId(comment ?? null);
      setActiveChangeId(change ?? null);
    };
    dom.addEventListener("click", onClick);
    return () => dom.removeEventListener("click", onClick);
  }, [editor]);

  return (
    <TooltipProvider>
      <div className="docs-workspace flex min-h-[480px] flex-col border p-6">
        <TextEditorSheet editor={editor} variant="sheet" fill />
        <DocsCollabReviewPopover
          editor={editor}
          labels={docsLabels}
          threads={[activeThread]}
          suggestions={[replaceSuggestion]}
          currentUserId="u-alex"
          activeThreadId={activeThreadId}
          activeChangeId={activeChangeId}
          onDismiss={() => {
            setActiveThreadId(null);
            setActiveChangeId(null);
          }}
          onSelectThread={setActiveThreadId}
          onAddReply={noop}
          onToggleReaction={noop}
          onResolveThread={noop}
          onSelectSuggestion={setActiveChangeId}
          onAcceptSuggestion={noop}
          onRejectSuggestion={noop}
          onAddSuggestionReply={noop}
          onToggleSuggestionReaction={noop}
        />
      </div>
    </TooltipProvider>
  );
}

const meta = {
  title: "Features/Docs/TextEditor/Docs collab/Review popover",
  component: DocsCollabReviewPopover,
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Spike: a comment thread or suggestion opens as a popover on its passage, in place of the review panel. Click a mark to open it, click elsewhere or press Escape to close.",
      },
    },
  },
} satisfies Meta<typeof DocsCollabReviewPopover>;

export default meta;

type Story = StoryObj<typeof DocsCollabReviewPopover>;

export const Comment: Story = { render: () => <PopoverHarness initial="comment" /> };
export const Suggestion: Story = { render: () => <PopoverHarness initial="suggestion" /> };
export const Closed: Story = { render: () => <PopoverHarness initial="none" /> };

const longThread = {
  ...thread,
  messages: [
    {
      ...thread.messages[0]!,
      body: "Can we tighten the acceptance criteria before Friday? Right now each item reads as a wish rather than something QA can verify, so I would like every line to name an input, an expected result and an owner. Please also check that the numbers match the contract schedule, and flag anything where we still rely on the vendor's own definitions.",
    },
    ...Array.from({ length: 14 }, (_, i) => ({
      id: `long-r${i}`,
      body:
        i % 4 === 3
          ? "Agreed on the owner column. I will draft the first five rows tonight and we can review them together tomorrow morning, then hand the rest to legal."
          : `Reply ${i + 1}: noted, updating the checklist.`,
      createdAt: `2026-06-01T${String(10 + (i % 10)).padStart(2, "0")}:15:00.000Z`,
      author: i % 2 ? { id: "u-2", name: "Sam Lee" } : { id: "u-3", name: "Jo Park" },
    })),
  ],
};

export const LongThread: Story = {
  render: () => <PopoverHarness initial="comment" threadOverride={longThread} />,
};
