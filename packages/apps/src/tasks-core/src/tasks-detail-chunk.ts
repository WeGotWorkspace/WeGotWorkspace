/**
 * The open task's pane, its own chunk (#3274): the detail view holds the text editor (tiptap,
 * prosemirror, markdown-it), the comments hold the thread UI. The list does not need either, so
 * the route loads this module through `tasks-detail-loader` only. Import nothing from here
 * statically in route code, or the editor is back in the route chunk.
 */
export { TasksDetailView } from "@/tasks-core/src/tasks-detail-view";
export { TasksThreadSection } from "@/tasks-core/src/tasks-thread-section";
