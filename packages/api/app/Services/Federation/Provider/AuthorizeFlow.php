<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationGrant;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Response;

/**
 * The authorize step: validate, require a fresh enough web sign-in (second
 * step included, through the existing `/oauth/session` flow), then either
 * issue a code for an existing grant or hand the browser to consent.
 * The consent screen itself is chunk G; the decision is `decide()`.
 */
final class AuthorizeFlow
{
    public const AUTHORIZE_PATH = '/oidc/authorize';

    public const CONSENT_PATH = '/federation/consent';

    public function __construct(
        private readonly AuthorizationRequestValidator $validator,
        private readonly GrantService $grants,
        private readonly AuthorizationCodes $codes,
        private readonly ConsentRequestToken $consent,
        private readonly ProviderClientResolver $clients,
        private readonly ProviderSettings $settings,
    ) {}

    public function start(Request $request): Response
    {
        try {
            $params = $this->validator->validate($request->query->all());
        } catch (ProviderException $e) {
            return $this->errorResponse($e);
        }

        $user = $this->sessionUser($request);
        $record = $user === null ? null : WebSignInRecord::read($request);
        $fresh = $this->isFreshEnough($params, $record);
        if ($user === null || $record === null || ! $fresh) {
            if ($params->prompts === ['none']) {
                return $this->redirectError($params, 'login_required', 'The person is not signed in.');
            }
            if (Auth::guard('web')->check()) {
                Auth::guard('web')->logout();
            }
            WebSignInRecord::clear($request);
            $request->session()->put('url.intended', $this->intendedAfterLogin($request));

            return redirect()->route('login');
        }

        $username = (string) $user->username;
        $grant = $this->grants->findActive($username, $params->client);
        if ($grant === null || ! $this->grants->covers($grant, $params->scopes) || in_array('consent', $params->prompts, true)) {
            if ($params->prompts === ['none']) {
                return $this->redirectError($params, 'consent_required', 'The person has not agreed to sign in here.');
            }
            $token = $this->consent->issue($params, $username, (string) Str::ulid(), $record['auth_time'], $record['amr']);

            return redirect(self::CONSENT_PATH.'?'.http_build_query(['request' => $token]));
        }

        $this->grants->refreshLabels($grant, $params->client);

        return redirect($this->codeRedirect($params, $grant, (string) Str::ulid(), $record['auth_time'], $record['amr']));
    }

    /**
     * @return array{client_name: string, host_origin: string, username: string, scopes: list<string>, offline_access: bool}
     *
     * @throws ProviderException
     */
    public function consentDetails(string $token, string $username): array
    {
        [$params] = $this->readConsent($token, $username);

        return [
            'client_name' => $params->client->name,
            'host_origin' => $params->client->origin,
            'username' => $username,
            'scopes' => $params->scopes,
            'offline_access' => $params->wantsOffline(),
        ];
    }

    /**
     * @return string The URL to send the browser to.
     *
     * @throws ProviderException
     */
    public function decide(string $token, string $username, bool $allow): string
    {
        [$params, $data] = $this->readConsent($token, $username);
        if (! $allow) {
            return $this->errorUrl($params, 'access_denied', 'The person did not agree.');
        }
        $grant = $this->grants->findActive($username, $params->client) ?? $this->grants->create($username, $params->client);
        $this->grants->refreshLabels($grant, $params->client);
        $this->grants->addScopes($grant, $params->scopes);

        return $this->codeRedirect($params, $grant, $data['sid'], $data['auth_time'], $data['amr']);
    }

