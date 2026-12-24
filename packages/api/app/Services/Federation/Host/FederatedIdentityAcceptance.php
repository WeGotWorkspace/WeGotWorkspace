<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Exceptions\ApiHttpException;
use App\Models\FederatedIdentity;
use App\Models\FederationInvite;
use App\Models\Partner;
use App\Models\Principal;
use App\Services\Admin\AdminConstants;
use App\Services\Installer\InstallerSeeder;
use App\Services\Settings\GroupDirectoryService;
use App\Services\Teams\TeamMembershipReader;
use App\Support\WgwSettings;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Accepting an invitation (Epic #2569): the one place an unknown `(partner, sub)` becomes a person
 * at this host. Called by the sign-in callback (chunk D) after the id-token is verified; no route
 * reaches it yet.
 *
 * Both halves must hold, and every refusal is the same {@see ApiHttpException} so a caller can
 * answer alike: the token of an open invitation of an approved partner, and the home's
 * `preferred_username`, lower-cased, equal to the invited username. A wrong username does not use
 * the token up, so a stranger holding a link cannot burn it. The token is consumed by one
 * conditional update; then the `fed-` user is created, the identity is bound to the subject and
 * the invited Teams are joined. All of it commits or none of it does.
 */
final class FederatedIdentityAcceptance
{
    public const REFUSED = 'federation_invitation_refused';

    public function __construct(
        private readonly InstallerSeeder $seeder,
        private readonly GroupDirectoryService $groups,
        private readonly TeamMembershipReader $teamReader,
    ) {}

    public function accept(
        Partner $partner,
        string $token,
        string $subject,
        string $preferredUsername,
        string $displayName,
    ): FederatedIdentity {
        if (! $partner->isApproved() || ! $this->subjectIsValid($subject) || $token === '') {
            throw self::refused();
        }
        $invite = FederationInvite::query()
            ->where('token_hash', FederationInvites::hashToken($token))
            ->where('partner_id', $partner->id)
            ->first();
        $username = strtolower(trim($preferredUsername));
        if (
            $invite === null
            || ! $invite->isOpen()
            || ! FederatedUsername::followsRule($username)
            || ! hash_equals($invite->home_username, $username)
        ) {
            throw self::refused();
        }

        $tokenHash = FederationInvites::hashToken($token);

        return DB::connection('wgw')->transaction(function () use ($partner, $invite, $tokenHash, $subject, $displayName, $username): FederatedIdentity {
            // The objects the caller holds may be stale: decide on the locked rows.
            $livePartner = Partner::query()->whereKey($partner->id)->lockForUpdate()->first();
            $invite = FederationInvite::query()->whereKey($invite->id)->lockForUpdate()->first();
            if (
                $livePartner === null
                || ! $livePartner->isApproved()
                || $invite === null
                || ! hash_equals((string) $invite->token_hash, $tokenHash)
                || ! $invite->isOpen()
            ) {
                throw self::refused();
            }

            // Blocked stays blocked, whatever the invitation says.
            $homeAddress = $username.'@'.$livePartner->displayHost();
            if (strlen($homeAddress) > FederatedIdentity::MAX_HOME_ADDRESS_BYTES) {
                throw self::refused();
            }
            if (FederatedIdentity::query()
                ->where('partner_id', $partner->id)
                ->where('state', FederatedIdentity::BLOCKED)
                ->where(fn ($q) => $q->where('subject', $subject)->orWhere('home_address', $homeAddress))
                ->exists()) {
                throw self::refused();
            }

            $consumed = FederationInvite::query()
                ->where('id', $invite->id)
                ->where('state', FederationInvite::PENDING)
                ->where('expires_at', '>', now())
                ->update(['state' => FederationInvite::ACCEPTED, 'pending_username' => null, 'accepted_at' => now()]);
            if ($consumed !== 1) {
                throw self::refused();
            }

            $localName = FederatedUsername::generate();
            $cfg = WgwSettings::normalized();
            $this->seeder->seedFederated(
                $localName,
                self::cleanDisplayName($displayName, $username),
                (bool) ($cfg[WgwSettings::CALENDAR_ENABLED] ?? true),
                (bool) ($cfg[WgwSettings::CONTACTS_ENABLED] ?? true),
            );

            try {
                $identity = FederatedIdentity::query()->create([
                    'partner_id' => $partner->id,
                    'subject' => $subject,
                    'username' => $localName,
                    'state' => FederatedIdentity::ACTIVE,
                    'home_address' => $homeAddress,
                    'invite_id' => $invite->id,
                ]);
            } catch (UniqueConstraintViolationException) {
                // The subject already has a row at this partner: it signs in through that row.
                throw self::refused();
            }

            $this->joinTeams($invite, $localName);

            return $identity;
        });
    }

    /** Display names come from the home: plain text, no control characters, at most 255 bytes. */
    public static function cleanDisplayName(string $name, string $fallback): string
    {
        $name = trim((string) preg_replace('/[\x00-\x1f\x7f]+/u', ' ', $name));
        $name = mb_strcut($name, 0, 255);

        return $name !== '' ? $name : $fallback;
    }

    private function subjectIsValid(string $subject): bool
    {
        return $subject !== '' && strlen($subject) <= FederatedIdentity::MAX_SUBJECT_BYTES;
    }

    private function joinTeams(FederationInvite $invite, string $localName): void
    {
        foreach ($invite->teams() as $slug) {
            $uri = AdminConstants::GROUP_PREFIX.$slug;
            if (! Principal::query()->where('uri', $uri)->exists()) {
                // The Team went away after the invitation was made: the person gets the rest.
                Log::warning('federation_invite_team_missing', ['slug' => $slug]);

                continue;
            }
            $this->groups->setMembership($uri, $localName, true);
        }
        $this->teamReader->forget();
    }

    private static function refused(): ApiHttpException
    {
        return new ApiHttpException(403, 'This invitation cannot be used.', self::REFUSED);
    }
}
