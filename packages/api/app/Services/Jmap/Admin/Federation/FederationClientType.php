<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Services\Federation\Provider\ManualClients;

/**
 * FederationClient (#3232): relying parties the admin registered by hand, for services that are
 * not workspaces. The id is the client id. A confidential client's secret is in the answer of
 * its create only.
 */
final class FederationClientType implements FederationType
{
    public function __construct(private readonly ManualClients $clients) {}

    public function name(): string
    {
        return 'FederationClient';
    }

    public function records(): array
    {
        return array_map(self::record(...), $this->clients->all());
    }

    public function filterConditions(): array
    {
        return [];
    }

    public function idSetProperties(): array
    {
        return [];
    }

    /**
     * @param  array<string, mixed>  $client  as {@see ManualClients} presents it
     * @return array<string, mixed>
     */
    public static function record(array $client): array
    {
        return [
            'id' => (string) $client['client_id'],
            'name' => $client['name'],
            'confidential' => $client['confidential'],
            'redirectUris' => $client['redirect_uris'],
            'postLogoutRedirectUris' => $client['post_logout_redirect_uris'],
            'backchannelLogoutUri' => $client['backchannel_logout_uri'],
            'origin' => $client['origin'],
            'createdAt' => $client['createdAt'],
        ];
    }
}