    /**
     * @return array{0: AuthorizationParams, 1: array{sid: string, auth_time: int, amr: list<string>}}
     *
     * @throws ProviderException
     */
    private function readConsent(string $token, string $username): array
    {
        $data = $this->consent->read($token, $username);
        if ($data === null) {
            throw new ProviderException('invalid_request', 'The consent request is invalid or expired.', 400);
        }
        $clientId = $data['p']['c'] ?? null;
        if (! is_string($clientId)) {
            throw new ProviderException('invalid_request', 'The consent request is invalid.', 400);
        }
        $client = $this->clients->resolveForAuthorize($clientId);
        $params = AuthorizationParams::fromArray($data['p'], $client);
        if ($params === null) {
            throw new ProviderException('invalid_request', 'The consent request is no longer valid.', 400);
        }

        return [$params, ['sid' => $data['sid'], 'auth_time' => $data['auth_time'], 'amr' => $data['amr']]];
    }

    /**
     * @param  list<string>  $amr
     */
    private function codeRedirect(AuthorizationParams $params, FederationGrant $grant, string $sid, int $authTime, array $amr): string
    {
        $code = $this->codes->issue(
            $grant,
            $params->client,
            $params->redirectUri,
            $params->codeChallenge,
            $params->nonce,
            $params->scopes,
            $sid,
            $authTime,
            $amr,
        );

        return $this->withQuery($params->redirectUri, ['code' => $code, 'state' => $params->state, 'iss' => $this->settings->issuer()]);
    }

    private function sessionUser(Request $request): ?User
    {
        $user = Auth::guard('web')->user();
        if (! $user instanceof User || ! $user->isEnabled()) {
            return null;
        }
        // A federated account (chunk C's `users.origin`) never acts as a home.
        if ($user->getAttribute('origin') === 'federated') {
            return null;
        }

        return $user;
    }

    /**
     * @param  array{auth_time: int, amr: list<string>}|null  $record
     */
    private function isFreshEnough(AuthorizationParams $params, ?array $record): bool
    {
        if (in_array('login', $params->prompts, true)) {
            return false;
        }
        if ($params->maxAge === null || $record === null) {
            return true;
        }

        return $params->maxAge > 0 && now()->getTimestamp() - $record['auth_time'] <= $params->maxAge;
    }

    /**
     * The same request, minus the two parameters that a fresh sign-in has just
     * satisfied; they would otherwise send the person around in a loop.
     */
    private function intendedAfterLogin(Request $request): string
    {
        $query = $request->query->all();
        unset($query['max_age']);
        $prompts = array_filter(explode(' ', is_string($query['prompt'] ?? null) ? $query['prompt'] : ''), static fn (string $p): bool => $p !== 'login' && $p !== '');
        if ($prompts === []) {
            unset($query['prompt']);
        } else {
            $query['prompt'] = implode(' ', $prompts);
        }

        return $request->getSchemeAndHttpHost().self::AUTHORIZE_PATH.'?'.http_build_query($query, '', '&', PHP_QUERY_RFC3986);
    }

    private function errorResponse(ProviderException $e): Response
    {
        if ($e->redirectUri !== null) {
            return redirect($this->withQuery($e->redirectUri, [
                'error' => $e->error,
                'error_description' => $e->getMessage(),
                'state' => $e->state,
                'iss' => $this->settings->issuer(),
            ]));
        }

        return self::jsonError($e);
    }

    private function redirectError(AuthorizationParams $params, string $error, string $description): Response
    {
        return redirect($this->errorUrl($params, $error, $description));
    }

    private function errorUrl(AuthorizationParams $params, string $error, string $description): string
    {
        return $this->withQuery($params->redirectUri, [
            'error' => $error,
            'error_description' => $description,
            'state' => $params->state,
            'iss' => $this->settings->issuer(),
        ]);
    }

    public static function jsonError(ProviderException $e): JsonResponse
    {
        return response()->json($e->body(), $e->status)->withHeaders(['Cache-Control' => 'no-store']);
    }

    /**
     * @param  array<string, string|null>  $params
     */
    private function withQuery(string $uri, array $params): string
    {
        $params = array_filter($params, static fn (?string $v): bool => $v !== null);

        return $uri.(str_contains($uri, '?') ? '&' : '?').http_build_query($params, '', '&', PHP_QUERY_RFC3986);
    }
}
