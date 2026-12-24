<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * What a feature plugs into the relying-party layer. The layer runs the
 * protocol (state, PKCE, redirect URI, token exchange, id-token checks) and
 * hands over verified claims. The handler decides what they mean: which
 * account, which session, which page. The layer never maps a claim to an
 * account and never issues a token of its own.
 *
 * Register an instance with {@see OidcPurposeRegistry::register()} in a
 * service provider's `boot()`. The `purpose()` string is stored in the flow,
 * so the generic callback route can find the handler again.
 */
interface OidcPurposeHandler
{
    /** Short stable name, at most 32 characters, for example `federation` or `sso`. */
    public function purpose(): string;

    /**
     * The client secret for `client_secret_basic` and `client_secret_post`
     * at the moment the code is redeemed; null for a public client. Secrets
     * are never stored in the flow.
     */
    public function clientSecret(OidcFlowContext $flow): ?string;

    /**
     * A sign-in passed every check. Return the browser's response, for
     * example a redirect after issuing the host's own session.
     */
    public function complete(OidcVerifiedSignIn $signIn, Request $request): Response;

    /**
     * Something failed. `$flow` is null when no flow could be found (no
     * cookie, unknown, expired or used). Answer every reason alike for the
     * person: the reason is for logs only and must not reach the page.
     */
    public function fail(string $reason, ?OidcFlowContext $flow, Request $request): Response;
}
