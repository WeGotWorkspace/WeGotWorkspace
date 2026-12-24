<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

/**
 * Standard parameters only. `response_type` is fixed to `code`, PKCE S256 is
 * required, the redirect URI must equal a registered one byte for byte. No
 * `request`, `request_uri`, `claims`, `registration` or implicit/hybrid flow.
 *
 * Errors before the client and redirect URI are known never redirect.
 */
final class AuthorizationRequestValidator
{
    public const SUPPORTED_SCOPES = ['openid', 'profile', 'offline_access'];

    public function __construct(private readonly ProviderClientResolver $clients) {}

    /**
     * @param  array<string, mixed>  $query
     *
     * @throws ProviderException
     */
    public function validate(array $query): AuthorizationParams
    {
        $clientId = self::single($query, 'client_id', 768);
        $redirectUri = self::single($query, 'redirect_uri', 2048);
        if ($clientId === null || $clientId === '') {
            throw new ProviderException('invalid_request', 'client_id is required.', 400);
        }
        if ($redirectUri === null || $redirectUri === '') {
            throw new ProviderException('invalid_request', 'redirect_uri is required.', 400);
        }
        $client = $this->clients->resolveForAuthorize($clientId);
        if (! $client->hasRedirectUri($redirectUri)) {
            throw new ProviderException('invalid_request', 'redirect_uri is not registered for this client.', 400);
        }

        // From here the redirect URI is trusted: errors go back to the client.
        try {
            return $this->rest($query, $client, $redirectUri);
        } catch (ProviderException $e) {
            $state = $query['state'] ?? null;
            throw $e->withRedirect($redirectUri, is_string($state) && strlen($state) <= 512 ? $state : null);
        }
    }

    /**
     * @param  array<string, mixed>  $query
     */
    private function rest(array $query, ProviderClient $client, string $redirectUri): AuthorizationParams
    {
        foreach (['request', 'request_uri', 'registration'] as $unsupported) {
            if (array_key_exists($unsupported, $query)) {
                throw new ProviderException($unsupported === 'request' ? 'request_not_supported' : ($unsupported === 'request_uri' ? 'request_uri_not_supported' : 'registration_not_supported'), 'This parameter is not supported.', 400);
            }
        }
        if (self::single($query, 'response_type', 32) !== 'code') {
            throw new ProviderException('unsupported_response_type', 'Only response_type=code is supported.', 400);
        }
        $mode = self::single($query, 'response_mode', 16);
        if ($mode !== null && $mode !== 'query') {
            throw new ProviderException('invalid_request', 'Only response_mode=query is supported.', 400);
        }
        $challenge = self::single($query, 'code_challenge', 64);
        if ($challenge === null || preg_match('/^[A-Za-z0-9_-]{43}$/', $challenge) !== 1) {
            throw new ProviderException('invalid_request', 'A PKCE code_challenge (S256) is required.', 400);
        }
        if (self::single($query, 'code_challenge_method', 8) !== 'S256') {
            throw new ProviderException('invalid_request', 'code_challenge_method must be S256.', 400);
        }
        $scopes = [];
        foreach (explode(' ', (string) self::single($query, 'scope', 512)) as $scope) {
            if (in_array($scope, self::SUPPORTED_SCOPES, true) && ! in_array($scope, $scopes, true)) {
                $scopes[] = $scope;
            }
        }
        if (! in_array('openid', $scopes, true)) {
            throw new ProviderException('invalid_scope', 'The openid scope is required.', 400);
        }
        $prompts = [];
        foreach (explode(' ', (string) self::single($query, 'prompt', 64)) as $prompt) {
            if (in_array($prompt, ['none', 'login', 'consent', 'select_account'], true)) {
                $prompts[] = $prompt;
            }
        }
        if (in_array('none', $prompts, true) && count($prompts) > 1) {
            throw new ProviderException('invalid_request', 'prompt=none cannot be combined with other values.', 400);
        }
        $maxAge = self::single($query, 'max_age', 12);
        if ($maxAge !== null && preg_match('/^\d{1,9}$/', $maxAge) !== 1) {
            throw new ProviderException('invalid_request', 'max_age must be a number of seconds.', 400);
        }

        return new AuthorizationParams(
            client: $client,
            redirectUri: $redirectUri,
            codeChallenge: $challenge,
            state: self::single($query, 'state', 512),
            nonce: self::single($query, 'nonce', 512),
            scopes: $scopes,
            prompts: $prompts,
            maxAge: $maxAge === null ? null : (int) $maxAge,
        );
    }

    /**
     * A parameter that is present must be one string (no array injection) within a length cap.
     *
     * @param  array<string, mixed>  $query
     *
     * @throws ProviderException
     */
    public static function single(array $query, string $name, int $maxLength): ?string
    {
        if (! array_key_exists($name, $query)) {
            return null;
        }
        $value = $query[$name];
        if (! is_string($value) || strlen($value) > $maxLength) {
            throw new ProviderException('invalid_request', $name.' is invalid.', 400);
        }

        return $value;
    }
}
