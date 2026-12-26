<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Models\FederationClient;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;
use InvalidArgumentException;

/**
 * Manual client registration by the home admin, for relying parties that are
 * not workspaces (for example Nextcloud's `user_oidc`). The client id is
 * generated, a confidential client gets a generated secret that is shown once
 * and stored hashed. A manual client is looked up by id and never fetched.
 */
final class ManualClients
{
    public const MAX_CLIENTS = 200;

    public function __construct(private readonly GrantService $grants) {}

    /**
     * @return list<array<string, mixed>>
     */
    public function all(): array
    {
        $out = [];
        foreach (FederationClient::query()->orderBy('created_at')->get() as $row) {
            $out[] = $this->present($row);
        }

        return $out;
    }

    /**
     * @param  array<string, mixed>  $input
     * @return array<string, mixed> With `client_secret` once, for a confidential client.
     *
     * @throws InvalidArgumentException
     */
    public function create(array $input): array
    {
        $name = is_string($input['name'] ?? null) ? trim($input['name']) : '';
        if ($name === '' || mb_strlen($name) > 255) {
            throw new InvalidArgumentException('A client name of up to 255 characters is required.');
        }
        if (FederationClient::query()->count() >= self::MAX_CLIENTS) {
            throw new InvalidArgumentException('Too many registered clients.');
        }
        $uris = ClientUris::validate(
            $input['redirect_uris'] ?? null,
            $input['post_logout_redirect_uris'] ?? null,
            $input['backchannel_logout_uri'] ?? null,
        );
        $confidential = ($input['confidential'] ?? false) === true;

        $secret = $confidential ? AuthorizationCodes::randomToken() : null;
        $row = new FederationClient;
        $row->client_id = 'wgw_'.Str::lower((string) Str::ulid());
        $row->name = $name;
        $row->secret_hash = $secret === null ? null : hash('sha256', $secret);
        $row->redirect_uris = json_encode($uris['redirect_uris'], JSON_THROW_ON_ERROR);
        $row->post_logout_redirect_uris = json_encode($uris['post_logout_redirect_uris'], JSON_THROW_ON_ERROR);
        $row->backchannel_logout_uri = $uris['backchannel_logout_uri'];
        $row->origin = $uris['origin'];
        $row->created_at = now()->toDateTimeString();
        $row->save();

        $body = $this->present($row);
        if ($secret !== null) {
            $body['client_secret'] = $secret;
        }

        return $body;
    }

    public function delete(string $clientId): bool
    {
        $row = FederationClient::query()->find($clientId);
        if (! $row instanceof FederationClient) {
            return false;
        }
        $this->grants->revokeAllForClient($clientId);
        $row->delete();

        return true;
    }

    /**
     * @return array<string, mixed>
     */
    private function present(FederationClient $row): array
    {
        return [
            'client_id' => $row->client_id,
            'name' => $row->name,
            'confidential' => $row->secret_hash !== null,
            'redirect_uris' => $this->list($row->redirect_uris),
            'post_logout_redirect_uris' => $this->list($row->post_logout_redirect_uris),
            'backchannel_logout_uri' => $row->backchannel_logout_uri,
            'origin' => $row->origin,
            'createdAt' => $row->created_at === null || $row->created_at === '' ? null : Carbon::parse((string) $row->created_at)->utc()->toIso8601ZuluString(),
            // Old name and format, kept one release (#3139); #3146 removes it.
            'created_at' => $row->created_at,
        ];
    }

    /**
     * @return list<string>
     */
    private function list(?string $json): array
    {
        $decoded = $json === null ? [] : json_decode($json, true);

        return is_array($decoded) ? array_values(array_filter($decoded, 'is_string')) : [];
    }
}
