<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Client;

use InvalidArgumentException;

/**
 * A Google service-account JSON key (#2930). The private key never leaves this object:
 * it is not serialized, dumped or returned, only used to sign a JWT.
 */
final class GoogleServiceAccountKey
{
    private function __construct(
        public readonly string $clientEmail,
        public readonly string $clientId,
        public readonly string $projectId,
        public readonly string $privateKeyId,
        #[\SensitiveParameter] private readonly string $privateKey,
    ) {}

    public static function fromJson(#[\SensitiveParameter] string $json): self
    {
        try {
            $data = json_decode($json, true, 16, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            throw new InvalidArgumentException('The key file is not valid JSON.');
        }
        if (! is_array($data) || ($data['type'] ?? null) !== 'service_account') {
            throw new InvalidArgumentException('The key file is not a Google service-account key.');
        }
        foreach (['client_email', 'client_id', 'private_key', 'private_key_id'] as $field) {
            if (! is_string($data[$field] ?? null) || $data[$field] === '') {
                throw new InvalidArgumentException("The key file has no {$field}.");
            }
        }
        if (openssl_pkey_get_private($data['private_key']) === false) {
            throw new InvalidArgumentException('The key file holds no readable private key.');
        }

        return new self(
            $data['client_email'],
            $data['client_id'],
            is_string($data['project_id'] ?? null) ? $data['project_id'] : '',
            $data['private_key_id'],
            $data['private_key'],
        );
    }

    /** RS256 signature, base64url. */
    public function sign(string $input): string
    {
        $key = openssl_pkey_get_private($this->privateKey);
        if ($key === false || ! openssl_sign($input, $signature, $key, OPENSSL_ALGO_SHA256)) {
            throw new \RuntimeException('Signing the Google token request failed.');
        }

        return rtrim(strtr(base64_encode($signature), '+/', '-_'), '=');
    }

    /** The JSON to store (encrypted) again. */
    public function toJson(): string
    {
        return json_encode([
            'type' => 'service_account',
            'project_id' => $this->projectId,
            'private_key_id' => $this->privateKeyId,
            'private_key' => $this->privateKey,
            'client_email' => $this->clientEmail,
            'client_id' => $this->clientId,
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
    }

    /**
     * @return array<string, string>
     */
    public function __debugInfo(): array
    {
        return ['clientEmail' => $this->clientEmail, 'clientId' => $this->clientId, 'privateKey' => '[hidden]'];
    }

    public function __serialize(): array
    {
        throw new \LogicException('A service-account key is never serialized.');
    }
}
