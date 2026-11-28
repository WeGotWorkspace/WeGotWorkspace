import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/button/src/button";
import { CollectionState } from "@/collection-state/src/collection-state";
import { docsLabels } from "@/docs-core/src/docs-labels";
import type { FileAppRoute } from "@/lib/files/docs-route-search";
import type { DocsRouteDocument } from "@/docs-core/src/use-docs-route-document";
import "@/docs-core/src/docs-route-status.css";

type DocsRouteStatusProps = {
  document: Extract<DocsRouteDocument, { status: "resolving" | "not-found" }>;
  onRetry: () => void;
  /** The app home "Back" opens. Default Docs. */
  route?: FileAppRoute;
  labels?: Pick<
    typeof docsLabels,
    | "documentOpening"
    | "documentNotFoundTitle"
    | "documentNotFoundOffline"
    | "documentNotFoundDescription"
    | "documentNotFoundRetry"
    | "documentNotFoundBack"
  >;
};

/** `/docs?id=` before the Doc opens: resolving, or an id that leads nowhere (#1751). */
export function DocsRouteStatus({
  document,
  onRetry,
  route = "/docs",
  labels = docsLabels,
}: DocsRouteStatusProps) {
  const navigate = useNavigate();

  if (document.status === "resolving") {
    return (
      <div className="docs-route-status docs-route-status--loading">
        <CollectionState variant="loading">{labels.documentOpening}</CollectionState>
      </div>
    );
  }

  return (
    <div className="docs-route-status" role="alert">
      <p className="docs-route-status__title">{labels.documentNotFoundTitle}</p>
      <p className="docs-route-status__description">
        {document.offline ? labels.documentNotFoundOffline : labels.documentNotFoundDescription}
      </p>
      <div className="docs-route-status__actions">
        <Button variant="outline" label={labels.documentNotFoundRetry} onClick={onRetry} />
        <Button
          variant="primary"
          label={labels.documentNotFoundBack}
          onClick={() => void navigate({ to: route, search: {} })}
        />
      </div>
    </div>
  );
}
