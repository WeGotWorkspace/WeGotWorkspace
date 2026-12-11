import type { Meta, StoryObj } from "@storybook/react-vite";
import { MarkdownViewSheet } from "@/markdown-view/src/markdown-view";
import { parseMarkdownDocument } from "@/markdown-view/src/markdown-view-model";
import "@/text-editor-core/src/text-editor.css";

const SAMPLE = [
  "A paragraph with **bold**, *italic*, ~~struck~~, `code` and a [link](https://example.org).",
  "A bare address: https://example.org/page",
  "- a list\n- with items\n  - nested",
  "1. ordered\n2. list",
  "> a quote",
  "```ts\nconst answer = 42;\n```",
].join("\n\n");

const meta = {
  title: "UI/Patterns/Markdown View",
  component: MarkdownViewSheet,
  parameters: {
    layout: "padded",
    docs: {
      description: {
        component:
          "Read-only Markdown without an editor (#2787): the same elements the read-only editor draws, for message and comment bodies. `parseMarkdownDocument` returns null for what only the editor draws (tables, images, task lists); the caller then loads the editor.",
      },
    },
  },
} satisfies Meta<typeof MarkdownViewSheet>;

export default meta;
type Story = StoryObj<typeof MarkdownViewSheet>;

export const Default: Story = {
  args: { blocks: parseMarkdownDocument(SAMPLE) ?? [] },
};
