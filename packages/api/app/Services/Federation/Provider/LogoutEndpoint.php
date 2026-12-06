<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * RP-initiated logout (`end_session_endpoint`). It ends the home web session
 * only: it does not revoke the grant and sends no logout notice to anyone.
 * A signed `id_token_hint` of this workspace is required, so a page cannot log
 * a person out by a bare cross-site request; the redirect target must be one
 * the client registered, byte for byte.
 */
final class LogoutEndpoint
{
    public function __construct(
        private readonly IdTokenIssuer $idTokens,
        private readonly ProviderClientResolver $clients,
    ) {}

    public function handle(Request $request): Response
    {
        $input = array_merge($request->query->all(), $request->request->all());
        try {
            $hint = AuthorizationRequestValidator::single($input, 'id_token_hint', 16384);
            $claims = $hint === null ? null : $this->idTokens->readOwn($hint);
            if ($claims === null || $claims['aud'] === []) {
                throw new ProviderException('invalid_request', 'A valid id_token_hint is required.', 400);
            }
            $current = Auth::guard('web')->user();
            if ($current instanceof User && $claims['preferred_username'] !== $current->username) {
                throw new ProviderException('invalid_request', 'The id_token_hint is for another person.', 400);
            }
            $clientId = $claims['aud'][0];
            $given = AuthorizationRequestValidator::single($input, 'client_id', 768);
            if ($given !== null && $given !== $clientId) {
                throw new ProviderException('invalid_request', 'client_id does not match the id_token_hint.', 400);
            }
            $client = $this->clients->resolveForToken($clientId);
            $target = AuthorizationRequestValidator::single($input, 'post_logout_redirect_uri', 2048);
            if ($target !== null && ! in_array($target, $client->postLogoutRedirectUris, true)) {
                throw new ProviderException('invalid_request', 'post_logout_redirect_uri is not registered for this client.', 400);
            }
            $state = AuthorizationRequestValidator::single($input, 'state', 512);
        } catch (ProviderException $e) {
            return AuthorizeFlow::jsonError($e);
        }

        if (Auth::guard('web')->check()) {
            Auth::guard('web')->logout();
        }
        WebSignInRecord::clear($request);
        $request->session()->invalidate();
        $request->session()->regenerateToken();

        if ($target === null) {
            return response()->json(['status' => 'signed_out']);
        }
        $query = $state === null ? '' : (str_contains($target, '?') ? '&' : '?').http_build_query(['state' => $state], '', '&', PHP_QUERY_RFC3986);

        return redirect($target.$query);
    }
}
