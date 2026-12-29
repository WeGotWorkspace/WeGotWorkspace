import { lazy, Suspense, useState, type ComponentProps, type ComponentType } from "react";
import { ListTodo } from "lucide-react";
import { CollectionState } from "@/collection-state/src/collection-state";
import type { TasksDetailViewProps } from "@/tasks-core/src/tasks-detail-view";
import {
  loadedTasksDetail,
  loadTasksDetail,
  type TasksDetailChunk,
} from "@/tasks-core/src/tasks-detail-loader";

type TasksThreadSectionProps = ComponentProps<TasksDetailChunk["TasksThreadSection"]>;

/**
 * The chunk's component once it has loaded, else a lazy one for this mount. Chosen once per
 * mount: a pane that was still loading is not swapped (and remounted) mid-edit, so the first
 * key typed stays. A fresh lazy per mount means a failed load is tried again on the next open.
 */
function useChunkComponent<P extends object>(
  pick: (chunk: TasksDetailChunk) => ComponentType<P>,
  Failed: ComponentType<P>,
): ComponentType<P> {
  const [Component] = useState<ComponentType<P>>(() => {
    const loaded = loadedTasksDetail();
    if (loaded) return pick(loaded);
    return lazy(() =>
      loadTasksDetail().then(
        (chunk) => ({ default: pick(chunk) }),
        () => ({ default: Failed }),
      ),
    );
  });
  return Component;
}

function DetailLoadFailed({ L }: TasksDetailViewProps) {
  return (
    <CollectionState icon={<ListTodo className="size-12" />}>{L.detailLoadFailed}</CollectionState>
  );
}

function NothingWhenFailed() {
  return null;
}

/**
 * `TasksDetailView` from its own chunk. Once loaded it renders directly: going through
 * Suspense again would hold it back (React shows suspended content in steps of up to 300 ms).
 * Before that, the pane stays empty (no spinner, nothing to flash) for the moment it loads.
 */
export function LazyTasksDetailView(props: TasksDetailViewProps) {
  const View = useChunkComponent((chunk) => chunk.TasksDetailView, DetailLoadFailed);
  return (
    <Suspense fallback={null}>
      <View {...props} />
    </Suspense>
  );
}

/** `TasksThreadSection` (the task's comments) from the same chunk as the detail pane. */
export function LazyTasksThreadSection(props: TasksThreadSectionProps) {
  const Section = useChunkComponent((chunk) => chunk.TasksThreadSection, NothingWhenFailed);
  return (
    <Suspense fallback={null}>
      <Section {...props} />
    </Suspense>
  );
}
