/**
 * Opens a new tab now, inside the click (so a pop-up blocker lets it through), and points it
 * at `href` once that is known. Without a tab (blocked anyway) this tab goes there. A failed
 * `href` closes the tab and rejects.
 */
export async function openTabAt(href: () => Promise<string>): Promise<void> {
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  try {
    const target = await href();
    if (tab) tab.location.href = target;
    else window.location.assign(target);
  } catch (error) {
    tab?.close();
    throw error;
  }
}
