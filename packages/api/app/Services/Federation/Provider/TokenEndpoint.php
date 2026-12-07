<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationAuthCode;
use App\Models\FederationGrant;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * `POST /oidc/token`: authorization_code and refresh_token grants.
 *
 * Client authentication: `none` (metadata clients and public manual clients,
 * with PKCE), `client_secret_basic`, `client_secret_post`. The response carries
 * an id-token and, for `offline_access`, a rotating refresh token. The
 * `access_token` is an opaque placeholder with no endpoint behind it: this
 * workspace has no userinfo endpoint and the id-token carries every claim.
 */
final class TokenEndpoint
{
    public const ACCESS_TTL_SECONDS = 60;

    public function __construct(
        private readonly ProviderClientResolver $clients,
        private readonly AuthorizationCodes $codes,
        private readonly RefreshTokens $refreshTokens,
        private readonly GrantService $grants,
        private readonly IdTokenIssuer $idTokens,
    ) {}

    public function handle(Request $request): JsonResponse
    {
        $viaBasic = false;
        try {
            $form = $request->request->all();
            $client = $this->authenticateClient($request, $form, $viaBasic);
            $grantType = $form['grant_type'] ?? null;
            if ($grantType === 'authorization_code') {
                $body = $this->authorizationCode($client, $form);
            } elseif ($grantType === 'refresh_token') {
                $body = $this->refresh($client, $form);
            } else {
                throw new ProviderException('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.', 400);
            }
        } catch (ProviderException $e) {
            $response = response()->json($e->body(), $e->status);
            if ($e->error === 'invalid_client' && $viaBasic) {
                $response->header('WWW-Authenticate', 'Basic realm="oidc", charset="UTF-8"');
            }

            return $this->noStore($response);
        }

        return $this->noStore(response()->json($body));
    }

    /**
     * @param  array<string, mixed>  $form
     */
    private function authenticateClient(Request $request, array $form, bool &$viaBasic): ProviderClient
    {
        $clientId = self::formString($form, 'client_id');
        $secret = self::formString($form, 'client_secret');
        $header = (string) $request->headers->get('Authorization', '');
        if (preg_match('/^Basic\s+(\S+)$/i', $header, $m) === 1) {
            if ($secret !== null) {
                throw new ProviderException('invalid_request', 'Send the client secret by one method only.', 400);
            }
            $viaBasic = true;
            $decoded = base64_decode($m[1], true);
            if ($decoded === false || ! str_contains($decoded, ':')) {
                throw new ProviderException('invalid_client', 'Client authentication failed.', 401);
            }
            [$basicId, $secret] = explode(':', $decoded, 2);
            $basicId = urldecode($basicId);
            $secret = urldecode($secret);
            if ($clientId !== null && $clientId !== $basicId) {
                throw new ProviderException('invalid_client', 'Client authentication failed.', 401);
            }
            $clientId = $basicId;
        } elseif ($header !== '') {
            throw new ProviderException('invalid_client', 'Client authentication failed.', 401);
        }
        if ($clientId === null || $clientId === '') {
            throw new ProviderException('invalid_client', 'Client authentication failed.', 401);
        }

        $client = $this->clients->resolveForToken($clientId);
        if ($client->secretHash === null) {
            // Public client: PKCE is its proof. A secret sent anyway is a misconfiguration.
            if ($secret !== null && $secret !== '') {
                throw new ProviderException('invalid_client', 'Client authentication failed.', 401);
            }

            return $client;
        }
        if ($secret === null || $secret === '' || ! hash_equals($client->secretHash, hash('sha256', $secret))) {
            throw new ProviderException('invalid_client', 'Client authentication failed.', 401);
        }

        return $client;
    }

