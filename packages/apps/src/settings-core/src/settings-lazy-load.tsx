import { use, type ComponentType } from "react";

/** A component whose code loads on first use, with `preload` to start that load early. */
export type SettingsLazyPane<P extends object> = ComponentType<P> & {
  /** Starts the load; resolves once the component renders without suspending. */
  preload: () => Promise<void>;
};

/**
 * Like `React.lazy`, but a pane whose chunk is already in renders at once instead of
 * suspending one more time (#3272). React holds a Suspense reveal until 300 ms after its
 * fallback showed, so a cached pane would otherwise still take that long to appear.
 * With `onError`, a chunk that fails to load renders that component instead; without it,
 * the error goes to the nearest error boundary and the next render tries again.
 */
export function settingsLazyPane<P extends object>(
  load: () => Promise<ComponentType<P>>,
  onError?: ComponentType<P>,
): SettingsLazyPane<P> {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<void> | undefined;
  const preload = () => {
    loading ??= load().then(
      (component) => {
        loaded = component;
      },
      (error: unknown) => {
        if (onError) {
          loaded = onError;
          return;
        }
        loading = undefined;
        throw error;
      },
    );
    return loading;
  };
  function SettingsLazyPaneComponent(props: P) {
    if (!loaded) use(preload());
    const Pane = loaded as ComponentType<P>;
    return <Pane {...props} />;
  }
  return Object.assign(SettingsLazyPaneComponent, { preload });
}
