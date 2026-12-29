<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin\Federation;

use App\Exceptions\ApiHttpException;
use App\Models\FederationInvite;
use App\Services\Federation\Host\FederatedIdentities;
use App\Services\Federation\Host\FederationInvites;
use App\Services\Federation\Host\PartnerService;
use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\Admin\AdminSetMethod;
use App\Services\Jmap\Admin\AdminStates;
use Illuminate\Support\Facades\DB;

/**
 * FederationInvitation/set (#3232). The admin copies the link and passes it on (Epic #2569, Q7).
 *
 * - create `{partnerId, homeUsername, teams?}`: the answer has `token` and `link`, once.
 * - update `{teams}`: the Teams the person joins; the link stays the same.
 * - update `{reissue: true}`: a new link and a new expiry; the old link stops working. The
 *   answer has `expiresAt`, `token` and `link`. An expired invitation can be reissued.
 * - destroy: revoke.
 */
final class FederationInvitationSetMethod extends AdminSetMethod
{
    private const MAX_TEAMS = 50;

    public function __construct(
        FederationInvitationType $type,
        AdminStates $states,
        AdminAccess $access,
        private readonly PartnerService $partners,
        private readonly FederationInvites $invites,
        private readonly FederatedIdentities $identities,
    ) {
        parent::__construct($type, $states, $access);
    }

    public static function name(): string
    {
        return 'FederationInvitation/set';
    }

    protected function create(string $username, array $object): array
    {
        self::onlyProperties($object, ['partnerId', 'homeUsername', 'teams']);
        $partnerId = $object['partnerId'] ?? null;
        if (! is_string($partnerId)) {
            throw new ApiHttpException(400, 'partnerId is the id of a workspace.', 'bad_request', ['partnerId']);
        }
        $homeUsername = $object['homeUsername'] ?? null;
        if (! is_string($homeUsername) || $homeUsername === '' || strlen($homeUsername) > 63) {
            throw new ApiHttpException(400, 'Enter the username as it is at their workspace.', 'bad_request', ['homeUsername']);
        }
        $teams = array_key_exists('teams', $object) ? self::teams($object['teams']) : [];
        $partner = $this->partners->find(self::numericId($partnerId, 'Workspace'));

        return $this->withLink($this->invites->create($partner, $homeUsername, $teams, $username));
    }

    protected function update(string $username, string $id, array $patch): array
    {
        self::onlyProperties($patch, ['teams', 'reissue']);
        $inviteId = self::numericId($id, 'Invitation');
        $reissue = $patch['reissue'] ?? false;
        if ($reissue !== true && $reissue !== false) {
            throw new ApiHttpException(400, 'reissue is true or left out.', 'bad_request', ['reissue']);
        }
        // One update is all or nothing (RFC 8620 §5.3): a refused reissue keeps the old Teams.
        $created = DB::connection('wgw')->transaction(function () use ($patch, $inviteId, $reissue): ?array {
            if (array_key_exists('teams', $patch)) {
                $this->invites->updateTeams($inviteId, self::teams($patch['teams']));
            }

            return $reissue ? $this->invites->reissue($inviteId) : null;
        });
        if ($created === null) {
            return [];
        }
        $created = $this->withLink($created);

        return ['expiresAt' => $created['expiresAt'], 'token' => $created['token'], 'link' => $created['link']];
    }

    protected function destroy(string $username, string $id): void
    {
        $this->invites->revoke(self::numericId($id, 'Invitation'));
    }

    /**
     * @param  array{invite: FederationInvite, token: string}  $created
     * @return array<string, mixed>
     */
    private function withLink(array $created): array
    {
        $invite = $created['invite'];

        return $this->identities->invitationRow($this->partners->find($invite->partner_id), $invite) + [
            'token' => $created['token'],
            'link' => FederationInvites::linkFor($created['token']),
        ];
    }

    /**
     * @return list<string> Team slugs, checked by {@see FederationInvites}
     */
    private static function teams(mixed $teams): array
    {
        if (! is_array($teams) || ! array_is_list($teams) || count($teams) > self::MAX_TEAMS) {
            throw new ApiHttpException(400, 'teams is a list of at most '.self::MAX_TEAMS.' Team slugs.', 'bad_request', ['teams']);
        }
        foreach ($teams as $team) {
            if (! is_string($team) || strlen($team) > 63) {
                throw new ApiHttpException(400, 'teams is a list of Team slugs.', 'bad_request', ['teams']);
            }
        }

        return $teams;
    }
}
