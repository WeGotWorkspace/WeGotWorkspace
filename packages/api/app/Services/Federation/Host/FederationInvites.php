<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Exceptions\ApiHttpException;
use App\Models\FederatedIdentity;
use App\Models\FederationInvite;
use App\Models\Partner;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Support\PublicAppUrl;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Collection;

/**
 * The admin's invitations for people at a partner (Epic #2569, Q7: the admin copies the link, the
 * host sends no mail). One open invitation per person and partner. The token is 256 random bits,
 * returned once and stored as sha256; it works once, for 14 days. A person is matched by
 * username plus token and never by email. See {@see FederatedIdentityAcceptance} for accepting.
 *
 * Changing the Teams of an open invitation never touches its token. Only {@see reissue()} rotates
 * it, together with the expiry, and an accepted or revoked invitation cannot be reissued.
 */
final class FederationInvites
{
    private const MAX_TEAMS = 50;

    /**
     * @param  list<string>  $teams  Team slugs
     * @return array{invite: FederationInvite, token: string}
     */
    public function create(Partner $partner, string $rawUsername, array $teams, string $actor): array
    {
        $this->assertApproved($partner);
        $username = $this->normalizeUsername($rawUsername);
        $teams = $this->normalizeTeams($teams);
        $this->assertNoOtherAccess($partner, $username);

        // An invitation that ran out still holds the person's slot; a new one replaces it.
        FederationInvite::query()
            ->where('partner_id', $partner->id)
            ->where('pending_username', $username)
            ->where('expires_at', '<=', now())
            ->update(['state' => FederationInvite::REVOKED, 'pending_username' => null, 'revoked_at' => now()]);

        $token = self::newToken();
        $invite = new FederationInvite([
            'partner_id' => $partner->id,
            'home_username' => $username,
            'pending_username' => $username,
            'team_slugs' => (string) json_encode($teams),
            'token_hash' => self::hashToken($token),
            'state' => FederationInvite::PENDING,
            'created_by' => $actor,
            'created_at' => now(),
            'expires_at' => now()->addDays(FederationInvite::LIFETIME_DAYS),
        ]);
        try {
            $invite->save();
        } catch (UniqueConstraintViolationException) {
            throw new ApiHttpException(409, 'There is already an open invitation for that person. Revoke it or send a new link for it.', 'invite_exists');
        }

        return ['invite' => $invite, 'token' => $token];
    }

    /**
     * The open invitations of a partner, newest first.
     *
     * @return Collection<int, FederationInvite>
     */
    public function openFor(Partner $partner): Collection
    {
        return FederationInvite::query()
            ->where('partner_id', $partner->id)
            ->where('state', FederationInvite::PENDING)
            ->where('expires_at', '>', now())
            ->orderByDesc('id')
            ->get();
    }

    public function find(int $id): FederationInvite
    {
        $invite = FederationInvite::query()->where('id', $id)->first();
        if ($invite === null) {
            throw new ApiHttpException(404, 'Invitation not found.', 'not_found');
        }

        return $invite;
    }

    /**
     * @param  list<string>  $teams
     */
    public function updateTeams(int $id, array $teams): FederationInvite
    {
        $invite = $this->findPending($id);
        $invite->forceFill(['team_slugs' => (string) json_encode($this->normalizeTeams($teams))])->save();

        return $invite;
    }

    /**
     * A new link for the same person: the token and the expiry both change, so the old link stops
     * working. An expired invitation can be reissued; an accepted or revoked one cannot.
     *
     * @return array{invite: FederationInvite, token: string}
     */
    public function reissue(int $id): array
    {
        $invite = $this->findPending($id, allowExpired: true);
        $this->assertApproved($this->partnerOf($invite));
        $token = self::newToken();
        $invite->forceFill([
            'token_hash' => self::hashToken($token),
            'expires_at' => now()->addDays(FederationInvite::LIFETIME_DAYS),
        ])->save();

        return ['invite' => $invite, 'token' => $token];
    }

    public function revoke(int $id): void
    {
        $invite = $this->findPending($id, allowExpired: true);
        $invite->forceFill([
            'state' => FederationInvite::REVOKED,
            'pending_username' => null,
            'revoked_at' => now(),
        ])->save();
    }

    /** The link the admin passes on. The path belongs to the sign-in start of chunk D. */
    public static function linkFor(string $token): string
    {
        return PublicAppUrl::to('/federation/invite/'.$token);
    }

    public static function newToken(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }

    public static function hashToken(string $token): string
    {
        return hash('sha256', $token);
    }

    /** Lower-cased and checked against the username rule, or a 400. */
    private function normalizeUsername(string $raw): string
    {
        $username = strtolower(trim($raw));
        if (! FederatedUsername::followsRule($username)) {
            throw new ApiHttpException(400, 'Enter the username as it is at their workspace: 2–63 characters, lowercase letters, digits, underscore or hyphen.', 'invalid_home_username');
        }

        return $username;
    }

    /**
     * @param  list<string>  $teams
     * @return list<string>
     */
    private function normalizeTeams(array $teams): array
    {
        $slugs = [];
        foreach ($teams as $team) {
            $slug = strtolower(trim($team));
            if (! FederatedUsername::followsRule($slug)) {
                throw new ApiHttpException(400, 'Unknown Team.', 'unknown_team');
            }
            $slugs[$slug] = true;
        }
        $slugs = array_keys($slugs);
        if (count($slugs) > self::MAX_TEAMS) {
            throw new ApiHttpException(400, 'Too many Teams.', 'too_many_teams');
        }
        if ($slugs !== []) {
            $uris = array_map(static fn (string $slug): string => AdminConstants::GROUP_PREFIX.$slug, $slugs);
            $known = Principal::query()->whereIn('uri', $uris)->count();
            if ($known !== count($slugs)) {
                throw new ApiHttpException(400, 'Unknown Team.', 'unknown_team');
            }
        }

        return $slugs;
    }

    private function assertApproved(Partner $partner): void
    {
        if (! $partner->isApproved()) {
            throw new ApiHttpException(409, 'Approve the workspace before inviting people from it.', 'partner_not_approved');
        }
    }

    private function assertNoOtherAccess(Partner $partner, string $username): void
    {
        $homeAddress = $username.'@'.$partner->displayHost();
        $states = FederatedIdentity::query()
            ->where('partner_id', $partner->id)
            ->where('home_address', $homeAddress)
            ->pluck('state')
            ->all();
        if (in_array(FederatedIdentity::ACTIVE, $states, true)) {
            throw new ApiHttpException(409, 'That person already has access from this workspace.', 'identity_active');
        }
        if (in_array(FederatedIdentity::BLOCKED, $states, true)) {
            throw new ApiHttpException(409, 'That person is blocked. Unblock them before inviting them again.', 'identity_blocked');
        }
    }

    private function findPending(int $id, bool $allowExpired = false): FederationInvite
    {
        $invite = $this->find($id);
        if ($invite->state !== FederationInvite::PENDING || (! $allowExpired && ! $invite->isOpen())) {
            throw new ApiHttpException(409, 'That invitation is no longer open.', 'invite_closed');
        }

        return $invite;
    }

    private function partnerOf(FederationInvite $invite): Partner
    {
        $partner = Partner::query()->where('id', $invite->partner_id)->first();
        if ($partner === null) {
            throw new ApiHttpException(404, 'Workspace not found.', 'not_found');
        }

        return $partner;
    }
}
