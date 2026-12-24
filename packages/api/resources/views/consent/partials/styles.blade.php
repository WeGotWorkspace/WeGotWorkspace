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
        --color-we-got-blue: #0045ff;
        --font-sans: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
        --control-height: 2.25rem;
        --control-radius: 0.5rem;
        --muted: color-mix(in oklab, var(--scheme-ink) 72%, transparent);
        --hairline: color-mix(in oklab, var(--scheme-ink) 6%, transparent);
        --card-border: color-mix(in oklab, var(--scheme-ink) 8%, transparent);
        --hairline-strong: color-mix(in oklab, var(--scheme-ink) 8%, transparent);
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
        margin: 0 0 0.5rem;
        font-family: "We Got Serif", serif;
        font-size: 2.25rem;
        font-weight: 400;
        line-height: 1.15;
        letter-spacing: -0.025em;
        text-wrap: balance;
        color: var(--scheme-ink);
    }

    .consent-lead { margin: 0; color: var(--muted); }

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

    /* The MCP page: who asks, who is signed in, one quiet row per app. */
    .consent-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        margin-bottom: 1.5rem;
        font-weight: 500;
    }

    .consent-client { display: inline-flex; min-width: 0; align-items: center; gap: 0.5rem; overflow-wrap: anywhere; }

    .consent-client__mark {
        display: inline-flex;
        width: 1.75rem;
        height: 1.75rem;
        flex: none;
        align-items: center;
        justify-content: center;
        border: 1px solid var(--hairline-strong);
        border-radius: 9999px;
    }

    .consent-client__mark svg { width: 0.875rem; height: 0.875rem; }

    .consent-chip {
        display: inline-flex;
        min-width: 0;
        align-items: center;
        gap: 0.5rem;
        padding: 0.125rem 0.75rem 0.125rem 0.125rem;
        border: 1px solid var(--hairline-strong);
        border-radius: 9999px;
        font-weight: 400;
        color: color-mix(in oklab, var(--scheme-ink) 62%, transparent);
    }

    .consent-chip__avatar {
        display: inline-flex;
        width: 1.5rem;
        height: 1.5rem;
        flex: none;
        align-items: center;
        justify-content: center;
        border-radius: 9999px;
        font-size: 0.625rem;
        font-weight: 500;
        background: color-mix(in oklab, var(--scheme-ink) 12%, transparent);
        color: var(--scheme-ink);
    }

    .consent-access { border-block: 1px solid var(--hairline-strong); margin-bottom: 0; }
    .consent-access__head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.75rem 0; }
    .consent-access__title { color: color-mix(in oklab, var(--scheme-ink) 60%, transparent); }

    .consent-access__row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        padding: 0.5rem 0;
        border-top: 1px solid var(--hairline);
    }

    .consent-access__name { display: inline-flex; align-items: center; gap: 0.75rem; font-weight: 500; }
    .consent-app-icon { width: 1.5rem; height: 1.5rem; flex: none; border-radius: 0.375rem; object-fit: cover; }

    /* The fields that carry the scopes: present for the post, never shown. */
    .consent-access__scope { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }

    .consent-access__static { color: var(--scheme-ink); font-weight: 500; }

    /* The ghost dropdown: value and chevron, no chrome, a wash on hover. */
    .consent-select {
        appearance: none;
        margin: 0 -0.625rem 0 0;
        padding: 0.25rem 1.625rem 0.25rem 0.625rem;
        border: 0;
        border-radius: var(--control-radius);
        background-color: transparent;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
        background-repeat: no-repeat;
        background-position: right 0.5rem center;
        background-size: 0.875rem;
        color: var(--scheme-ink);
        font: inherit;
        font-weight: 500;
        text-align: right;
        cursor: pointer;
    }

    .consent-select:hover { background-color: color-mix(in oklab, var(--scheme-ink) 6%, transparent); }
    .consent-select:focus-visible { outline: none; box-shadow: 0 0 0 1px color-mix(in oklab, var(--scheme-ink) 50%, transparent); }
    .consent-select option { color: #16181d; background: #ffffff; }

    @media (prefers-reduced-motion: reduce) {
        .consent-btn, .consent-select { transition: none; }
    }
</style>
