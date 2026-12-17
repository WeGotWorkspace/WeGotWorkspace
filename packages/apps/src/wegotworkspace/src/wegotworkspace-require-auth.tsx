import { useEffect, type ComponentType, type ReactNode } from "react";
import { useNavigate, useRouterState, type RouteComponent } from "@tanstack/react-router";
import {
  wgwEnsureSession,
  wgwHasAuthenticatedSession,
  wgwLiveApiEnabled,
  wgwSessionAvailable,
} from "@/lib/api/wgw/http";
import { isWgwAuthRoutePathname, sanitizeWgwReturnPath } from "@/lib/api/wgw/route-guard";
import {
  EXTERNAL_HOME_PATH,
  externalAccountMayOpen,
  isCollaboratorOnlyPath,
} from "@/lib/api/wgw/external-account";
import { useProjectCollaborator } from "@/lib/projects/use-project-collaborator";

type WeGotWorkspaceRequireAuthProps = {
  children: ReactNode;
};

function WeGotWorkspaceRequireAuth({ children }: WeGotWorkspaceRequireAuthProps) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const searchStr = useRouterState({ select: (state) => state.location.searchStr });
  const hash = useRouterState({ select: (state) => state.location.hash });

  useEffect(() => {
    if (!wgwLiveApiEnabled()) return;
    if (wgwHasAuthenticatedSession()) return;
    // No public-route exemption: a component wrapped in this guard needs a member
    // session wherever it mounts. Public Meet landings (guest lobby, invite
    // refusal) never mount the wrapped workspace, but bare `/meet` does, and a
    // signed-out PWA launch there must reach /login, not a bootstrap error.
    if (isWgwAuthRoutePathname(pathname)) return;

    let cancelled = false;

    void (async () => {
      if (wgwSessionAvailable()) {
        try {
          await wgwEnsureSession();
        } catch {
          // Ensure failed — fall through to re-check / redirect.
        }
        if (cancelled) return;
        if (wgwHasAuthenticatedSession()) return;
      }

      if (cancelled) return;
      const returnPath = sanitizeWgwReturnPath(`${pathname}${searchStr}${hash}`);
      void navigate({
        to: "/login",
        search: { return: returnPath },
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [hash, navigate, pathname, searchStr]);

  // Someone from outside has Drive, Docs, Sheets and Meet; a Project collaborator also the
  // Project's apps. Any other page goes to Drive, once the Projects say which they are.
  const { external, collaborator, pending } = useProjectCollaborator();
  const waiting = external && pending && isCollaboratorOnlyPath(pathname);
  const outsideTheirApps = external && !waiting && !externalAccountMayOpen(pathname, collaborator);
  useEffect(() => {
    if (outsideTheirApps) void navigate({ to: EXTERNAL_HOME_PATH, replace: true });
  }, [navigate, outsideTheirApps]);

  return outsideTheirApps || waiting ? null : children;
}

export function withWeGotWorkspaceAuth<Props extends object>(
  Component: ComponentType<Props>,
): RouteComponent {
  function AuthenticatedRoute(props: Props) {
    return (
      <WeGotWorkspaceRequireAuth>
        <Component {...props} />
      </WeGotWorkspaceRequireAuth>
    );
  }
  AuthenticatedRoute.displayName = `WithWeGotWorkspaceAuth(${Component.displayName ?? Component.name ?? "Route"})`;
  // Keep a lazy route's `preload` so the router loads its chunk before render.
  const preload = (Component as { preload?: () => Promise<void> }).preload;
  return Object.assign(AuthenticatedRoute, preload ? { preload } : {}) as unknown as RouteComponent;
}
