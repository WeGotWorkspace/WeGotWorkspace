import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import type { NameBoxOption } from "./name-box-suggest";

/**
 * Spike 8: the name box doubles as "Go to" (Ctrl+G, F6). It shows the selection and, while
 * focused, takes a reference such as `prijs3` or `aantal1:prijs4`. Enter goes, Escape returns.
 * While typing it suggests cells, columns and other sheets (the grid's own listbox look):
 * Arrow keys move, Enter or Tab take the highlighted one, Escape closes the list first.
 */
export function NameBox({
  inputRef,
  value,
  onGo,
  onLeave,
  suggest,
  onPick,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onGo: (text: string) => void;
  onLeave: () => void;
  suggest?: (query: string) => NameBoxOption[];
  onPick?: (option: NameBoxOption) => void;
}) {
  const listId = useId();
  const [draft, setDraft] = useState<string | null>(null);
  // Only typing opens the list: focusing the box (it shows the current cell) must not.
  const [typed, setTyped] = useState(false);
  const [closed, setClosed] = useState(false);
  const [index, setIndex] = useState(0);
  const options = useMemo(
    () => (typed && draft !== null && suggest ? suggest(draft) : []),
    [typed, draft, suggest],
  );
  const open = options.length > 0 && !closed;
  const active = Math.min(index, options.length - 1);
  const reset = () => {
    setDraft(null);
    setTyped(false);
    setClosed(false);
    setIndex(0);
  };
  const pick = (option: NameBoxOption) => {
    reset();
    if (onPick) onPick(option);
    else if (option.target) onGo(option.target);
  };
  return (
    <span className="sx-namebox-field">
      <input
        ref={inputRef}
        className="sx-namebox"
        data-testid="namebox"
        role="combobox"
        aria-label="Name box. Type a cell to go to"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        value={draft ?? value}
        onFocus={() => setDraft(value)}
        onBlur={reset}
        onChange={(e) => {
          setDraft(e.target.value);
          setTyped(true);
          setClosed(false);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : options.length - 1;
            setIndex((active + step) % options.length);
          } else if (open && (e.key === "Enter" || e.key === "Tab") && options[active]) {
            e.preventDefault();
            pick(options[active]);
          } else if (e.key === "Enter") {
            e.preventDefault();
            const text = draft ?? value;
            reset();
            onGo(text);
          } else if (open && e.key === "Escape") {
            // The first Escape closes the list; the next one returns to the grid.
            e.preventDefault();
            e.stopPropagation();
            setClosed(true);
          } else if (e.key === "Escape" || e.key === "F6") {
            e.preventDefault();
            reset();
            onLeave();
          }
        }}
      />
      {open ? (
        <div
          className="sx-popover sx-namebox-list"
          role="listbox"
          id={listId}
          aria-label="Go to"
          data-testid="namebox-suggestions"
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((option, i) => (
            <div
              key={option.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className="sx-option"
              onClick={() => pick(option)}
            >
              <span className="sx-option-kind">
                {option.kind === "sheet" ? "sheet" : option.kind === "column" ? "col" : "cell"}
              </span>
              <span className="sx-option-label">{option.label}</span>
              {option.detail ? <span className="sx-option-detail">{option.detail}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </span>
  );
}

/** Keyboard route for column resize (the drag handle is pointer-only). Save/Cancel: it edits the document. */
export function WidthDialog({
  title,
  initial,
  onSave,
  onCancel,
}: {
  title: string;
  initial: number;
  onSave: (width: number) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState(String(initial));
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const n = Number(value);
  const valid = Number.isFinite(n) && n >= 24 && n <= 1000;
  return (
    <div
      className="sx-dialog-backdrop"
      onPointerDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <div
        className="sx-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        data-testid="width-dialog"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Tab") {
            // Keep focus inside the dialog.
            const els = [
              ...e.currentTarget.querySelectorAll<HTMLElement>("input, button:not([disabled])"),
            ];
            const at = els.indexOf(document.activeElement as HTMLElement);
            const next = els[(at + (e.shiftKey ? els.length - 1 : 1)) % els.length];
            e.preventDefault();
            next?.focus();
          }
        }}
      >
        <h2 id={`${id}-t`} className="sx-dialog-title">
          {title}
        </h2>
        <label className="sx-dialog-row">
          <span>Width in pixels</span>
          <input
            ref={ref}
            type="number"
            min={24}
            max={1000}
            value={value}
            aria-invalid={!valid}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && valid) {
                e.preventDefault();
                onSave(n);
              }
            }}
          />
        </label>
        <div className="sx-dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" disabled={!valid} onClick={() => onSave(n)}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
