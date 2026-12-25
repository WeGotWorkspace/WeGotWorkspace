# Storybook a11y testing

Addon: `@storybook/addon-a11y` (axe-core).

## Configuration

`.storybook/preview.ts`:

```ts
a11y: {
  test: "todo", // violations shown in UI only
},
```

| Value | Behavior |
|-------|----------|
| `todo` | Show violations in Storybook UI (current default) |
| `error` | Fail CI / test run on violations |
| `off` | Skip checks |

## When developing stories

1. Open the **Accessibility** panel for each new/changed story.
2. Fix violations using [accessibility](../accessibility/SKILL.md) rules.
3. Prefer semantic HTML + labels before adding `aria-*`.

## WCAG depth

Perceivable, operable, understandable, robust criteria: [accessibility/wcag.md](../accessibility/wcag.md).

## CI escalation

**Gated in CI:** the Storybook Vitest step and `pnpm test:apps-done-gate` set `STORYBOOK_A11Y_GATE=1` (see `packages/apps/vitest.config.ts` `define`), switching `.storybook/preview.ts` a11y `test` to **`error`** for `vitest-ci` stories. That run plays every story; the `beforeEach` in `preview.ts` turns axe off for stories without `vitest-ci`, so tagging a story `vitest-ci` is what puts it under the gate. Local Storybook dev stays on `todo`. New `vitest-ci` stories must be violation-free before merge.

## Limits

Storybook a11y does not replace keyboard testing in the real app shell or API error-message accessibility.
