import { act, fireEvent, screen } from "@testing-library/react";
import { shareLabels } from "@/share-ui/share-labels";

/** The ⋮ trigger of the share row about `name`. */
export function rowMenuTrigger(name: string): HTMLButtonElement {
  return screen.getByRole("button", { name: shareLabels.moreOptions(name) }) as HTMLButtonElement;
}

/** Open the ⋮ menu of the row about `name` (Radix opens it from the keyboard in jsdom). */
export async function openRowMenu(name: string): Promise<void> {
  const trigger = rowMenuTrigger(name);
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
}

/** Open the row's menu and return the item labelled `label`. */
export async function rowMenuItem(name: string, label: string): Promise<HTMLElement> {
  await openRowMenu(name);
  return screen.getByRole("menuitem", { name: label });
}

/** Open the row's menu and choose `label`. */
export async function chooseRowMenuItem(name: string, label: string): Promise<void> {
  const item = await rowMenuItem(name, label);
  await act(async () => {
    fireEvent.click(item);
  });
}
