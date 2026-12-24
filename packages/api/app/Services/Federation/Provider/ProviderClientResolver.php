<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationClient;
use App\Models\FederationClientMetadata;
use App\Models\FederationFetchAttempt;
use InvalidArgumentException;

/**
 * Finds the client of an authorization request.
 *
 * - An https `client_id` is a client metadata document. It is fetched only when
 *   the switch is on and its origin is on the allow-list (an empty list allows
 *   no fetch). The fetch count per origin is read from the database, so a
 *   second PHP-FPM process sees the first one's attempts.
 * - Any other `client_id`, and an https one that is not allowed, is a manual
 *   client looked up by id. A manual client is never fetched.
 */
final class ProviderClientResolver
{
    public const CLIENT_ID_MAX_LENGTH = 768;

    public const CACHE_SECONDS = 3600;

    public const ORIGIN_FETCHES_PER_MINUTE = 10;

    public function __construct(
        private readonly ProviderSettings $settings,
        private readonly ClientMetadataFetcher $fetcher,
    ) {}

    public static function isMetadataClientId(string $clientId): bool
    {
        return str_starts_with(strtolower($clientId), 'https://');
    }

    /**
     * Authorize step: may fetch.
     *
     * @throws ProviderException
     */
    public function resolveForAuthorize(string $clientId): ProviderClient
    {
        if ($clientId === '' || strlen($clientId) > self::CLIENT_ID_MAX_LENGTH) {
            throw new ProviderException('invalid_client', 'Unknown client.', 400);
        }
        if (self::isMetadataClientId($clientId)) {
            $origin = OriginNormalizer::originOfUri($clientId);
            if ($origin !== null && $this->settings->isOriginAllowed($origin) && $this->isCleanClientIdUrl($clientId)) {
                return $this->metadataClient($clientId, $origin);
            }
        }

        return $this->manualClient($clientId);
    }

    /**
     * Token step: never fetches. A metadata client is public and its code row
     * already carries the redirect URI; only the allow-list is checked again.
     *
     * @throws ProviderException
     */
    public function resolveForToken(string $clientId): ProviderClient
    {
        if ($clientId === '' || strlen($clientId) > self::CLIENT_ID_MAX_LENGTH) {
            throw new ProviderException('invalid_client', 'Unknown client.', 401);
        }
        if (self::isMetadataClientId($clientId)) {
            $origin = OriginNormalizer::originOfUri($clientId);
            if ($origin !== null && $this->settings->isOriginAllowed($origin)) {
                $row = FederationClientMetadata::query()->find(hash('sha256', $clientId));
                if ($row instanceof FederationClientMetadata) {
                    return $this->fromMetadataRow($row);
                }
            }
        }
        try {
            return $this->manualClient($clientId);
        } catch (ProviderException) {
            throw new ProviderException('invalid_client', 'Unknown client.', 401);
        }
    }

    private function manualClient(string $clientId): ProviderClient
    {
        $row = FederationClient::query()->find($clientId);
        if (! $row instanceof FederationClient) {
            throw new ProviderException('invalid_client', 'Unknown client.', 400);
        }

        return new ProviderClient(
            clientId: $row->client_id,
            name: $row->name,
            origin: $row->origin,
            redirectUris: self::jsonList($row->redirect_uris),
            postLogoutRedirectUris: self::jsonList($row->post_logout_redirect_uris),
            backchannelLogoutUri: $row->backchannel_logout_uri,
            fromMetadata: false,
            secretHash: $row->secret_hash,
        );
    }

