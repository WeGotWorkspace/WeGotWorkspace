<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

/**
 * A validated authorization request. Built only by {@see AuthorizationRequestValidator}.
 */
final class AuthorizationParams
{
    /**
     * @param  list<string>  $scopes
     * @param  list<string>  $prompts
     */
    public function __construct(
        public readonly ProviderClient $client,
        public readonly string $redirectUri,
        public readonly string $codeChallenge,
        public readonly ?string $state,
        public readonly ?string $nonce,
        public readonly array $scopes,
        public readonly array $prompts,
        public readonly ?int $maxAge,
    ) {}

    public function wantsOffline(): bool
    {
        return in_array('offline_access', $this->scopes, true);
    }

    /**
     * @param  array<string, mixed>  $data  From {@see toArray()}.
     */
    public static function fromArray(array $data, ProviderClient $client): ?self
    {
        $redirect = $data['r'] ?? null;
        $challenge = $data['cc'] ?? null;
        $scopes = $data['sc'] ?? null;
        $prompts = $data['p'] ?? [];
        if (! is_string($redirect) || ! is_string($challenge) || ! is_array($scopes) || ! is_array($prompts)
            || ($data['c'] ?? null) !== $client->clientId || ! $client->hasRedirectUri($redirect)) {
            return null;
        }
        $state = $data['s'] ?? null;
        $nonce = $data['n'] ?? null;
        $maxAge = $data['m'] ?? null;

        return new self(
            $client,
            $redirect,
            $challenge,
            is_string($state) ? $state : null,
            is_string($nonce) ? $nonce : null,
            array_values(array_filter($scopes, 'is_string')),
            array_values(array_filter($prompts, 'is_string')),
            is_int($maxAge) ? $maxAge : null,
        );
    }

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'c' => $this->client->clientId,
            'r' => $this->redirectUri,
            'cc' => $this->codeChallenge,
            's' => $this->state,
            'n' => $this->nonce,
            'sc' => $this->scopes,
            'p' => $this->prompts,
            'm' => $this->maxAge,
        ];
    }
}
