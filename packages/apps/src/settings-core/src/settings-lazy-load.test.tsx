import { act, cleanup, render, screen } from "@testing-library/react";
import { Component, Suspense, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settingsLazyPane } from "@/settings-core/src/settings-lazy-load";

function Hello({ name }: { name: string }) {
  return <p>Hello {name}</p>;
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p>Failed</p> : this.props.children;
  }
}

function renderPane(Pane: ReturnType<typeof settingsLazyPane<{ name: string }>>) {
  return render(
    <Boundary>
      <Suspense fallback={<p>Loading</p>}>
        <Pane name="Ada" />
      </Suspense>
    </Boundary>,
  );
}

afterEach(cleanup);

describe("settingsLazyPane", () => {
  it("renders at once, without its fallback, once preloaded", async () => {
    const load = vi.fn(() => Promise.resolve(Hello));
    const Pane = settingsLazyPane(load);
    await Pane.preload();
    renderPane(Pane);
    expect(screen.getByText("Hello Ada")).toBeTruthy();
    expect(screen.queryByText("Loading")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("suspends until its code loads when nothing preloaded it", async () => {
    let resolve: (component: typeof Hello) => void = () => undefined;
    const Pane = settingsLazyPane(() => new Promise<typeof Hello>((done) => (resolve = done)));
    // An awaited act, so React's retry after the load runs inside it.
    await act(async () => {
      renderPane(Pane);
    });
    expect(screen.getByText("Loading")).toBeTruthy();
    // React holds a Suspense reveal until 300 ms after its fallback showed.
    await act(async () => {
      resolve(Hello);
      await new Promise((done) => setTimeout(done, 400));
    });
    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("loads once however often it is preloaded", async () => {
    const load = vi.fn(() => Promise.resolve(Hello));
    const Pane = settingsLazyPane(load);
    await Promise.all([Pane.preload(), Pane.preload()]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("renders the onError component when its chunk fails", async () => {
    const Pane = settingsLazyPane<{ name: string }>(
      () => Promise.reject(new Error("chunk gone")),
      () => <p>Left out</p>,
    );
    await Pane.preload();
    renderPane(Pane);
    expect(screen.getByText("Left out")).toBeTruthy();
  });

  it("without onError, a failed load reaches the error boundary and the next preload tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const load = vi
      .fn<() => Promise<typeof Hello>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(Hello);
    const Pane = settingsLazyPane(load);
    await expect(Pane.preload()).rejects.toThrow("offline");
    await Pane.preload();
    renderPane(Pane);
    expect(screen.getByText("Hello Ada")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });
});
