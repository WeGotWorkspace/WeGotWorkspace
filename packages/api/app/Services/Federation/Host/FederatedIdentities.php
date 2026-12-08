<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Exceptions\ApiHttpException;
use App\Models\FederatedIdentity;
use App\Models\FederationInvite;
use App\Models\Partner;
use App\Models\Principal;
use App\Models\User;
use App\Services\Auth\UserSessionRevoker;
use Illuminate\Support\Facades\DB;

/**
 * What the host admin sees and does for the people of a partner (Epic #2569), and the state moves
 * the sign-in and revocation chunks reuse.
 *
 * States: `active`; `suspended` (its partner is, reversible); `ended` (the home ended the account
 * or the grant; a later valid id-token from an approved partner revives it); `blocked` (the admin
 * disabled this person: refused until the admin unblocks). `invited` is only ever listed, from the
 * open invitations.
 *
 * Blocking also disables the local `users` row and revokes every session, so the per-request
 * enabled check stops the person at once. Unblocking enables the row again and leaves the identity
 * `ended`: it needs a fresh, valid sign-in from the home before it is `active`.
 */
final class FederatedIdentities
{
    public function __construct(
        private readonly FederationInvites $invites,
        private readonly UserSessionRevoker $sessions,
    ) {}

    /**
     * Identities and open invitations of one partner, for the admin list.
     *
     * @return list<array<string, mixed>>
     */
    public function peopleOf(Partner $partner): array
    {
        $identities = FederatedIdentity::query()->where('partner_id', $partner->id)->orderBy('id')->get();
        $names = Principal::query()
            ->whereIn('uri', $identities->map(static fn (FederatedIdentity $i): string => 'principals/'.$i->username)->all())
            ->pluck('displayname', 'uri');

        $rows = [];
        foreach ($identities as $identity) {
            $rows[] = [
                'kind' => 'identity',
                'id' => $identity->id,
                'username' => $identity->username,
                'displayName' => (string) ($names['principals/'.$identity->username] ?? ''),
                'homeAddress' => $identity->home_address,
                'state' => $identity->state,
                'lastSignInAt' => $identity->last_sign_in_at?->toIso8601String(),
                'createdAt' => $identity->created_at?->toIso8601String(),
            ];
        }
        foreach ($this->invites->openFor($partner) as $invite) {
            $rows[] = $this->inviteRow($partner, $invite);
        }

        return $rows;
    }

    /** @return array<string, mixed> */
    public function inviteRow(Partner $partner, FederationInvite $invite): array
    {
        return [
            'kind' => 'invitation',
            'id' => $invite->id,
            'username' => null,
            'displayName' => '',
            'homeAddress' => $invite->home_username.'@'.$partner->displayHost(),
            'state' => FederatedIdentity::INVITED,
            'teams' => $invite->teams(),
            'expiresAt' => $invite->expires_at->toIso8601String(),
            'createdAt' => $invite->created_at?->toIso8601String(),
        ];
    }

    public function find(int $id): FederatedIdentity
    {
        $identity = FederatedIdentity::query()->where('id', $id)->first();
        if ($identity === null) {
            throw new ApiHttpException(404, 'Person not found.', 'not_found');
        }

        return $identity;
    }

    public function block(int $id): FederatedIdentity
    {
        $identity = $this->find($id);
        if ($identity->state !== FederatedIdentity::BLOCKED) {
            DB::connection('wgw')->transaction(function () use ($identity): void {
                $identity->forceFill(['state' => FederatedIdentity::BLOCKED, 'home_refresh_token' => null])->save();
                User::query()->where('username', $identity->username)->update(['enabled' => false]);
            });
            $this->sessions->revokeAll($identity->username);
        }

        return $identity;
    }

    public function unblock(int $id): FederatedIdentity
    {
        $identity = $this->find($id);
        if ($identity->state === FederatedIdentity::BLOCKED) {
            DB::connection('wgw')->transaction(function () use ($identity): void {
                $identity->forceFill(['state' => FederatedIdentity::ENDED])->save();
                User::query()->where('username', $identity->username)->update(['enabled' => true]);
            });
        }

        return $identity;
    }

    /** The home ended the account or the grant. A blocked identity stays blocked. */
    public function end(FederatedIdentity $identity): void
    {
        if ($identity->state === FederatedIdentity::BLOCKED || $identity->state === FederatedIdentity::ENDED) {
            return;
        }
        $identity->forceFill(['state' => FederatedIdentity::ENDED, 'home_refresh_token' => null])->save();
        $this->sessions->revokeAll($identity->username);
    }

    /**
     * An `ended` identity signs in again with a valid id-token from an approved partner. Returns
     * whether it is `active` afterwards; `suspended` and `blocked` never revive here.
     */
    public function reviveIfEnded(FederatedIdentity $identity, Partner $partner): bool
    {
        if ($identity->state === FederatedIdentity::ACTIVE) {
            return true;
        }
        if ($identity->state !== FederatedIdentity::ENDED || ! $partner->isApproved()) {
            return false;
        }
        $identity->forceFill(['state' => FederatedIdentity::ACTIVE])->save();

        return true;
    }
}
