<style>
    /*
     * Standalone OAuth pages (native sign-in, MCP consent). Not the PWA: the look of the
     * login shell, in plain CSS. Mirrors packages/apps/src/consent-page/src/consent-page.css and
     * the suite tokens in foundations/scheme-colors.generated.css; change them together.
     */
    :root {
        color-scheme: light dark;
        --scheme-surface: #ffffff;
        --scheme-sidebar-surface: #f6f7f9;
        --scheme-ink: #16181d;
        --scheme-on-ink: #ffffff;
        --color-warning: #c98a1f;
        --color-we-got-blue: #0045ff;
        --font-sans: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
        --control-height: 2.25rem;
        --control-radius: 0.5rem;
        --muted: color-mix(in oklab, var(--scheme-ink) 72%, transparent);
        --hairline: color-mix(in oklab, var(--scheme-ink) 6%, transparent);
        --card-border: color-mix(in oklab, var(--scheme-ink) 8%, transparent);
    }

    @media (prefers-color-scheme: dark) {
        :root {
            --scheme-surface: #0e1216;
            --scheme-sidebar-surface: #10161b;
            --scheme-ink: #eef1f5;
            --scheme-on-ink: #0e1216;
        }
    }

    * { box-sizing: border-box; }

    html { background: var(--scheme-sidebar-surface); }

    body.consent-page {
        margin: 0;
        min-height: 100dvh;
        display: flex;
        flex-direction: column;
        font-family: var(--font-sans);
        font-size: 0.875rem;
        line-height: 1.5;
        background: var(--scheme-sidebar-surface);
        color: var(--scheme-ink);
    }

    .consent-header { padding: 1rem; }

    .consent-brand {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        height: var(--control-height);
        color: var(--scheme-ink);
    }

    .consent-brand__mark,
    .consent-brand__wordmark { display: block; height: var(--control-height); }
    .consent-brand__mark { width: var(--control-height); background: var(--scheme-surface); border-radius: calc(100% / 6); overflow: hidden; }
    .consent-brand svg { display: block; height: 100%; width: auto; }

    .consent-body {
        flex: 1;
        display: flex;
        justify-content: center;
        padding: 0.25rem 1rem 3rem;
    }

    .consent-column { width: 100%; max-width: 28rem; }
    .consent-column--wide { max-width: 36rem; }

    .consent-card {
        padding: 1.25rem;
        border: 1px solid var(--card-border);
        border-radius: var(--control-radius);
        background: var(--scheme-surface);
    }

    @media (min-width: 768px) {
        .consent-body { padding: 2.5rem 1.5rem 3rem; }
        .consent-card { padding: 1.5rem; }
    }

    .consent-header-block { position: relative; margin-bottom: 1rem; }

    h1.consent-title {
        margin: 0 0 0.25rem;
        font-size: 1.25rem;
        font-weight: 600;
        line-height: 1.375;
        color: var(--scheme-ink);
    }

    .consent-avatar + h1.consent-title { padding-right: 3rem; }

    .consent-lead { margin: 0; color: var(--muted); }
    .consent-origin { font-weight: 500; color: var(--scheme-ink); overflow-wrap: anywhere; }

    .consent-avatar {
        position: absolute;
        top: 0;
        right: 0;
        width: var(--control-height);
        height: var(--control-height);
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 9999px;
        font-size: 0.6875rem;
        font-weight: 500;
        background: color-mix(in oklab, var(--scheme-ink) 12%, transparent);
        color: var(--scheme-ink);
    }

    /* The inline label rows (`FieldLabelRow layout="inline"`): caption start, value end. */
    .consent-rows {
        margin: 0 0 1rem;
        border-block: 1px solid var(--hairline);
    }

    .consent-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
        align-items: center;
        gap: 0 1rem;
        padding: 1rem 0;
        margin: 0;
    }

    .consent-row + .consent-row { border-top: 1px solid var(--hairline); }
    .consent-row dt { font-weight: 500; }
    .consent-row dd { margin: 0; text-align: right; overflow-wrap: anywhere; }

    @media (max-width: 480px) {
        .consent-row { grid-template-columns: minmax(0, 1fr); gap: 0.125rem; }
        .consent-row dd { text-align: left; }
    }

    .consent-notice {
        display: flex;
        gap: 0.5rem;
        align-items: flex-start;
        padding: 1rem;
        margin: 0;
        border: 1px solid color-mix(in oklab, var(--color-warning) 35%, transparent);
        border-radius: var(--control-radius);
        background: color-mix(in oklab, var(--color-warning) 14%, transparent);
        color: var(--scheme-ink);
    }

    .consent-notice__icon { flex: none; width: 1rem; height: 1rem; margin-top: 0.125rem; color: var(--color-warning); }
    .consent-notice__text { min-width: 0; overflow-wrap: anywhere; }
    .consent-notice__title { display: block; font-weight: 500; }
    .consent-notice__message { display: block; font-size: 0.75rem; color: var(--muted); }

    .consent-problem { margin: 0; color: var(--muted); overflow-wrap: anywhere; }

    .consent-actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }

    .consent-btn {
        flex: 1;
        min-height: var(--control-height);
        padding: 0 0.75rem;
        border: 0;
        border-radius: var(--control-radius);
        font: inherit;
        font-weight: 500;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color 150ms ease;
    }

    .consent-btn:focus-visible,
    .consent-link:focus-visible {
        outline: none;
        box-shadow: 0 0 0 1px color-mix(in oklab, var(--scheme-ink) 50%, transparent);
    }

    .consent-btn--primary { background: var(--scheme-ink); color: var(--scheme-on-ink); }
    .consent-btn--primary:hover { opacity: 0.9; }
    .consent-btn--outline { background: transparent; color: var(--scheme-ink); }
    .consent-btn--outline:hover { background: color-mix(in oklab, var(--scheme-ink) 8%, transparent); }
    .consent-btn[aria-disabled="true"] { opacity: 0.5; pointer-events: none; }

    .consent-aside { margin: 1rem 0 0; text-align: center; }

    .consent-link {
        color: color-mix(in oklab, var(--scheme-ink) 68%, transparent);
        font-weight: 500;
        text-decoration: underline;
        text-underline-offset: 2px;
        border-radius: 0.125rem;
    }

    .consent-link:hover { color: var(--scheme-ink); }

    /* The permission list of the MCP page, inside the card. */
    .consent-permissions-title { margin: 0 0 0.25rem; font-size: 1rem; font-weight: 600; line-height: 1.375; }
    .consent-permissions-hint { margin: 0; color: var(--muted); }
    .consent-notice--spaced { margin-top: 0.75rem; }

    .consent-scope-groups { display: flex; flex-direction: column; margin-top: 1.25rem; }
    .consent-scope-group { min-width: 0; margin: 0; padding: 0; border: 0; }
    .consent-scope-group + .consent-scope-group { margin-top: 1.25rem; padding-top: 1.25rem; border-top: 1px solid var(--hairline); }

    .consent-scope-group__heading {
        display: flex;
        align-items: center;
        gap: 0.625rem;
        margin: 0 0 0.25rem;
        font-size: 1rem;
        font-weight: 600;
        line-height: 1.25;
    }

    .consent-app-icon { width: 1.75rem; height: 1.75rem; flex: none; border-radius: 0.375rem; object-fit: cover; }

    .consent-scope {
        display: flex;
        gap: 1rem;
        align-items: center;
        justify-content: space-between;
        min-height: 2.5rem;
        padding: 0.5rem 0;
    }

    .consent-scope__desc { flex: 1; min-width: 0; cursor: default; }

    .consent-switch { position: relative; flex: none; width: 2.75rem; height: 1.5rem; }

    .consent-switch input {
        position: absolute;
        inset: 0;
        z-index: 1;
        width: 100%;
        height: 100%;
        margin: 0;
        opacity: 0;
        cursor: pointer;
    }

    .consent-switch__track {
        display: block;
        width: 100%;
        height: 100%;
        border-radius: 9999px;
        background: color-mix(in oklab, var(--scheme-ink) 18%, var(--scheme-surface));
        pointer-events: none;
        transition: background-color 150ms ease;
    }

    .consent-switch__track::after {
        content: "";
        position: absolute;
        top: 0.125rem;
        left: 0.125rem;
        width: 1.25rem;
        height: 1.25rem;
        border-radius: 9999px;
        background: var(--scheme-surface);
        box-shadow: 0 1px 2px color-mix(in oklab, var(--scheme-ink) 22%, transparent);
        transition: transform 150ms ease;
    }

    .consent-switch input:checked + .consent-switch__track { background: var(--color-we-got-blue); }
    .consent-switch input:checked + .consent-switch__track::after { transform: translateX(1.25rem); }
    .consent-switch input:focus-visible + .consent-switch__track { outline: 2px solid var(--color-we-got-blue); outline-offset: 2px; }

    @media (prefers-reduced-motion: reduce) {
        .consent-btn, .consent-switch__track, .consent-switch__track::after { transition: none; }
    }
</style>
