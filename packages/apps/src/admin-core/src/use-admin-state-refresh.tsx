import { mutationErrorMessage } from "@/admin-core/src/admin-mutation-feedback";
import type { AdminMutationSliceArgs } from "@/admin-core/src/admin-mutation-slice";
import { useLivePull } from "@/lib/live/use-live-pull";

export function useAdminStateRefresh({
  operations,
  shell,
  showSuccess,
  showError,
}: AdminMutationSliceArgs<"applyAdminData">) {
  const { applyAdminData } = shell;

  const refresh = async () => {
    try {
      const next = await operations?.refreshState();
      if (!next) return;
      applyAdminData(next);
      showSuccess("Admin state refreshed");
    } catch (error) {
      showError(mutationErrorMessage(error, "Could not refresh admin state"));
    }
  };

  // Another admin tab (or the CLI) changed users or Teams: re-read the lists, quietly.
  const refreshDirectory = operations?.refreshDirectory;
  useLivePull(
    "AdminDirectory",
    async () => {
      if (!refreshDirectory) return;
      applyAdminData(await refreshDirectory());
    },
    { enabled: refreshDirectory !== undefined },
  );

  return { refresh };
}