    /**
     * @param  array<string, mixed>  $form
     * @return array<string, mixed>
     */
    private function authorizationCode(ProviderClient $client, array $form): array
    {
        $code = self::formString($form, 'code');
        $redirectUri = self::formString($form, 'redirect_uri');
        $verifier = self::formString($form, 'code_verifier');
        if ($code === null || $redirectUri === null || $verifier === null) {
            throw new ProviderException('invalid_request', 'code, redirect_uri and code_verifier are required.', 400);
        }
        $row = $this->codes->redeem($code, $client, $redirectUri, $verifier);
        $grant = FederationGrant::query()->find($row->grant_id);
        if (! $grant instanceof FederationGrant || $grant->revoked_at !== null || ! $this->userIsLive($row->username)) {
            throw new ProviderException('invalid_grant', 'The grant is no longer active.', 400);
        }
        $amr = $this->amrOf($row);
        $this->grants->recordUse($grant, $row->sid, $row->auth_time, $amr);

        $scopes = explode(' ', $row->scope);
        $body = $this->baseBody($row->username, $client, $row->sid, $row->auth_time, $amr, $row->nonce, $row->scope);
        if (in_array('offline_access', $scopes, true)) {
            $body['refresh_token'] = $this->refreshTokens->startChain($grant);
        }

        return $body;
    }

    /**
     * @param  array<string, mixed>  $form
     * @return array<string, mixed>
     */
    private function refresh(ProviderClient $client, array $form): array
    {
        $token = self::formString($form, 'refresh_token');
        if ($token === null) {
            throw new ProviderException('invalid_request', 'refresh_token is required.', 400);
        }
        $result = $this->refreshTokens->rotate($token, $client);
        $grant = $result['grant'];
        if (! $this->userIsLive($grant->username)) {
            // The account is gone or disabled: the chain ends with it.
            $this->grants->revoke($grant);
            throw new ProviderException('invalid_grant', 'The grant is no longer active.', 400);
        }
        $amr = $grant->last_amr === null ? [] : $this->decodeAmr($grant->last_amr);
        $this->grants->recordUse($grant, (string) $grant->last_sid, (int) $grant->last_auth_time, $amr);
        $body = $this->baseBody($grant->username, $client, (string) $grant->last_sid, (int) $grant->last_auth_time, $amr, null, 'openid offline_access');
        $body['refresh_token'] = $result['refresh_token'];

        return $body;
    }

    /**
     * @param  list<string>  $amr
     * @return array<string, mixed>
     */
    private function baseBody(string $username, ProviderClient $client, string $sid, int $authTime, array $amr, ?string $nonce, string $scope): array
    {
        return [
            'access_token' => AuthorizationCodes::randomToken(),
            'token_type' => 'Bearer',
            'expires_in' => self::ACCESS_TTL_SECONDS,
            'id_token' => $this->idTokens->issue($username, $client, $sid, $authTime, $amr, $nonce),
            'scope' => $scope,
        ];
    }

    private function userIsLive(string $username): bool
    {
        $user = User::query()->where('username', $username)->first();

        return $user instanceof User && $user->isEnabled() && $user->getAttribute('origin') !== 'federated';
    }

    /**
     * @return list<string>
     */
    private function amrOf(FederationAuthCode $row): array
    {
        return $row->amr === '' ? [] : explode(' ', $row->amr);
    }

    /**
     * @return list<string>
     */
    private function decodeAmr(string $json): array
    {
        $decoded = json_decode($json, true);

        return is_array($decoded) ? array_values(array_filter($decoded, 'is_string')) : [];
    }

    /**
     * @param  array<string, mixed>  $form
     */
    private static function formString(array $form, string $name): ?string
    {
        $value = $form[$name] ?? null;
        if ($value === null) {
            return null;
        }
        if (! is_string($value) || strlen($value) > 2048) {
            throw new ProviderException('invalid_request', $name.' is invalid.', 400);
        }

        return $value;
    }

    private function noStore(JsonResponse $response): JsonResponse
    {
        return $response->withHeaders(['Cache-Control' => 'no-store', 'Pragma' => 'no-cache']);
    }
}
