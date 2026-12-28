<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

/**
 * One JMAP type of the account-security capability (#3229): a list that
 * belongs to one user only and is built from the store that already holds it
 * (app passwords, refresh-token families, OAuth tokens). Nothing is copied.
 *
 * The state is a digest of the records ({@see AccountSecurityStates}), so a
 * change by any path (a revoke here, a sign-out everywhere, an expiry, a new
 * consent) moves it without a hook in that path.
 */
interface AccountSecurityType
{
    /** The JMAP type name, e.g. "AppPassword". */
    public function name(): string;

    /**
     * Every record of the user, in list order, each with a string `id`.
     *
     * With `$withUsage` false, the properties of {@see volatileProperties()} may be
     * left out: the state is computed without them, and the push read skips
     * the queries behind them.
     *
     * @return list<array<string, mixed>>
     */
    public function records(string $username, bool $withUsage): array;

    /**
     * Properties that do not move the state. Mostly use, not a change by the
     * person: when an app password or a device was last used, an assistant's
     * last calls. They are fresh on every `get`, but if they moved the state,
     * every request with an app password would wake every open settings tab.
     * Also a property that depends on who asks (a device's `current`).
     *
     * @return list<string>
     */
    public function volatileProperties(): array;
}