    private function metadataClient(string $clientId, string $origin): ProviderClient
    {
        $row = FederationClientMetadata::query()->find(hash('sha256', $clientId));
        if ($row instanceof FederationClientMetadata && strtotime($row->fetched_at) > now()->getTimestamp() - self::CACHE_SECONDS) {
            return $this->fromMetadataRow($row);
        }

        $originHash = hash('sha256', $origin);
        $recent = FederationFetchAttempt::query()
            ->where('origin_hash', $originHash)
            ->where('attempted_at', '>', now()->subMinute())
            ->count();
        if ($recent >= self::ORIGIN_FETCHES_PER_MINUTE) {
            throw new ProviderException('temporarily_unavailable', 'Too many client metadata fetches for this origin.', 429);
        }
        FederationFetchAttempt::query()->create(['origin_hash' => $originHash, 'attempted_at' => now()]);
        FederationFetchAttempt::query()->where('attempted_at', '<', now()->subHour())->delete();

        $document = $this->fetcher->fetch($clientId);
        $client = $this->clientFromDocument($clientId, $origin, $document);
        FederationClientMetadata::query()->updateOrInsert(['client_hash' => $client->key()], [
            'client_id' => $clientId,
            'origin' => $origin,
            'name' => $client->name,
            'redirect_uris' => json_encode($client->redirectUris, JSON_THROW_ON_ERROR),
            'post_logout_redirect_uris' => json_encode($client->postLogoutRedirectUris, JSON_THROW_ON_ERROR),
            'backchannel_logout_uri' => $client->backchannelLogoutUri,
            'fetched_at' => now(),
        ]);

        return $client;
    }

    /**
     * @param  array<string, mixed>  $document
     *
     * @throws ProviderException
     */
    public function clientFromDocument(string $clientId, string $origin, array $document): ProviderClient
    {
        if (($document['client_id'] ?? null) !== $clientId) {
            throw new ProviderException('invalid_client', 'The metadata document client_id must equal its own URL.', 400);
        }
        $method = $document['token_endpoint_auth_method'] ?? 'none';
        if ($method !== 'none') {
            throw new ProviderException('invalid_client', 'token_endpoint_auth_method must be none.', 400);
        }
        $name = $document['client_name'] ?? null;
        $name = is_string($name) && trim($name) !== '' ? mb_substr(trim($name), 0, 255) : $origin;
        try {
            $uris = ClientUris::validate(
                $document['redirect_uris'] ?? null,
                $document['post_logout_redirect_uris'] ?? null,
                $document['backchannel_logout_uri'] ?? null,
                $origin,
            );
        } catch (InvalidArgumentException $e) {
            throw new ProviderException('invalid_client', $e->getMessage(), 400);
        }

        return new ProviderClient(
            clientId: $clientId,
            name: $name,
            origin: $origin,
            redirectUris: $uris['redirect_uris'],
            postLogoutRedirectUris: $uris['post_logout_redirect_uris'],
            backchannelLogoutUri: $uris['backchannel_logout_uri'],
            fromMetadata: true,
        );
    }

    private function fromMetadataRow(FederationClientMetadata $row): ProviderClient
    {
        return new ProviderClient(
            clientId: $row->client_id,
            name: $row->name,
            origin: $row->origin,
            redirectUris: self::jsonList($row->redirect_uris),
            postLogoutRedirectUris: self::jsonList($row->post_logout_redirect_uris),
            backchannelLogoutUri: $row->backchannel_logout_uri,
            fromMetadata: true,
        );
    }

    /** A client id URL has no fragment, no user info and no dot segments. */
    private function isCleanClientIdUrl(string $clientId): bool
    {
        $parts = parse_url($clientId);
        if (! is_array($parts) || isset($parts['fragment']) || isset($parts['user']) || isset($parts['pass'])) {
            return false;
        }
        $path = (string) ($parts['path'] ?? '');

        return $path !== '' && $path !== '/' && ! str_contains($path, '/./') && ! str_contains($path, '/../')
            && ! str_ends_with($path, '/.') && ! str_ends_with($path, '/..');
    }

    /**
     * @return list<string>
     */
    private static function jsonList(?string $json): array
    {
        $decoded = $json === null ? [] : json_decode($json, true);
        $out = [];
        foreach (is_array($decoded) ? $decoded : [] as $item) {
            if (is_string($item)) {
                $out[] = $item;
            }
        }

        return $out;
    }
}
