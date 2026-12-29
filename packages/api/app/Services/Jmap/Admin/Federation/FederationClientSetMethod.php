<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;
use App\Services\Federation\Provider\ManualClients;
use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminSetMethod;
use App\Services\Jmap\Admin\AdminStates;
use InvalidArgumentException;

/**
 * FederationClient/set (#3232).
 *
 * - create `{name, redirectUris, postLogoutRedirectUris?, backchannelLogoutUri?, confidential?}`:
 *   the client id is generated; a confidential client's `clientSecret` is in this answer once
 *   and stored hashed.
 * - destroy: delete, and revoke every grant and refresh token of the client.
 *
 * A client is not changed; register a new one instead.
 */
final class FederationClientSetMethod extends AdminSetMethod
{
    public function __construct(
        FederationClientType $type,
        AdminStates $states,
        AdminAccess $access,
        private readonly ManualClients $clients,
    ) {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationClient/set';
    }

    protected function create(string $username, array $object): array
    {
        self::onlyProperties($object, ['name', 'redirectUris', 'postLogoutRedirectUris', 'backchannelLogoutUri', 'confidential']);
        try {
            $body = $this->clients->create([
                'name' => $object['name'] ?? null,
                'redirect_uris' => $object['redirectUris'] ?? null,
                'post_logout_redirect_uris' => $object['postLogoutRedirectUris'] ?? null,
                'backchannel_logout_uri' => $object['backchannelLogoutUri'] ?? null,
                'confidential' => $object['confidential'] ?? false,
            ]);
        } catch (InvalidArgumentException $e) {
            throw new ApiHttpException(400, $e->getMessage(), 'bad_request');
        }
        $record = FederationClientType::record($body);
        if (isset($body['client_secret'])) {
            $record['clientSecret'] = $body['client_secret'];
        }

        return $record;
    }

    protected function destroy(string $username, string $id): void
    {
        if (preg_match('/^[A-Za-z0-9_-]{1,64}$/', $id) !== 1 || ! $this->clients->delete($id)) {
            throw new ApiHttpException(404, 'No such client.', 'not_found');
        }
    }
}
