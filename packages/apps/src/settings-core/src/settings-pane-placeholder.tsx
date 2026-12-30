import "./settings-pane-placeholder.css";

/**
 * Holds a pane's place while its code loads (#3272): the size of a pane card, so the
 * dialog does not jump. The bars only fade in when the load is slow, so a cached chunk
 * swaps in without a flash.
 */
export function SettingsPanePlaceholder() {
  return (
    <div className="settings-pane-placeholder" role="status" aria-busy="true">
      <span className="sr-only">Loading settings…</span>
      <span className="settings-pane-placeholder__bar settings-pane-placeholder__bar--title" />
      <span className="settings-pane-placeholder__bar" />
      <span className="settings-pane-placeholder__bar settings-pane-placeholder__bar--short" />
      <span className="settings-pane-placeholder__bar" />
    </div>
  );
}
