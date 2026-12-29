<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;
use App\Models\FederatedIdentity;
use App\Services\Federation\Host\FederatedIdentities;
use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminSetMethod;
use App\Services\Jmap\Admin\AdminStates;

/**
 * FederationIdentity/set (#3232): update `state` only.
 *
 * - `blocked`: block. The local account is disabled and every session ends at once.
 * - `ended`: unblock a blocked person. The account is enabled again, and the person needs a
 *   fresh sign-in from their own workspace before they are `active`.
 *
 * People come in by accepting an invitation, so there is no create; they are never destroyed.
 */
final class FederationIdentitySetMethod extends AdminSetMethod
{
    public function __construct(
        FederationIdentityType $type,
        AdminStates $states,
        AdminAccess $access,
        private readonly FederatedIdentities $identities,
    ) {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationIdentity/set';
    }

    protected function update(string $username, string $id, array $patch): array
    {
        self::onlyProperties($patch, ['state']);
        $identityId = self::numericId($id, 'Person');
        $state = $patch['state'] ?? null;
        if ($state === FederatedIdentity::BLOCKED) {
            $this->identities->block($identityId);

            return [];
        }
        if ($state !== FederatedIdentity::ENDED) {
            throw new ApiHttpException(400, 'Set state to blocked, or to ended to unblock.', 'bad_request', ['state']);
        }
        $current = $this->identities->find($identityId)->state;
        if ($current !== FederatedIdentity::BLOCKED && $current !== FederatedIdentity::ENDED) {
            throw new ApiHttpException(409, 'Only a blocked person can be unblocked.', 'not_blocked');
        }
        $this->identities->unblock($identityId);

        return [];
    }
}
