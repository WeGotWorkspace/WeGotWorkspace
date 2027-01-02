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
 * disabled this person: refused until the admin unblocks). An open invitation is not an identity:
 * the admin sees it as a `FederationInvitation`.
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
     * The identities of every workspace still in the list, by id, for the admin.
     *
     * @return list<array<string, mixed>>
     */
    public function identityRows(): array
    {
        $identities = FederatedIdentity::query()
            ->whereIn('partner_id', Partner::query()->where('status', '!=', Partner::REMOVED)->select('id'))
            ->orderBy('id')
            ->get();
        $names = Principal::query()
            ->whereIn('uri', $identities->map(static fn (FederatedIdentity $i): string => 'principals/'.$i->username)->all())
            ->pluck('displayname', 'uri');

        $rows = [];
        foreach ($identities as $identity) {
            $rows[] = [
                'id' => (string) $identity->id,
                'partnerId' => (string) $identity->partner_id,
                'username' => $identity->username,
                'displayName' => (string) ($names['principals/'.$identity->username] ?? ''),
                'homeAddress' => $identity->home_address,
                'state' => $identity->state,
                'lastSignInAt' => $identity->last_sign_in_at?->toIso8601String(),
                'createdAt' => $identity->created_at?->toIso8601String(),
            ];
        }

        return $rows;
    }

    /**
     * The open invitations of every workspace still in the list, newest first. A removed
     * workspace has none: removing revokes them.
     *
     * @return list<array<string, mixed>>
     */
    public function invitationRows(): array
    {
        $partners = Partner::query()->where('status', '!=', Partner::REMOVED)->get()->keyBy('id');
        $rows = [];
        foreach ($this->invites->open() as $invite) {
            $partner = $partners->get($invite->partner_id);
            if ($partner instanceof Partner) {
                $rows[] = $this->invitationRow($partner, $invite);
            }
        }

        return $rows;
    }

    /** @return array<string, mixed> */
    public function invitationRow(Partner $partner, FederationInvite $invite): array
    {
        return [
            'id' => (string) $invite->id,
            'partnerId' => (string) $partner->id,
            'homeUsername' => $invite->home_username,
            'homeAddress' => $invite->home_username.'@'.$partner->displayHost(),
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
